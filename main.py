"""
MedSphere AI Virtual Clinic  v3
================================
FastAPI backend — AI-Powered Virtual Clinic for Rural Healthcare.
All data stored locally in data/ as JSON files (no external DB required).

New in v3:
  - JWT authentication (python-jose + passlib/bcrypt)
  - Doctor listing + availability toggle
  - Call-request workflow (worker → doctor)
  - OCR / lab-report analysis endpoint  (Groq AI powered)
  - Groq AI triage classification (supplements ML model)
  - Deterministic chatbot endpoint  (with non-medical guardrail)
  - Dashboard stats endpoint
"""

from __future__ import annotations

import json
import os
import re
import sys
import uuid
import base64
import hashlib
import mimetypes
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import pandas as pd

from fastapi import FastAPI, Request, HTTPException, UploadFile, File, Form, Depends
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

from pydantic import BaseModel, Field

# Load .env if present (for GROQ_API_KEY etc.)
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

# =========================================================
# BCRYPT COMPAT FIX  (newer bcrypt >= 4.x dropped __about__)
# =========================================================

try:
    import bcrypt as _bcrypt_mod
    if not hasattr(_bcrypt_mod, "__about__"):
        import types as _types
        _about = _types.ModuleType("bcrypt.__about__")
        _about.__version__ = getattr(_bcrypt_mod, "__version__", "4.0.1")  # type: ignore[attr-defined]
        _bcrypt_mod.__about__ = _about  # type: ignore[attr-defined]
except Exception:
    pass




# =========================================================
# OPTIONAL IMPORTS  (OCR / crypto / Groq — fail gracefully)
# =========================================================

try:
    from jose import JWTError, jwt as jose_jwt
    JWT_AVAILABLE = True
except ImportError:
    JWT_AVAILABLE = False
    jose_jwt = None  # type: ignore

try:
    from passlib.context import CryptContext
    _ctx = CryptContext(schemes=["bcrypt"], deprecated="auto")
    # Validate it actually works on this Python version
    _ctx.hash("test")
    pwd_context = _ctx
    BCRYPT_AVAILABLE = True
except Exception:
    BCRYPT_AVAILABLE = False
    pwd_context = None  # type: ignore

try:
    import pytesseract
    from PIL import Image
    import io as _io
    OCR_AVAILABLE = True
except ImportError:
    OCR_AVAILABLE = False

try:
    import pypdf
    PDF_AVAILABLE = True
except ImportError:
    try:
        import PyPDF2 as pypdf  # type: ignore
        PDF_AVAILABLE = True
    except ImportError:
        PDF_AVAILABLE = False

# Groq client (optional — graceful fallback if not installed)
try:
    from groq import Groq as _GroqClient
    _GROQ_KEY    = os.getenv("GROQ_API_KEY", "")
    GROQ_AVAILABLE = bool(_GROQ_KEY)
    _groq_client = _GroqClient(api_key=_GROQ_KEY) if GROQ_AVAILABLE else None
except ImportError:
    GROQ_AVAILABLE = False
    _groq_client   = None  # type: ignore


# =========================================================
# PATH CONFIGURATION
# =========================================================

BASE_DIR   = Path(__file__).resolve().parent
DATA_DIR   = BASE_DIR / "data"
MODEL_PATH = BASE_DIR / "medsphere_risk_model.pkl"
UPLOAD_DIR = DATA_DIR / "uploads"

for _d in [DATA_DIR, UPLOAD_DIR]:
    _d.mkdir(parents=True, exist_ok=True)

templates = Jinja2Templates(directory=str(BASE_DIR / "template"))


# =========================================================
# JWT CONFIGURATION
# =========================================================

JWT_SECRET    = "MEDSPHERE_SECRET_2026"
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_H  = 24


# =========================================================
# LOCAL JSON STORE
# =========================================================

def _load(name: str) -> list:
    p = DATA_DIR / f"{name}.json"
    if not p.exists():
        return []
    return json.loads(p.read_text(encoding="utf-8"))


def _save(name: str, data: list) -> None:
    p = DATA_DIR / f"{name}.json"
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _now() -> str:
    return datetime.utcnow().isoformat(timespec="seconds") + "Z"


# =========================================================
# FASTAPI APP
# =========================================================

app = FastAPI(
    title="MedSphere AI Virtual Clinic",
    description="AI-Powered Virtual Clinic for Rural Healthcare (BobHacks 26)",
    version="3.0",
)

app.mount(
    "/static",
    StaticFiles(directory=str(BASE_DIR / "static")),
    name="static",
)


# =========================================================
# LOAD ML MODEL
# =========================================================

model       = None
model_error = None

try:
    model = joblib.load(MODEL_PATH)
    print("✅ MedSphere ML model loaded successfully!")
except Exception as e:
    model_error = str(e)
    print(f"❌ Model loading failed: {model_error}")


# =========================================================
# KNOWLEDGE ENGINE
# =========================================================

sys.path.insert(0, str(BASE_DIR / "static" / "knowlegde"))
try:
    from knowledge_engine import find_guidance  # type: ignore
except ImportError:
    def find_guidance(complaint: str, risk_level: str) -> list:  # type: ignore
        return []

_KB_PATH = BASE_DIR / "static" / "knowlegde" / "knowledge_base.json"
_KB_DATA: list = []
if _KB_PATH.exists():
    try:
        _KB_DATA = json.loads(_KB_PATH.read_text(encoding="utf-8"))
    except Exception:
        _KB_DATA = []


# =========================================================
# GROQ AI HELPERS
# =========================================================

_GROQ_MODEL = "llama-3.1-8b-instant"   # current fast free-tier Groq model

# Non-medical topics the chatbot should refuse
_NON_MEDICAL_KEYWORDS = [
    "cricket", "football", "ipl", "bollywood", "movie", "song", "music",
    "politics", "election", "stock", "crypto", "bitcoin", "weather",
    "recipe", "food", "travel", "tourism", "hotel", "flight",
    "joke", "comedy", "game", "sport", "news", "finance",
    "shopping", "amazon", "flipkart", "ecommerce",
    "history", "geography", "math", "coding", "programming",
]

_MEDICAL_KEYWORDS = [
    "fever", "pain", "cough", "cold", "headache", "vomit", "nausea",
    "diarrhea", "breathless", "chest", "blood", "sugar", "diabetes",
    "pressure", "heart", "wound", "injury", "burn", "snake", "bite",
    "pregnancy", "baby", "doctor", "medicine", "tablet", "dosage",
    "symptom", "treatment", "diagnosis", "test", "report", "lab",
    "ecg", "xray", "scan", "urine", "stool", "patient", "clinic",
    "hospital", "health", "medical", "nurse", "worker", "consult",
    "available", "appointment", "online", "emergency", "ambulance",
    "hemoglobin", "glucose", "cholesterol", "creatinine", "bilirubin",
    "bp", "spo2", "saturation", "temperature", "pulse", "rr", "hr",
    "pediatric", "cardio", "obstetr", "gynecolog", "general",
    "medsphere", "help", "how", "who", "what", "when",
]

def _is_medical_query(text: str) -> bool:
    """Return True if the query is medical/health-related."""
    t = text.lower()
    # If any non-medical keyword hit AND no medical keyword — refuse
    has_medical    = any(kw in t for kw in _MEDICAL_KEYWORDS)
    has_nonmedical = any(kw in t for kw in _NON_MEDICAL_KEYWORDS)
    if has_nonmedical and not has_medical:
        return False
    return True   # default: allow (be permissive for short queries)


def _groq_chat(system_prompt: str, user_prompt: str, max_tokens: int = 512) -> str:
    """Call Groq chat completion. Returns plain text or raises."""
    if not GROQ_AVAILABLE or _groq_client is None:
        raise RuntimeError("Groq not available")
    response = _groq_client.chat.completions.create(
        model=_GROQ_MODEL,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user",   "content": user_prompt},
        ],
        max_tokens=max_tokens,
        temperature=0.2,   # low temperature = more deterministic
    )
    return response.choices[0].message.content.strip()


def _groq_triage_classify(complaint: str, vitals: dict) -> Optional[str]:
    """
    Use Groq to classify triage risk when ML model is unavailable or
    as a supplementary check.
    Returns "LOW", "MODERATE", "HIGH", or None on failure.
    """
    system = (
        "You are a medical triage classifier for a rural health clinic. "
        "Given patient symptoms and vitals, respond ONLY with one word: "
        "LOW, MODERATE, or HIGH (risk level). "
        "Do not explain. Do not add punctuation."
    )
    vitals_str = ", ".join(f"{k}={v}" for k, v in vitals.items() if v is not None)
    user = f"Chief complaint: {complaint}. Vitals: {vitals_str}."
    try:
        result = _groq_chat(system, user, max_tokens=5)
        cleaned = result.strip().upper().split()[0]
        if cleaned in ("LOW", "MODERATE", "HIGH"):
            return cleaned
        return None
    except Exception:
        return None


def _groq_suggest_complaint(raw_text: str) -> str:
    """
    Use Groq to normalise a raw (possibly regional-language) chief complaint
    into a clean English medical description.
    Returns the cleaned complaint string, or the original on failure.
    """
    system = (
        "You are a medical assistant for a rural health clinic in India. "
        "The health worker may have typed or spoken a patient's chief complaint in Hindi, "
        "Hinglish, or another regional language. "
        "Translate and normalise it into a concise English medical chief complaint "
        "(max 15 words). Reply with ONLY the English complaint. No explanation, no punctuation beyond commas."
    )
    try:
        result = _groq_chat(system, raw_text.strip(), max_tokens=40)
        cleaned = result.strip()
        return cleaned if cleaned else raw_text
    except Exception:
        return raw_text


def _groq_ocr_analyze(extracted_text: str, filename: str) -> Optional[str]:
    """
    Send OCR-extracted text to Groq for medical report summarisation.
    Returns a summary string or None on failure.
    """
    system = (
        "You are a medical report analyst for a rural health clinic in India. "
        "Analyse the following lab report / medical document text and respond with ONLY the following three sections:\n"
        "SUMMARY: <2-3 sentences describing what the report shows>\n"
        "RISK: <one word: LOW, MODERATE, or HIGH>\n"
        "RECOMMENDATIONS:\n- <recommendation 1>\n- <recommendation 2>\n- <recommendation 3 if needed>\n\n"
        "Be specific, factual, and use plain language a health worker can understand. No markdown, no extra text."
    )
    user = f"Report filename: {filename}\n\nExtracted text:\n{extracted_text[:3000]}"
    try:
        return _groq_chat(system, user, max_tokens=500)
    except Exception:
        return None


# =========================================================
# SEED USERS  (run on startup if data/users.json is absent)
# =========================================================

def _hash_password(plain: str) -> str:
    if BCRYPT_AVAILABLE:
        return pwd_context.hash(plain)
    # fallback: sha256 (not production-grade, only for demo without bcrypt)
    return "sha256:" + hashlib.sha256(plain.encode()).hexdigest()


def _verify_password(plain: str, hashed: str) -> bool:
    if BCRYPT_AVAILABLE and not hashed.startswith("sha256:"):
        return pwd_context.verify(plain, hashed)
    return ("sha256:" + hashlib.sha256(plain.encode()).hexdigest()) == hashed


def _seed_users() -> None:
    users = _load("users")
    if users:
        return  # already seeded

    DEFAULT_PW = "medsphere123"

    seed = [
        # Workers
        {
            "id": "W001", "username": "priya_sharma", "email": "priya@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "worker",
            "name": "Priya Sharma", "village": "Rampur Village, UP",
            "specialization": None, "department": None,
            "available": True, "available_times": [], "created_at": _now(),
        },
        {
            "id": "W002", "username": "ramesh_kumar", "email": "ramesh@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "worker",
            "name": "Ramesh Kumar", "village": "Sultanpur Block, Bihar",
            "specialization": None, "department": None,
            "available": True, "available_times": [], "created_at": _now(),
        },
        {
            "id": "W003", "username": "meena_devi", "email": "meena@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "worker",
            "name": "Meena Devi", "village": "Chandpur PHC, Rajasthan",
            "specialization": None, "department": None,
            "available": True, "available_times": [], "created_at": _now(),
        },
        {
            "id": "W004", "username": "suresh_yadav", "email": "suresh@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "worker",
            "name": "Suresh Yadav", "village": "Girdharnagar CHC, Gujarat",
            "specialization": None, "department": None,
            "available": True, "available_times": [], "created_at": _now(),
        },
        {
            "id": "W005", "username": "lakshmi_nair", "email": "lakshmi@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "worker",
            "name": "Lakshmi Nair", "village": "Kozhikode Sub-centre, Kerala",
            "specialization": None, "department": None,
            "available": True, "available_times": [], "created_at": _now(),
        },
        # Doctors
        {
            "id": "D001", "username": "dr_anjali", "email": "anjali@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "doctor",
            "name": "Dr. Anjali Singh", "village": None,
            "specialization": "Cardiology", "department": "Cardiology",
            "available": True,
            "available_times": ["Mon 09:00-13:00", "Wed 14:00-18:00", "Fri 09:00-12:00"],
            "created_at": _now(),
        },
        {
            "id": "D002", "username": "dr_vikram", "email": "vikram@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "doctor",
            "name": "Dr. Vikram Patel", "village": None,
            "specialization": "General Medicine", "department": "General Medicine",
            "available": True,
            "available_times": ["Mon-Fri 08:00-16:00"],
            "created_at": _now(),
        },
        {
            "id": "D003", "username": "dr_sunita", "email": "sunita@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "doctor",
            "name": "Dr. Sunita Rao", "village": None,
            "specialization": "Pediatrics", "department": "Pediatrics",
            "available": False,
            "available_times": ["Tue 10:00-14:00", "Thu 10:00-14:00", "Sat 09:00-12:00"],
            "created_at": _now(),
        },
        {
            "id": "D004", "username": "dr_arjun", "email": "arjun@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "doctor",
            "name": "Dr. Arjun Mehta", "village": None,
            "specialization": "Emergency Medicine", "department": "Emergency Medicine",
            "available": True,
            "available_times": ["24/7 On-Call Emergency"],
            "created_at": _now(),
        },
        {
            "id": "D005", "username": "dr_kavita", "email": "kavita@medsphere.health",
            "password_hash": _hash_password(DEFAULT_PW), "role": "doctor",
            "name": "Dr. Kavita Nair", "village": None,
            "specialization": "Obstetrics & Gynecology", "department": "Obstetrics",
            "available": True,
            "available_times": ["Mon 08:00-12:00", "Wed 08:00-12:00", "Fri 14:00-18:00"],
            "created_at": _now(),
        },
    ]
    _save("users", seed)
    print("✅ Seeded 10 default users (5 workers + 5 doctors). Password: medsphere123")


def _seed_patients() -> None:
    """Seed 5 demo patients if data/patients.json is absent."""
    patients = _load("patients")
    if patients:
        return

    demo = [
        {
            "id": "P001", "name": "Ramesh Verma", "age": 55, "sex": "Male",
            "language": "Hindi", "village": "Rampur Village, UP",
            "phone": "9876541001", "medical_history": "Type 2 Diabetes since 2018",
            "created_at": _now(), "assessments": [
                {
                    "Chief_complain": "fever and weakness for 3 days",
                    "Age": 55, "Sex": 1, "Pain": 1, "NRS_pain": 4.0,
                    "BT": 38.5, "HR": 92, "RR": 20, "Saturation": 97.0,
                    "SBP": 145, "DBP": 90,
                    "risk_level": "MODERATE", "recorded_at": _now(),
                }
            ],
        },
        {
            "id": "P002", "name": "Sita Kumari", "age": 28, "sex": "Female",
            "language": "Hindi", "village": "Sultanpur Block, Bihar",
            "phone": "9876541002",
            "medical_history": "Pregnancy (7 months), no known allergies",
            "created_at": _now(), "assessments": [
                {
                    "Chief_complain": "mild abdominal pain and swelling in legs",
                    "Age": 28, "Sex": 2, "Pain": 1, "NRS_pain": 3.0,
                    "BT": 37.1, "HR": 88, "RR": 18, "Saturation": 98.0,
                    "SBP": 130, "DBP": 85,
                    "risk_level": "MODERATE", "recorded_at": _now(),
                }
            ],
        },
        {
            "id": "P003", "name": "Mohan Lal", "age": 68, "sex": "Male",
            "language": "Hindi", "village": "Chandpur PHC, Rajasthan",
            "phone": "9876541003",
            "medical_history": "Hypertension, on amlodipine",
            "created_at": _now(), "assessments": [
                {
                    "Chief_complain": "chest pain and shortness of breath",
                    "Age": 68, "Sex": 1, "Pain": 1, "NRS_pain": 7.0,
                    "BT": 37.0, "HR": 110, "RR": 24, "Saturation": 94.0,
                    "SBP": 170, "DBP": 100,
                    "risk_level": "HIGH", "recorded_at": _now(),
                }
            ],
        },
        {
            "id": "P004", "name": "Anjali Gupta", "age": 8, "sex": "Female",
            "language": "Hindi", "village": "Girdharnagar CHC, Gujarat",
            "phone": "9876541004",
            "medical_history": "Recurrent ear infections",
            "created_at": _now(), "assessments": [
                {
                    "Chief_complain": "cough and mild fever for 2 days",
                    "Age": 8, "Sex": 2, "Pain": 2, "NRS_pain": 2.0,
                    "BT": 38.1, "HR": 96, "RR": 22, "Saturation": 98.0,
                    "SBP": 90, "DBP": 60,
                    "risk_level": "LOW", "recorded_at": _now(),
                }
            ],
        },
        {
            "id": "P005", "name": "Subbaiah Naidu", "age": 45, "sex": "Male",
            "language": "Telugu", "village": "Kozhikode Sub-centre, Kerala",
            "phone": "9876541005",
            "medical_history": "No known conditions",
            "created_at": _now(), "assessments": [
                {
                    "Chief_complain": "minor cut on right hand, wound not deep",
                    "Age": 45, "Sex": 1, "Pain": 1, "NRS_pain": 2.0,
                    "BT": 36.8, "HR": 76, "RR": 16, "Saturation": 99.0,
                    "SBP": 118, "DBP": 76,
                    "risk_level": "LOW", "recorded_at": _now(),
                }
            ],
        },
    ]
    _save("patients", demo)
    print("✅ Seeded 5 demo patients.")


_seed_users()
_seed_patients()


# =========================================================
# JWT HELPERS
# =========================================================

def _create_token(data: dict) -> str:
    if not JWT_AVAILABLE:
        # Fallback: base64-encoded JSON (not secure, only for demo)
        payload = {**data, "exp_approx": (_now())}
        return "demo." + base64.b64encode(json.dumps(payload).encode()).decode()
    expire = datetime.utcnow() + timedelta(hours=JWT_EXPIRE_H)
    return jose_jwt.encode({**data, "exp": expire}, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _decode_token(token: str) -> dict:
    if token.startswith("demo."):
        try:
            return json.loads(base64.b64decode(token[5:]).decode())
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid token")
    if not JWT_AVAILABLE:
        raise HTTPException(status_code=401, detail="JWT library not available")
    try:
        return jose_jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except JWTError:
        raise HTTPException(status_code=401, detail="Token invalid or expired")


_bearer = HTTPBearer(auto_error=False)


def get_current_user(
    creds: Optional[HTTPAuthorizationCredentials] = Depends(_bearer),
) -> dict:
    if not creds:
        raise HTTPException(status_code=401, detail="Authorization header missing")
    payload = _decode_token(creds.credentials)
    user_id = payload.get("sub")
    users = _load("users")
    for u in users:
        if u["id"] == user_id:
            return u
    raise HTTPException(status_code=401, detail="User not found")


def get_current_user_optional(
    creds: Optional[HTTPAuthorizationCredentials] = Depends(_bearer),
) -> Optional[dict]:
    if not creds:
        return None
    try:
        payload = _decode_token(creds.credentials)
        user_id = payload.get("sub")
        users = _load("users")
        for u in users:
            if u["id"] == user_id:
                return u
    except Exception:
        pass
    return None


# =========================================================
# PYDANTIC MODELS
# =========================================================

class PatientInput(BaseModel):
    Chief_complain: str          = Field(default="", max_length=2000)
    Age:            Optional[float] = Field(default=None, ge=0, le=120)
    Sex:            Optional[int]   = Field(default=None)
    Pain:           Optional[int]   = Field(default=None)
    NRS_pain:       Optional[float] = Field(default=None, ge=0, le=10)
    SBP:            Optional[float] = Field(default=None)
    DBP:            Optional[float] = Field(default=None)
    HR:             Optional[float] = Field(default=None)
    RR:             Optional[float] = Field(default=None)
    BT:             Optional[float] = Field(default=None)
    Saturation:     Optional[float] = Field(default=None)


class PatientRecord(BaseModel):
    name:            str
    age:             Optional[float] = None
    sex:             Optional[str]   = None
    language:        Optional[str]   = "Hindi"
    village:         Optional[str]   = None
    phone:           Optional[str]   = None
    medical_history: Optional[str]   = None


class AppointmentIn(BaseModel):
    patient_id:   str
    scheduled_at: str
    reason:       Optional[str] = None
    priority:     Optional[str] = "ROUTINE"


class QueueIn(BaseModel):
    patient_id:      str
    chief_complaint: Optional[str] = None
    risk_level:      Optional[str] = "LOW"
    notes:           Optional[str] = None


class ConsultationNote(BaseModel):
    session_id:   str
    patient_id:   str
    doctor_note:  Optional[str] = None
    diagnosis:    Optional[str] = None
    prescription: Optional[str] = None
    follow_up:    Optional[str] = None


class RegisterIn(BaseModel):
    username:       str
    name:           str
    email:          str
    password:       str
    role:           str = "worker"      # "worker" | "doctor"
    specialization: Optional[str] = None
    department:     Optional[str] = None
    village:        Optional[str] = None


class LoginIn(BaseModel):
    email:    str
    password: str


class CallRequestIn(BaseModel):
    worker_id:  str
    doctor_id:  str
    patient_id: str
    session_id: str


# =========================================================
# PAGES
# =========================================================

@app.get("/", response_class=HTMLResponse)
async def home(request: Request):
    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={"model_loaded": model is not None},
    )


@app.get("/doctor", response_class=HTMLResponse)
async def doctor_portal(request: Request):
    return templates.TemplateResponse(
        request=request,
        name="doctor.html",
        context={"model_loaded": model is not None},
    )


@app.get("/login", response_class=HTMLResponse)
async def login_page(request: Request):
    return templates.TemplateResponse(request=request, name="login.html", context={})


@app.get("/register", response_class=HTMLResponse)
async def register_page(request: Request):
    return templates.TemplateResponse(request=request, name="register.html", context={})


# =========================================================
# HEALTH
# =========================================================

@app.get("/api/health")
async def health():
    return {
        "status":       "ok",
        "model_loaded": model is not None,
        "model_error":  model_error,
        "version":      "3.0",
    }


# =========================================================
# AUTH ENDPOINTS
# =========================================================

@app.post("/api/auth/register", status_code=201)
async def register(body: RegisterIn):
    users = _load("users")
    # check duplicates
    for u in users:
        if u["email"].lower() == body.email.lower():
            raise HTTPException(status_code=409, detail="Email already registered")
        if u["username"].lower() == body.username.lower():
            raise HTTPException(status_code=409, detail="Username already taken")

    role = body.role if body.role in ("worker", "doctor") else "worker"
    prefix = "D" if role == "doctor" else "W"
    new_id = prefix + str(uuid.uuid4())[:6].upper()

    record = {
        "id":             new_id,
        "username":       body.username,
        "email":          body.email.lower(),
        "password_hash":  _hash_password(body.password),
        "role":           role,
        "name":           body.name,
        "village":        body.village,
        "specialization": body.specialization if role == "doctor" else None,
        "department":     body.department if role == "doctor" else None,
        "available":      True,
        "available_times": [],
        "created_at":     _now(),
    }
    users.append(record)
    _save("users", users)

    token = _create_token({"sub": new_id, "role": role})
    safe = {k: v for k, v in record.items() if k != "password_hash"}
    return {"user": safe, "token": token}


@app.post("/api/auth/login")
async def login(body: LoginIn):
    users = _load("users")
    for u in users:
        if u["email"].lower() == body.email.lower():
            if _verify_password(body.password, u["password_hash"]):
                token = _create_token({"sub": u["id"], "role": u["role"]})
                safe = {k: v for k, v in u.items() if k != "password_hash"}
                return {"user": safe, "token": token}
    raise HTTPException(status_code=401, detail="Invalid email or password")


@app.get("/api/auth/me")
async def me(current_user: dict = Depends(get_current_user)):
    return {k: v for k, v in current_user.items() if k != "password_hash"}


# =========================================================
# DOCTORS  (listing + availability)
# =========================================================

@app.get("/api/doctors")
async def list_doctors():
    users = _load("users")
    doctors = [
        {k: v for k, v in u.items() if k != "password_hash"}
        for u in users if u.get("role") == "doctor"
    ]
    return doctors


@app.patch("/api/doctors/{doctor_id}/availability")
async def toggle_availability(
    doctor_id: str,
    body: Dict[str, Any],
    current_user: dict = Depends(get_current_user),
):
    users = _load("users")
    for u in users:
        if u["id"] == doctor_id and u["role"] == "doctor":
            u["available"] = body.get("available", not u.get("available", True))
            _save("users", users)
            return {k: v for k, v in u.items() if k != "password_hash"}
    raise HTTPException(status_code=404, detail="Doctor not found")


# =========================================================
# CALL REQUESTS  (worker → doctor video call workflow)
# =========================================================

@app.post("/api/call-requests", status_code=201)
async def create_call_request(body: CallRequestIn):
    requests = _load("call_requests")
    record = {
        "id":         str(uuid.uuid4())[:8].upper(),
        "worker_id":  body.worker_id,
        "doctor_id":  body.doctor_id,
        "patient_id": body.patient_id,
        "session_id": body.session_id,
        "status":     "PENDING",     # PENDING | ACCEPTED | DECLINED
        "created_at": _now(),
        "updated_at": _now(),
    }
    requests.append(record)
    _save("call_requests", requests)
    return record


@app.get("/api/call-requests")
async def get_call_requests(
    doctor_id:  Optional[str] = None,
    session_id: Optional[str] = None,
    status:     Optional[str] = None,
):
    requests = _load("call_requests")
    if doctor_id:
        requests = [r for r in requests if r.get("doctor_id") == doctor_id]
    if session_id:
        requests = [r for r in requests if r.get("session_id") == session_id]
    if status:
        requests = [r for r in requests if r.get("status") == status]
    return requests


@app.patch("/api/call-requests/{req_id}")
async def update_call_request(req_id: str, body: Dict[str, Any]):
    requests = _load("call_requests")
    for r in requests:
        if r["id"] == req_id:
            r.update(body)
            r["updated_at"] = _now()
            _save("call_requests", requests)
            return r
    raise HTTPException(status_code=404, detail="Call request not found")


# =========================================================
# RISK PREDICTION  (ML → Groq cross-check → deterministic fallback)
# =========================================================

@app.post("/api/predict")
async def predict(patient: PatientInput):
    data = patient.model_dump()
    risk: Optional[str] = None
    classification_source = "unknown"

    # 1. ML model
    if model is not None:
        try:
            input_df = pd.DataFrame([{
                "Chief_complain": data["Chief_complain"] or "unknown",
                "Age":        data["Age"], "Sex":        data["Sex"],
                "Pain":       data["Pain"], "NRS_pain":   data["NRS_pain"],
                "SBP":        data["SBP"], "DBP":        data["DBP"],
                "HR":         data["HR"],  "RR":         data["RR"],
                "BT":         data["BT"],  "Saturation": data["Saturation"],
            }])
            risk = str(model.predict(input_df)[0]).upper()
            classification_source = "ml_model"
        except Exception:
            risk = None

    # 2. Groq cross-check / fallback (supplements ML, corrects misclassifications)
    if GROQ_AVAILABLE:
        vitals = {k: v for k, v in data.items()
                  if k != "Chief_complain" and v is not None}
        groq_risk = _groq_triage_classify(
            data.get("Chief_complain", "") or "unknown", vitals
        )
        if groq_risk:
            if risk is None:
                risk = groq_risk
                classification_source = "groq_ai"
            else:
                risk_order = {"LOW": 0, "MODERATE": 1, "HIGH": 2}
                if risk_order.get(groq_risk, 0) > risk_order.get(risk, 0):
                    risk = groq_risk
                    classification_source = "groq_ai_override"

    # 3. Hard deterministic fallback
    if not risk:
        cl = (data.get("Chief_complain") or "").lower()
        if any(kw in cl for kw in ["chest pain", "breathless", "unconscious",
                                    "seizure", "stroke", "snake", "heavy bleeding"]):
            risk = "HIGH"
        elif any(kw in cl for kw in ["fever", "vomit", "diarrhea", "headache",
                                      "burn", "wound", "blood pressure", "hypertension"]):
            risk = "MODERATE"
        else:
            risk = "LOW"
        classification_source = "deterministic_fallback"

    risk = (risk or "LOW").upper()

    workflow_map = {
        "LOW": {
            "title":    "Low Risk",
            "subtitle": "Routine monitoring and protocol-based follow-up.",
            "action":   "Continue monitoring and follow your clinically approved local protocol.",
        },
        "MODERATE": {
            "title":    "Moderate Risk",
            "subtitle": "Further clinical assessment is recommended.",
            "action":   "Escalate for remote clinical review according to your approved protocol.",
        },
        "HIGH": {
            "title":    "High Risk",
            "subtitle": "Urgent clinical assessment is recommended.",
            "action":   "Follow your emergency escalation protocol and contact qualified medical services.",
        },
    }

    result = workflow_map.get(risk, {
        "title":    risk,
        "subtitle": "Review the case clinically.",
        "action":   "Follow your approved clinical protocol.",
    })

    guidance = find_guidance(data["Chief_complain"], risk)

    return {
        "risk_level":            risk,
        "workflow":              result,
        "guidance":              guidance,
        "classification_source": classification_source,
    }


# =========================================================
# PATIENTS  (CRUD)
# =========================================================

@app.get("/api/patients")
async def list_patients():
    return _load("patients")


@app.post("/api/patients", status_code=201)
async def create_patient(body: PatientRecord):
    patients = _load("patients")
    record = body.model_dump()
    record["id"]          = str(uuid.uuid4())[:8].upper()
    record["created_at"]  = _now()
    record["assessments"] = []
    patients.append(record)
    _save("patients", patients)
    return record


@app.get("/api/patients/{patient_id}")
async def get_patient(patient_id: str):
    patients = _load("patients")
    for p in patients:
        if p["id"] == patient_id:
            return p
    raise HTTPException(status_code=404, detail="Patient not found")


@app.patch("/api/patients/{patient_id}")
async def update_patient(patient_id: str, body: Dict[str, Any]):
    patients = _load("patients")
    for p in patients:
        if p["id"] == patient_id:
            p.update(body)
            _save("patients", patients)
            return p
    raise HTTPException(status_code=404, detail="Patient not found")


@app.post("/api/patients/{patient_id}/assessments")
async def save_assessment(patient_id: str, body: PatientInput):
    """Attach a full triage assessment to an existing patient record."""
    patients = _load("patients")
    for p in patients:
        if p["id"] == patient_id:
            if "assessments" not in p:
                p["assessments"] = []

            data = body.model_dump()
            risk: Optional[str] = None

            if model is not None:
                try:
                    df = pd.DataFrame([{
                        "Chief_complain": data["Chief_complain"] or "unknown",
                        "Age": data["Age"], "Sex": data["Sex"],
                        "Pain": data["Pain"], "NRS_pain": data["NRS_pain"],
                        "SBP": data["SBP"], "DBP": data["DBP"],
                        "HR": data["HR"], "RR": data["RR"],
                        "BT": data["BT"], "Saturation": data["Saturation"],
                    }])
                    risk = str(model.predict(df)[0]).upper()
                except Exception:
                    pass

            # Groq cross-check / override (same logic as /api/predict)
            if GROQ_AVAILABLE:
                vitals = {k: v for k, v in data.items()
                          if k != "Chief_complain" and v is not None}
                groq_risk = _groq_triage_classify(
                    data.get("Chief_complain", "") or "unknown", vitals
                )
                if groq_risk:
                    if risk is None:
                        risk = groq_risk
                    else:
                        risk_order = {"LOW": 0, "MODERATE": 1, "HIGH": 2}
                        if risk_order.get(groq_risk, 0) > risk_order.get(risk, 0):
                            risk = groq_risk

            if not risk:
                risk = "UNKNOWN"

            entry = {**data, "risk_level": risk, "recorded_at": _now()}
            p["assessments"].append(entry)
            _save("patients", patients)
            return {"patient_id": patient_id, "assessment": entry}

    raise HTTPException(status_code=404, detail="Patient not found")


# =========================================================
# QUEUE
# =========================================================

@app.get("/api/queue")
async def get_queue():
    return _load("queue")


@app.post("/api/queue", status_code=201)
async def add_to_queue(body: QueueIn):
    queue = _load("queue")
    entry = body.model_dump()
    entry["queue_id"]  = str(uuid.uuid4())[:8].upper()
    entry["status"]    = "WAITING"
    entry["joined_at"] = _now()
    queue.append(entry)
    _save("queue", queue)
    return entry


@app.patch("/api/queue/{queue_id}")
async def update_queue_entry(queue_id: str, body: Dict[str, Any]):
    queue = _load("queue")
    for q in queue:
        if q["queue_id"] == queue_id:
            q.update(body)
            _save("queue", queue)
            return q
    raise HTTPException(status_code=404, detail="Queue entry not found")


@app.delete("/api/queue/{queue_id}")
async def remove_from_queue(queue_id: str):
    queue = _load("queue")
    queue = [q for q in queue if q["queue_id"] != queue_id]
    _save("queue", queue)
    return {"removed": queue_id}


# =========================================================
# APPOINTMENTS
# =========================================================

@app.get("/api/appointments")
async def list_appointments():
    return _load("appointments")


@app.post("/api/appointments", status_code=201)
async def book_appointment(body: AppointmentIn):
    appts = _load("appointments")
    record = body.model_dump()
    record["appt_id"]    = str(uuid.uuid4())[:8].upper()
    record["status"]     = "SCHEDULED"
    record["created_at"] = _now()
    appts.append(record)
    _save("appointments", appts)
    return record


@app.patch("/api/appointments/{appt_id}")
async def update_appointment(appt_id: str, body: Dict[str, Any]):
    appts = _load("appointments")
    for a in appts:
        if a["appt_id"] == appt_id:
            a.update(body)
            _save("appointments", appts)
            return a
    raise HTTPException(status_code=404, detail="Appointment not found")


# =========================================================
# CONSULTATIONS
# =========================================================

@app.get("/api/consultations")
async def list_consultations():
    return _load("consultations")


@app.post("/api/consultations", status_code=201)
async def save_consultation(body: ConsultationNote):
    cons = _load("consultations")
    record = body.model_dump()
    record["consult_id"]  = str(uuid.uuid4())[:8].upper()
    record["created_at"]  = _now()
    cons.append(record)
    _save("consultations", cons)
    return record


@app.get("/api/consultations/{patient_id}")
async def get_consultations_for_patient(patient_id: str):
    return [c for c in _load("consultations") if c.get("patient_id") == patient_id]


# =========================================================
# FILE UPLOAD  (general medical records)
# =========================================================

@app.post("/api/upload")
async def upload_file(
    patient_id: str = Form(...),
    file_type:  str = Form(default="general"),
    file:       UploadFile = File(...),
):
    contents = await file.read()

    ext       = Path(file.filename or "upload").suffix or ".bin"
    file_hash = hashlib.md5(contents).hexdigest()[:10]
    fname     = f"{patient_id}_{file_type}_{file_hash}{ext}"
    dest      = UPLOAD_DIR / fname
    dest.write_bytes(contents)

    uploads = _load("uploads")
    entry = {
        "upload_id":   str(uuid.uuid4())[:8].upper(),
        "patient_id":  patient_id,
        "file_type":   file_type,
        "filename":    fname,
        "original":    file.filename,
        "size_bytes":  len(contents),
        "mime":        file.content_type or mimetypes.guess_type(fname)[0],
        "uploaded_at": _now(),
    }
    uploads.append(entry)
    _save("uploads", uploads)

    return {**entry, "url": f"/api/uploads/{fname}"}


@app.get("/api/uploads/{filename}")
async def serve_upload(filename: str):
    path = UPLOAD_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    from fastapi.responses import FileResponse
    return FileResponse(str(path))


@app.get("/api/uploads")
async def list_uploads(patient_id: Optional[str] = None):
    uploads = _load("uploads")
    if patient_id:
        uploads = [u for u in uploads if u.get("patient_id") == patient_id]
    return uploads


# =========================================================
# OCR / LAB REPORT ANALYSIS
# =========================================================

# Normal ranges for common lab parameters
_LAB_NORMAL: Dict[str, Dict] = {
    "glucose":      {"min": 70,  "max": 99,   "unit": "mg/dL",   "label": "Fasting Glucose"},
    "hemoglobin":   {"min": 12,  "max": 17.5, "unit": "g/dL",    "label": "Hemoglobin"},
    "hba1c":        {"min": 0,   "max": 5.7,  "unit": "%",       "label": "HbA1c"},
    "cholesterol":  {"min": 0,   "max": 200,  "unit": "mg/dL",   "label": "Total Cholesterol"},
    "ldl":          {"min": 0,   "max": 100,  "unit": "mg/dL",   "label": "LDL Cholesterol"},
    "hdl":          {"min": 40,  "max": 999,  "unit": "mg/dL",   "label": "HDL Cholesterol"},
    "creatinine":   {"min": 0.6, "max": 1.2,  "unit": "mg/dL",   "label": "Creatinine"},
    "urea":         {"min": 7,   "max": 20,   "unit": "mg/dL",   "label": "Blood Urea"},
    "bilirubin":    {"min": 0.1, "max": 1.2,  "unit": "mg/dL",   "label": "Total Bilirubin"},
    "wbc":          {"min": 4000,"max": 11000,"unit": "cells/µL", "label": "WBC Count"},
    "platelet":     {"min": 150000,"max":400000,"unit":"cells/µL","label": "Platelet Count"},
    "sodium":       {"min": 136, "max": 145,  "unit": "mEq/L",   "label": "Sodium"},
    "potassium":    {"min": 3.5, "max": 5.0,  "unit": "mEq/L",   "label": "Potassium"},
    "bp_systolic":  {"min": 90,  "max": 120,  "unit": "mmHg",    "label": "Systolic BP"},
    "bp_diastolic": {"min": 60,  "max": 80,   "unit": "mmHg",    "label": "Diastolic BP"},
}


def _extract_lab_values(text: str) -> List[Dict]:
    """Deterministic lab value extraction using regex patterns."""
    findings = []
    text_lower = text.lower()

    patterns = [
        (r"(?:fasting\s+)?(?:blood\s+)?glucose[:\s]+([0-9]+(?:\.[0-9]+)?)", "glucose"),
        (r"hemoglobin[:\s]+([0-9]+(?:\.[0-9]+)?)", "hemoglobin"),
        (r"hb[:\s]+([0-9]+(?:\.[0-9]+)?)", "hemoglobin"),
        (r"hba1c[:\s]+([0-9]+(?:\.[0-9]+)?)", "hba1c"),
        (r"total\s+cholesterol[:\s]+([0-9]+(?:\.[0-9]+)?)", "cholesterol"),
        (r"cholesterol[:\s]+([0-9]+(?:\.[0-9]+)?)", "cholesterol"),
        (r"ldl[:\s]+([0-9]+(?:\.[0-9]+)?)", "ldl"),
        (r"hdl[:\s]+([0-9]+(?:\.[0-9]+)?)", "hdl"),
        (r"creatinine[:\s]+([0-9]+(?:\.[0-9]+)?)", "creatinine"),
        (r"urea[:\s]+([0-9]+(?:\.[0-9]+)?)", "urea"),
        (r"bilirubin[:\s]+([0-9]+(?:\.[0-9]+)?)", "bilirubin"),
        (r"wbc[:\s]+([0-9]+(?:\.[0-9]+)?)", "wbc"),
        (r"platelet[:\s]+([0-9]+(?:\.[0-9]+)?)", "platelet"),
        (r"sodium[:\s]+([0-9]+(?:\.[0-9]+)?)", "sodium"),
        (r"potassium[:\s]+([0-9]+(?:\.[0-9]+)?)", "potassium"),
    ]

    for pattern, key in patterns:
        m = re.search(pattern, text_lower)
        if m:
            try:
                val = float(m.group(1))
                norm = _LAB_NORMAL[key]
                if norm["min"] <= val <= norm["max"]:
                    status = "NORMAL"
                elif val < norm["min"]:
                    status = "LOW"
                else:
                    status = "HIGH"
                findings.append({
                    "parameter":    norm["label"],
                    "value":        str(val),
                    "normal_range": f"{norm['min']}–{norm['max']} {norm['unit']}",
                    "status":       status,
                    "unit":         norm["unit"],
                })
            except (ValueError, KeyError):
                continue

    return findings


def _compute_health_score(findings: List[Dict]) -> int:
    if not findings:
        return 65   # neutral default
    total = len(findings)
    normal_count = sum(1 for f in findings if f["status"] == "NORMAL")
    high_count   = sum(1 for f in findings if f["status"] == "HIGH")
    low_count    = sum(1 for f in findings if f["status"] == "LOW")
    score = int((normal_count / total) * 100)
    # penalise high values more
    score -= high_count * 5
    score -= low_count  * 3
    return max(0, min(100, score))


def _mock_ocr_analysis(filename: str, file_type: str) -> str:
    """Return plausible mock findings when OCR is unavailable."""
    mock_text = (
        "PATIENT LAB REPORT\n"
        "Glucose: 95 mg/dL\nHemoglobin: 13.5 g/dL\n"
        "Cholesterol: 185 mg/dL\nLDL: 98 mg/dL\nHDL: 52 mg/dL\n"
        "Creatinine: 0.9 mg/dL\nSodium: 139 mEq/L\nPotassium: 4.1 mEq/L\n"
        "WBC: 7500 cells/µL\nPlatelet: 210000 cells/µL"
    )
    return mock_text


@app.post("/api/ocr/analyze")
async def analyze_ocr(
    patient_id: str = Form(...),
    file: UploadFile = File(...),
):
    contents = await file.read()
    fname = file.filename or "upload"
    ext   = Path(fname).suffix.lower()

    extracted_text = ""

    # Try real OCR/PDF extraction
    if OCR_AVAILABLE and ext in (".jpg", ".jpeg", ".png", ".bmp", ".tiff", ".webp"):
        try:
            img = Image.open(_io.BytesIO(contents))
            extracted_text = pytesseract.image_to_string(img)
        except Exception:
            extracted_text = ""

    if not extracted_text and PDF_AVAILABLE and ext == ".pdf":
        try:
            reader = pypdf.PdfReader(_io.BytesIO(contents))
            for page in reader.pages:
                extracted_text += page.extract_text() or ""
        except Exception:
            extracted_text = ""

    if not extracted_text:
        extracted_text = _mock_ocr_analysis(fname, ext)

    # ── Lab value extraction ───────────────────────────────
    findings = _extract_lab_values(extracted_text)
    if not findings:
        findings = _extract_lab_values(_mock_ocr_analysis(fname, ext))

    health_score = _compute_health_score(findings)
    if health_score >= 80:
        risk_level = "LOW"
    elif health_score >= 55:
        risk_level = "MODERATE"
    else:
        risk_level = "HIGH"

    # ── AI analysis (Groq) ────────────────────────────────
    summary = ""
    recommendations: List[str] = []

    if GROQ_AVAILABLE and extracted_text.strip():
        raw = _groq_ocr_analyze(extracted_text, fname)
        if raw:
            for line in raw.splitlines():
                if line.upper().startswith("SUMMARY:"):
                    summary = line[len("SUMMARY:"):].strip()
                elif line.upper().startswith("RISK:"):
                    word = line[len("RISK:"):].strip().upper()
                    if word in ("LOW", "MODERATE", "HIGH"):
                        risk_level = word
                elif line.strip().startswith("- "):
                    recommendations.append(line.strip()[2:].strip())

    if not summary:
        abnormal  = [f for f in findings if f["status"] != "NORMAL"]
        high_vals = [f for f in findings if f["status"] == "HIGH"]
        low_vals  = [f for f in findings if f["status"] == "LOW"]
        if not abnormal:
            summary = "All measured parameters are within normal reference ranges."
        else:
            parts = []
            if high_vals:
                parts.append(f"Elevated: {', '.join(f['parameter'] for f in high_vals)}.")
            if low_vals:
                parts.append(f"Below normal: {', '.join(f['parameter'] for f in low_vals)}.")
            summary = " ".join(parts)

    if not recommendations:
        recommendations.append("Maintain current healthy lifestyle and schedule routine follow-up.")

    # Save to ocr_reports
    ocr_reports = _load("ocr_reports")
    report = {
        "report_id":       str(uuid.uuid4())[:8].upper(),
        "patient_id":      patient_id,
        "filename":        fname,
        "extracted_text":  extracted_text[:3000],
        "findings":        findings,
        "health_score":    health_score,
        "risk_level":      risk_level,
        "summary":         summary,
        "recommendations": recommendations,
        "created_at":      _now(),
    }
    ocr_reports.append(report)
    _save("ocr_reports", ocr_reports)

    return report


@app.get("/api/ocr/reports/{patient_id}")
async def get_ocr_reports(patient_id: str):
    return [r for r in _load("ocr_reports") if r.get("patient_id") == patient_id]


# =========================================================
# DETERMINISTIC CHATBOT
# =========================================================

def _chatbot_logic(query: str) -> Dict:
    # ── Non-medical guardrail ──────────────────────────────
    if not _is_medical_query(query):
        return {
            "type":   "guardrail",
            "answer": (
                "I'm the MedSphere medical assistant and can only help with "
                "health-related queries — symptoms, doctors, medications, or "
                "clinic information. Your question appears to be non-medical. "
                "Please ask about a health concern."
            ),
            "data": [],
        }

    q = query.lower().strip()
    users = _load("users")
    doctors = [u for u in users if u.get("role") == "doctor"]

    # ── Doctor by name ──────────────────────────────────
    for doc in doctors:
        if doc["name"].lower().replace("dr. ", "") in q or doc["name"].lower() in q:
            avail_str = "🟢 Available" if doc.get("available") else "🔴 Not Available"
            times = ", ".join(doc.get("available_times") or ["—"])
            return {
                "type":   "doctor_info",
                "answer": (
                    f"{doc['name']} is a specialist in {doc.get('specialization','—')} "
                    f"({doc.get('department','—')} dept). Status: {avail_str}. "
                    f"Available times: {times}."
                ),
                "data": [{k: v for k, v in doc.items() if k != "password_hash"}],
            }

    # ── Specialization search ────────────────────────────
    spec_map = {
        "cardio":     "Cardiology",
        "heart":      "Cardiology",
        "pediatr":    "Pediatrics",
        "child":      "Pediatrics",
        "general":    "General Medicine",
        "emergency":  "Emergency Medicine",
        "obstetr":    "Obstetrics",
        "gynecolog":  "Obstetrics & Gynecology",
        "pregnancy":  "Obstetrics",
        "maternity":  "Obstetrics",
    }
    for kw, spec in spec_map.items():
        if kw in q:
            matched = [d for d in doctors if spec.lower() in (d.get("specialization") or "").lower()]
            if matched:
                doc = matched[0]
                avail_str = "🟢 Available" if doc.get("available") else "🔴 Currently Unavailable"
                return {
                    "type":   "doctor_info",
                    "answer": (
                        f"For {spec}, I recommend {doc['name']}. "
                        f"Status: {avail_str}. "
                        f"Times: {', '.join(doc.get('available_times') or ['—'])}."
                    ),
                    "data": [{k: v for k, v in doc.items() if k != "password_hash"}],
                }

    # ── Availability query ───────────────────────────────
    if any(w in q for w in ["available", "online", "free", "who can i call"]):
        avail_docs = [d for d in doctors if d.get("available")]
        if avail_docs:
            names = ", ".join(d["name"] for d in avail_docs)
            return {
                "type":   "availability",
                "answer": f"Doctors currently available: {names}.",
                "data":   [{k: v for k, v in d.items() if k != "password_hash"} for d in avail_docs],
            }
        return {
            "type":   "availability",
            "answer": "No doctors are marked as available right now. Please try again shortly.",
            "data":   [],
        }

    # ── Symptom / KB guidance ───────────────────────────
    symptom_kw = {
        "fever":        ("Fever", "HIGH"),
        "chest pain":   ("Chest Pain", "HIGH"),
        "breathless":   ("Shortness of Breath", "HIGH"),
        "cough":        ("Cough & Cold", "LOW"),
        "cold":         ("Cough & Cold", "LOW"),
        "headache":     ("Headache", "MODERATE"),
        "diarrhea":     ("Diarrhoea", "MODERATE"),
        "diarrhoea":    ("Diarrhoea", "MODERATE"),
        "vomit":        ("Vomiting", "MODERATE"),
        "wound":        ("Wound Care", "MODERATE"),
        "burn":         ("Burns", "HIGH"),
        "diabete":      ("Diabetes", "MODERATE"),
        "sugar":        ("Diabetes", "MODERATE"),
        "blood pressure":("Hypertension", "MODERATE"),
        "hypertension": ("Hypertension", "MODERATE"),
        "pregnancy":    ("Obstetric Emergency", "HIGH"),
        "labour":       ("Obstetric Emergency", "HIGH"),
        "seizure":      ("Seizure/Epilepsy", "HIGH"),
        "convulsion":   ("Seizure/Epilepsy", "HIGH"),
        "malaria":      ("Malaria", "HIGH"),
        "snake":        ("Snakebite", "HIGH"),
    }

    for kw, (title, risk) in symptom_kw.items():
        if kw in q:
            guidance = find_guidance(q, risk)
            if guidance:
                steps = guidance[0].get("guidance", [])
                red_flags = guidance[0].get("red_flags", [])
                answer = f"For {title}: " + " | ".join(steps[:3])
                if red_flags:
                    answer += f" ⚠ Red flags: {', '.join(red_flags[:2])}."
            else:
                answer = (
                    f"For {title}, please follow standard first-aid protocol and "
                    "consult a doctor if symptoms worsen."
                )
            return {
                "type":   "symptom_guidance",
                "answer": answer,
                "data":   guidance,
            }

    # ── Clinic / general info ────────────────────────────
    if any(w in q for w in ["hours", "open", "clinic", "medsphere", "help", "how"]):
        return {
            "type":   "general",
            "answer": (
                "MedSphere is an AI-powered virtual clinic available 24/7. "
                "Health workers can submit triage assessments, book appointments, "
                "and start video consultations with specialist doctors. "
                "Type a symptom or doctor name to get started."
            ),
            "data": [],
        }

    return {
        "type":   "general",
        "answer": (
            "I can help with: doctor availability, specialization lookups, "
            "symptom guidance (fever, chest pain, cough, diabetes, BP, etc.), "
            "and clinic information. Please rephrase your query."
        ),
        "data": [],
    }


@app.get("/api/chatbot/query")
async def chatbot_query(q: str = ""):
    if not q.strip():
        return {
            "type":   "general",
            "answer": "Hello! I'm the MedSphere assistant. Ask me about doctors, symptoms, or clinic info.",
            "data":   [],
        }
    return _chatbot_logic(q)


# =========================================================
# DASHBOARD STATS
# =========================================================

@app.get("/api/dashboard/stats")
async def dashboard_stats(
    current_user: Optional[dict] = Depends(get_current_user_optional),
):
    today = datetime.utcnow().date().isoformat()
    patients      = _load("patients")
    queue         = _load("queue")
    appointments  = _load("appointments")
    consultations = _load("consultations")
    uploads       = _load("uploads")

    # Build recent activity
    activity = []
    for p in sorted(patients, key=lambda x: x.get("created_at",""), reverse=True)[:3]:
        activity.append({"icon": "👤", "text": f"Patient registered: {p['name']}", "time": p.get("created_at","")})
    for c in sorted(consultations, key=lambda x: x.get("created_at",""), reverse=True)[:3]:
        activity.append({"icon": "📝", "text": f"Consultation note saved (Patient {c['patient_id']})", "time": c.get("created_at","")})
    activity.sort(key=lambda x: x.get("time",""), reverse=True)
    activity = activity[:5]

    high_risk = sum(
        1 for p in patients
        if (p.get("assessments") or [{}])[-1].get("risk_level") == "HIGH"
    )

    today_assessments = sum(
        1 for p in patients
        for a in p.get("assessments", [])
        if (a.get("recorded_at") or "").startswith(today)
    )

    waiting = [q for q in queue if q.get("status") == "WAITING"]

    if current_user and current_user.get("role") == "doctor":
        doc_id = current_user["id"]
        doc_consults = [c for c in consultations if c.get("doctor_id") == doc_id or True]
        today_consults = sum(
            1 for c in consultations
            if (c.get("created_at") or "").startswith(today)
        )
        return {
            "role":                "doctor",
            "today_consultations": today_consults,
            "pending_queue":       len(waiting),
            "total_patients":      len(patients),
            "available_status":    current_user.get("available", True),
            "recent_activity":     activity,
        }

    # Worker / unauthenticated
    return {
        "role":               "worker",
        "total_patients":     len(patients),
        "today_assessments":  today_assessments,
        "high_risk_count":    high_risk,
        "queue_length":       len(waiting),
        "total_appointments": len(appointments),
        "total_uploads":      len(uploads),
        "recent_activity":    activity,
    }


# =========================================================
# WEBRTC SIGNALING
# =========================================================

_SIGNAL_STORE: Dict[str, Dict] = {}


@app.post("/api/signal/{session_id}/offer")
async def post_offer(session_id: str, body: Dict[str, Any]):
    _SIGNAL_STORE.setdefault(session_id, {})["offer"]  = body
    _SIGNAL_STORE[session_id]["ice_caller"]             = []
    return {"ok": True}


@app.get("/api/signal/{session_id}/offer")
async def get_offer(session_id: str):
    return _SIGNAL_STORE.get(session_id, {}).get("offer")


@app.post("/api/signal/{session_id}/answer")
async def post_answer(session_id: str, body: Dict[str, Any]):
    _SIGNAL_STORE.setdefault(session_id, {})["answer"] = body
    _SIGNAL_STORE[session_id]["ice_callee"]             = []
    return {"ok": True}


@app.get("/api/signal/{session_id}/answer")
async def get_answer(session_id: str):
    return _SIGNAL_STORE.get(session_id, {}).get("answer")


@app.post("/api/signal/{session_id}/ice/{role}")
async def post_ice(session_id: str, role: str, body: Dict[str, Any]):
    key = f"ice_{role}"
    _SIGNAL_STORE.setdefault(session_id, {}).setdefault(key, []).append(body)
    return {"ok": True}


@app.get("/api/signal/{session_id}/ice/{role}")
async def get_ice(session_id: str, role: str):
    key = f"ice_{role}"
    candidates = _SIGNAL_STORE.get(session_id, {}).get(key, [])
    _SIGNAL_STORE.get(session_id, {}).pop(key, None)
    return candidates


@app.delete("/api/signal/{session_id}")
async def clear_session(session_id: str):
    _SIGNAL_STORE.pop(session_id, None)
    return {"cleared": session_id}


# =========================================================
# SPEECH  (language codes stub)
# =========================================================

@app.get("/api/languages")
async def supported_languages():
    return [
        {"code": "hi-IN", "label": "Hindi"},
        {"code": "en-IN", "label": "English (India)"},
        {"code": "mr-IN", "label": "Marathi"},
        {"code": "ta-IN", "label": "Tamil"},
        {"code": "te-IN", "label": "Telugu"},
        {"code": "kn-IN", "label": "Kannada"},
        {"code": "gu-IN", "label": "Gujarati"},
        {"code": "bn-IN", "label": "Bengali"},
        {"code": "pa-IN", "label": "Punjabi"},
        {"code": "or-IN", "label": "Odia"},
    ]


# =========================================================
# CHIEF COMPLAINT SUGGESTION  (Groq AI powered)
# =========================================================

@app.get("/api/suggest-complaint")
async def suggest_complaint(text: str = ""):
    """
    Normalise / translate a raw chief complaint (Hindi / Hinglish / regional)
    into a clean English medical description using Groq AI.

    Query param:
        text  — raw complaint string from voice input or typed field

    Returns:
        { "suggestion": "<normalised English complaint>", "groq_used": true/false }
    """
    if not text.strip():
        raise HTTPException(status_code=400, detail="'text' query parameter is required")

    if GROQ_AVAILABLE:
        suggestion = _groq_suggest_complaint(text)
        return {"suggestion": suggestion, "groq_used": True}

    # Groq not available — return original text unchanged
    return {"suggestion": text.strip(), "groq_used": False}
