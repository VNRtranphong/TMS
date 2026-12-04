import { apiGet, apiPost } from "../api.js";

/**
 * "Show readiness" panel: for each scheduled show in the coming hours, shows whether
 * the server is online, the playlist and CPLs are on the server and a KDM covers the show.
 */

const LEVEL_STYLE = {
  ok: { badge: "badge-success", icon: "fa-circle-check", text: "Ready" },
  warning: { badge: "badge-warning", icon: "fa-triangle-exclamation", text: "Check" },
  error: { badge: "badge-error", icon: "fa-circle-xmark", text: "Not ready" },
};

const KDM_LABEL = {
  "not-needed": "No KDM needed",
  valid: "KDM valid",
  missing: "KDM missing",
  invalid: "KDM not valid at showtime",
  repository: "KDM in repository only",
  unknown: "Unknown",
};

const panelState = {
  root: null,
  report: null,
  windowHours: 24,
  filter: "problems",
  busy: false,
  pollTimer: null,
};

export async function initReadinessPanel() {
  panelState.root = document.getElementById("homeReadinessPanel");
  if (!panelState.root) return;
  bindEvents();
  await loadReport();
  // A first automatic check runs shortly after the server starts; run one now if none exists yet.
  if (!panelState.report?.checkedAt && !panelState.report?.running) {
    await runCheck();
  }
}

export function disposeReadinessPanel() {
  if (panelState.pollTimer) clearTimeout(panelState.pollTimer);
  panelState.pollTimer = null;
}

function bindEvents() {
  const root = panelState.root;
  if (root.dataset.bound === "true") return;
  root.dataset.bound = "true";

  root.querySelector("#readinessRunBtn")?.addEventListener("click", () => void runCheck());
  root.querySelector("#readinessWindow")?.addEventListener("change", (event) => {
    panelState.windowHours = Number(event.target.value) || 24;
    void runCheck();
  });
  root.querySelectorAll("[data-readiness-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      panelState.filter = button.dataset.readinessFilter;
      render();
    });
  });
}

async function loadReport() {
  try {
    const response = await apiGet("/api/readiness");
    panelState.report = response.report;
    if (panelState.report?.windowHours) panelState.windowHours = panelState.report.windowHours;
    render();
    if (panelState.report?.running) schedulePoll();
  } catch (error) {
    renderError(error);
  }
}

async function runCheck() {
  if (panelState.busy) return;
  panelState.busy = true;
  render();
  try {
    const response = await apiPost("/api/readiness/run", { windowHours: panelState.windowHours });
    panelState.report = response.report;
  } catch (error) {
    renderError(error);
  } finally {
    panelState.busy = false;
    render();
  }
}

function schedulePoll() {
  if (panelState.pollTimer) clearTimeout(panelState.pollTimer);
  panelState.pollTimer = setTimeout(() => void loadReport(), 3_000);
}

function render() {
  const root = panelState.root;
  if (!root) return;
  const report = panelState.report;
  const running = panelState.busy || report?.running;

  const button = root.querySelector("#readinessRunBtn");
  if (button) {
    button.disabled = Boolean(running);
    button.innerHTML = running
      ? '<span class="loading loading-spinner loading-xs"></span> Checking'
      : '<i class="fas fa-list-check"></i> Check now';
  }
  const windowSelect = root.querySelector("#readinessWindow");
  if (windowSelect) windowSelect.value = String(panelState.windowHours);

  root.querySelectorAll("[data-readiness-filter]").forEach((item) => {
    item.classList.toggle("btn-active", item.dataset.readinessFilter === panelState.filter);
  });

  const summary = root.querySelector("#readinessSummary");
  const meta = root.querySelector("#readinessMeta");
  const list = root.querySelector("#readinessList");
  if (!summary || !list || !meta) return;

  if (!report) {
    summary.innerHTML = "";
    meta.textContent = "";
    list.innerHTML = '<div class="text-sm text-base-content/60">Loading…</div>';
    return;
  }

  summary.innerHTML = ["error", "warning", "ok"].map((level) => `
    <span class="badge ${LEVEL_STYLE[level].badge} gap-1">
      <i class="fas ${LEVEL_STYLE[level].icon}"></i>${report.summary?.[level] ?? 0} ${LEVEL_STYLE[level].text}
    </span>
  `).join("");

  meta.textContent = report.checkedAt
    ? `Last check: ${formatDateTime(report.checkedAt)} · next ${report.windowHours} h`
    : "Not checked yet";

  if (report.error) {
    list.innerHTML = `<div class="alert alert-error text-sm"><i class="fas fa-circle-xmark"></i><span>${escapeHtml(report.error)}</span></div>`;
    return;
  }

  const shows = (report.shows || []).filter((show) => panelState.filter === "all" || show.level !== "ok");
  if (!report.shows?.length) {
    list.innerHTML = '<div class="text-sm text-base-content/60">No scheduled shows in this period.</div>';
    return;
  }
  if (!shows.length) {
    list.innerHTML = '<div class="alert alert-success text-sm"><i class="fas fa-circle-check"></i><span>All scheduled shows are ready.</span></div>';
    return;
  }

  list.innerHTML = shows.map(renderShow).join("");
}

function renderShow(show) {
  const style = LEVEL_STYLE[show.level] || LEVEL_STYLE.warning;
  const issues = (show.issues || []).map((issue) => `
    <li class="${issue.level === "error" ? "text-error" : "text-warning"}">
      <i class="fas ${issue.level === "error" ? "fa-circle-xmark" : "fa-triangle-exclamation"}"></i>
      ${escapeHtml(issue.message)}
    </li>
  `).join("");
  const cpls = (show.cpls || []).map((cpl) => `
    <span class="badge badge-sm ${cpl.present ? (cpl.kdm === "valid" || cpl.kdm === "not-needed" ? "badge-ghost" : "badge-warning") : "badge-error"}"
      title="${escapeHtml(cpl.cplUuid)}${cpl.kdmValidBefore ? ` · KDM until ${escapeHtml(formatDateTime(cpl.kdmValidBefore))}` : ""}">
      ${escapeHtml(cpl.title || cpl.cplUuid.slice(0, 8))} · ${cpl.present ? escapeHtml(KDM_LABEL[cpl.kdm] || cpl.kdm) : "not on server"}
    </span>
  `).join("");

  return `
    <article class="rounded-box border border-base-300 p-3 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="font-semibold truncate">${escapeHtml(formatTime(show.startTime))} · ${escapeHtml(show.hallName)} · ${escapeHtml(show.filmName)}</div>
          <div class="text-xs text-base-content/60 truncate">Playlist: ${escapeHtml(show.playlistName || show.showUuid || "-")}</div>
        </div>
        <span class="badge ${style.badge} gap-1"><i class="fas ${style.icon}"></i>${style.text}</span>
      </div>
      ${issues ? `<ul class="text-sm space-y-1">${issues}</ul>` : ""}
      ${cpls ? `<div class="flex flex-wrap gap-1">${cpls}</div>` : ""}
    </article>
  `;
}

function renderError(error) {
  const list = panelState.root?.querySelector("#readinessList");
  if (list) {
    list.innerHTML = `<div class="alert alert-error text-sm"><i class="fas fa-circle-xmark"></i><span>${escapeHtml(error?.message || "Failed to load the readiness check.")}</span></div>`;
  }
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "");
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date);
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "");
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date)
    : formatDateTime(value);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
