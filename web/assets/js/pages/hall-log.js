import { apiGet, apiPost } from "../api.js";
import { getHallOfflineMessage, getHallStatusErrorMessage, renderStatusAlert } from "../hall-status-alert.js";
import { toast } from "../toast.js";

const hallLogState = {
  hallId: "",
  hall: null,
  date: getLocalDateString(),
  entries: [],
  rawXml: "",
  loading: false,
  loaded: false,
};

export async function initHallLogPage() {
  hallLogState.hallId = decodeURIComponent(window.location.hash.split("/")[2] || "");
  hallLogState.date = getLocalDateString();
  hallLogState.entries = [];
  hallLogState.rawXml = "";
  hallLogState.loaded = false;
  bindHallLogEvents();
  await refreshHallLogData();
}

export function disposeHallLogPage() {}

function bindHallLogEvents() {
  const root = document.querySelector(".hall-log-shell");
  if (!root || root.dataset.bound === "true") {
    return;
  }
  root.dataset.bound = "true";

  document.getElementById("hallLogRefresh")?.addEventListener("click", () => {
    hallLogState.date = normalizeLogDate(document.getElementById("hallLogDate")?.value);
    void fetchHallLogs();
  });

  document.getElementById("hallLogDate")?.addEventListener("change", (event) => {
    hallLogState.date = normalizeLogDate(event.target.value);
    renderAll();
  });
}

async function refreshHallLogData() {
  if (!hallLogState.hallId) {
    setStatus("error", "Select a hall from the left first.");
    renderAll();
    return;
  }

  hallLogState.loading = true;
  renderAll();
  setStatus("info", "Loading hall info...");

  try {
    const hallPayload = await apiGet(`/api/runtime/halls/${encodeURIComponent(hallLogState.hallId)}`);
    hallLogState.hall = normalizeHall(hallPayload.hall);
    renderAll();

    if (!hallLogState.hall?.online) {
      setStatus("warning", getHallOfflineMessage("log"));
      return;
    }

    await fetchHallLogs();
  } catch (error) {
    setStatus("error", getHallStatusErrorMessage(error, "Failed to load server logs."), { toast: true });
  } finally {
    hallLogState.loading = false;
    renderAll();
  }
}

async function fetchHallLogs() {
  if (!hallLogState.hall?.online) {
    setStatus("warning", getHallOfflineMessage("log"));
    renderAll();
    return;
  }

  hallLogState.loading = true;
  hallLogState.loaded = false;
  renderAll();
  setStatus("info", `Reading ${hallLogState.date} server logs...`);

  try {
    const payload = await apiPost(`/api/runtime/halls/${encodeURIComponent(hallLogState.hallId)}/logs`, {
      date: hallLogState.date,
    });
    const logs = payload.logs || {};
    hallLogState.entries = Array.isArray(logs.entries) ? logs.entries : [];
    hallLogState.rawXml = logs.rawXml || "";
    hallLogState.loaded = true;
    setStatus("success", `Read ${hallLogState.entries.length} server event log entries.`);
  } catch (error) {
    hallLogState.entries = [];
    hallLogState.rawXml = "";
    hallLogState.loaded = false;
    setStatus("error", error instanceof Error ? error.message : "Failed to read server logs.", { toast: true });
  } finally {
    hallLogState.loading = false;
    renderAll();
  }
}

function normalizeHall(raw) {
  if (!raw) {
    return null;
  }

  return {
    id: raw.registration?.hallId || "",
    name: raw.registration?.hallName || raw.registration?.hallId || "Current hall",
    host: raw.registration?.host || "",
    port: raw.registration?.port || "",
    online: raw.snapshot?.connectivity?.state === "online",
    connectivityState: raw.snapshot?.connectivity?.state || "unknown",
  };
}

function renderAll() {
  const dateInput = document.getElementById("hallLogDate");
  if (dateInput) {
    dateInput.value = normalizeLogDate(hallLogState.date);
    dateInput.disabled = hallLogState.loading;
  }

  const refreshButton = document.getElementById("hallLogRefresh");
  if (refreshButton) {
    refreshButton.disabled = hallLogState.loading || !hallLogState.hall?.online;
    refreshButton.innerHTML = hallLogState.loading
      ? '<span class="loading loading-spinner loading-xs"></span> Get logs'
      : '<i class="fas fa-magnifying-glass"></i> Get logs';
  }

  setText("hall-name", hallLogState.hall?.name || "Current hall");
  setElementText("hallLogDateStat", hallLogState.date || "-");
  setElementText("hallLogCount", hallLogState.loaded ? String(hallLogState.entries.length) : "-");
  setElementText("hallLogOnlineState", describeConnectivityState(hallLogState.hall?.connectivityState));
  renderBadge();
  renderLogList();
}

function renderBadge() {
  const badge = document.getElementById("hallLogBadge");
  if (!badge) {
    return;
  }

  badge.className = "badge";
  if (hallLogState.loading) {
    badge.classList.add("badge-info");
    badge.textContent = "Reading";
    return;
  }
  if (!hallLogState.hall?.online) {
    badge.classList.add("badge-error");
    badge.textContent = "Offline";
    return;
  }
  if (hallLogState.loaded) {
    badge.classList.add("badge-success");
    badge.textContent = `${hallLogState.entries.length} `;
    return;
  }
  badge.classList.add("badge-ghost");
  badge.textContent = "Not loaded";
}

function renderLogList() {
  const list = document.getElementById("hallLogList");
  if (!list) {
    return;
  }

  if (hallLogState.loading) {
    list.innerHTML = `
      <div class="hall-log-empty">
        <span class="loading loading-spinner loading-sm"></span>
        <span>Reading logs...</span>
      </div>
    `;
    return;
  }

  if (!hallLogState.hall) {
    list.innerHTML = '<div class="hall-log-empty">Select a hall from the left first.</div>';
    return;
  }

  if (!hallLogState.hall.online) {
    list.innerHTML = `<div class="hall-log-empty">${escapeHtml(getHallOfflineMessage("log"))}</div>`;
    return;
  }

  if (!hallLogState.loaded) {
    list.innerHTML = '<div class="hall-log-empty">Select a date and get logs.</div>';
    return;
  }

  if (hallLogState.entries.length === 0) {
    list.innerHTML = '<div class="hall-log-empty">No event logs were returned for this date.</div>';
    return;
  }

  list.innerHTML = hallLogState.entries.map(renderLogEntry).join("");
}

function renderLogEntry(entry) {
  const title = entry.contentName || entry.annotation || entry.contentUuid || "-";
  const meta = [
    entry.status ? `Status: ${entry.status}` : "",
    Number.isFinite(entry.reelIndex) ? `Reel: ${entry.reelIndex}` : "",
    Number.isFinite(entry.cplIndex) ? `CPL: ${entry.cplIndex}` : "",
    Number.isFinite(entry.cplDuration) ? `Duration: ${entry.cplDuration}` : "",
  ].filter(Boolean);
  const uuids = [
    entry.contentUuid ? `Content ${entry.contentUuid}` : "",
    entry.splUuid ? `SPL ${entry.splUuid}` : "",
    entry.kdmUuid ? `KDM ${entry.kdmUuid}` : "",
    entry.performanceUuid ? `Performance ${entry.performanceUuid}` : "",
  ].filter(Boolean);

  return `
    <article class="hall-log-item">
      <div class="hall-log-item-head">
        <div class="hall-log-item-title">
          <strong>${escapeHtml(entry.time || "--:--:--")}</strong>
          <span class="badge badge-outline badge-sm">${escapeHtml(entry.type || "Unknown")}</span>
        </div>
        <span class="text-xs text-base-content/55">${escapeHtml(entry.date || hallLogState.date)}</span>
      </div>
      <div class="hall-log-message">${escapeHtml(title)}</div>
      ${meta.length ? `<div class="hall-log-meta">${meta.map(escapeHtml).join(" · ")}</div>` : ""}
      ${uuids.length ? `<div class="hall-log-uuid-list">${uuids.map((item) => `<div>${escapeHtml(item)}</div>`).join("")}</div>` : ""}
      ${renderLogDetails(entry)}
    </article>
  `;
}

function renderLogDetails(entry) {
  if (!entry.detailsXml && !entry.rawXml) {
    return "";
  }

  return `
    <details class="hall-log-details">
      <summary>Raw event snippet</summary>
      <pre>${escapeHtml(entry.rawXml || entry.detailsXml || "")}</pre>
    </details>
  `;
}

function setStatus(type, message, options = {}) {
  const node = document.getElementById("hallLogStatus");
  if (!node) {
    return;
  }

  renderStatusAlert(node, { type, message });
  if (options.toast && type === "error") {
    toast.error(message);
  }
}

function setText(field, value) {
  const node = document.querySelector(`[data-hall-log-field="${field}"]`);
  if (node) {
    node.textContent = value;
  }
}

function setElementText(id, value) {
  const node = document.getElementById(id);
  if (node) {
    node.textContent = value;
  }
}

function describeConnectivityState(state) {
  if (state === "online") {
    return "Online";
  }
  if (!state || state === "unknown") {
    return "Unknown";
  }
  return "Offline";
}

function normalizeLogDate(value) {
  const normalized = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : getLocalDateString();
}

function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
