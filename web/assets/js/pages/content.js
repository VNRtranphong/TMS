import { apiGet, apiPost } from "../api.js";
import { toast } from "../toast.js";
import { disposeDcpPage, initDcpPage } from "./dcp.js";

/**
 * Content page (Screenwriter-style): repository + every hall server in one CPL grid.
 * Data: /api/dcp/assets (repository + DCP transfer tasks), /api/kdm/assets (+ KDM tasks),
 * /api/content/hall-cpls (CPLs on each server). Merged here by CPL uuid.
 */

const PAGE_SIZE = 100;
const TRANSFER_REFRESH_MS = 5_000;
const ACTIVE_TASK_STATUSES = new Set(["accepted", "queued", "running", "paused", "unreachable", "unknown"]);

const KIND_COLORS = {
  feature: "#3b82f6",
  trailer: "#a855f7",
  teaser: "#8b5cf6",
  advertisement: "#eab308",
  policy: "#64748b",
  psa: "#14b8a6",
  rating: "#f97316",
  short: "#22c55e",
  transitional: "#94a3b8",
  test: "#ef4444",
  episode: "#06b6d4",
  promotion: "#ec4899",
};

const state = {
  view: "content",
  location: "all",
  page: 0,
  search: "",
  kind: "",
  keyFilter: "",
  sort: { key: "ingest", dir: -1 },
  selected: new Set(),
  focused: "",
  halls: [],
  hallErrors: new Map(),
  packages: [],
  repositoryCapacity: null,
  items: [],
  kdms: [],
  dcpTasks: [],
  kdmTasks: [],
  loading: false,
  modal: null,
  transferTimer: null,
  storageLoaded: false,
  storageDirty: false,
};

export async function initContentPage() {
  bindEvents();
  await loadAll();
  startTransferPolling();
}

export function disposeContentPage() {
  if (state.transferTimer) window.clearInterval(state.transferTimer);
  state.transferTimer = null;
  if (state.storageLoaded) disposeDcpPage();
  state.storageLoaded = false;
  state.storageDirty = false;
}

// ── Data ──

async function loadAll() {
  state.loading = true;
  hideStatus();
  const [dcp, kdm] = await Promise.all([
    apiGet("/api/dcp/assets").catch((error) => ({ error })),
    apiGet("/api/kdm/assets").catch((error) => ({ error })),
  ]);
  if (dcp.error) showStatus(errorText(dcp.error, "Failed to read TMS storage."));
  state.packages = Array.isArray(dcp.packages) ? dcp.packages : [];
  state.repositoryCapacity = dcp.repositoryCapacity || null;
  renderStorageUsage();
  state.dcpTasks = Array.isArray(dcp.tasks) ? dcp.tasks : [];
  state.halls = Array.isArray(dcp.halls) ? dcp.halls.map((hall) => ({ ...hall, cpls: [], loading: true })) : [];
  state.kdms = Array.isArray(kdm.assets) ? kdm.assets : [];
  state.kdmTasks = Array.isArray(kdm.tasks) ? kdm.tasks : [];
  rebuildItems(Array.isArray(dcp.cpls) ? dcp.cpls : []);
  renderAll();

  // Server CPL lists can take a while (first read of each server): fill them in when ready.
  try {
    const result = await apiGet("/api/content/hall-cpls");
    const byId = new Map((result.halls || []).map((hall) => [hall.hallId, hall]));
    state.hallErrors.clear();
    state.halls = state.halls.map((hall) => {
      const loaded = byId.get(hall.hallId);
      if (loaded?.error) state.hallErrors.set(hall.hallId, loaded.error);
      return { ...hall, ...(loaded || {}), cpls: loaded?.cpls || [], loading: false };
    });
  } catch (error) {
    state.halls = state.halls.map((hall) => ({ ...hall, loading: false }));
    showStatus(errorText(error, "Failed to read the hall servers."));
  }
  state.loading = false;
  rebuildItems(Array.isArray(dcp.cpls) ? dcp.cpls : []);
  renderAll();
}

function rebuildItems(repositoryCpls) {
  const items = new Map();
  const get = (uuid) => {
    const key = normalizeUuid(uuid);
    if (!items.has(key)) {
      items.set(key, { uuid: key, repository: null, halls: new Map(), kdms: [] });
    }
    return items.get(key);
  };
  const packageById = new Map(state.packages.map((item) => [item.id, item]));

  for (const cpl of repositoryCpls) {
    if (!cpl?.uuid) continue;
    const item = get(cpl.uuid);
    const dcpPackage = packageById.get(cpl.packageId);
    item.repository = {
      packageId: cpl.packageId,
      packageName: cpl.packageName,
      size: cpl.requiredSize || cpl.packageSize,
      status: cpl.packageStatus,
      ingestDate: dcpPackage?.createdAt,
    };
    fillMeta(item, {
      title: cpl.contentTitleText || cpl.annotationText,
      annotation: cpl.annotationText,
      kind: cpl.contentKind,
      durationSeconds: cpl.durationSeconds,
      editRate: cpl.editRate,
      aspectRatio: cpl.aspectRatio,
      issueDate: cpl.issueDate,
      issuer: cpl.issuer,
      reelCount: cpl.reelCount,
    });
  }

  for (const hall of state.halls) {
    for (const cpl of hall.cpls || []) {
      if (!cpl?.cplUuid) continue;
      const item = get(cpl.cplUuid);
      item.halls.set(hall.hallId, { ingestDateTime: cpl.ingestDateTime });
      fillMeta(item, {
        title: cpl.contentTitleText || cpl.annotationText,
        annotation: cpl.annotationText,
        kind: cpl.contentKind,
        durationSeconds: cpl.durationSeconds,
        editRate: cpl.editRate,
        aspectRatio: cpl.aspectRatioLabel,
        resolution: cpl.resolutionLabel,
        is3D: cpl.isStereoscopic,
        formatTags: cpl.formatTags,
        issueDate: cpl.issueDate,
        issuer: cpl.issuer,
      });
    }
  }

  for (const kdm of state.kdms) {
    const uuid = kdm.compositionPlaylistId;
    if (!uuid) continue;
    const key = normalizeUuid(uuid);
    const item = items.get(key) || get(uuid);
    item.kdms.push(kdm);
    if (!item.title) item.title = kdm.contentTitleText;
  }

  state.items = [...items.values()]
    .filter((item) => item.repository || item.halls.size > 0)
    .map((item) => ({ ...item, ingestDate: latestIngestDate(item) }));

  const kinds = [...new Set(state.items.map((item) => normalizeKind(item.kind)).filter(Boolean))].sort();
  const typeFilter = document.getElementById("contentTypeFilter");
  if (typeFilter) {
    const current = typeFilter.value;
    typeFilter.innerHTML = '<option value="">All types</option>'
      + kinds.map((kind) => `<option value="${escapeHtml(kind)}">${escapeHtml(kindLabel(kind))}</option>`).join("");
    typeFilter.value = kinds.includes(current) ? current : "";
  }
  for (const uuid of [...state.selected]) {
    if (!state.items.some((item) => item.uuid === uuid)) state.selected.delete(uuid);
  }
}

function fillMeta(item, meta) {
  for (const [key, value] of Object.entries(meta)) {
    if (value !== undefined && value !== null && value !== "" && (item[key] === undefined || item[key] === null || item[key] === "")) {
      item[key] = value;
    }
  }
}

function latestIngestDate(item) {
  const dates = [item.repository?.ingestDate, ...[...item.halls.values()].map((entry) => entry.ingestDateTime)]
    .filter(Boolean)
    .map((value) => new Date(value).getTime())
    .filter((value) => Number.isFinite(value));
  return dates.length ? new Date(Math.max(...dates)).toISOString() : "";
}

// ── Filtering ──

function visibleItems() {
  const search = state.search.trim().toLowerCase();
  const list = state.items.filter((item) => {
    if (state.location === "repository" && !item.repository) return false;
    if (state.location !== "all" && state.location !== "repository" && !item.halls.has(state.location)) return false;
    if (state.kind && normalizeKind(item.kind) !== state.kind) return false;
    if (state.keyFilter === "encrypted" && item.kdms.length === 0) return false;
    if (state.keyFilter === "missing-key" && !hasMissingKdm(item)) return false;
    if (state.keyFilter === "repository-only" && (!item.repository || item.halls.size > 0)) return false;
    if (search) {
      const haystack = `${item.title || ""} ${item.annotation || ""} ${item.uuid}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
  const { key, dir } = state.sort;
  const value = (item) => {
    if (key === "title") return (item.title || "").toLowerCase();
    if (key === "kind") return normalizeKind(item.kind);
    if (key === "duration") return item.durationSeconds || 0;
    return item.ingestDate || "";
  };
  return list.sort((left, right) => {
    const a = value(left);
    const b = value(right);
    if (a < b) return -1 * dir;
    if (a > b) return 1 * dir;
    return (left.title || "").localeCompare(right.title || "");
  });
}

function hasMissingKdm(item) {
  return item.kdms.some((kdm) => kdm.targetHall?.online && kdm.targetHall?.existingKdmStatus === "absent");
}

// ── Rendering ──

function renderAll() {
  renderLocationTabs();
  renderGrid();
  renderDetail();
  renderActions();
  renderTransfers();
}

function renderLocationTabs() {
  const container = document.getElementById("contentLocationTabs");
  if (!container) return;
  const count = (predicate) => state.items.filter(predicate).length;
  const tabs = [
    { id: "all", label: "All", count: state.items.length },
    { id: "repository", label: "TMS", count: count((item) => item.repository), icon: "fa-server" },
    ...state.halls.map((hall) => ({
      id: hall.hallId,
      label: hall.hallName || hall.hallId,
      count: count((item) => item.halls.has(hall.hallId)),
      icon: "fa-clapperboard",
      offline: !hall.online,
      loading: hall.loading,
      error: state.hallErrors.get(hall.hallId),
    })),
  ];
  container.innerHTML = tabs.map((tab) => `
    <button type="button" class="content-location-tab ${state.location === tab.id ? "is-active" : ""} ${tab.offline ? "is-offline" : ""}"
      data-content-location="${escapeHtml(tab.id)}" title="${escapeHtml(tab.error || (tab.offline ? "Server offline" : ""))}">
      ${tab.icon ? `<i class="fas ${tab.icon}"></i>` : ""}
      <span>${escapeHtml(tab.label)}</span>
      ${tab.loading ? '<span class="loading loading-spinner loading-xs"></span>' : `<span class="content-tab-count">${tab.count}</span>`}
      ${tab.error ? '<i class="fas fa-triangle-exclamation text-warning"></i>' : ""}
    </button>
  `).join("");
}

function renderGrid() {
  const body = document.getElementById("contentGridBody");
  if (!body) return;
  const items = visibleItems();
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  state.page = Math.min(state.page, pages - 1);
  const pageItems = items.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);

  if (pageItems.length === 0) {
    body.innerHTML = `<tr><td colspan="8" class="content-empty">${state.loading ? '<span class="loading loading-spinner loading-sm"></span> Loading content...' : "No content matches the current filter."}</td></tr>`;
  } else {
    body.innerHTML = pageItems.map((item) => renderRow(item)).join("");
  }

  const info = document.getElementById("contentPageInfo");
  if (info) {
    const from = items.length ? state.page * PAGE_SIZE + 1 : 0;
    info.textContent = `${from} to ${Math.min(items.length, (state.page + 1) * PAGE_SIZE)} of ${items.length}`;
  }
  const selectAll = document.getElementById("contentSelectAll");
  if (selectAll) {
    selectAll.checked = pageItems.length > 0 && pageItems.every((item) => state.selected.has(item.uuid));
  }
  document.querySelectorAll("[data-sort]").forEach((th) => {
    th.classList.toggle("is-sorted", th.dataset.sort === state.sort.key);
    th.dataset.dir = th.dataset.sort === state.sort.key ? (state.sort.dir > 0 ? "asc" : "desc") : "";
  });
}

function renderRow(item) {
  const kind = normalizeKind(item.kind);
  const locations = [
    item.repository ? '<span class="content-loc is-repo" title="TMS storage">T</span>' : "",
    ...state.halls.map((hall, index) => item.halls.has(hall.hallId)
      ? `<span class="content-loc is-hall" title="${escapeHtml(hall.hallName)}">${escapeHtml(shortHallLabel(hall, index))}</span>`
      : ""),
  ].join("");
  return `
    <tr class="content-row ${state.focused === item.uuid ? "is-focused" : ""}" data-content-row="${escapeHtml(item.uuid)}">
      <td><input type="checkbox" class="checkbox checkbox-xs" data-content-select="${escapeHtml(item.uuid)}" ${state.selected.has(item.uuid) ? "checked" : ""} aria-label="Select"></td>
      <td><span class="content-kind" style="--kind:${KIND_COLORS[kind] || "#94a3b8"}">${escapeHtml(kindLabel(kind) || "-")}</span></td>
      <td class="content-title-cell"><span class="content-title">${escapeHtml(item.title || item.uuid)}</span></td>
      <td class="content-format">${escapeHtml(formatLabel(item))}</td>
      <td class="tabular-nums">${formatDuration(item.durationSeconds)}</td>
      <td class="tabular-nums">${formatDate(item.ingestDate)}</td>
      <td><span class="content-locs">${locations}</span></td>
      <td>${renderKdmCell(item)}</td>
    </tr>
  `;
}

function renderKdmCell(item) {
  if (item.kdms.length === 0) return '<span class="text-base-content/40">-</span>';
  const now = Date.now();
  const valid = item.kdms.filter((kdm) => !kdm.validBefore || new Date(kdm.validBefore).getTime() > now);
  const missing = hasMissingKdm(item);
  return `<span class="content-kdm ${valid.length ? "is-valid" : "is-expired"} ${missing ? "is-missing" : ""}" title="${missing ? "A KDM is not yet on its hall server" : ""}">
    <i class="fas fa-key"></i> ${valid.length}/${item.kdms.length}${missing ? ' <i class="fas fa-triangle-exclamation"></i>' : ""}
  </span>`;
}

function renderDetail() {
  const panel = document.getElementById("contentDetail");
  if (!panel) return;
  const item = state.items.find((entry) => entry.uuid === state.focused);
  if (!item) {
    panel.innerHTML = '<div class="content-detail-empty"><i class="fas fa-circle-info"></i><p>Select a CPL to see its details.</p></div>';
    return;
  }
  const kind = normalizeKind(item.kind);
  const rows = [
    ["Type", `<span class="content-kind" style="--kind:${KIND_COLORS[kind] || "#94a3b8"}">${escapeHtml(kindLabel(kind) || "-")}</span>`],
    ["Duration", formatDuration(item.durationSeconds)],
    ["Format", escapeHtml(formatLabel(item) || "-")],
    ["Frame rate", escapeHtml(formatEditRate(item.editRate))],
    ["Aspect ratio", escapeHtml(item.aspectRatio || "-")],
    ["Encrypted", item.kdms.length ? "Yes (KDM)" : "No KDM on TMS"],
    ["Size", item.repository?.size ? formatBytes(item.repository.size) : "-"],
    ["Issue date", escapeHtml(formatDate(item.issueDate))],
    ["Issuer", escapeHtml(item.issuer || "-")],
    ["Ingest date", escapeHtml(formatDate(item.ingestDate, true))],
    ["UUID", `<span class="content-uuid">${escapeHtml(item.uuid)}</span>`],
  ];
  const locations = [
    { label: "TMS", present: Boolean(item.repository) },
    ...state.halls.map((hall) => ({ label: hall.hallName, present: item.halls.has(hall.hallId), offline: !hall.online })),
  ];
  panel.innerHTML = `
    <div class="content-detail-head">
      <h4>${escapeHtml(item.title || item.uuid)}</h4>
      ${item.annotation && item.annotation !== item.title ? `<p>${escapeHtml(item.annotation)}</p>` : ""}
    </div>
    <dl class="content-detail-grid">
      ${rows.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}
    </dl>
    <div class="content-detail-section">
      <h5>Status</h5>
      <div class="content-detail-locs">
        ${locations.map((loc) => `<span class="content-detail-loc ${loc.present ? "is-present" : ""} ${loc.offline ? "is-offline" : ""}">${escapeHtml(loc.label)}</span>`).join("")}
      </div>
    </div>
    <div class="content-detail-section">
      <h5>KDMs (${item.kdms.length})</h5>
      ${item.kdms.length === 0 ? '<p class="text-xs text-base-content/60">No KDM for this CPL on TMS.</p>' : `
        <ul class="content-detail-kdms">
          ${item.kdms.map((kdm) => `
            <li>
              <strong>${escapeHtml(kdm.targetHall?.hallName || kdm.targetDeviceCode || "Unknown server")}</strong>
              <span>${escapeHtml(formatDate(kdm.validAfter, true))} → ${escapeHtml(formatDate(kdm.validBefore, true))}</span>
              <em class="${kdmStateClass(kdm)}">${escapeHtml(kdmStateLabel(kdm))}</em>
            </li>`).join("")}
        </ul>`}
    </div>
    <div class="content-detail-actions">
      ${item.repository ? '<button type="button" class="btn btn-sm btn-primary" data-detail-action="transfer"><i class="fas fa-truck-fast"></i> Transfer</button>' : ""}
      ${item.kdms.length ? '<button type="button" class="btn btn-sm" data-detail-action="import-kdm"><i class="fas fa-key"></i> Send KDMs</button>' : ""}
    </div>
  `;
}

function renderActions() {
  const selected = selectedItems();
  const onHall = state.location !== "all" && state.location !== "repository";
  const set = (action, enabled) => {
    const button = document.querySelector(`[data-content-action="${action}"]`);
    if (button) button.disabled = !enabled;
  };
  set("transfer", selected.some((item) => item.repository));
  set("import-kdm", selected.some((item) => item.kdms.length > 0));
  set("create-show", onHall);
  set("delete", onHall && selected.some((item) => item.halls.has(state.location)));
  const info = document.getElementById("contentSelectionInfo");
  if (info) info.textContent = selected.length ? `${selected.length} selected` : "";
}

function renderTransfers() {
  const tasks = allTasks();
  const active = tasks.filter((task) => ACTIVE_TASK_STATUSES.has(task.status));
  const badge = document.getElementById("contentActiveTransfers");
  if (badge) {
    badge.textContent = String(active.length);
    badge.classList.toggle("hidden", active.length === 0);
  }
  const body = document.getElementById("transferGridBody");
  if (!body) return;
  const filter = document.getElementById("transferFilter")?.value || "active";
  const list = tasks.filter((task) => {
    if (filter === "active") return ACTIVE_TASK_STATUSES.has(task.status);
    if (filter === "failed") return task.status === "failed" || task.status === "cancelled";
    if (filter === "complete") return task.status === "complete";
    return true;
  });
  if (list.length === 0) {
    body.innerHTML = `<tr><td colspan="7" class="content-empty">${filter === "active" ? "No transfer running." : "No transfers."}</td></tr>`;
    return;
  }
  body.innerHTML = list.map((task) => {
    const percent = task.totalSize ? Math.min(100, Math.round(((task.transferredSize || 0) / task.totalSize) * 100)) : (task.status === "complete" ? 100 : 0);
    const cancellable = ACTIVE_TASK_STATUSES.has(task.status);
    const error = (task.errorList || [])[0];
    return `
      <tr>
        <td class="content-title-cell"><span class="content-title">${escapeHtml(task.assetTitle || task.assetId)}</span>
          ${error ? `<div class="text-xs text-error">${escapeHtml(error.message || error.description || JSON.stringify(error))}</div>` : ""}</td>
        <td>${task.kind === "kdm" ? '<span class="badge badge-sm badge-warning">KDM</span>' : '<span class="badge badge-sm badge-info">DCP</span>'}</td>
        <td>${escapeHtml(task.hallName || task.hallId)}</td>
        <td><span class="badge badge-sm ${taskBadgeClass(task.status)}">${escapeHtml(task.status)}</span></td>
        <td>
          <div class="content-progress"><span style="width:${percent}%"></span></div>
          <div class="text-xs text-base-content/60">${percent}%${task.totalSize ? ` · ${formatBytes(task.transferredSize || 0)} / ${formatBytes(task.totalSize)}` : ""}</div>
        </td>
        <td class="tabular-nums">${escapeHtml(formatDate(task.createdAt, true))}</td>
        <td>${cancellable && task.kind === "dcp" ? `<button type="button" class="btn btn-xs btn-ghost" data-cancel-task="${escapeHtml(task.id)}">Cancel</button>` : ""}</td>
      </tr>
    `;
  }).join("");
}

function allTasks() {
  return [
    ...state.dcpTasks.map((task) => ({ ...task, kind: "dcp" })),
    ...state.kdmTasks.map((task) => ({ ...task, kind: "kdm" })),
  ].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

// ── Events ──

function bindEvents() {
  const root = document.getElementById("contentPageRoot");
  if (!root || root.dataset.bound === "true") return;
  root.dataset.bound = "true";

  root.addEventListener("click", (event) => {
    const target = event.target.closest("[data-content-view], [data-content-location], [data-content-action], [data-content-page], [data-sort], [data-detail-action], [data-cancel-task], [data-content-row]");
    if (!target) return;
    if (target.dataset.contentView) return void switchView(target.dataset.contentView);
    if (target.dataset.contentLocation) {
      state.location = target.dataset.contentLocation;
      state.page = 0;
      state.selected.clear();
      return renderAll();
    }
    if (target.dataset.contentAction) return void runAction(target.dataset.contentAction);
    if (target.dataset.contentPage) return changePage(target.dataset.contentPage);
    if (target.dataset.sort) {
      state.sort = { key: target.dataset.sort, dir: state.sort.key === target.dataset.sort ? -state.sort.dir : 1 };
      return renderGrid();
    }
    if (target.dataset.detailAction) {
      state.selected = new Set([state.focused]);
      renderGrid();
      return void runAction(target.dataset.detailAction);
    }
    if (target.dataset.cancelTask) return void cancelTask(target.dataset.cancelTask);
    if (target.dataset.contentRow && !event.target.closest("input")) {
      state.focused = target.dataset.contentRow;
      document.querySelectorAll(".content-row.is-focused").forEach((row) => row.classList.remove("is-focused"));
      target.classList.add("is-focused");
      renderDetail();
    }
  });

  root.addEventListener("change", (event) => {
    const input = event.target;
    if (input.dataset?.contentSelect) {
      if (input.checked) state.selected.add(input.dataset.contentSelect);
      else state.selected.delete(input.dataset.contentSelect);
      renderActions();
      return;
    }
    if (input.id === "contentSelectAll") {
      const items = visibleItems().slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
      for (const item of items) {
        if (input.checked) state.selected.add(item.uuid);
        else state.selected.delete(item.uuid);
      }
      renderGrid();
      renderActions();
      return;
    }
    if (input.id === "contentTypeFilter") { state.kind = input.value; state.page = 0; return renderGrid(); }
    if (input.id === "contentKeyFilter") { state.keyFilter = input.value; state.page = 0; return renderGrid(); }
    if (input.id === "transferFilter") return renderTransfers();
    if (input.id === "contentKdmFile") return void uploadKdms(input);
  });

  document.getElementById("contentSearch")?.addEventListener("input", (event) => {
    state.search = event.target.value;
    state.page = 0;
    renderGrid();
  });
  document.getElementById("contentClearFilters")?.addEventListener("click", () => {
    state.search = "";
    state.kind = "";
    state.keyFilter = "";
    state.page = 0;
    document.getElementById("contentSearch").value = "";
    document.getElementById("contentTypeFilter").value = "";
    document.getElementById("contentKeyFilter").value = "";
    renderGrid();
  });
  document.getElementById("contentRefresh")?.addEventListener("click", () => void loadAll());

  const modal = document.getElementById("contentTransferModal");
  modal?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-content-modal]");
    if (!button) return;
    if (button.dataset.contentModal === "cancel") modal.close();
    else void confirmModal(button);
  });
}

async function switchView(view) {
  const previous = state.view;
  state.view = view;
  document.querySelectorAll("[data-content-view]").forEach((tab) => tab.classList.toggle("is-active", tab.dataset.contentView === view));
  document.getElementById("contentView")?.classList.toggle("hidden", view !== "content");
  document.getElementById("storageView")?.classList.toggle("hidden", true);
  document.getElementById("contentStorageView")?.classList.toggle("hidden", view !== "storage");
  document.getElementById("transferView")?.classList.toggle("hidden", view !== "transfers");
  if (view === "transfers") void refreshTasks();
  if (view === "storage") {
    await ensureStorageView();
    state.storageDirty = true;
  }
  // Packages may have been uploaded or sent to halls from TMS Storage: reload the grid.
  if (view === "content" && previous === "storage" && state.storageDirty) {
    state.storageDirty = false;
    void loadAll();
  }
}

async function ensureStorageView() {
  const container = document.getElementById("contentStorageView");
  if (!container || state.storageLoaded) return;
  container.innerHTML = '<div class="content-empty"><span class="loading loading-spinner loading-sm"></span> Loading TMS storage...</div>';
  try {
    const response = await fetch("./pages/dcp.html", { cache: "no-cache" });
    if (!response.ok) throw new Error("Failed to load TMS storage view");
    container.innerHTML = await response.text();
    state.storageLoaded = true;
    await initDcpPage();
  } catch (error) {
    container.innerHTML = `<div class="alert alert-error"><i class="fas fa-circle-xmark"></i><span>${escapeHtml(errorText(error, "Failed to load TMS storage."))}</span></div>`;
  }
}

function renderStorageUsage() {
  const node = document.getElementById("contentStorageUsage");
  const capacity = state.repositoryCapacity;
  if (!node) return;
  const used = Number(capacity?.usedSpace);
  const total = Number(capacity?.totalSpace);
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    node.textContent = "";
    return;
  }
  const percent = Math.round((used / total) * 100);
  const free = Number(capacity?.availableSpace ?? capacity?.freeSpace ?? total - used);
  node.innerHTML = `<i class="fas fa-hard-drive"></i> TMS storage: ${formatBytes(used)} / ${formatBytes(total)} used (${percent}%) · ${formatBytes(free)} free`;
}

function changePage(direction) {
  const pages = Math.max(1, Math.ceil(visibleItems().length / PAGE_SIZE));
  if (direction === "first") state.page = 0;
  if (direction === "prev") state.page = Math.max(0, state.page - 1);
  if (direction === "next") state.page = Math.min(pages - 1, state.page + 1);
  if (direction === "last") state.page = pages - 1;
  renderGrid();
}

function selectedItems() {
  return state.items.filter((item) => state.selected.has(item.uuid));
}

// ── Actions ──

async function runAction(action) {
  const items = selectedItems();
  if (action === "transfer") return openHallModal("transfer", items.filter((item) => item.repository));
  if (action === "import-kdm") return sendKdms(items);
  if (action === "delete") return openHallModal("delete", items.filter((item) => item.halls.has(state.location)));
  if (action === "upload-dcp") {
    await switchView("storage");
    document.getElementById("dcpUploadTrigger")?.click();
    return;
  }
  if (action === "create-show") {
    window.location.hash = `#/hall-playlists/${encodeURIComponent(state.location)}`;
  }
}

function openHallModal(kind, items) {
  if (items.length === 0) return;
  const modal = document.getElementById("contentTransferModal");
  state.modal = { kind, items };
  const title = document.getElementById("contentModalTitle");
  const summary = document.getElementById("contentModalSummary");
  const halls = document.getElementById("contentModalHalls");
  const confirm = modal.querySelector('[data-content-modal="confirm"]');
  if (kind === "transfer") {
    title.textContent = "Transfer to halls";
    summary.textContent = `${items.length} CPL from TMS. Halls that already have a CPL skip it.`;
    halls.innerHTML = state.halls.map((hall) => {
      const missing = items.filter((item) => !item.halls.has(hall.hallId)).length;
      return `
        <label class="content-modal-hall ${hall.online ? "" : "is-offline"}">
          <input type="checkbox" class="checkbox checkbox-sm" value="${escapeHtml(hall.hallId)}" ${hall.online && missing ? "checked" : ""} ${hall.online ? "" : "disabled"}>
          <span>${escapeHtml(hall.hallName)}</span>
          <em>${hall.online ? (missing ? `${missing} to send` : "already has all") : "offline"}</em>
        </label>`;
    }).join("");
    confirm.className = "btn btn-primary";
    confirm.textContent = "Start transfer";
  } else {
    const hall = state.halls.find((entry) => entry.hallId === state.location);
    title.textContent = `Delete from ${hall?.hallName || "hall"}`;
    summary.textContent = "These CPLs will be deleted from the server's storage. The copy on TMS is kept.";
    halls.innerHTML = `<ul class="content-modal-list">${items.map((item) => `<li>${escapeHtml(item.title || item.uuid)}</li>`).join("")}</ul>`;
    confirm.className = "btn btn-error";
    confirm.textContent = `Delete ${items.length}`;
  }
  confirm.disabled = false;
  modal.showModal();
}

async function confirmModal(button) {
  const modal = document.getElementById("contentTransferModal");
  const { kind, items } = state.modal || {};
  if (!kind) return;
  button.disabled = true;
  try {
    if (kind === "transfer") {
      const hallIds = [...modal.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
      if (hallIds.length === 0) {
        toast.warning("Select at least one hall.");
        button.disabled = false;
        return;
      }
      const toSend = items.filter((item) => hallIds.some((hallId) => !item.halls.has(hallId)));
      const payload = await apiPost("/api/dcp/ingest", {
        items: toSend.map((item) => ({ packageId: item.repository.packageId, cplUuid: item.uuid })),
        hallIds,
      });
      state.dcpTasks = Array.isArray(payload.tasks) ? payload.tasks : state.dcpTasks;
      const failed = Array.isArray(payload.failed) ? payload.failed : [];
      const imported = Array.isArray(payload.imported) ? payload.imported : [];
      if (failed.length) toast.warning(`Started ${imported.length} transfers, ${failed.length} failed: ${failed[0]?.error || ""}`);
      else toast.success(`Started ${imported.length} transfers.`);
      modal.close();
      state.selected.clear();
      void switchView("transfers");
      renderAll();
    } else {
      let done = 0;
      for (const item of items) {
        try {
          await apiPost(`/api/runtime/halls/${encodeURIComponent(state.location)}/cpls/${encodeURIComponent(item.uuid)}/delete`, { title: item.title });
          done += 1;
        } catch (error) {
          toast.error(`${item.title || item.uuid}: ${errorText(error, "delete failed")}`);
        }
      }
      if (done) toast.success(`Deleted ${done} CPL from the server.`);
      modal.close();
      state.selected.clear();
      await loadAll();
    }
  } catch (error) {
    toast.error(errorText(error, "Action failed."));
    button.disabled = false;
  }
}

async function sendKdms(items) {
  const ids = items.flatMap((item) => item.kdms)
    .filter((kdm) => kdm.targetHall?.online && kdm.targetHall?.existingKdmStatus !== "present")
    .map((kdm) => kdm.id);
  if (ids.length === 0) {
    toast.warning("Every KDM is already on its hall, or its hall is offline / unknown.");
    return;
  }
  try {
    const payload = await apiPost("/api/kdm/batch-import", { ids });
    state.kdmTasks = Array.isArray(payload.tasks) ? payload.tasks : state.kdmTasks;
    toast.success(`Sending ${ids.length} KDM to their halls.`);
    await loadKdms();
    renderAll();
  } catch (error) {
    toast.error(errorText(error, "Failed to send KDMs."));
  }
}

async function uploadKdms(input) {
  const files = [...(input.files || [])];
  input.value = "";
  if (files.length === 0) return;
  let uploaded = 0;
  for (const file of files) {
    try {
      const zip = file.name.toLowerCase().endsWith(".zip");
      const content = zip ? await readAsBase64(file) : await file.text();
      const payload = await apiPost("/api/kdm/upload", { files: [{ name: file.name, content, encoding: zip ? "base64" : "text" }] });
      const rejected = Array.isArray(payload.rejected) ? payload.rejected : [];
      if (rejected.length) throw new Error(rejected[0].error || "KDM rejected");
      uploaded += Array.isArray(payload.uploaded) ? payload.uploaded.length : 1;
    } catch (error) {
      toast.error(`${file.name}: ${errorText(error, "upload failed")}`);
    }
  }
  if (uploaded) toast.success(`Uploaded ${uploaded} KDM to TMS.`);
  await loadKdms();
  renderAll();
}

async function loadKdms() {
  const kdm = await apiGet("/api/kdm/assets").catch(() => null);
  if (!kdm) return;
  state.kdms = Array.isArray(kdm.assets) ? kdm.assets : state.kdms;
  state.kdmTasks = Array.isArray(kdm.tasks) ? kdm.tasks : state.kdmTasks;
  for (const item of state.items) item.kdms = [];
  const byUuid = new Map(state.items.map((item) => [item.uuid, item]));
  for (const asset of state.kdms) {
    const item = byUuid.get(normalizeUuid(asset.compositionPlaylistId || ""));
    if (item) item.kdms.push(asset);
  }
}

async function cancelTask(taskId) {
  try {
    const payload = await apiPost(`/api/dcp/ingest-tasks/${encodeURIComponent(taskId)}/cancel`, {});
    state.dcpTasks = Array.isArray(payload.tasks) ? payload.tasks : state.dcpTasks;
    toast.success("Transfer cancelled.");
    renderTransfers();
  } catch (error) {
    toast.error(errorText(error, "Failed to cancel."));
  }
}

function startTransferPolling() {
  if (state.transferTimer) window.clearInterval(state.transferTimer);
  state.transferTimer = window.setInterval(() => {
    if (state.view === "transfers" || allTasks().some((task) => ACTIVE_TASK_STATUSES.has(task.status))) {
      void refreshTasks();
    }
  }, TRANSFER_REFRESH_MS);
}

async function refreshTasks() {
  const [dcp, kdm] = await Promise.all([
    apiGet("/api/dcp/ingest-tasks").catch(() => null),
    apiGet("/api/kdm/ingest-tasks").catch(() => null),
  ]);
  if (dcp?.tasks) state.dcpTasks = dcp.tasks;
  if (kdm?.tasks) state.kdmTasks = kdm.tasks;
  renderTransfers();
}

// ── Helpers ──

function normalizeUuid(value) {
  return String(value || "").trim().toLowerCase().replace(/^urn:uuid:/, "");
}

function normalizeKind(value) {
  return String(value || "").trim().toLowerCase();
}

function kindLabel(kind) {
  if (!kind) return "";
  if (kind === "psa") return "PSA";
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function shortHallLabel(hall, index) {
  const match = /(\d+)\s*$/.exec(hall.hallName || "");
  return match ? match[1] : String(index + 1);
}

function formatLabel(item) {
  const parts = [];
  if (item.is3D) parts.push("3D");
  else if (item.is3D === false) parts.push("2D");
  if (item.resolution) parts.push(item.resolution);
  if (item.aspectRatio) parts.push(item.aspectRatio);
  if (Array.isArray(item.formatTags)) {
    for (const tag of item.formatTags) if (!parts.includes(tag)) parts.push(tag);
  }
  return parts.slice(0, 4).join(" · ");
}

function formatEditRate(value) {
  if (!value) return "-";
  const [num, den] = String(value).split(/\s+/).map(Number);
  return den ? String(Math.round((num / den) * 100) / 100) : String(value);
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "-";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (number) => String(number).padStart(2, "0");
  return hours ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

function formatDate(value, withTime = false) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (number) => String(number).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "-";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function kdmStateLabel(kdm) {
  const now = Date.now();
  if (kdm.validBefore && new Date(kdm.validBefore).getTime() < now) return "Expired";
  if (kdm.validAfter && new Date(kdm.validAfter).getTime() > now) return "Not yet valid";
  const status = kdm.targetHall?.existingKdmStatus;
  if (!kdm.targetHall) return "No matching hall";
  if (!kdm.targetHall.online) return "Hall offline";
  if (status === "present") return "On server";
  if (status === "absent") return "Not on server";
  return "Valid";
}

function kdmStateClass(kdm) {
  const label = kdmStateLabel(kdm);
  if (label === "On server" || label === "Valid") return "is-ok";
  if (label === "Expired") return "is-bad";
  return "is-warn";
}

function taskBadgeClass(status) {
  if (status === "complete") return "badge-success";
  if (status === "failed") return "badge-error";
  if (status === "cancelled" || status === "removed") return "badge-ghost";
  if (status === "running") return "badge-info";
  return "badge-warning";
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function showStatus(message) {
  const node = document.getElementById("contentStatus");
  if (!node) return;
  node.classList.remove("hidden");
  node.querySelector("span").textContent = message;
}

function hideStatus() {
  document.getElementById("contentStatus")?.classList.add("hidden");
}

function errorText(error, fallback) {
  return error instanceof Error ? error.message : fallback;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
