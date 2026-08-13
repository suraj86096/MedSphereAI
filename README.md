# MedSphere AI Virtual Clinic

> **BobHacks 2026 — Problem Statement 3: AI-Powered Virtual Clinic for Rural Healthcare**

An AI-assisted virtual clinic system that helps a trained health worker in a remote village assess patients, follow clinical protocols, and connect with a remote doctor via live video call — all without any internet-dependent third-party services.

---

## Quick Start

```bash
# 1. Install dependencies
pip install -r requirements.txt

# 2. Place the ML model file beside main.py
#    (medsphere_risk_model.pkl)

# 3. Run the server
uvicorn main:app --reload

# Health Worker Portal →  http://localhost:8000
# Doctor Portal        →  http://localhost:8000/doctor
# API Docs             →  http://localhost:8000/docs
```

---

## Features at a Glance

| Feature | Description |
|---------|-------------|
| 🤖 AI Triage | ML-based risk prediction (LOW / MODERATE / HIGH) from vitals and symptoms |
| 🎤 Voice Input | Speak patient's complaint in Hindi / regional languages |
| 🔊 TTS Readout | Read the risk result aloud in the patient's language |
| 📚 First-Aid KB | 15+ WHO-aligned clinical protocols with red-flag alerts |
| 👥 Patient Records | Register, search, and view patient history with all past assessments |
| 📋 Doctor Queue | Priority-sorted consultation queue (HIGH first) with auto-refresh |
| 📅 Appointments | Book and track scheduled remote consultations |
| 📹 Video Call | WebRTC peer-to-peer video call — no Zoom/Teams needed |
| 📝 Doctor Notes | Save diagnosis, prescription, follow-up after consultation |
| 📁 File Uploads | Upload wound photos, lab reports, prescriptions per patient |
| 🌐 Multi-language | 10 Indian languages for voice I/O |

---

## Data Storage

Everything is stored **locally** in `data/` as plain JSON files — no external database required.

```
data/
  patients.json       ← patient profiles + assessment history
  queue.json          ← doctor consultation queue
  appointments.json   ← scheduled appointments
  consultations.json  ← doctor notes and prescriptions
  uploads.json        ← file upload index
  uploads/            ← actual uploaded files
```

---

## Project Structure

```
medsphere/
├── main.py                        ← FastAPI backend (all routes)
├── medsphere_risk_model.pkl       ← Trained scikit-learn model
├── requirements.txt
├── FEATURE.md                     ← Full feature documentation
├── README.md
├── data/                          ← Local JSON data store (auto-created)
├── template/
│   ├── index.html                 ← Health Worker UI (6 tabs)
│   └── doctor.html                ← Doctor Portal UI (4 tabs)
└── static/
    ├── app.js                     ← Health Worker JS (all tabs + WebRTC)
    ├── doctor.js                  ← Doctor Portal JS
    └── knowlegde/
        ├── knowledge_base.json    ← Clinical first-aid protocols (15+ entries)
        └── knowledge_engine.py    ← KB keyword-matching engine
```

---

## API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | Health Worker portal |
| GET | `/doctor` | Doctor portal |
| GET | `/api/health` | Model + server status |
| POST | `/api/predict` | AI triage prediction |
| GET/POST | `/api/patients` | List / create patients |
| GET/PATCH | `/api/patients/{id}` | Get / update patient |
| POST | `/api/patients/{id}/assessments` | Save assessment to patient |
| GET/POST | `/api/queue` | List / add to queue |
| PATCH/DELETE | `/api/queue/{id}` | Update / remove queue entry |
| GET/POST | `/api/appointments` | List / book appointment |
| PATCH | `/api/appointments/{id}` | Update appointment |
| GET/POST | `/api/consultations` | List / save consultation note |
| GET | `/api/consultations/{patient_id}` | Consultations for patient |
| POST | `/api/upload` | Upload file |
| GET | `/api/uploads/{filename}` | Serve uploaded file |
| GET | `/api/uploads` | List uploads |
| POST/GET | `/api/signal/{sid}/offer` | WebRTC offer signaling |
| POST/GET | `/api/signal/{sid}/answer` | WebRTC answer signaling |
| POST/GET | `/api/signal/{sid}/ice/{role}` | ICE candidates relay |
| DELETE | `/api/signal/{sid}` | Clear session |
| GET | `/api/languages` | Supported language codes |

---

## WebRTC Video Call — How to Connect

1. Health worker opens the **Video Call** tab, clicks **Gen** to get a Session ID.
2. Health worker selects role **Health Worker (Call)** and clicks **Start / Join Call**.
3. Health worker shares the Session ID with the doctor (verbally or via phone).
4. Doctor opens `http://<server>/doctor` → **Video Call** tab → pastes Session ID → clicks **Join Call**.
5. WebRTC P2P connection is established. No video relay server needed (uses Google STUN).

---

## Safety Note

> This system is a prototype designed for hackathon demonstration. All AI predictions and first-aid guidance are **decision-support only** and do not replace qualified clinical assessment or professional medical advice.

---

*MedSphere v2.0 • BobHacks 2026 • IBM*
