/* =============================================================
   MedSphere — auth.js
   Shared auth utilities used by app.js and doctor.js
   Handles: token storage, api() helper with Bearer header,
            auth guard, user display, logout
   ============================================================= */

"use strict";

// ─────────────────────────────────────────────
// TOKEN STORAGE HELPERS
// ─────────────────────────────────────────────
function msGetToken()  { return localStorage.getItem("ms_token"); }
function msGetUser()   {
  try { return JSON.parse(localStorage.getItem("ms_user") || "null"); }
  catch { return null; }
}
function msSetAuth(token, user) {
  localStorage.setItem("ms_token", token);
  localStorage.setItem("ms_user",  JSON.stringify(user));
}
function msClearAuth() {
  localStorage.removeItem("ms_token");
  localStorage.removeItem("ms_user");
}

// ─────────────────────────────────────────────
// AUTHENTICATED fetch() WRAPPER
// Returns parsed JSON; throws on HTTP error.
// ─────────────────────────────────────────────
async function api(url, opts = {}) {
  const token = msGetToken();
  const headers = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = "Bearer " + token;

  // merge caller headers (don't overwrite Content-Type for FormData)
  if (opts.body instanceof FormData) {
    delete headers["Content-Type"];
  }

  const r = await fetch(url, {
    ...opts,
    headers: { ...headers, ...(opts.headers || {}) },
  });

  // Handle 401 — redirect to login
  if (r.status === 401) {
    msClearAuth();
    window.location.href = "/login";
    throw new Error("Session expired. Please log in again.");
  }

  let json;
  try { json = await r.json(); } catch { json = {}; }
  if (!r.ok) throw new Error(json.detail || json.error || `HTTP ${r.status}`);
  return json;
}

// ─────────────────────────────────────────────
// AUTH GUARD
// Call at the top of app.js / doctor.js.
// expectedRole: "worker" | "doctor" | null (any)
// ─────────────────────────────────────────────
function msAuthGuard(expectedRole) {
  const token = msGetToken();
  const user  = msGetUser();
  if (!token || !user) {
    window.location.href = "/login";
    return null;
  }
  if (expectedRole && user.role !== expectedRole) {
    // Wrong portal — redirect to the correct one
    window.location.href = user.role === "doctor" ? "/doctor" : "/";
    return null;
  }
  return user;
}

// ─────────────────────────────────────────────
// LOGOUT HANDLER
// ─────────────────────────────────────────────
function msLogout() {
  msClearAuth();
  window.location.href = "/login";
}

// ─────────────────────────────────────────────
// INJECT USER DISPLAY + LOGOUT into the header
// Call after DOM ready.  Expects element IDs:
//   #headerUserName  — where to write name
//   #logoutBtn       — logout button
// ─────────────────────────────────────────────
function msRenderUserHeader() {
  const user = msGetUser();
  if (!user) return;

  const nameEl = document.getElementById("headerUserName");
  if (nameEl) nameEl.textContent = user.name || user.username;

  const logoutBtn = document.getElementById("logoutBtn");
  if (logoutBtn) {
    logoutBtn.classList.remove("hidden");
    logoutBtn.addEventListener("click", msLogout);
  }

  // Availability toggle for doctors
  const availToggle = document.getElementById("availabilityToggle");
  if (availToggle && user.role === "doctor") {
    availToggle.classList.remove("hidden");
    _refreshAvailToggle(user);
    availToggle.addEventListener("click", async () => {
      const current = msGetUser();
      try {
        const updated = await api(`/api/doctors/${current.id}/availability`, {
          method: "PATCH",
          body:   JSON.stringify({ available: !current.available }),
        });
        const u = { ...current, available: updated.available };
        localStorage.setItem("ms_user", JSON.stringify(u));
        _refreshAvailToggle(u);
      } catch (err) {
        console.error("Toggle availability:", err.message);
      }
    });
  }
}

function _refreshAvailToggle(user) {
  const availToggle = document.getElementById("availabilityToggle");
  if (!availToggle) return;
  if (user.available) {
    availToggle.textContent = "🟢 Available";
    availToggle.className   = "rounded-full bg-med-50 px-3 py-1 text-xs font-semibold text-med-700 cursor-pointer border border-med-200 hover:bg-med-100";
  } else {
    availToggle.textContent = "🔴 Unavailable";
    availToggle.className   = "rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-700 cursor-pointer border border-red-200 hover:bg-red-100";
  }
}
