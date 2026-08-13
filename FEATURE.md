# FEATURE.md — MedSphere AI Virtual Clinic

## Project: AI-Powered Virtual Clinic for Rural Healthcare
**Event:** BobHacks 2026 — Problem Statement 3  
**Stack:** FastAPI · Scikit-learn · WebRTC · Jinja2 · TailwindCSS · Vanilla JS  
**Data Storage:** Local JSON files in `data/` (no external database needed)

---

## Feature List

### 1. AI Triage Risk Assessment
- **What:** Trained ML model (`medsphere_risk_model.pkl`) predicts triage risk — **LOW / MODERATE / HIGH** — from patient vitals and chief complaint.
- **Input fields:** Age, Sex, Pain, Chief Complaint, Temperature, Heart Rate, Respiratory Rate, SpO₂, Systolic BP, Diastolic BP, Pain Score (NRS).
- **Output:** Risk level + recommended workflow + first-aid guidance from knowledge base.
- **Where:** Health Worker UI → Triage tab (`/`)
- **API:** `POST /api/predict`

---

### 2. Voice Input (Speech-to-Text)
- **What:** Health worker can speak the patient's chief complaint instead of typing.
- **How:** Browser `SpeechRecognition` API with language selection (Hindi, English, Marathi, Tamil, Telugu, Kannada, Gujarati, Bengali).
- **Where:** Triage tab → Chief Complaint field → 🎤 button

---

### 3. Text-to-Speech Result Readout
- **What:** After assessment, the risk level and recommended action are read aloud in the health worker's selected language.
- **How:** Browser `SpeechSynthesis` API — no internet dependency.
- **Where:** Result panel → 🔊 Read Aloud button

---

### 4. Knowledge-Base First-Aid Guidance
- **What:** After ML prediction, the system matches the chief complaint against 15+ clinical protocols and displays structured first-aid steps, red flags, and escalation criteria.
- **How:** Keyword-matching against `static/knowlegde/knowledge_base.json`.
- **Coverage:** Fever, cough, wounds, chest pain, respiratory distress, head injury, snake bite, diarrhoea, burns, stroke, hypoglycaemia, allergic reactions, hypertension, pregnancy emergencies.
- **Where:** Result panel → First-Aid Guidance section

---

### 5. Digital Patient Records (CRUD)
- **What:** Register patients with name, age, sex, village, phone, language preference, and medical history.
- **How:** All records stored in `data/patients.json` as a flat JSON list.
- **Features:** Full-text search (name / ID / village), patient detail drawer showing full history.
- **Where:** Health Worker UI → Patients tab
- **APIs:** `GET/POST /api/patients`, `GET/PATCH /api/patients/{id}`

---

### 6. Assessment History per Patient
- **What:** Each triage assessment can be saved to a specific patient record, building a history of risk levels and vitals over time.
- **Where:** Triage tab → Save Assessment row (after prediction)
- **API:** `POST /api/patients/{id}/assessments`

---

### 7. Doctor Consultation Queue
- **What:** After triage, the health worker adds the patient to a prioritised queue visible to the remote doctor. Queue is automatically sorted HIGH → MODERATE → LOW.
- **How:** Stored in `data/queue.json`. Status transitions: WAITING → IN_CONSULT → DONE.
- **Where:** Health Worker → Queue tab | Doctor Portal → Queue tab
- **APIs:** `GET/POST /api/queue`, `PATCH/DELETE /api/queue/{id}`
- **Auto-refresh:** Doctor portal refreshes queue every 15 seconds.

---

### 8. Appointment Booking
- **What:** Schedule future doctor consultations with date/time, reason, and priority (Routine / Urgent / Emergency).
- **How:** Stored in `data/appointments.json`.
- **Where:** Health Worker UI → Appointments tab
- **APIs:** `GET/POST /api/appointments`, `PATCH /api/appointments/{id}`

---

### 9. WebRTC Video Consultation (Peer-to-Peer)
- **What:** Real-time video/audio call between health worker and remote doctor — **no third-party video service required**.
- **How:** WebRTC with REST-based signaling relay (`/api/signal/*`). Signaling is in-memory (single-node). STUN server: `stun.l.google.com`.
- **Flow:**
  1. Health worker generates a Session ID and shares it with the doctor.
  2. Health worker starts the call as `caller` — sends SDP offer.
  3. Doctor opens `/doctor`, pastes Session ID, joins as `callee` — sends SDP answer.
  4. ICE candidates are exchanged via polling every 1.5 seconds.
  5. WebRTC P2P stream is established.
- **Controls:** Mute mic, toggle camera, end call.
- **Where:** Health Worker → Video Call tab | Doctor Portal → Video Call tab
- **APIs:** `POST/GET /api/signal/{sid}/offer|answer`, `POST/GET /api/signal/{sid}/ice/{role}`, `DELETE /api/signal/{sid}`

---

### 10. Doctor Portal (`/doctor`)
- **What:** Separate UI for the remote doctor with a dedicated view of the queue, patient records, video call, and consultation note saving.
- **Features:**
  - Live queue with risk-colour-coded cards
  - "Start Consult" button pre-fills patient ID in notes form and switches to video tab
  - Full patient record and assessment history view
  - Write and save consultation notes with diagnosis, prescription, and follow-up
- **Where:** `/doctor`

---

### 11. Consultation Notes & Prescriptions
- **What:** Doctor saves structured consultation notes after a video call — includes diagnosis, prescription, follow-up instructions.
- **How:** Stored in `data/consultations.json`.
- **Where:** Doctor Portal → Video Call tab (notes form) | Consultations tab
- **APIs:** `GET/POST /api/consultations`, `GET /api/consultations/{patient_id}`

---

### 12. Medical Document / Wound Photo Uploads
- **What:** Upload lab reports, prescriptions, wound photos for any patient.
- **How:** Files saved in `data/uploads/`. Upload index in `data/uploads.json`.
- **Features:** Image thumbnail preview, filter by patient ID, direct download link.
- **Where:** Health Worker → Records tab
- **APIs:** `POST /api/upload`, `GET /api/uploads/{filename}`, `GET /api/uploads`

---

### 13. Multi-language Support
- **What:** Language selection per assessment controls both voice input language (STT) and readout language (TTS).
- **Supported:** Hindi, English (India), Marathi, Tamil, Telugu, Kannada, Gujarati, Bengali, Punjabi, Odia.
- **API:** `GET /api/languages`

---

### 14. Health / Status Check
- **What:** Real-time model-load status shown in the header of both portals.
- **API:** `GET /api/health`

---

## Data Storage

All data is stored **locally** in flat JSON files — no database setup required.

| File | Contents |
|------|----------|
| `data/patients.json` | Patient profiles + assessment history |
| `data/queue.json` | Doctor consultation queue entries |
| `data/appointments.json` | Scheduled appointments |
| `data/consultations.json` | Doctor notes / prescriptions |
| `data/uploads.json` | Upload index / metadata |
| `data/uploads/` | Actual uploaded files (images, PDFs) |
| `static/knowlegde/knowledge_base.json` | Clinical first-aid knowledge base |

---

## Architecture Overview

```
Browser (Health Worker)           Browser (Doctor)
        │                                 │
        │  HTTP + WebRTC                  │  HTTP + WebRTC
        ▼                                 ▼
┌────────────────────────────────────────────────────┐
│                    FastAPI (main.py)                │
│                                                     │
│  /api/predict      → ML model (scikit-learn pkl)   │
│  /api/patients/*   → data/patients.json            │
│  /api/queue/*      → data/queue.json               │
│  /api/appointments → data/appointments.json        │
│  /api/consultations→ data/consultations.json       │
│  /api/upload       → data/uploads/                 │
│  /api/signal/*     → in-memory WebRTC signaling    │
│  /api/languages    → supported language list       │
└────────────────────────────────────────────────────┘
```

---

## How to Run

```bash
pip install -r requirements.txt
uvicorn main:app --reload
```

- Health Worker: http://localhost:8000
- Doctor Portal: http://localhost:8000/doctor
- API Docs:      http://localhost:8000/docs

---

*Prototype Safety Note: All AI predictions and first-aid guidance are decision-support only and do not replace qualified clinical assessment.*
