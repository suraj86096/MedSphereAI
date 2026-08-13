/* =============================================================
   MedSphere v3 — Health Worker  app.js
   Tabs: Dashboard, Triage, Patients, Queue, Appointments,
         Video (doctor selection), Records, OCR Analysis
   Auth via auth.js (shared)
   ============================================================= */

"use strict";

// ─────────────────────────────────────────────
// AUTH GUARD  (auth.js must be loaded first)
// ─────────────────────────────────────────────
const _currentUser = msAuthGuard("worker");
msRenderUserHeader();

// ─────────────────────────────────────────────
// SHARED STATE
// ─────────────────────────────────────────────
let lastResult       = null;
let localStream      = null;
let peerConn         = null;
let callActive       = false;
let micEnabled       = true;
let camEnabled       = true;
let icePollTimer     = null;
let currentSessionId = null;
let callPollTimer    = null;   // polls call-request status
let pendingCallReqId = null;

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// ─────────────────────────────────────────────
// HELPER — risk badge HTML
// ─────────────────────────────────────────────
function riskBadge(level) {
  const map = { LOW:"badge-low", MODERATE:"badge-mod", HIGH:"badge-high" };
  const cls = map[(level || "").toUpperCase()] || "badge-unk";
  return `<span class="risk-chip ${cls}">${level || "—"}</span>`;
}

// ─────────────────────────────────────────────
// HELPER — show / hide error box
// ─────────────────────────────────────────────
const errorBox = document.getElementById("errorBox");
function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove("hidden");
  setTimeout(() => errorBox.classList.add("hidden"), 6000);
}
function hideError() { errorBox.classList.add("hidden"); }

// ─────────────────────────────────────────────
// TABS
// ─────────────────────────────────────────────
document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach(p => p.classList.add("hidden"));
    btn.classList.add("active");
    const pane = document.getElementById("tab-" + btn.dataset.tab);
    if (pane) pane.classList.remove("hidden");
    if (btn.dataset.tab === "dashboard")    loadDashboard();
    if (btn.dataset.tab === "patients")     loadPatients();
    if (btn.dataset.tab === "queue")        loadQueue();
    if (btn.dataset.tab === "appointments") loadAppointments();
    if (btn.dataset.tab === "records")      loadUploads();
    if (btn.dataset.tab === "video")        loadDoctors();
    if (btn.dataset.tab === "ocr")          { /* nothing on enter */ }
  });
});

// ─────────────────────────────────────────────
// MODEL STATUS CHECK
// ─────────────────────────────────────────────
const modelStatus = document.getElementById("modelStatus");
(async () => {
  try {
    const d = await api("/api/health");
    if (d.model_loaded) {
      modelStatus.textContent = "✅ ML Model Loaded";
      modelStatus.className = "rounded-full bg-med-50 px-3 py-1 text-xs font-semibold text-med-700";
    } else {
      modelStatus.textContent = "⚠ Model Not Loaded";
      modelStatus.className = "rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700";
    }
  } catch {
    modelStatus.textContent = "Server Offline";
    modelStatus.className = "rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-700";
  }
})();


// =============================================================
//  TAB 1: DASHBOARD
// =============================================================

async function loadDashboard() {
  try {
    const stats = await api("/api/dashboard/stats");
    document.getElementById("ds-patients").textContent  = stats.total_patients ?? "0";
    document.getElementById("ds-today").textContent     = stats.today_assessments ?? "0";
    document.getElementById("ds-highrisk").textContent  = stats.high_risk_count ?? "0";
    document.getElementById("ds-queue").textContent     = stats.queue_length ?? "0";
    document.getElementById("ds-appts").textContent     = stats.total_appointments ?? "0";

    const actEl = document.getElementById("dashActivity");
    const acts  = stats.recent_activity || [];
    if (!acts.length) {
      actEl.innerHTML = `<p class="text-slate-400 text-sm">No recent activity.</p>`;
    } else {
      actEl.innerHTML = acts.map(a => `
        <div class="flex items-center gap-3 rounded-2xl bg-slate-50 p-3">
          <span class="text-lg">${a.icon || "📌"}</span>
          <div class="flex-1 min-w-0">
            <p class="text-sm font-medium text-slate-700 truncate">${a.text}</p>
            <p class="text-xs text-slate-400">${a.time ? a.time.replace("T"," ").slice(0,16) : ""}</p>
          </div>
        </div>
      `).join("");
    }
  } catch (err) {
    showError("Dashboard: " + err.message);
  }
}

document.getElementById("refreshDashBtn").addEventListener("click", loadDashboard);
loadDashboard();


// =============================================================
//  TAB 2: TRIAGE
// =============================================================

const form          = document.getElementById("assessmentForm");
const assessBtn     = document.getElementById("assessBtn");
const btnText       = document.getElementById("btnText");
const spinner       = document.getElementById("spinner");
const resultCard    = document.getElementById("resultCard");
const emptyResult   = document.getElementById("emptyResult");
const newAssessBtn  = document.getElementById("newAssessmentBtn");
const addQueueBtn   = document.getElementById("addToQueueBtn");
const ttsBtn        = document.getElementById("ttsBtn");
const saveAssessRow = document.getElementById("saveAssessRow");
const saveAssessBtn = document.getElementById("saveAssessBtn");
const guidanceBox   = document.getElementById("guidanceBox");
const guidanceCont  = document.getElementById("guidanceContent");
const micBtn        = document.getElementById("micBtn");

function numOrNull(id) {
  const v = document.getElementById(id).value.trim();
  return v === "" ? null : Number(v);
}

function buildPayload() {
  return {
    Chief_complain: document.getElementById("Chief_complain").value.trim(),
    Age:        numOrNull("Age"),
    Sex:        numOrNull("Sex"),
    Pain:       numOrNull("Pain"),
    NRS_pain:   numOrNull("NRS_pain"),
    SBP:        numOrNull("SBP"),
    DBP:        numOrNull("DBP"),
    HR:         numOrNull("HR"),
    RR:         numOrNull("RR"),
    BT:         numOrNull("BT"),
    Saturation: numOrNull("Saturation"),
  };
}

function setLoading(on) {
  assessBtn.disabled = on;
  spinner.classList.toggle("hidden", !on);
  btnText.textContent = on ? "Assessing…" : "Assess Patient Risk";
}

function renderRisk(data) {
  lastResult = data;
  const risk     = data.risk_level;
  const workflow = data.workflow;
  const guidance = data.guidance || [];

  const styles = {
    LOW:      { banner:"bg-emerald-50 text-emerald-900", icon:"🟢", title:"LOW RISK" },
    MODERATE: { banner:"bg-amber-50 text-amber-900",     icon:"🟡", title:"MODERATE RISK" },
    HIGH:     { banner:"bg-red-50 text-red-900",         icon:"🔴", title:"HIGH RISK" },
  };
  const s = styles[risk] || { banner:"bg-slate-50 text-slate-900", icon:"ℹ️", title: risk };

  document.getElementById("riskBanner").className   = `p-7 text-center ${s.banner}`;
  document.getElementById("riskIcon").textContent   = s.icon;
  document.getElementById("riskTitle").textContent  = s.title;
  document.getElementById("riskSubtitle").textContent = workflow.subtitle || "";
  document.getElementById("riskAction").textContent = workflow.action || "";

  if (guidance.length) {
    guidanceCont.innerHTML = "";
    guidance.forEach(g => {
      const el = document.createElement("div");
      el.className = "rounded-xl bg-white p-3 border border-med-200";
      el.innerHTML = `<p class="font-bold text-med-700 text-xs mb-1">${g.title}</p>
        <ul class="list-disc list-inside space-y-0.5">${g.guidance.map(x => `<li>${x}</li>`).join("")}</ul>
        ${g.red_flags?.length ? `<p class="mt-1 text-xs text-red-600 font-semibold">⚠ Red flags: ${g.red_flags.join(", ")}</p>` : ""}`;
      guidanceCont.appendChild(el);
    });
    guidanceBox.classList.remove("hidden");
  } else {
    guidanceBox.classList.add("hidden");
  }

  const pid = document.getElementById("triage_patient_id").value.trim();
  if (pid) document.getElementById("savePatientIdInput").value = pid;
  saveAssessRow.classList.remove("hidden");

  emptyResult.classList.add("hidden");
  resultCard.classList.remove("hidden");
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();
  setLoading(true);
  try {
    const data = await api("/api/predict", {
      method: "POST",
      body: JSON.stringify(buildPayload()),
    });
    renderRisk(data);
  } catch (err) {
    showError(err.message);
  } finally {
    setLoading(false);
  }
});

newAssessBtn.addEventListener("click", () => {
  form.reset();
  lastResult = null;
  resultCard.classList.add("hidden");
  emptyResult.classList.remove("hidden");
  saveAssessRow.classList.add("hidden");
  guidanceBox.classList.add("hidden");
  hideError();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

addQueueBtn.addEventListener("click", async () => {
  if (!lastResult) return;
  const pid       = document.getElementById("triage_patient_id").value.trim();
  const complaint = document.getElementById("Chief_complain").value.trim();
  try {
    await api("/api/queue", {
      method: "POST",
      body: JSON.stringify({
        patient_id:      pid || "WALK-IN",
        chief_complaint: complaint,
        risk_level:      lastResult.risk_level,
        notes:           lastResult.workflow?.subtitle || "",
      }),
    });
    addQueueBtn.textContent = "✓ Added to Queue";
    setTimeout(() => { addQueueBtn.textContent = "📋 Add Patient to Doctor Queue"; }, 3000);
  } catch (err) {
    showError("Queue: " + err.message);
  }
});

saveAssessBtn.addEventListener("click", async () => {
  const pid = document.getElementById("savePatientIdInput").value.trim();
  if (!pid) { showError("Enter a patient ID to save."); return; }
  try {
    await api(`/api/patients/${pid}/assessments`, {
      method: "POST",
      body: JSON.stringify(buildPayload()),
    });
    saveAssessBtn.textContent = "✓ Saved";
    setTimeout(() => { saveAssessBtn.textContent = "Save"; }, 3000);
  } catch (err) {
    showError("Save: " + err.message);
  }
});

ttsBtn.addEventListener("click", () => {
  if (!lastResult) return;
  const lang = document.getElementById("triage_lang").value || "en-IN";
  const text = `Risk level: ${lastResult.risk_level}. ${lastResult.workflow?.subtitle} ${lastResult.workflow?.action}`;
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = lang;
  speechSynthesis.cancel();
  speechSynthesis.speak(utter);
});

micBtn.addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showError("Speech recognition is not supported in this browser."); return; }
  const lang = document.getElementById("triage_lang").value || "hi-IN";
  const rec = new SR();
  rec.lang = lang;
  rec.continuous = false;
  rec.interimResults = false;
  micBtn.textContent = "🔴";
  rec.onresult = (e) => {
    document.getElementById("Chief_complain").value += e.results[0][0].transcript + " ";
    micBtn.textContent = "🎤";
  };
  rec.onerror = () => { micBtn.textContent = "🎤"; };
  rec.onend   = () => { micBtn.textContent = "🎤"; };
  rec.start();
});


// =============================================================
//  TAB 3: PATIENTS
// =============================================================

let allPatients = [];

async function loadPatients() {
  try {
    allPatients = await api("/api/patients");
    renderPatientTable(allPatients);
  } catch (err) {
    showError("Patients: " + err.message);
  }
}

function renderPatientTable(list) {
  const tb = document.getElementById("patientTableBody");
  if (!list.length) {
    tb.innerHTML = `<tr><td colspan="6" class="px-5 py-8 text-center text-slate-400">No patients registered yet.</td></tr>`;
    return;
  }
  tb.innerHTML = list.map(p => {
    const lastRisk = p.assessments?.slice(-1)[0]?.risk_level;
    return `<tr class="hover:bg-slate-50">
      <td class="px-5 py-3 font-mono text-xs text-slate-500">${p.id}</td>
      <td class="px-5 py-3 font-semibold">${p.name}</td>
      <td class="px-5 py-3">${p.age || "—"} / ${p.sex || "—"}</td>
      <td class="px-5 py-3 text-slate-500">${p.village || "—"}</td>
      <td class="px-5 py-3">${riskBadge(lastRisk)}</td>
      <td class="px-5 py-3">
        <button class="view-patient text-blue-600 font-bold text-xs hover:underline" data-id="${p.id}">View</button>
      </td>
    </tr>`;
  }).join("");
  tb.querySelectorAll(".view-patient").forEach(btn => {
    btn.addEventListener("click", () => openPatientDrawer(btn.dataset.id));
  });
}

function openPatientDrawer(id) {
  const p = allPatients.find(x => x.id === id);
  if (!p) return;
  document.getElementById("drawerName").textContent = p.name;
  const assessments = (p.assessments || []).slice(-5).reverse();
  document.getElementById("drawerBody").innerHTML = `
    <div class="grid sm:grid-cols-2 gap-3">
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">ID</p><p class="font-mono">${p.id}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Age / Sex</p><p>${p.age || "—"} / ${p.sex || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Village</p><p>${p.village || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Language</p><p>${p.language || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Phone</p><p>${p.phone || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3 sm:col-span-2"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Medical History</p><p>${p.medical_history || "None recorded"}</p></div>
    </div>
    <div>
      <p class="text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">Recent Assessments</p>
      ${assessments.length ? assessments.map(a =>
        `<div class="rounded-xl border p-3 flex items-center justify-between gap-3 mb-2">
          <span class="text-xs text-slate-500">${a.recorded_at || ""}</span>
          <span class="flex-1 text-sm">${a.Chief_complain || "—"}</span>
          ${riskBadge(a.risk_level)}
        </div>`).join("") : '<p class="text-slate-400 text-sm">No assessments yet.</p>'}
    </div>
  `;
  document.getElementById("patientDrawer").classList.remove("hidden");
}

document.getElementById("closeDrawer").addEventListener("click", () => {
  document.getElementById("patientDrawer").classList.add("hidden");
});

document.getElementById("patientSearch").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  renderPatientTable(allPatients.filter(p =>
    p.name?.toLowerCase().includes(q) ||
    p.id?.toLowerCase().includes(q) ||
    p.village?.toLowerCase().includes(q)
  ));
});

document.getElementById("addPatientBtn").addEventListener("click", () => {
  document.getElementById("addPatientForm").classList.toggle("hidden");
});
document.getElementById("cancelPatientBtn").addEventListener("click", () => {
  document.getElementById("addPatientForm").classList.add("hidden");
});
document.getElementById("submitPatientBtn").addEventListener("click", async () => {
  const name = document.getElementById("p_name").value.trim();
  if (!name) { showError("Patient name is required."); return; }
  try {
    await api("/api/patients", {
      method: "POST",
      body: JSON.stringify({
        name,
        age:             numOrNull("p_age"),
        sex:             document.getElementById("p_sex").value,
        village:         document.getElementById("p_village").value.trim(),
        phone:           document.getElementById("p_phone").value.trim(),
        language:        document.getElementById("p_language").value,
        medical_history: document.getElementById("p_history").value.trim(),
      }),
    });
    document.getElementById("addPatientForm").classList.add("hidden");
    ["p_name","p_age","p_village","p_phone","p_history"].forEach(id => {
      document.getElementById(id).value = "";
    });
    loadPatients();
  } catch (err) {
    showError("Create patient: " + err.message);
  }
});


// =============================================================
//  TAB 4: QUEUE
// =============================================================

async function loadQueue() {
  try {
    const queue = await api("/api/queue");
    renderQueue(queue);
  } catch (err) {
    showError("Queue: " + err.message);
  }
}

function renderQueue(queue) {
  const el = document.getElementById("queueList");
  if (!queue.length) {
    el.innerHTML = `<div class="rounded-3xl border border-dashed border-slate-200 bg-white p-10 text-center text-slate-400">Queue is empty — no patients waiting.</div>`;
    return;
  }
  const sorted = [...queue].sort((a, b) => {
    const riskOrder = { HIGH: 0, MODERATE: 1, LOW: 2 };
    return (riskOrder[a.risk_level] ?? 3) - (riskOrder[b.risk_level] ?? 3);
  });
  el.innerHTML = sorted.map((q, i) => `
    <div class="flex items-center gap-4 rounded-2xl border ${q.risk_level === "HIGH" ? "border-red-200 bg-red-50" : q.risk_level === "MODERATE" ? "border-amber-100 bg-amber-50" : "bg-white border-slate-200"} p-4 shadow-sm">
      <div class="flex h-10 w-10 items-center justify-center rounded-full bg-white border text-slate-500 font-bold text-sm shadow-sm">${i + 1}</div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-semibold">${q.patient_id}</span>
          ${riskBadge(q.risk_level)}
          <span class="text-xs text-slate-400">${q.status}</span>
        </div>
        <p class="text-sm text-slate-600 truncate mt-0.5">${q.chief_complaint || "No complaint noted"}</p>
        <p class="text-xs text-slate-400 mt-0.5">Joined: ${q.joined_at || "—"}</p>
      </div>
      <div class="flex gap-2 flex-shrink-0">
        <button class="done-queue rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold hover:bg-slate-200" data-id="${q.queue_id}">✓ Done</button>
        <button class="remove-queue rounded-xl bg-red-50 text-red-600 px-3 py-1.5 text-xs font-bold hover:bg-red-100" data-id="${q.queue_id}">✕</button>
      </div>
    </div>
  `).join("");

  el.querySelectorAll(".done-queue").forEach(btn => {
    btn.addEventListener("click", async () => {
      await api(`/api/queue/${btn.dataset.id}`, { method: "PATCH", body: JSON.stringify({ status: "DONE" }) });
      loadQueue();
    });
  });
  el.querySelectorAll(".remove-queue").forEach(btn => {
    btn.addEventListener("click", async () => {
      await api(`/api/queue/${btn.dataset.id}`, { method: "DELETE" });
      loadQueue();
    });
  });
}

document.getElementById("refreshQueueBtn").addEventListener("click", loadQueue);


// =============================================================
//  TAB 5: APPOINTMENTS
// =============================================================

async function loadAppointments() {
  try {
    const appts = await api("/api/appointments");
    renderAppointments(appts);
  } catch (err) {
    showError("Appointments: " + err.message);
  }
}

function renderAppointments(list) {
  const tb = document.getElementById("apptTableBody");
  if (!list.length) {
    tb.innerHTML = `<tr><td colspan="5" class="px-5 py-8 text-center text-slate-400">No appointments booked yet.</td></tr>`;
    return;
  }
  tb.innerHTML = list.map(a => {
    const priBadge = { URGENT:"bg-amber-100 text-amber-800", EMERGENCY:"bg-red-100 text-red-800", ROUTINE:"bg-slate-100 text-slate-600" };
    const cls = priBadge[a.priority] || "bg-slate-100 text-slate-600";
    return `<tr class="hover:bg-slate-50">
      <td class="px-5 py-3 font-mono text-xs text-slate-500">${a.appt_id}</td>
      <td class="px-5 py-3 font-semibold">${a.patient_id}</td>
      <td class="px-5 py-3">${a.scheduled_at?.replace("T", " ") || "—"}</td>
      <td class="px-5 py-3"><span class="risk-chip ${cls}">${a.priority}</span></td>
      <td class="px-5 py-3"><span class="risk-chip badge-unk">${a.status}</span></td>
    </tr>`;
  }).join("");
}

document.getElementById("addApptBtn").addEventListener("click", () => {
  document.getElementById("addApptForm").classList.toggle("hidden");
});
document.getElementById("cancelApptBtn").addEventListener("click", () => {
  document.getElementById("addApptForm").classList.add("hidden");
});
document.getElementById("submitApptBtn").addEventListener("click", async () => {
  const pid  = document.getElementById("appt_patient_id").value.trim();
  const date = document.getElementById("appt_date").value;
  if (!pid || !date) { showError("Patient ID and date/time are required."); return; }
  try {
    await api("/api/appointments", {
      method: "POST",
      body: JSON.stringify({
        patient_id:   pid,
        scheduled_at: date,
        reason:       document.getElementById("appt_reason").value.trim(),
        priority:     document.getElementById("appt_priority").value,
      }),
    });
    document.getElementById("addApptForm").classList.add("hidden");
    loadAppointments();
  } catch (err) {
    showError("Appointment: " + err.message);
  }
});


// =============================================================
//  TAB 6: VIDEO CALL  (Doctor Selection + WebRTC)
// =============================================================

// ── Doctor grid ────────────────────────────────────────────
async function loadDoctors() {
  try {
    const doctors = await api("/api/doctors");
    renderDoctorGrid(doctors);
  } catch (err) {
    showError("Doctors: " + err.message);
    document.getElementById("doctorGrid").innerHTML = `<p class="text-red-500 text-sm">${err.message}</p>`;
  }
}

function renderDoctorGrid(doctors) {
  const grid = document.getElementById("doctorGrid");
  if (!doctors.length) {
    grid.innerHTML = `<p class="text-slate-400 text-sm col-span-full">No doctors registered yet.</p>`;
    return;
  }
  grid.innerHTML = doctors.map(doc => {
    const avail = doc.available;
    const dot   = avail
      ? `<span class="avail-dot-on"></span><span class="text-xs text-med-700 font-bold">Available</span>`
      : `<span class="avail-dot-off"></span><span class="text-xs text-red-600 font-bold">Unavailable</span>`;
    const times = (doc.available_times || []).join(" • ") || "Schedule not set";
    return `
      <div class="doc-card">
        <div class="flex items-start justify-between mb-2">
          <div>
            <p class="font-bold text-slate-900 text-sm">${doc.name}</p>
            <p class="text-xs text-slate-500">${doc.specialization || "—"} • ${doc.department || "—"}</p>
          </div>
          <div class="flex items-center gap-1">${dot}</div>
        </div>
        <p class="text-xs text-slate-400 mb-3">🕐 ${times}</p>
        <button class="call-doc-btn w-full rounded-xl ${avail ? "bg-med-600 hover:bg-med-700 text-white" : "bg-slate-100 text-slate-400 cursor-not-allowed"} text-xs font-bold py-2"
          data-id="${doc.id}" data-name="${doc.name}" ${!avail ? "disabled" : ""}>
          ${avail ? "📞 Call " + doc.name.replace("Dr. ", "Dr. ") : "Not Available"}
        </button>
      </div>
    `;
  }).join("");

  grid.querySelectorAll(".call-doc-btn:not([disabled])").forEach(btn => {
    btn.addEventListener("click", () => initiateCallRequest(btn.dataset.id, btn.dataset.name));
  });
}

document.getElementById("refreshDoctorsBtn").addEventListener("click", loadDoctors);

// ── Initiate call request ──────────────────────────────────
async function initiateCallRequest(doctorId, doctorName) {
  const user    = msGetUser();
  if (!user) return;
  const sid     = Math.random().toString(36).slice(2, 10).toUpperCase();
  const patId   = document.getElementById("sessionIdInput")?.value.trim() || "";

  try {
    const req = await api("/api/call-requests", {
      method: "POST",
      body: JSON.stringify({
        worker_id:  user.id,
        doctor_id:  doctorId,
        patient_id: patId || "UNSPECIFIED",
        session_id: sid,
      }),
    });
    pendingCallReqId = req.id;

    // Show step 2 UI
    document.getElementById("videoStep1").classList.add("hidden");
    document.getElementById("videoStep2").classList.remove("hidden");
    document.getElementById("pendingSessionId").textContent = sid;

    // Pre-fill session input
    document.getElementById("sessionIdInput").value = sid;

    // Poll for acceptance
    callPollTimer = setInterval(() => pollCallRequest(req.id, sid), 3000);
  } catch (err) {
    showError("Call request: " + err.message);
  }
}

async function pollCallRequest(reqId, sid) {
  try {
    const reqs = await api(`/api/call-requests?session_id=${sid}`);
    const req  = reqs.find(r => r.id === reqId);
    if (!req) return;

    if (req.status === "ACCEPTED") {
      clearInterval(callPollTimer);
      callPollTimer = null;
      document.getElementById("videoStep2").classList.add("hidden");
      // auto-start WebRTC as caller
      currentSessionId = sid;
      await startWebRTC(sid, "caller");
    } else if (req.status === "DECLINED") {
      clearInterval(callPollTimer);
      callPollTimer = null;
      document.getElementById("videoStep2").classList.add("hidden");
      document.getElementById("videoStep1").classList.remove("hidden");
      showError("The doctor declined your call request.");
      loadDoctors();
    }
  } catch (err) {
    // silent poll error
  }
}

document.getElementById("cancelCallRequestBtn").addEventListener("click", async () => {
  clearInterval(callPollTimer);
  callPollTimer = null;
  if (pendingCallReqId) {
    try {
      await api(`/api/call-requests/${pendingCallReqId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "DECLINED" }),
      });
    } catch (_) {}
    pendingCallReqId = null;
  }
  document.getElementById("videoStep2").classList.add("hidden");
  document.getElementById("videoStep1").classList.remove("hidden");
  loadDoctors();
});

// ── WebRTC ─────────────────────────────────────────────────
const genSessionBtn  = document.getElementById("genSessionBtn");
const startCallBtn   = document.getElementById("startCallBtn");
const endCallBtn     = document.getElementById("endCallBtn");
const toggleMicBtn   = document.getElementById("toggleMicBtn");
const toggleCamBtn   = document.getElementById("toggleCamBtn");
const sessionIdInput = document.getElementById("sessionIdInput");
const roleSelect     = document.getElementById("roleSelect");
const videoLocal     = document.getElementById("videoLocal");
const videoRemote    = document.getElementById("videoRemote");
const callStatus     = document.getElementById("callStatus");

genSessionBtn.addEventListener("click", () => {
  sessionIdInput.value = Math.random().toString(36).slice(2, 10).toUpperCase();
});

startCallBtn.addEventListener("click", async () => {
  const sid  = sessionIdInput.value.trim();
  const role = roleSelect.value;
  if (!sid) { showError("Enter or generate a session ID."); return; }
  currentSessionId = sid;
  await startWebRTC(sid, role);
});

endCallBtn.addEventListener("click", () => endCall());

toggleMicBtn.addEventListener("click", () => {
  if (!localStream) return;
  micEnabled = !micEnabled;
  localStream.getAudioTracks().forEach(t => { t.enabled = micEnabled; });
  toggleMicBtn.textContent = micEnabled ? "🎤 Mute" : "🔇 Unmuted";
});

toggleCamBtn.addEventListener("click", () => {
  if (!localStream) return;
  camEnabled = !camEnabled;
  localStream.getVideoTracks().forEach(t => { t.enabled = camEnabled; });
  toggleCamBtn.textContent = camEnabled ? "📷 Camera" : "📷 Camera Off";
});

async function startWebRTC(sessionId, role) {
  try {
    callStatus.textContent = "Getting camera…";
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    videoLocal.srcObject = localStream;

    peerConn = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    localStream.getTracks().forEach(t => peerConn.addTrack(t, localStream));

    peerConn.ontrack = (e) => {
      videoRemote.srcObject = e.streams[0];
      callStatus.textContent = "🟢 Connected";
    };
    peerConn.oniceconnectionstatechange = () => {
      if (peerConn.iceConnectionState === "disconnected") endCall();
    };
    peerConn.onicecandidate = async (e) => {
      if (!e.candidate) return;
      const token = msGetToken();
      await fetch(`/api/signal/${sessionId}/ice/${role}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "Authorization": "Bearer " + token } : {}) },
        body: JSON.stringify({ candidate: e.candidate }),
      });
    };

    if (role === "caller") {
      callStatus.textContent = "Creating offer…";
      const offer = await peerConn.createOffer();
      await peerConn.setLocalDescription(offer);
      await fetch(`/api/signal/${sessionId}/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sdp: offer.sdp, type: offer.type }),
      });
      callStatus.textContent = "Waiting for doctor to join…";
      pollForAnswer(sessionId);
    } else {
      callStatus.textContent = "Waiting for offer…";
      await pollForOffer(sessionId);
    }

    callActive = true;
    startCallBtn.classList.add("hidden");
    endCallBtn.classList.remove("hidden");
    icePollTimer = setInterval(() => pollIce(sessionId, role === "caller" ? "callee" : "caller"), 1500);
  } catch (err) {
    showError("WebRTC: " + err.message);
    callStatus.textContent = "Error";
  }
}

async function pollForOffer(sessionId, retries = 40) {
  for (let i = 0; i < retries; i++) {
    const data = await fetch(`/api/signal/${sessionId}/offer`).then(r => r.json());
    if (data?.sdp) {
      await peerConn.setRemoteDescription(new RTCSessionDescription(data));
      const answer = await peerConn.createAnswer();
      await peerConn.setLocalDescription(answer);
      await fetch(`/api/signal/${sessionId}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sdp: answer.sdp, type: answer.type }),
      });
      callStatus.textContent = "Answer sent, connecting…";
      return;
    }
    await new Promise(r => setTimeout(r, 1500));
  }
  showError("Timed out waiting for caller offer.");
}

async function pollForAnswer(sessionId, retries = 40) {
  for (let i = 0; i < retries; i++) {
    const data = await fetch(`/api/signal/${sessionId}/answer`).then(r => r.json());
    if (data?.sdp) {
      await peerConn.setRemoteDescription(new RTCSessionDescription(data));
      callStatus.textContent = "Answer received, connecting…";
      return;
    }
    await new Promise(r => setTimeout(r, 1500));
  }
  showError("Timed out waiting for callee answer.");
}

async function pollIce(sessionId, fromRole) {
  try {
    const candidates = await fetch(`/api/signal/${sessionId}/ice/${fromRole}`).then(r => r.json());
    if (Array.isArray(candidates)) {
      for (const c of candidates) {
        if (c?.candidate && peerConn) {
          await peerConn.addIceCandidate(new RTCIceCandidate(c.candidate));
        }
      }
    }
  } catch (_) { }
}

function endCall() {
  if (icePollTimer) { clearInterval(icePollTimer); icePollTimer = null; }
  if (peerConn)     { peerConn.close(); peerConn = null; }
  if (localStream)  { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  videoLocal.srcObject  = null;
  videoRemote.srcObject = null;
  callActive = false;
  callStatus.textContent = "Not Connected";
  endCallBtn.classList.add("hidden");
  startCallBtn.classList.remove("hidden");
  if (currentSessionId) {
    fetch(`/api/signal/${currentSessionId}`, { method: "DELETE" }).catch(() => {});
    currentSessionId = null;
  }
}


// =============================================================
//  TAB 7: RECORDS / UPLOADS
// =============================================================

async function loadUploads(patientFilter = null) {
  try {
    const url = patientFilter ? `/api/uploads?patient_id=${patientFilter}` : "/api/uploads";
    const uploads = await api(url);
    renderUploads(uploads);
  } catch (err) {
    showError("Uploads: " + err.message);
  }
}

function renderUploads(list) {
  const el = document.getElementById("uploadsList");
  if (!list.length) {
    el.innerHTML = `<p class="text-slate-400 text-sm col-span-full py-6 text-center">No files uploaded yet.</p>`;
    return;
  }
  el.innerHTML = list.map(u => {
    const isImage = u.mime && u.mime.startsWith("image/");
    const thumb = isImage
      ? `<img src="/api/uploads/${u.filename}" class="w-full h-32 object-cover rounded-xl mb-3" alt="${u.original}">`
      : `<div class="w-full h-32 rounded-xl bg-slate-100 flex items-center justify-center text-3xl mb-3">📄</div>`;
    return `<div class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      ${thumb}
      <p class="font-semibold text-sm truncate">${u.original}</p>
      <p class="text-xs text-slate-500">${u.file_type} • ${u.patient_id}</p>
      <p class="text-xs text-slate-400">${u.uploaded_at || ""}</p>
      <a href="/api/uploads/${u.filename}" target="_blank" class="mt-2 block text-center rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold hover:bg-slate-200">View / Download</a>
    </div>`;
  }).join("");
}

document.getElementById("uploadBtn").addEventListener("click", async () => {
  const pid      = document.getElementById("up_patient_id").value.trim();
  const fileType = document.getElementById("up_file_type").value;
  const fileEl   = document.getElementById("up_file");
  const statusEl = document.getElementById("uploadStatus");

  if (!pid)             { showError("Enter a patient ID."); return; }
  if (!fileEl.files[0]) { showError("Select a file to upload."); return; }

  const fd = new FormData();
  fd.append("patient_id", pid);
  fd.append("file_type",  fileType);
  fd.append("file",       fileEl.files[0]);

  try {
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: msGetToken() ? { "Authorization": "Bearer " + msGetToken() } : {},
      body: fd,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error);
    statusEl.textContent = `✓ Uploaded: ${data.filename}`;
    statusEl.classList.remove("hidden");
    fileEl.value = "";
    loadUploads();
  } catch (err) {
    showError("Upload: " + err.message);
  }
});

document.getElementById("filterUploadsBtn").addEventListener("click", () => {
  const pid = document.getElementById("up_filter_id").value.trim();
  loadUploads(pid || null);
});
document.getElementById("allUploadsBtn").addEventListener("click", () => {
  document.getElementById("up_filter_id").value = "";
  loadUploads();
});


// =============================================================
//  TAB 8: OCR ANALYSIS
// =============================================================

// Dropzone click-to-upload
const ocrDropzone = document.getElementById("ocrDropzone");
const ocrFileInput = document.getElementById("ocr_file");
ocrDropzone.addEventListener("click", () => ocrFileInput.click());
ocrDropzone.addEventListener("dragover", (e) => { e.preventDefault(); ocrDropzone.classList.add("border-med-500"); });
ocrDropzone.addEventListener("dragleave",  () => { ocrDropzone.classList.remove("border-med-500"); });
ocrDropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  ocrDropzone.classList.remove("border-med-500");
  if (e.dataTransfer.files[0]) {
    ocrFileInput.files = e.dataTransfer.files;
    _showOcrFileName(e.dataTransfer.files[0].name);
  }
});
ocrFileInput.addEventListener("change", () => {
  if (ocrFileInput.files[0]) _showOcrFileName(ocrFileInput.files[0].name);
});
function _showOcrFileName(name) {
  const el = document.getElementById("ocrFileName");
  el.textContent = "Selected: " + name;
  el.classList.remove("hidden");
}

document.getElementById("ocrAnalyzeBtn").addEventListener("click", async () => {
  const pid    = document.getElementById("ocr_patient_id").value.trim();
  const file   = ocrFileInput.files[0];
  const btnTxt = document.getElementById("ocrBtnText");
  const spin   = document.getElementById("ocrSpinner");

  if (!pid)  { showError("Enter a patient ID for the OCR analysis."); return; }
  if (!file) { showError("Please select a lab report file."); return; }

  btnTxt.textContent = "Analyzing…";
  spin.classList.remove("hidden");
  document.getElementById("ocrAnalyzeBtn").disabled = true;

  const fd = new FormData();
  fd.append("patient_id", pid);
  fd.append("file",       file);

  try {
    const res = await fetch("/api/ocr/analyze", {
      method:  "POST",
      headers: msGetToken() ? { "Authorization": "Bearer " + msGetToken() } : {},
      body:    fd,
    });
    const report = await res.json();
    if (!res.ok) throw new Error(report.detail || report.error);
    renderOcrResult(report);
  } catch (err) {
    showError("OCR: " + err.message);
  } finally {
    btnTxt.textContent = "🔬 Analyze Report";
    spin.classList.add("hidden");
    document.getElementById("ocrAnalyzeBtn").disabled = false;
  }
});

function renderOcrResult(r) {
  const panel = document.getElementById("ocrResultsPanel");
  const score = r.health_score || 0;
  const circumference = 2 * Math.PI * 40;
  const offset = circumference - (score / 100) * circumference;
  const riskColor = r.risk_level === "LOW" ? "#059669" : r.risk_level === "MODERATE" ? "#d97706" : "#dc2626";
  const riskBg    = r.risk_level === "LOW" ? "bg-med-50 text-med-700 border-med-200" : r.risk_level === "MODERATE" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-red-50 text-red-700 border-red-200";

  const findingsHtml = (r.findings || []).map(f => {
    const sc = f.status === "NORMAL" ? "text-med-700 bg-med-50" : f.status === "HIGH" ? "text-red-700 bg-red-50" : "text-amber-700 bg-amber-50";
    const icon = f.status === "NORMAL" ? "✓" : f.status === "HIGH" ? "↑" : "↓";
    return `<tr class="border-b border-slate-100 last:border-0">
      <td class="px-3 py-2 text-sm font-medium text-slate-700">${f.parameter}</td>
      <td class="px-3 py-2 text-sm font-bold">${f.value} <span class="text-xs font-normal text-slate-400">${f.unit}</span></td>
      <td class="px-3 py-2 text-xs text-slate-500">${f.normal_range}</td>
      <td class="px-3 py-2"><span class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${sc}">${icon} ${f.status}</span></td>
    </tr>`;
  }).join("");

  const recsHtml = (r.recommendations || []).map(rec =>
    `<li class="flex items-start gap-2 text-sm text-slate-700"><span class="text-med-600 mt-0.5">•</span>${rec}</li>`
  ).join("");

  panel.innerHTML = `
    <div class="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">

      <!-- Score + Risk badge row -->
      <div class="flex items-center gap-5">
        <div class="relative flex-shrink-0">
          <svg width="90" height="90" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="40" fill="none" stroke="#e2e8f0" stroke-width="10"/>
            <circle cx="50" cy="50" r="40" fill="none"
              stroke="${riskColor}" stroke-width="10"
              stroke-dasharray="${circumference}"
              stroke-dashoffset="${offset}"
              transform="rotate(-90 50 50)"/>
          </svg>
          <div class="absolute inset-0 flex flex-col items-center justify-center">
            <span class="text-2xl font-black" style="color:${riskColor}">${score}</span>
            <span class="text-xs text-slate-400">/ 100</span>
          </div>
        </div>
        <div>
          <p class="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1">Health Score</p>
          <span class="inline-block rounded-full border px-3 py-1 text-sm font-bold ${riskBg}">${r.risk_level} RISK</span>
        </div>
      </div>

      <!-- AI Summary -->
      ${r.summary ? `
      <div class="rounded-xl bg-slate-50 border border-slate-100 p-4">
        <p class="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1.5">AI Summary</p>
        <p class="text-sm text-slate-700 leading-relaxed">${r.summary}</p>
      </div>` : ""}

      <!-- Lab Findings table -->
      ${findingsHtml ? `
      <div>
        <p class="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">Lab Findings</p>
        <div class="overflow-x-auto rounded-xl border border-slate-100">
          <table class="w-full text-sm">
            <thead class="bg-slate-50">
              <tr>
                <th class="text-left px-3 py-2 text-xs font-semibold text-slate-500 uppercase">Parameter</th>
                <th class="text-left px-3 py-2 text-xs font-semibold text-slate-500 uppercase">Value</th>
                <th class="text-left px-3 py-2 text-xs font-semibold text-slate-500 uppercase">Normal Range</th>
                <th class="text-left px-3 py-2 text-xs font-semibold text-slate-500 uppercase">Status</th>
              </tr>
            </thead>
            <tbody>${findingsHtml}</tbody>
          </table>
        </div>
      </div>` : ""}

      <!-- Recommendations -->
      ${recsHtml ? `
      <div>
        <p class="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">Recommendations</p>
        <ul class="space-y-1.5">${recsHtml}</ul>
      </div>` : ""}

      <p class="text-xs text-slate-400 pt-1 border-t border-slate-100">Report ID: ${r.report_id} &bull; Patient: ${r.patient_id} &bull; ${r.created_at?.slice(0,10) || ""}</p>
    </div>
  `;
}

// Load past reports
document.getElementById("ocrLoadReportsBtn").addEventListener("click", async () => {
  const pid = document.getElementById("ocr_pid_filter").value.trim();
  if (!pid) { showError("Enter a patient ID to load past reports."); return; }
  try {
    const reports = await api(`/api/ocr/reports/${pid}`);
    const el = document.getElementById("ocrPastReports");
    if (!reports.length) {
      el.innerHTML = `<p class="text-slate-400 text-xs">No OCR reports found for patient ${pid}.</p>`;
      return;
    }
    el.innerHTML = reports.reverse().map(r => {
      const riskCls = r.risk_level === "LOW" ? "text-med-700 bg-med-50" : r.risk_level === "MODERATE" ? "text-amber-700 bg-amber-50" : "text-red-700 bg-red-50";
      return `
        <div class="rounded-xl border p-3 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer past-report-row" data-report='${JSON.stringify(r)}'>
          <div>
            <p class="text-xs font-bold text-slate-700">${r.filename}</p>
            <p class="text-xs text-slate-400">${r.created_at?.slice(0,10) || ""}</p>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-lg font-black text-slate-700">${r.health_score}</span>
            <span class="rounded-full px-2 py-0.5 text-xs font-bold ${riskCls}">${r.risk_level}</span>
          </div>
        </div>`;
    }).join("");
    el.querySelectorAll(".past-report-row").forEach(row => {
      row.addEventListener("click", () => {
        renderOcrResult(JSON.parse(row.dataset.report));
        document.getElementById("tab-ocr").scrollTop = 0;
      });
    });
  } catch (err) {
    showError("Load reports: " + err.message);
  }
});
