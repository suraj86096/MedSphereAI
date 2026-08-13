/* =============================================================
   MedSphere — chatbot.js
   Floating deterministic chatbot widget.
   Works on both index.html and doctor.html.
   No LLM — 100% deterministic via /api/chatbot/query endpoint.
   ============================================================= */

"use strict";

(function () {

// ─────────────────────────────────────────────
// BUILD WIDGET DOM
// ─────────────────────────────────────────────
const style = document.createElement("style");
style.textContent = `
  #ms-chat-fab {
    position:fixed; bottom:24px; right:24px; z-index:9999;
    width:56px; height:56px; border-radius:50%;
    background:#059669; color:white; border:none; cursor:pointer;
    font-size:22px; display:flex; align-items:center; justify-content:center;
    box-shadow:0 4px 20px rgba(5,150,105,.4);
    transition:.2s transform;
  }
  #ms-chat-fab:hover { transform:scale(1.1); }
  #ms-chat-panel {
    position:fixed; bottom:92px; right:24px; z-index:9998;
    width:340px; height:500px;
    background:white; border-radius:20px;
    border:1px solid #e2e8f0;
    box-shadow:0 8px 40px rgba(0,0,0,.15);
    display:flex; flex-direction:column;
    overflow:hidden; transform:scale(0); transform-origin:bottom right;
    transition:.2s transform;
  }
  #ms-chat-panel.open { transform:scale(1); }
  #ms-chat-header {
    background:#059669; color:white;
    padding:14px 16px; display:flex; align-items:center; justify-content:space-between;
  }
  #ms-chat-header .title { font-weight:700; font-size:.9rem; }
  #ms-chat-header .sub   { font-size:.72rem; opacity:.8; }
  #ms-chat-header button { background:none; border:none; color:white; cursor:pointer; font-size:1.1rem; }
  #ms-chat-messages {
    flex:1; overflow-y:auto; padding:12px; display:flex; flex-direction:column; gap:8px;
    background:#f8fafc;
  }
  .ms-msg { max-width:85%; padding:9px 13px; border-radius:16px; font-size:.83rem; line-height:1.5; word-break:break-word; }
  .ms-msg-bot  { background:white; border:1px solid #e2e8f0; color:#1e293b; align-self:flex-start; border-bottom-left-radius:4px; }
  .ms-msg-user { background:#059669; color:white; align-self:flex-end; border-bottom-right-radius:4px; }
  .ms-msg-typing { opacity:.6; font-style:italic; }
  .ms-doctor-card {
    background:white; border:1px solid #e2e8f0; border-radius:12px;
    padding:10px 12px; margin-top:6px; font-size:.78rem;
  }
  .ms-avail-badge { display:inline-block; border-radius:999px; padding:2px 8px; font-size:.72rem; font-weight:700; }
  .ms-avail-yes { background:#d1fae5; color:#065f46; }
  .ms-avail-no  { background:#fee2e2; color:#991b1b; }
  #ms-chat-input-row {
    padding:10px; border-top:1px solid #e2e8f0; display:flex; gap:8px; background:white;
  }
  #ms-chat-input {
    flex:1; border:1.5px solid #e2e8f0; border-radius:12px;
    padding:8px 12px; font-size:.83rem; outline:none;
  }
  #ms-chat-input:focus { border-color:#059669; }
  #ms-chat-send {
    background:#059669; color:white; border:none; border-radius:12px;
    padding:8px 14px; cursor:pointer; font-weight:700; font-size:.83rem;
  }
  #ms-chat-send:hover { background:#047857; }
  .ms-quick-chips { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
  .ms-chip {
    background:#ecfdf5; border:1px solid #a7f3d0; color:#047857;
    border-radius:999px; padding:3px 10px; font-size:.72rem; font-weight:600;
    cursor:pointer;
  }
  .ms-chip:hover { background:#d1fae5; }
`;
document.head.appendChild(style);

// FAB button
const fab = document.createElement("button");
fab.id = "ms-chat-fab";
fab.setAttribute("title", "MedSphere Assistant");
fab.innerHTML = "💬";
document.body.appendChild(fab);

// Chat panel
const panel = document.createElement("div");
panel.id = "ms-chat-panel";
panel.innerHTML = `
  <div id="ms-chat-header">
    <div>
      <div class="title">✚ MedSphere Assistant</div>
      <div class="sub">Deterministic AI • Always available</div>
    </div>
    <button id="ms-chat-close" title="Close">✕</button>
  </div>
  <div id="ms-chat-messages"></div>
  <div id="ms-chat-input-row">
    <input id="ms-chat-input" type="text" placeholder="Ask about doctors, symptoms…" autocomplete="off">
    <button id="ms-chat-send">Send</button>
  </div>
`;
document.body.appendChild(panel);

// ─────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────
let isOpen = false;
const QUICK_CHIPS = [
  "Who is available?",
  "I need a cardiologist",
  "Patient has fever",
  "Chest pain emergency",
  "Pediatrics doctor",
];

// ─────────────────────────────────────────────
// TOGGLE
// ─────────────────────────────────────────────
function openChat() {
  isOpen = true;
  panel.classList.add("open");
  fab.innerHTML = "✕";
  if (!document.querySelector("#ms-chat-messages .ms-msg")) {
    showWelcome();
  }
  setTimeout(() => document.getElementById("ms-chat-input").focus(), 200);
}

function closeChat() {
  isOpen = false;
  panel.classList.remove("open");
  fab.innerHTML = "💬";
}

fab.addEventListener("click", () => isOpen ? closeChat() : openChat());
document.getElementById("ms-chat-close").addEventListener("click", closeChat);

// ─────────────────────────────────────────────
// WELCOME MESSAGE + QUICK CHIPS
// ─────────────────────────────────────────────
function showWelcome() {
  const msgs = document.getElementById("ms-chat-messages");
  const div  = document.createElement("div");
  div.className = "ms-msg ms-msg-bot";
  div.innerHTML = `
    <b>Hello! 👋</b> I'm the MedSphere AI Assistant.<br>
    I can help you with doctor availability, symptom guidance, and clinic info.
    <div class="ms-quick-chips">
      ${QUICK_CHIPS.map(c => `<span class="ms-chip">${c}</span>`).join("")}
    </div>
  `;
  msgs.appendChild(div);
  div.querySelectorAll(".ms-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      document.getElementById("ms-chat-input").value = chip.textContent;
      sendMessage();
    });
  });
}

// ─────────────────────────────────────────────
// SEND MESSAGE
// ─────────────────────────────────────────────
async function sendMessage() {
  const input = document.getElementById("ms-chat-input");
  const text  = input.value.trim();
  if (!text) return;

  input.value = "";
  appendMsg(text, "user");

  const typing = appendMsg("…", "bot typing");

  try {
    const token = localStorage.getItem("ms_token");
    const headers = {};
    if (token) headers["Authorization"] = "Bearer " + token;

    const res  = await fetch("/api/chatbot/query?" + new URLSearchParams({ q: text }), { headers });
    const data = await res.json();

    typing.remove();
    renderBotResponse(data);
  } catch (err) {
    typing.remove();
    appendMsg("Sorry, I couldn't reach the server right now.", "bot");
  }
}

// ─────────────────────────────────────────────
// RENDER BOT RESPONSE
// ─────────────────────────────────────────────
function renderBotResponse(data) {
  const msgs = document.getElementById("ms-chat-messages");
  const div  = document.createElement("div");
  div.className = "ms-msg ms-msg-bot";

  let html = `<p>${escHtml(data.answer)}</p>`;

  // Doctor cards
  if (data.type === "doctor_info" || data.type === "availability") {
    const docs = (data.data || []).slice(0, 3);
    docs.forEach(doc => {
      const avail  = doc.available;
      const badge  = avail
        ? `<span class="ms-avail-badge ms-avail-yes">🟢 Available</span>`
        : `<span class="ms-avail-badge ms-avail-no">🔴 Unavailable</span>`;
      const times  = (doc.available_times || []).join(", ") || "—";
      html += `
        <div class="ms-doctor-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
            <b>${escHtml(doc.name)}</b>${badge}
          </div>
          <div style="color:#64748b">${escHtml(doc.specialization || "—")} • ${escHtml(doc.department || "—")}</div>
          <div style="color:#94a3b8;margin-top:2px">🕐 ${escHtml(times)}</div>
        </div>`;
    });
  }

  // Symptom guidance steps
  if (data.type === "symptom_guidance" && data.data && data.data.length) {
    const g = data.data[0];
    if (g.guidance && g.guidance.length) {
      html += `<ol style="margin-top:8px;padding-left:1.2em;font-size:.79rem;color:#334155">`;
      g.guidance.slice(0, 4).forEach(step => {
        html += `<li style="margin-bottom:3px">${escHtml(step)}</li>`;
      });
      html += `</ol>`;
    }
    if (g.red_flags && g.red_flags.length) {
      html += `<p style="color:#dc2626;font-size:.77rem;margin-top:6px;font-weight:600">⚠ Red flags: ${g.red_flags.slice(0,3).map(escHtml).join(", ")}</p>`;
    }
  }

  div.innerHTML = html;
  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
function appendMsg(text, type) {
  const msgs = document.getElementById("ms-chat-messages");
  const div  = document.createElement("div");
  const isBot = type.startsWith("bot");
  div.className = `ms-msg ${isBot ? "ms-msg-bot" : "ms-msg-user"}${type.includes("typing") ? " ms-msg-typing" : ""}`;
  div.textContent = text;
  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
  return div;
}

function escHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─────────────────────────────────────────────
// INPUT LISTENERS
// ─────────────────────────────────────────────
document.getElementById("ms-chat-send").addEventListener("click", sendMessage);
document.getElementById("ms-chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendMessage();
});

})();
