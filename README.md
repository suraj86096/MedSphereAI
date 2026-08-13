# MedSphere AI — Virtual Clinic Assistant for Healthcare

> **IBM BobHacks 2026 — Problem Statement 3: AI-Powered Virtual Clinic for Rural Healthcare**
>
> **Team:** Team Enalisisbob &nbsp;|&nbsp; **Members:** Aryan Yadav · Suraj Patel &nbsp;|&nbsp; **Contact:** aryanyadav892408@gmail.com
>
> **GitHub:** https://github.com/suraj86096/MedSphereAI

---

## 🩺 Problem Statement

65% of India's population lives in rural areas, yet fewer than **1 doctor exists per 10,000 people** in most districts. Trained village health workers (ASHA workers) lack structured tools to make evidence-based triage decisions. Patients travel 50–100 km for basic specialist consultation. Critical conditions — chest pain, stroke, snake bite — go undetected due to delayed or incorrect assessment.

**MedSphere solves this** by putting a full AI clinic on a single laptop with no internet dependency, no cloud database, and no third-party video service.

---

## 💡 Solution Overview

MedSphere is a full-stack AI-powered virtual clinic that a trained health worker can operate on a tablet or laptop in a remote village. It combines:

- A **trained ML triage model** (scikit-learn) that predicts patient risk from vitals
- **Groq AI (LLaMA 3.1-8b)** as a cross-check layer that overrides the ML model if it detects higher risk
- **WebRTC peer-to-peer video call** to connect the village worker with a remote doctor — no Zoom, no Teams needed
- **Voice input in 10 Indian languages** so health workers can speak the complaint in Hindi, Marathi, Tamil etc.
- **Lab report OCR** (Tesseract + Groq AI summary) for instant document analysis
- Everything stored **locally in JSON files** — zero database setup, zero infrastructure cost

---

## 🏗️ System Architecture

```
┌─────────────────────────────────┐      ┌──────────────────────────────────┐
│   Browser — Health Worker       │      │   Browser — Doctor               │
│   localhost:8000                │      │   localhost:8000/doctor          │
│                                 │      │                                  │
│  • Triage tab (vitals + voice)  │      │  • Queue tab (auto-refresh 15s)  │
│  • Patients tab (CRUD)          │      │  • Patient records view          │
│  • Queue tab                    │      │  • Video call tab                │
│  • Video call tab (WebRTC)      │      │  • Consultation notes            │
│  • OCR / Records tab            │      │                                  │
│  • Appointments tab             │      │                                  │
└────────────┬────────────────────┘      └──────────────┬───────────────────┘
             │  HTTP + WebRTC (P2P)                     │  HTTP + WebRTC (P2P)
             ▼                                          ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         FastAPI Backend  (main.py)                          │
│                                                                             │
│  POST /api/predict          →  ML model (scikit-learn .pkl)                 │
│                                + Groq AI cross-check (LLaMA 3.1-8b)        │
│  GET  /api/suggest-complaint →  Groq: Hindi/Hinglish → English normaliser   │
│  /api/patients/*            →  data/patients.json (CRUD + history)         │
│  /api/queue/*               →  data/queue.json (priority sorted)           │
│  /api/appointments/*        →  data/appointments.json                      │
│  /api/consultations/*       →  data/consultations.json                     │
│  /api/ocr/analyze           →  Tesseract OCR + pypdf + Groq summary        │
│  /api/upload                →  data/uploads/ (images, PDFs)                │
│  /api/signal/*              →  in-memory WebRTC signaling relay             │
│  /api/auth/*                →  JWT auth (python-jose + passlib/bcrypt)     │
│  /api/languages             →  10 Indian language codes                    │
└─────────────────────────────────────────────────────────────────────────────┘
             │
             ▼
┌────────────────────────────────────────────────────┐
│               Local JSON Data Store                │
│  data/patients.json     data/queue.json            │
│  data/appointments.json data/consultations.json    │
│  data/uploads.json      data/uploads/              │
└────────────────────────────────────────────────────┘
```

---

## 🔄 End-to-End Patient Workflow

```
1. REGISTER PATIENT
   Health worker enters name, age, sex, village, phone, language preference
              ↓
2. TRIAGE ASSESSMENT
   Enter vitals (BP, HR, RR, SpO₂, Temp) + speak chief complaint in Hindi/regional
              ↓
3. AI PREDICTION  (3-layer safety net)
   Layer 1 → ML model predicts LOW / MODERATE / HIGH from 11 features
   Layer 2 → Groq AI (LLaMA 3.1-8b) cross-checks — overrides if it finds higher risk
   Layer 3 → Deterministic keyword fallback (always-on, no internet needed)
              ↓
4. RESULT + FIRST-AID GUIDANCE
   Risk badge + recommended workflow + 15+ WHO-aligned clinical protocol steps
   → Read aloud in patient's language via TTS (offline, browser SpeechSynthesis)
              ↓
5. SAVE ASSESSMENT → QUEUE
   Assessment saved to patient history (vitals + risk + timestamp)
   Patient added to doctor consultation queue (auto-sorted HIGH → MODERATE → LOW)
              ↓
6. VIDEO CONSULTATION  (WebRTC P2P)
   Health worker generates Session ID → shares with doctor
   WebRTC P2P call established (Google STUN, no relay server)
   Doctor reviews patient record, vitals, assessment history during call
              ↓
7. CONSULTATION NOTES
   Doctor saves diagnosis, prescription, follow-up instructions
              ↓
8. LAB REPORT UPLOAD (optional)
   Upload image / PDF → Tesseract OCR extracts text → Groq AI writes summary + risk
```

---

## 🤖 AI Engine — Three-Layer Triage

| Layer | Component | Role |
|-------|-----------|------|
| **1 — Primary** | Scikit-learn ML model (`.pkl`) | Predicts risk from 11 patient features |
| **2 — Validator** | Groq API · LLaMA 3.1-8b-instant | Cross-checks ML; overrides to higher risk if needed |
| **3 — Fallback** | Deterministic keyword rules | Always-on; catches "chest pain", "snake bite", "seizure" even offline |

**Groq also powers:**
- `GET /api/suggest-complaint` — translates Hindi/Hinglish voice input to standard English medical complaint before prediction
- `POST /api/ocr/analyze` — summarises extracted lab report text into SUMMARY + RISK + RECOMMENDATIONS
- Chatbot (`/api/chatbot/query`) — medical Q&A with non-medical guardrail

---

## ⚙️ Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend framework | FastAPI (Python 3.11+) |
| ML model | Scikit-learn — Random Forest classifier |
| AI LLM | Groq API — `llama-3.1-8b-instant` |
| Frontend | Vanilla JS + TailwindCSS + Jinja2 templates |
| Video call | WebRTC (P2P, Google STUN — `stun.l.google.com`) |
| Voice input | Browser `SpeechRecognition` API (10 Indian languages) |
| TTS output | Browser `SpeechSynthesis` API (offline) |
| OCR | `pytesseract` (Tesseract) + `pypdf` + `Pillow` |
| Authentication | JWT (`python-jose`) + `passlib[bcrypt]` |
| Data storage | Local flat JSON files — zero DB setup |
| Server | Uvicorn (ASGI) |
| Environment | `python-dotenv` for `GROQ_API_KEY` |

---

## 🌟 Feature List (14 Features Shipped)

### 1. AI Triage Risk Assessment
- **Input:** Age, Sex, Pain, Chief Complaint, Temperature, Heart Rate, RR, SpO₂, Systolic BP, Diastolic BP, NRS Pain Score
- **Output:** Risk level (LOW / MODERATE / HIGH) + recommended workflow + first-aid guidance
- **API:** `POST /api/predict`

### 2. Voice Input (Speech-to-Text)
- Health worker speaks chief complaint in Hindi, Marathi, Tamil, Telugu, Kannada, Gujarati, Bengali, Punjabi, Odia, English
- Uses browser `SpeechRecognition` API — no server round-trip

### 3. Groq Chief Complaint Normaliser
- Raw Hindi/Hinglish voice text is sent to Groq which returns a clean English medical phrase
- **API:** `GET /api/suggest-complaint?text=...`

### 4. Text-to-Speech Result Readout
- Risk level and recommended action read aloud in the selected language
- Uses browser `SpeechSynthesis` — fully offline

### 5. Knowledge-Base First-Aid Guidance
- 15+ clinical protocols: fever, cough, chest pain, snake bite, burns, stroke, diarrhoea, hypoglycaemia, pregnancy emergencies, and more
- Keyword-matched from `static/knowlegde/knowledge_base.json`

### 6. Digital Patient Records (CRUD)
- Register patients with name, age, sex, village, phone, language preference, medical history
- Full-text search by name / ID / village
- **APIs:** `GET/POST /api/patients`, `GET/PATCH /api/patients/{id}`

### 7. Assessment History per Patient
- Every triage saves vitals + risk + timestamp to the patient's record
- **API:** `POST /api/patients/{id}/assessments`

### 8. Doctor Consultation Queue
- Priority-sorted HIGH → MODERATE → LOW; status: WAITING → IN_CONSULT → DONE
- Doctor portal auto-refreshes every 15 seconds
- **APIs:** `GET/POST /api/queue`, `PATCH/DELETE /api/queue/{id}`

### 9. Appointment Booking
- Schedule consultations with date/time, reason, priority (Routine / Urgent / Emergency)
- **APIs:** `GET/POST /api/appointments`, `PATCH /api/appointments/{id}`

### 10. WebRTC Video Consultation (Peer-to-Peer)
- Zero third-party video service — pure WebRTC with REST-based ICE polling
- Flow: Worker generates Session ID → shares with doctor → P2P stream established
- Controls: mute mic, toggle camera, end call
- **APIs:** `/api/signal/{sid}/offer|answer|ice/{role}`

### 11. Doctor Portal (`/doctor`)
- Live risk-colour-coded queue; "Start Consult" pre-fills patient ID and switches to video tab
- Full patient record and assessment history during consultation

### 12. Consultation Notes & Prescriptions
- Doctor saves diagnosis, prescription, follow-up instructions post-call
- **APIs:** `GET/POST /api/consultations`, `GET /api/consultations/{patient_id}`

### 13. Lab Report OCR + AI Analysis
- Upload image (JPG/PNG) or PDF → Tesseract / pypdf extracts text → Groq AI writes summary
- Returns: AI Summary, Risk level, Recommendations
- **API:** `POST /api/ocr/analyze`

### 14. Multi-language Support
- Language selection controls both STT (voice input) and TTS (readout) per session
- 10 supported languages; **API:** `GET /api/languages`

---

## 🚧 Challenges & How We Solved Them

| Challenge | Solution |
|-----------|---------|
| `bcrypt >= 4.x` dropped `__about__` — passlib crashes on Python 3.13 | Runtime monkey-patch injects a fake `__about__` module into `bcrypt` before passlib imports; also pinned `bcrypt==4.0.1` in requirements |
| ML model alone misclassifies atypical edge cases | Groq AI override layer — always escalates to the **higher** risk (safety-first design) |
| Voice input comes in as Hindi/Hinglish, not standard English | `GET /api/suggest-complaint` sends raw text to Groq which normalises it to English before ML prediction |
| WebRTC in low-bandwidth / no-WebSocket environments | REST-based ICE candidate polling (1.5 s interval) — no persistent connection required |
| No external database allowed | Flat JSON files with UUID primary keys — zero setup, zero dependency, zero cost |
| Tesseract unreliable on poor-quality phone photos | Realistic mock fallback with lab data; Groq still summarises whatever text is extracted |
| TTS must work offline in the field | Browser `SpeechSynthesis` API — fully client-side, no internet needed |
| Regional language doctor complaints misrouted | `_is_medical_query()` guardrail filters non-medical topics before Groq chatbot responds |

---

## 📁 Project Structure

```
medsphere/
├── main.py                          ← FastAPI backend — all 40+ routes
├── medsphere_risk_model.pkl         ← Trained scikit-learn triage model
├── requirements.txt
├── FEATURE.md                       ← Full feature specification
├── README.md
├── data/                            ← Auto-created local JSON store
│   ├── patients.json
│   ├── queue.json
│   ├── appointments.json
│   ├── consultations.json
│   ├── uploads.json
│   └── uploads/
├── template/
│   ├── index.html                   ← Health Worker UI (6 tabs)
│   ├── doctor.html                  ← Doctor Portal UI (4 tabs)
│   ├── login.html
│   └── register.html
└── static/
    ├── app.js                       ← Health Worker — all tabs + WebRTC
    ├── auth.js                      ← Login / register flow
    ├── chatbot.js                   ← Medical chatbot widget
    ├── doctor.js                    ← Doctor portal JS
    └── knowlegde/
        ├── knowledge_base.json      ← 15+ clinical first-aid protocols
        └── knowledge_engine.py      ← Keyword-matching engine
```

---

## 🚀 Quick Start

```bash
# 1. Clone the repo
git clone https://github.com/suraj86096/MedSphereAI
cd MedSphereAI

# 2. Install dependencies
pip install -r requirements.txt

# 3. Set your Groq API key (get free key at console.groq.com)
echo GROQ_API_KEY=your_key_here > .env

# 4. Run
uvicorn main:app --reload
```

| Portal | URL |
|--------|-----|
| Health Worker | http://localhost:8000 |
| Doctor Portal | http://localhost:8000/doctor |
| Interactive API Docs | http://localhost:8000/docs |

**Default login credentials (seeded on first run):**

| Role | Email | Password |
|------|-------|---------|
| Health Worker | worker@medsphere.in | medsphere123 |
| Doctor | doctor@medsphere.in | medsphere123 |

---

## 📡 API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | Health Worker portal |
| GET | `/doctor` | Doctor portal |
| GET | `/api/health` | Model + server status |
| POST | `/api/auth/register` | Register user |
| POST | `/api/auth/login` | Login → JWT token |
| GET | `/api/auth/me` | Current user info |
| POST | `/api/predict` | **AI triage prediction** |
| GET | `/api/suggest-complaint` | **Groq complaint normaliser** |
| GET/POST | `/api/patients` | List / create patients |
| GET/PATCH | `/api/patients/{id}` | Get / update patient |
| POST | `/api/patients/{id}/assessments` | Save assessment to patient |
| GET/POST | `/api/queue` | List / add to queue |
| PATCH/DELETE | `/api/queue/{id}` | Update / remove queue entry |
| GET/POST | `/api/appointments` | List / book appointment |
| PATCH | `/api/appointments/{id}` | Update appointment |
| GET/POST | `/api/consultations` | List / save consultation note |
| GET | `/api/consultations/{patient_id}` | Consultations for patient |
| POST | `/api/ocr/analyze` | OCR + AI lab report analysis |
| GET | `/api/ocr/reports/{patient_id}` | Past OCR reports |
| POST | `/api/upload` | Upload file |
| GET | `/api/uploads/{filename}` | Serve uploaded file |
| GET | `/api/uploads` | List all uploads |
| GET | `/api/chatbot/query` | Medical chatbot |
| GET | `/api/dashboard/stats` | Dashboard statistics |
| POST/GET | `/api/signal/{sid}/offer` | WebRTC offer signaling |
| POST/GET | `/api/signal/{sid}/answer` | WebRTC answer signaling |
| POST/GET | `/api/signal/{sid}/ice/{role}` | ICE candidates relay |
| DELETE | `/api/signal/{sid}` | Clear WebRTC session |
| GET | `/api/languages` | Supported language codes |

---

## 🔮 Future Scope

- 📱 **Android PWA** — Capacitor wrapper for ASHA worker field use
- 🌐 **Offline-first** — Service workers + IndexedDB for zero-connectivity operation
- 🏥 **ABDM / ABHA integration** — National health ID linkage
- 📊 **District dashboard** — Analytics for health officers (case volume, risk distribution)
- 🧬 **Improved ML** — Deep learning model trained on 10× more patient data
- ☁️ **NIC cloud deployment** — National scale on government infrastructure
- 🔔 **SMS alerts** — Twilio integration for appointment reminders in villages

---

## 👥 Team

| Name | Role |
|------|------|
| **Aryan Yadav** | ML Model · Groq AI Integration · Backend APIs |
| **Suraj Patel** | Frontend UI · WebRTC · OCR · System Integration |

**Team Name:** Team Enalisisbob
**Event:** IBM BobHacks 2026
**Contact:** aryanyadav892408@gmail.com
**Repository:** https://github.com/suraj86096/MedSphereAI

---

> ⚠️ **Safety Note:** MedSphere is a hackathon prototype. All AI predictions and first-aid guidance are **decision-support only** and do not replace qualified clinical assessment or professional medical advice.

---

*MedSphere v3.0 · Team Enalisisbob · IBM BobHacks 2026*
