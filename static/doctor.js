/* =============================================================
   MedSphere v3 — Doctor Portal  doctor.js
   Tabs: Dashboard, Queue (+ incoming call requests),
         Patients, Video Call, Consultations
   Auth via auth.js (shared)
   ============================================================= */

"use strict";

// ─────────────────────────────────────────────
// AUTH GUARD
// ─────────────────────────────────────────────
const _currentUser = msAuthGuard("doctor");
msRenderUserHeader();

// ─────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────
let docAllPatients   = [];
let docLocalStream   = null;
let docPeerConn      = null;
let docIcePollTimer  = null;
let docQueueInterval = null;
let callReqInterval  = null;

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
function riskBadge(level) {
  const map = { LOW:"badge-low", MODERATE:"badge-mod", HIGH:"badge-high" };
  const cls = map[(level || "").toUpperCase()] || "badge-unk";
  return `<span class="risk-chip ${cls}">${level || "—"}</span>`;
}

const docErrorBox = document.getElementById("docErrorBox");
function showError(msg) {
  docErrorBox.textContent = msg;
  docErrorBox.classList.remove("hidden");
  setTimeout(() => docErrorBox.classList.add("hidden"), 6000);
}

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
    if (btn.dataset.tab === "doc-dashboard") loadDocDashboard();
    if (btn.dataset.tab === "doc-patients")  loadDocPatients();
    if (btn.dataset.tab === "doc-notes")     loadConsultations();
  });
});


// =============================================================
//  TAB 1: DASHBOARD (doctor)
// =============================================================

async function loadDocDashboard() {
  try {
    const stats = await api("/api/dashboard/stats");
    document.getElementById("doc-ds-today").textContent    = stats.today_consultations ?? "0";
    document.getElementById("doc-ds-queue").textContent    = stats.pending_queue ?? "0";
    document.getElementById("doc-ds-patients").textContent = stats.total_patients ?? "0";
    const u = msGetUser();
    const statusEl = document.getElementById("doc-ds-status");
    if (statusEl) {
      statusEl.textContent = (u && u.available) ? "🟢 Available" : "🔴 Unavailable";
      statusEl.className   = (u && u.available) ? "text-lg font-black mt-1 text-med-700" : "text-lg font-black mt-1 text-red-600";
    }

    const actEl = document.getElementById("docDashActivity");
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

document.getElementById("docRefreshDashBtn").addEventListener("click", loadDocDashboard);
loadDocDashboard();


// =============================================================
//  TAB 2: QUEUE  (+ Incoming Call Requests)
// =============================================================

async function loadDocQueue() {
  try {
    const queue = await api("/api/queue");
    renderDocQueue(queue);
    const waiting = queue.filter(q => q.status === "WAITING").length;
    const badge = document.getElementById("queueBadge");
    if (waiting > 0) {
      badge.textContent = `Queue: ${waiting}`;
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  } catch (err) {
    showError("Queue: " + err.message);
  }
}

function renderDocQueue(queue) {
  const el = document.getElementById("docQueueList");
  const waiting = queue.filter(q => q.status === "WAITING");

  if (!waiting.length) {
    el.innerHTML = `<div class="rounded-3xl border border-dashed border-slate-200 bg-white p-10 text-center text-slate-400">Queue is empty — no patients waiting.</div>`;
    return;
  }

  const sorted = [...waiting].sort((a, b) => {
    const ord = { HIGH: 0, MODERATE: 1, LOW: 2 };
    return (ord[a.risk_level] ?? 3) - (ord[b.risk_level] ?? 3);
  });

  el.innerHTML = sorted.map((q, i) => `
    <div class="flex items-center gap-4 rounded-2xl border ${q.risk_level === "HIGH" ? "border-red-200 bg-red-50" : q.risk_level === "MODERATE" ? "border-amber-100 bg-amber-50" : "bg-white border-slate-200"} p-4 shadow-sm">
      <div class="flex h-10 w-10 items-center justify-center rounded-full bg-white border text-slate-500 font-bold shadow-sm">${i + 1}</div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-bold">${q.patient_id}</span>
          ${riskBadge(q.risk_level)}
        </div>
        <p class="text-sm text-slate-600 truncate mt-0.5">${q.chief_complaint || "No complaint noted"}</p>
        <p class="text-xs text-slate-400 mt-0.5">Joined: ${q.joined_at || "—"}</p>
        ${q.notes ? `<p class="text-xs text-slate-500 mt-0.5 italic">${q.notes}</p>` : ""}
      </div>
      <div class="flex flex-col gap-2 flex-shrink-0">
        <button class="start-consult rounded-xl bg-doc-600 text-white px-4 py-1.5 text-xs font-bold hover:bg-doc-700" data-id="${q.queue_id}" data-patient="${q.patient_id}">Start Consult</button>
        <button class="mark-done rounded-xl bg-slate-100 px-4 py-1.5 text-xs font-bold hover:bg-slate-200" data-id="${q.queue_id}">✓ Done</button>
      </div>
    </div>
  `).join("");

  el.querySelectorAll(".start-consult").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelector('[data-tab="doc-video"]').click();
      document.getElementById("notePatientId").value = btn.dataset.patient;
      document.getElementById("docSessionId").value = "";
      api(`/api/queue/${btn.dataset.id}`, { method: "PATCH", body: JSON.stringify({ status: "IN_CONSULT" }) })
        .then(() => loadDocQueue()).catch(() => {});
    });
  });

  el.querySelectorAll(".mark-done").forEach(btn => {
    btn.addEventListener("click", async () => {
      await api(`/api/queue/${btn.dataset.id}`, { method: "PATCH", body: JSON.stringify({ status: "DONE" }) });
      loadDocQueue();
    });
  });
}

document.getElementById("docRefreshQueueBtn").addEventListener("click", () => {
  loadDocQueue();
  loadCallRequests();
});
docQueueInterval = setInterval(() => { loadDocQueue(); loadCallRequests(); }, 15000);
loadDocQueue();


// ── Incoming Call Requests ─────────────────────────────────

async function loadCallRequests() {
  try {
    const user = msGetUser();
    if (!user) return;
    const reqs = await api(`/api/call-requests?doctor_id=${user.id}&status=PENDING`);
    renderCallRequests(reqs);
  } catch (err) {
    // silent
  }
}

function renderCallRequests(reqs) {
  const el    = document.getElementById("callRequestsList");
  const badge = document.getElementById("callReqBadge");

  if (!reqs.length) {
    el.innerHTML = `<p class="text-slate-400 text-sm text-center py-4">No incoming call requests.</p>`;
    badge.classList.add("hidden");
    return;
  }

  badge.textContent = reqs.length;
  badge.classList.remove("hidden");

  el.innerHTML = reqs.map(r => `
    <div class="call-req-card flex items-center justify-between gap-4 flex-wrap">
      <div>
        <p class="font-bold text-sm text-slate-900">📞 Call Request</p>
        <p class="text-xs text-slate-600">Patient: <b>${r.patient_id}</b> • Worker: <b>${r.worker_id}</b></p>
        <p class="text-xs text-slate-400">Session: <code class="bg-white rounded px-1">${r.session_id}</code> • ${r.created_at?.slice(0,16).replace("T"," ") || ""}</p>
      </div>
      <div class="flex gap-2">
        <button class="accept-call rounded-xl bg-med-600 text-white px-4 py-1.5 text-xs font-bold hover:bg-med-700"
          data-id="${r.id}" data-session="${r.session_id}" data-patient="${r.patient_id}">✓ Accept</button>
        <button class="decline-call rounded-xl bg-red-50 text-red-600 border border-red-200 px-4 py-1.5 text-xs font-bold hover:bg-red-100"
          data-id="${r.id}">✕ Decline</button>
      </div>
    </div>
  `).join("");

  el.querySelectorAll(".accept-call").forEach(btn => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/call-requests/${btn.dataset.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "ACCEPTED" }),
        });
        // Switch to video tab, pre-fill session
        document.querySelector('[data-tab="doc-video"]').click();
        document.getElementById("docSessionId").value = btn.dataset.session;
        document.getElementById("notePatientId").value = btn.dataset.patient;
        // auto-start as callee
        await docStartWebRTC(btn.dataset.session);
        loadCallRequests();
      } catch (err) {
        showError("Accept call: " + err.message);
      }
    });
  });

  el.querySelectorAll(".decline-call").forEach(btn => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/call-requests/${btn.dataset.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "DECLINED" }),
        });
        loadCallRequests();
      } catch (err) {
        showError("Decline call: " + err.message);
      }
    });
  });
}

// Initial load of call requests
loadCallRequests();
callReqInterval = setInterval(loadCallRequests, 5000);


// =============================================================
//  TAB 3: PATIENTS
// =============================================================

async function loadDocPatients() {
  try {
    docAllPatients = await api("/api/patients");
    renderDocPatients(docAllPatients);
  } catch (err) {
    showError("Patients: " + err.message);
  }
}

function renderDocPatients(list) {
  const tb = document.getElementById("docPatientTableBody");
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
      <td class="px-5 py-3"><button class="view-doc-patient text-doc-600 font-bold text-xs hover:underline" data-id="${p.id}">View</button></td>
    </tr>`;
  }).join("");
  tb.querySelectorAll(".view-doc-patient").forEach(btn => {
    btn.addEventListener("click", () => openDocDrawer(btn.dataset.id));
  });
}

function openDocDrawer(id) {
  const p = docAllPatients.find(x => x.id === id);
  if (!p) return;
  document.getElementById("docDrawerName").textContent = p.name;
  const assessments = (p.assessments || []).slice(-5).reverse();

  document.getElementById("docDrawerBody").innerHTML = `
    <div class="grid sm:grid-cols-2 gap-3">
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Patient ID</p><p class="font-mono text-sm">${p.id}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Age / Sex</p><p>${p.age || "—"} / ${p.sex || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Village</p><p>${p.village || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Language</p><p>${p.language || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Phone</p><p>${p.phone || "—"}</p></div>
      <div class="rounded-2xl bg-slate-50 p-3 sm:col-span-2"><p class="text-xs text-slate-500 font-bold uppercase tracking-wide">Medical History</p><p>${p.medical_history || "None recorded"}</p></div>
    </div>
    <div>
      <p class="text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">Last 5 Assessments</p>
      ${assessments.length ? assessments.map(a =>
        `<div class="rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 mb-2">
          <span class="text-xs text-slate-400">${a.recorded_at || ""}</span>
          <span class="flex-1 text-sm">${a.Chief_complain || "—"}</span>
          ${riskBadge(a.risk_level)}
          <div class="w-full grid grid-cols-3 gap-1 text-xs text-slate-500 mt-1">
            ${[["BT",a.BT,"°C"],["HR",a.HR,"bpm"],["RR",a.RR,""],["SpO₂",a.Saturation,"%"],["SBP",a.SBP,""],["Pain",a.NRS_pain,"/10"]].map(([k,v,u]) => v!=null?`<span>${k}: <b>${v}${u}</b></span>`:"").filter(Boolean).join("")}
          </div>
        </div>`).join("")
        : '<p class="text-slate-400 text-sm">No assessments recorded.</p>'}
    </div>
    <div class="pt-2">
      <button class="doc-prefill-note rounded-xl bg-doc-600 text-white text-xs font-bold px-4 py-2 hover:bg-doc-700" data-id="${p.id}" data-name="${p.name}">📝 Write Consultation Note</button>
    </div>
  `;
  document.querySelector(".doc-prefill-note")?.addEventListener("click", (e) => {
    document.getElementById("notePatientId").value = e.currentTarget.dataset.id;
    document.querySelector('[data-tab="doc-video"]').click();
  });
  document.getElementById("docPatientDrawer").classList.remove("hidden");
}

document.getElementById("closeDocDrawer").addEventListener("click", () => {
  document.getElementById("docPatientDrawer").classList.add("hidden");
});

document.getElementById("docPatientSearch").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  renderDocPatients(docAllPatients.filter(p =>
    p.name?.toLowerCase().includes(q) ||
    p.id?.toLowerCase().includes(q) ||
    p.village?.toLowerCase().includes(q)
  ));
});


// =============================================================
//  TAB 4: VIDEO CALL
// =============================================================

const docJoinCallBtn  = document.getElementById("docJoinCallBtn");
const docEndCallBtn   = document.getElementById("docEndCallBtn");
const docToggleMicBtn = document.getElementById("docToggleMicBtn");
const docToggleCamBtn = document.getElementById("docToggleCamBtn");
const docVideoLocal   = document.getElementById("docVideoLocal");
const docVideoRemote  = document.getElementById("docVideoRemote");
const docCallStatus   = document.getElementById("docCallStatus");

let docMicEnabled    = true;
let docCamEnabled    = true;
let docCurrentSession = null;

docJoinCallBtn.addEventListener("click", async () => {
  const sid = document.getElementById("docSessionId").value.trim();
  if (!sid) { showError("Enter a session ID from the health worker."); return; }
  docCurrentSession = sid;
  await docStartWebRTC(sid);
});

docEndCallBtn.addEventListener("click", () => docEndCall());

docToggleMicBtn.addEventListener("click", () => {
  if (!docLocalStream) return;
  docMicEnabled = !docMicEnabled;
  docLocalStream.getAudioTracks().forEach(t => { t.enabled = docMicEnabled; });
  docToggleMicBtn.textContent = docMicEnabled ? "🎤 Mute" : "🔇 Unmuted";
});

docToggleCamBtn.addEventListener("click", () => {
  if (!docLocalStream) return;
  docCamEnabled = !docCamEnabled;
  docLocalStream.getVideoTracks().forEach(t => { t.enabled = docCamEnabled; });
  docToggleCamBtn.textContent = docCamEnabled ? "📷 Camera" : "📷 Camera Off";
});

async function docStartWebRTC(sessionId) {
  try {
    docCallStatus.textContent = "Getting camera…";
    docLocalStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    docVideoLocal.srcObject = docLocalStream;

    docPeerConn = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    docLocalStream.getTracks().forEach(t => docPeerConn.addTrack(t, docLocalStream));

    docPeerConn.ontrack = (e) => {
      docVideoRemote.srcObject = e.streams[0];
      docCallStatus.textContent = "🟢 Connected";
    };
    docPeerConn.oniceconnectionstatechange = () => {
      if (docPeerConn.iceConnectionState === "disconnected") docEndCall();
    };
    docPeerConn.onicecandidate = async (e) => {
      if (!e.candidate) return;
      const token = msGetToken();
      await fetch(`/api/signal/${sessionId}/ice/callee`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "Authorization": "Bearer " + token } : {}) },
        body: JSON.stringify({ candidate: e.candidate }),
      });
    };

    docCallStatus.textContent = "Waiting for offer…";
    await docPollForOffer(sessionId);

    docJoinCallBtn.classList.add("hidden");
    docEndCallBtn.classList.remove("hidden");
    docCurrentSession = sessionId;
    docIcePollTimer = setInterval(() => docPollIce(sessionId, "caller"), 1500);
  } catch (err) {
    showError("WebRTC: " + err.message);
    docCallStatus.textContent = "Error";
  }
}

async function docPollForOffer(sessionId, retries = 40) {
  for (let i = 0; i < retries; i++) {
    const data = await fetch(`/api/signal/${sessionId}/offer`).then(r => r.json());
    if (data?.sdp) {
      await docPeerConn.setRemoteDescription(new RTCSessionDescription(data));
      const answer = await docPeerConn.createAnswer();
      await docPeerConn.setLocalDescription(answer);
      await fetch(`/api/signal/${sessionId}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sdp: answer.sdp, type: answer.type }),
      });
      docCallStatus.textContent = "Answer sent, connecting…";
      return;
    }
    await new Promise(r => setTimeout(r, 1500));
  }
  showError("Timed out waiting for health worker to start call.");
}

async function docPollIce(sessionId, fromRole) {
  try {
    const candidates = await fetch(`/api/signal/${sessionId}/ice/${fromRole}`).then(r => r.json());
    if (Array.isArray(candidates)) {
      for (const c of candidates) {
        if (c?.candidate && docPeerConn) {
          await docPeerConn.addIceCandidate(new RTCIceCandidate(c.candidate));
        }
      }
    }
  } catch (_) {}
}

function docEndCall() {
  if (docIcePollTimer)  { clearInterval(docIcePollTimer); docIcePollTimer = null; }
  if (docPeerConn)      { docPeerConn.close(); docPeerConn = null; }
  if (docLocalStream)   { docLocalStream.getTracks().forEach(t => t.stop()); docLocalStream = null; }
  docVideoLocal.srcObject  = null;
  docVideoRemote.srcObject = null;
  docCallStatus.textContent = "Not Connected";
  docEndCallBtn.classList.add("hidden");
  docJoinCallBtn.classList.remove("hidden");
  if (docCurrentSession) {
    fetch(`/api/signal/${docCurrentSession}`, { method: "DELETE" }).catch(() => {});
    docCurrentSession = null;
  }
}

// SAVE CONSULTATION NOTE
document.getElementById("saveNoteBtn").addEventListener("click", async () => {
  const patientId = document.getElementById("notePatientId").value.trim();
  if (!patientId) { showError("Enter a patient ID to save the note."); return; }
  const sid = document.getElementById("docSessionId").value.trim() || ("SID-" + Date.now());
  const user = msGetUser();
  try {
    await api("/api/consultations", {
      method: "POST",
      body: JSON.stringify({
        session_id:   sid,
        patient_id:   patientId,
        doctor_id:    user?.id || "",
        doctor_note:  document.getElementById("noteText").value.trim(),
        diagnosis:    document.getElementById("noteText").value.trim(),
        prescription: document.getElementById("notePrescription").value.trim(),
        follow_up:    document.getElementById("noteFollowUp").value.trim(),
      }),
    });
    const msg = document.getElementById("noteSavedMsg");
    msg.classList.remove("hidden");
    setTimeout(() => msg.classList.add("hidden"), 3000);
  } catch (err) {
    showError("Save note: " + err.message);
  }
});


// =============================================================
//  TAB 5: CONSULTATIONS
// =============================================================

async function loadConsultations() {
  try {
    const list = await api("/api/consultations");
    renderConsultations(list.reverse());
  } catch (err) {
    showError("Consultations: " + err.message);
  }
}

function renderConsultations(list) {
  const el = document.getElementById("consultationsList");
  if (!list.length) {
    el.innerHTML = `<p class="text-slate-400 text-sm py-8 text-center">No consultation notes saved yet.</p>`;
    return;
  }
  el.innerHTML = list.map(c => `
    <div class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div class="flex items-center justify-between flex-wrap gap-2 mb-3">
        <div class="flex items-center gap-2">
          <span class="font-mono text-xs text-slate-400">${c.consult_id}</span>
          <span class="font-bold text-sm">Patient: ${c.patient_id}</span>
        </div>
        <span class="text-xs text-slate-400">${c.created_at || ""}</span>
      </div>
      <div class="grid sm:grid-cols-2 gap-3 text-sm">
        ${c.doctor_note ? `<div class="rounded-xl bg-slate-50 p-3"><p class="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1">Notes / Diagnosis</p><p>${c.doctor_note}</p></div>` : ""}
        ${c.prescription ? `<div class="rounded-xl bg-blue-50 p-3"><p class="text-xs font-bold uppercase tracking-wide text-doc-600 mb-1">Prescription</p><p>${c.prescription}</p></div>` : ""}
        ${c.follow_up ? `<div class="rounded-xl bg-amber-50 p-3 sm:col-span-2"><p class="text-xs font-bold uppercase tracking-wide text-amber-600 mb-1">Follow-up</p><p>${c.follow_up}</p></div>` : ""}
      </div>
    </div>
  `).join("");
}

document.getElementById("docRefreshNotes").addEventListener("click", loadConsultations);
