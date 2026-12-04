import { apiGet, apiPost } from "../api.js";
import { toast } from "../toast.js";

const dcpState = {
  packages: [],
  cpls: [],
  halls: [],
  tasks: [],
  repositoryCapacity: null,
  uploadQueue: [],
  uploading: false,
  loading: false,
  activeTab: "assets",
  filters: {
    query: "",
    status: "all",
  },
  taskRefreshTimer: null,
  detailModal: {
    open: false,
    item: null,
  },
  importModal: {
    open: false,
    loading: false,
    submitting: false,
    items: [],
    selectedKeys: new Set(),
    check: null,
    checkRequestId: 0,
    selectedHallIds: new Set(),
    error: "",
  },
};

export async function initDcpPage() {
  bindDcpEvents();
  await refreshDcpAssets();
}

export function disposeDcpPage() {
  if (dcpState.taskRefreshTimer) {
    window.clearInterval(dcpState.taskRefreshTimer);
    dcpState.taskRefreshTimer = null;
  }
}

function bindDcpEvents() {
  const uploadTrigger = document.getElementById("dcpUploadTrigger");
  const uploadInput = document.getElementById("dcpUploadInput");
  const uploadAdd = document.getElementById("dcpUploadAdd");
  const uploadClear = document.getElementById("dcpUploadClear");
  const uploadCancel = document.getElementById("dcpUploadCancel");
  const uploadClose = document.getElementById("dcpUploadClose");
  const uploadBackdrop = document.getElementById("dcpUploadBackdrop");
  const uploadConfirm = document.getElementById("dcpUploadConfirm");
  const refreshButton = document.getElementById("dcpRefreshButton");
  const cplTableBody = document.getElementById("dcpCplTableBody");
  const taskTableBody = document.getElementById("dcpTaskTableBody");
  const query = document.getElementById("dcpFilterQuery");
  const status = document.getElementById("dcpFilterStatus");
  const batchImport = document.getElementById("dcpBatchImport");
  const importVersionList = document.getElementById("dcpImportVersionList");
  const importHallList = document.getElementById("dcpImportHallList");
  const importClose = document.getElementById("dcpImportClose");
  const importCancel = document.getElementById("dcpImportCancel");
  const importBackdrop = document.getElementById("dcpImportBackdrop");
  const importRefresh = document.getElementById("dcpImportRefresh");
  const importConfirm = document.getElementById("dcpImportConfirm");
  const detailClose = document.getElementById("dcpDetailClose");
  const detailDone = document.getElementById("dcpDetailDone");
  const detailBackdrop = document.getElementById("dcpDetailBackdrop");
  const tabButtons = document.querySelectorAll("[data-dcp-tab]");
  const shell = document.querySelector(".dcp-shell");

  for (const button of [uploadTrigger, uploadAdd]) {
    if (button && button.dataset.bound !== "true") {
      button.dataset.bound = "true";
      button.addEventListener("click", () => uploadInput?.click());
    }
  }

  if (uploadInput && uploadInput.dataset.bound !== "true") {
    uploadInput.dataset.bound = "true";
    uploadInput.addEventListener("change", () => {
      if (uploadInput.files?.length) {
        addFilesToUploadQueue(uploadInput.files);
        openUploadModal();
      }
      uploadInput.value = "";
    });
  }

  if (uploadClear && uploadClear.dataset.bound !== "true") {
    uploadClear.dataset.bound = "true";
    uploadClear.addEventListener("click", () => {
      if (dcpState.uploading) return;
      dcpState.uploadQueue = [];
      renderUploadQueue();
    });
  }

  for (const closeButton of [uploadCancel, uploadClose, uploadBackdrop]) {
    if (!closeButton || closeButton.dataset.bound === "true") continue;
    closeButton.dataset.bound = "true";
    closeButton.addEventListener("click", (event) => {
      event.preventDefault();
      closeUploadModal();
    });
  }

  if (uploadConfirm && uploadConfirm.dataset.bound !== "true") {
    uploadConfirm.dataset.bound = "true";
    uploadConfirm.addEventListener("click", () => {
      void uploadQueuedDcps();
    });
  }

  if (refreshButton && refreshButton.dataset.bound !== "true") {
    refreshButton.dataset.bound = "true";
    refreshButton.addEventListener("click", () => {
      void refreshDcpAssets();
    });
  }

  if (cplTableBody && cplTableBody.dataset.bound !== "true") {
    cplTableBody.dataset.bound = "true";
    cplTableBody.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const importButton = target?.closest("[data-dcp-import]");
      if (importButton instanceof HTMLButtonElement) {
        const dcpPackage = getPackageById(importButton.dataset.dcpImport || "");
        const items = getPackageImportItems(dcpPackage);
        void openImportModal(items, []);
        return;
      }
      const detailButton = target?.closest("[data-dcp-detail]");
      if (detailButton instanceof HTMLButtonElement) {
        openDetailModal(detailButton.dataset.dcpDetail || "");
      }
    });
  }

  if (taskTableBody && taskTableBody.dataset.bound !== "true") {
    taskTableBody.dataset.bound = "true";
    taskTableBody.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const cancelButton = target?.closest("[data-dcp-task-cancel]");
      if (cancelButton instanceof HTMLButtonElement) {
        void cancelDcpTask(cancelButton.dataset.dcpTaskCancel || "", cancelButton);
      }
    });
  }

  if (query && query.dataset.bound !== "true") {
    query.dataset.bound = "true";
    query.addEventListener("input", () => {
      dcpState.filters.query = query.value.trim();
      renderDcpTables();
    });
  }

  if (status && status.dataset.bound !== "true") {
    status.dataset.bound = "true";
    status.addEventListener("change", () => {
      dcpState.filters.status = status.value;
      renderDcpTables();
    });
  }

  if (batchImport && batchImport.dataset.bound !== "true") {
    batchImport.dataset.bound = "true";
    batchImport.addEventListener("click", () => {
      const items = getVisiblePackages().flatMap(getPackageImportItems);
      void openImportModal(items, []);
    });
  }

  if (importVersionList && importVersionList.dataset.bound !== "true") {
    importVersionList.dataset.bound = "true";
    importVersionList.addEventListener("change", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const checkbox = target?.closest("[data-dcp-import-version]");
      if (!(checkbox instanceof HTMLInputElement)) return;
      if (checkbox.checked) {
        dcpState.importModal.selectedKeys.add(checkbox.dataset.dcpImportVersion || "");
      } else {
        dcpState.importModal.selectedKeys.delete(checkbox.dataset.dcpImportVersion || "");
      }
      void loadImportCheck();
    });
  }

  if (importHallList && importHallList.dataset.bound !== "true") {
    importHallList.dataset.bound = "true";
    importHallList.addEventListener("change", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const checkbox = target?.closest("[data-dcp-import-hall]");
      if (!(checkbox instanceof HTMLInputElement)) return;
      if (checkbox.checked) {
        dcpState.importModal.selectedHallIds.add(checkbox.dataset.dcpImportHall || "");
      } else {
        dcpState.importModal.selectedHallIds.delete(checkbox.dataset.dcpImportHall || "");
      }
      renderImportModal();
    });
  }

  for (const closeButton of [importClose, importCancel, importBackdrop]) {
    if (!closeButton || closeButton.dataset.bound === "true") continue;
    closeButton.dataset.bound = "true";
    closeButton.addEventListener("click", (event) => {
      event.preventDefault();
      closeImportModal();
    });
  }

  if (importRefresh && importRefresh.dataset.bound !== "true") {
    importRefresh.dataset.bound = "true";
    importRefresh.addEventListener("click", () => {
      void loadImportCheck();
    });
  }

  if (importConfirm && importConfirm.dataset.bound !== "true") {
    importConfirm.dataset.bound = "true";
    importConfirm.addEventListener("click", () => {
      void confirmImportSelection(importConfirm);
    });
  }

  for (const closeButton of [detailClose, detailDone, detailBackdrop]) {
    if (!closeButton || closeButton.dataset.bound === "true") continue;
    closeButton.dataset.bound = "true";
    closeButton.addEventListener("click", (event) => {
      event.preventDefault();
      closeDetailModal();
    });
  }

  for (const tabButton of tabButtons) {
    if (tabButton.dataset.bound === "true") continue;
    tabButton.dataset.bound = "true";
    tabButton.addEventListener("click", () => {
      dcpState.activeTab = tabButton.dataset.dcpTab || "assets";
      renderDcpTabs();
    });
  }

  if (shell && shell.dataset.dragBound !== "true") {
    shell.dataset.dragBound = "true";
    shell.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      shell.classList.add("is-dragging");
    });
    shell.addEventListener("dragleave", () => shell.classList.remove("is-dragging"));
    shell.addEventListener("drop", async (event) => {
      if (!event.dataTransfer?.items?.length) return;
      event.preventDefault();
      shell.classList.remove("is-dragging");
      const files = await collectDroppedFiles(event.dataTransfer.items);
      addFilesToUploadQueue(files);
      openUploadModal();
    });
  }
}

async function refreshDcpAssets() {
  dcpState.loading = true;
  renderDcpTables();
  setStatus("info", "Loading film packages and versions...");
  try {
    const payload = await apiGet("/api/dcp/assets");
    applyDcpPayload(payload);
    setStatus("success", `Loaded ${dcpState.packages.length} film packages, ${dcpState.cpls.length} film versions.`);
  } catch (error) {
    setStatus("error", error instanceof Error ? error.message : "Failed to load film packages and versions.", { toast: true });
  } finally {
    dcpState.loading = false;
    renderDcpAll();
    syncTaskPolling();
  }
}

function applyDcpPayload(payload) {
  dcpState.packages = Array.isArray(payload.packages) ? payload.packages : dcpState.packages;
  dcpState.cpls = Array.isArray(payload.cpls) ? payload.cpls : dcpState.cpls;
  dcpState.halls = Array.isArray(payload.halls) ? payload.halls : dcpState.halls;
  dcpState.tasks = Array.isArray(payload.tasks) ? payload.tasks : dcpState.tasks;
  dcpState.repositoryCapacity = payload.repositoryCapacity || dcpState.repositoryCapacity;
  pruneImportSelection();
  syncDetailSelection();
}

function addFilesToUploadQueue(fileList) {
  const files = [...fileList].filter((file) => file instanceof File);
  const grouped = groupDcpFiles(files);
  const rejected = [];
  const incoming = [];
  const existingNames = new Set(dcpState.uploadQueue.map((item) => item.packageName));

  for (const group of grouped) {
    const error = validateDcpUploadGroup(group);
    if (error) {
      rejected.push(`${group.packageName} (${error})`);
      continue;
    }
    if (existingNames.has(group.packageName)) {
      continue;
    }
    existingNames.add(group.packageName);
    incoming.push({
      id: `dcp-upload-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      ...group,
      status: "pending",
      progress: 0,
      error: "",
    });
  }

  if (incoming.length > 0) {
    dcpState.uploadQueue = [...dcpState.uploadQueue, ...incoming];
  }
  const message = incoming.length > 0
    ? `Added ${incoming.length} film packages.`
    : "No film packages can be added to the upload queue.";
  setStatus(rejected.length > 0 ? "warning" : "info", rejected.length > 0 ? `${message}${rejected.join(";")}` : message, {
    toast: true,
  });
  renderUploadQueue();
}

async function uploadQueuedDcps() {
  if (dcpState.uploading) return;
  const items = dcpState.uploadQueue.filter((item) => item.status !== "success");
  if (items.length === 0) {
    setStatus("warning", "Upload queue is empty.", { toast: true });
    return;
  }

  dcpState.uploading = true;
  let successCount = 0;
  let failedCount = 0;
  try {
    for (const item of items) {
      item.status = "uploading";
      item.progress = 0;
      item.error = "";
      renderUploadQueue();
      let uploadId = "";
      try {
        const startPayload = await apiPost("/api/dcp/upload/start", { packageName: item.packageName });
        uploadId = startPayload.upload?.uploadId || "";
        if (!uploadId) throw new Error("Failed to create upload session.");
        for (let index = 0; index < item.files.length; index += 1) {
          const fileItem = item.files[index];
          await uploadDcpFile(uploadId, fileItem.relativePath, fileItem.file);
          item.progress = Math.round(((index + 1) / item.files.length) * 100);
          renderUploadQueue();
        }
        const finishPayload = await apiPost("/api/dcp/upload/finish", { uploadId });
        applyDcpPayload(finishPayload);
        item.status = "success";
        successCount += 1;
      } catch (error) {
        item.status = "error";
        item.error = error instanceof Error ? error.message : "Film package upload failed.";
        failedCount += 1;
        if (uploadId) {
          await apiPost("/api/dcp/upload/cancel", { uploadId }).catch(() => undefined);
        }
      }
      renderDcpAll();
      renderUploadQueue();
    }
  } finally {
    dcpState.uploading = false;
    dcpState.uploadQueue = failedCount > 0
      ? dcpState.uploadQueue.filter((item) => item.status === "error")
      : [];
    renderDcpAll();
    renderUploadQueue();
    syncTaskPolling();
  }

  if (failedCount > 0) {
    setStatus("warning", `Upload complete: succeeded ${successCount} , failed ${failedCount} . Failed items were kept.`, { toast: true });
    openUploadModal();
    return;
  }
  closeUploadModal();
  setStatus("success", `Successfully uploaded ${successCount} film packages.`, { toast: true });
}

async function uploadDcpFile(uploadId, relativePath, file) {
  const query = new URLSearchParams({ uploadId, relativePath });
  const response = await fetch(`/api/dcp/upload-file?${query.toString()}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `File upload failed: ${file.name}`);
  }
}

async function openImportModal(items, preselectedItems = items) {
  const normalizedItems = items.filter((item) => item?.packageId && item?.cplUuid);
  if (normalizedItems.length === 0) {
    setStatus("warning", "No importable film versions in the current list.", { toast: true });
    return;
  }
  const validKeys = new Set(normalizedItems.map(getImportItemKey));
  const selectedKeys = new Set(
    preselectedItems
      .map((item) => getImportItemKey(item))
      .filter((key) => validKeys.has(key))
  );

  dcpState.importModal = {
    open: true,
    loading: selectedKeys.size > 0,
    submitting: false,
    items: normalizedItems,
    selectedKeys,
    check: null,
    checkRequestId: 0,
    selectedHallIds: new Set(),
    error: "",
  };
  renderImportModal();
  const modal = document.getElementById("dcpImportModal");
  if (modal instanceof HTMLDialogElement && !modal.open) {
    modal.showModal();
  }
  if (selectedKeys.size > 0) {
    await loadImportCheck();
  }
}

async function loadImportCheck() {
  const selectedItems = getSelectedImportItems();
  if (dcpState.importModal.items.length === 0) return;
  if (selectedItems.length === 0) {
    dcpState.importModal.loading = false;
    dcpState.importModal.error = "";
    dcpState.importModal.check = null;
    dcpState.importModal.checkRequestId += 1;
    dcpState.importModal.selectedHallIds.clear();
    renderImportModal();
    return;
  }
  dcpState.importModal.loading = true;
  dcpState.importModal.error = "";
  dcpState.importModal.selectedHallIds.clear();
  const requestId = dcpState.importModal.checkRequestId + 1;
  dcpState.importModal.checkRequestId = requestId;
  renderImportModal();
  try {
    const payload = await apiPost("/api/dcp/ingest-check", {
      items: selectedItems.map(toImportPayloadItem),
    });
    if (dcpState.importModal.checkRequestId !== requestId) return;
    dcpState.importModal.check = payload.check || null;
  } catch (error) {
    if (dcpState.importModal.checkRequestId !== requestId) return;
    dcpState.importModal.error = error instanceof Error ? error.message : "Failed to check hall status.";
  } finally {
    if (dcpState.importModal.checkRequestId === requestId) {
      dcpState.importModal.loading = false;
      renderImportModal();
    }
  }
}

function closeImportModal() {
  if (dcpState.importModal.submitting) return;
  dcpState.importModal.open = false;
  dcpState.importModal.items = [];
  dcpState.importModal.selectedKeys.clear();
  dcpState.importModal.check = null;
  dcpState.importModal.checkRequestId += 1;
  dcpState.importModal.selectedHallIds.clear();
  dcpState.importModal.error = "";
  const modal = document.getElementById("dcpImportModal");
  if (modal instanceof HTMLDialogElement && modal.open) {
    modal.close();
  }
}

async function confirmImportSelection(button) {
  const items = getSelectedImportItems();
  if (items.length === 0) {
    setStatus("warning", "Select the film versions to import.", { toast: true });
    return;
  }
  const hallIds = [...dcpState.importModal.selectedHallIds].filter(Boolean);
  if (hallIds.length === 0) {
    setStatus("warning", "Select an importable hall.", { toast: true });
    return;
  }
  await importCpls(items.map(toImportPayloadItem), hallIds, button);
}

async function importCpls(items, hallIds, button) {
  if (button instanceof HTMLButtonElement) {
    button.disabled = true;
  }
  dcpState.importModal.submitting = true;
  renderImportModal();
  try {
    const payload = await apiPost("/api/dcp/ingest", {
      items,
      hallIds,
    });
    applyDcpPayload(payload);
    const failed = Array.isArray(payload.failed) ? payload.failed : [];
    const imported = Array.isArray(payload.imported) ? payload.imported : [];
    if (failed.length > 0) {
      setStatus("warning", `Created ${imported.length} tasks, failed ${failed.length} . ${failed[0]?.error || ""}`, { toast: true });
    } else {
      setStatus("success", `Created ${imported.length} film version import tasks.`, { toast: true });
    }
    dcpState.activeTab = "tasks";
    dcpState.importModal.submitting = false;
    renderDcpAll();
    syncTaskPolling();
    closeImportModal();
  } catch (error) {
    setStatus("error", error instanceof Error ? error.message : "Failed to create film version import task.", { toast: true });
    await loadImportCheck().catch(() => undefined);
  } finally {
    if (dcpState.importModal.submitting) {
      dcpState.importModal.submitting = false;
    }
    if (button instanceof HTMLButtonElement) {
      button.disabled = false;
    }
    renderImportModal();
  }
}

function renderDcpAll() {
  renderDcpStats();
  renderDcpTabs();
  renderDcpTables();
  renderImportModal();
  renderDetailModal();
}

function renderDcpStats() {
  const packageBytes = dcpState.packages.reduce((total, item) => total + Number(item.size || 0), 0);
  setText("dcpStatPackages", dcpState.packages.length);
  setText("dcpStatCpls", dcpState.cpls.length);
  setText("dcpStatSize", formatCapacityPair(dcpState.repositoryCapacity));
  setText("dcpStatSizeDesc", formatDcpCapacityDesc(dcpState.repositoryCapacity, packageBytes));
  setText("dcpAssetTabCount", dcpState.packages.length);
  setText("dcpTaskTabCount", dcpState.tasks.length);
}

function renderDcpTabs() {
  const active = ["assets", "tasks"].includes(dcpState.activeTab) ? dcpState.activeTab : "assets";
  dcpState.activeTab = active;
  for (const name of ["assets", "tasks"]) {
    const panel = document.getElementById(`dcp${capitalize(name === "assets" ? "asset" : name.slice(0, -1))}Panel`);
    if (panel) panel.classList.toggle("hidden", active !== name);
  }
  document.getElementById("dcpAssetTab")?.classList.toggle("tab-active", active === "assets");
  document.getElementById("dcpTaskTab")?.classList.toggle("tab-active", active === "tasks");
}

function renderDcpTables() {
  renderPackageTable();
  renderTaskTable();
}

function renderPackageTable() {
  const body = document.getElementById("dcpCplTableBody");
  const batchImport = document.getElementById("dcpBatchImport");
  const rows = getVisiblePackages();
  const importableRows = rows.filter((dcpPackage) => getPackageImportItems(dcpPackage).length > 0);

  if (!body) return;
  if (dcpState.loading) {
    body.innerHTML = '<tr><td colspan="6" class="text-center text-base-content/60">Loading film packages...</td></tr>';
  } else if (rows.length === 0) {
    body.innerHTML = '<tr><td colspan="6" class="text-center text-base-content/60">No film packages yet. Upload a film package folder first.</td></tr>';
  } else {
    body.innerHTML = rows.map((dcpPackage) => {
      const status = getPackageStatus(dcpPackage);
      const importable = getPackageImportItems(dcpPackage).length > 0;
      const title = getPackageMovieTitle(dcpPackage);
      const versionSummary = formatPackageVersionSummary(dcpPackage);
      const infoSummary = `${Number(dcpPackage.cplCount || 0)} versions · ${Number(dcpPackage.mxfCount || 0)} MXF · ${formatBytes(dcpPackage.size)}`;
      return `
        <tr>
          <td class="dcp-mobile-card-cell" colspan="6">
            <details class="collapse collapse-arrow bg-base-100 border border-base-300">
              <summary class="collapse-title dcp-mobile-card-title">
                <div class="min-w-0">
                  <div class="dcp-mobile-card-name">${escapeHtml(title)}</div>
                  <div class="dcp-mobile-card-meta">${escapeHtml(infoSummary)}</div>
                </div>
                <span class="badge badge-sm ${status.className}">${status.label}</span>
              </summary>
              <div class="collapse-content dcp-mobile-card-content">
                <dl>
                  <div>
                    <dt>Film package</dt>
                    <dd>${escapeHtml(dcpPackage.name || "-")}</dd>
                  </div>
                  <div>
                    <dt>Version</dt>
                    <dd>${escapeHtml(versionSummary)}</dd>
                  </div>
                  <div>
                    <dt>Path</dt>
                    <dd>${escapeHtml(dcpPackage.relativePath || "-")}</dd>
                  </div>
                  ${status.message ? `
                    <div>
                      <dt>Status details</dt>
                      <dd>${escapeHtml(status.message)}</dd>
                    </div>
                  ` : ""}
                </dl>
                <div class="dcp-mobile-card-actions">
                  <button type="button" class="btn btn-sm btn-ghost gap-1" data-dcp-detail="${escapeHtml(dcpPackage.id)}">
                    <i class="fas fa-circle-info"></i>
                    Details
                  </button>
                  <button type="button" class="btn btn-sm btn-primary gap-1" data-dcp-import="${escapeHtml(dcpPackage.id)}" ${importable ? "" : "disabled"}>
                    <i class="fas fa-download"></i>
                    Import
                  </button>
                </div>
              </div>
            </details>
          </td>
          <td data-label="Film package">
            <div class="font-medium">${escapeHtml(title)}</div>
            <div class="text-xs text-base-content/55">${escapeHtml(dcpPackage.name || "")}</div>
          </td>
          <td data-label="Version">
            <div class="max-w-80 whitespace-normal text-sm">${escapeHtml(versionSummary)}</div>
          </td>
          <td data-label="Info">
            <div class="flex flex-wrap gap-1">
              <span class="badge badge-ghost badge-sm">${Number(dcpPackage.cplCount || 0)} versions</span>
              <span class="badge badge-ghost badge-sm">${Number(dcpPackage.mxfCount || 0)} MXF</span>
              <span class="badge badge-ghost badge-sm">${Number(dcpPackage.xmlCount || 0)} XML</span>
            </div>
            <div class="mt-1 text-xs text-base-content/55">${escapeHtml(dcpPackage.relativePath || "")}</div>
          </td>
          <td data-label="Size">${formatBytes(dcpPackage.size)}</td>
          <td data-label="Status">
            <span class="badge ${status.className}">${status.label}</span>
            ${status.message ? `<div class="mt-1 max-w-52 text-xs text-base-content/55">${escapeHtml(status.message)}</div>` : ""}
          </td>
          <td data-label="Actions">
            <div class="flex flex-wrap gap-2">
              <button type="button" class="btn btn-sm btn-ghost gap-1" data-dcp-detail="${escapeHtml(dcpPackage.id)}">
                <i class="fas fa-circle-info"></i>
                Details
              </button>
              <button type="button" class="btn btn-sm btn-primary gap-1" data-dcp-import="${escapeHtml(dcpPackage.id)}" ${importable ? "" : "disabled"}>
                <i class="fas fa-download"></i>
                Import
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join("");
  }

  if (batchImport instanceof HTMLButtonElement) {
    batchImport.disabled = importableRows.length === 0;
  }
  const summary = document.getElementById("dcpFilterSummary");
  if (summary) {
    const summaryText = rows.length === dcpState.packages.length
      ? `Show all ${dcpState.packages.length} film packages containing ${dcpState.cpls.length} film versions`
      : `Filtered ${rows.length} / ${dcpState.packages.length} film packages`;
    summary.textContent = summaryText;
    setText("dcpMobileFilterSummary", summaryText);
  }
}

function renderImportModal() {
  const modalState = dcpState.importModal;
  const summary = document.getElementById("dcpImportSummary");
  const versionList = document.getElementById("dcpImportVersionList");
  const list = document.getElementById("dcpImportHallList");
  const refresh = document.getElementById("dcpImportRefresh");
  const confirm = document.getElementById("dcpImportConfirm");
  const selectedItems = getSelectedImportItems();
  const selectableHalls = (modalState.check?.halls || []).filter((hall) => hall.selectable);
  const selectedCount = [...modalState.selectedHallIds].filter((hallId) =>
    selectableHalls.some((hall) => hall.hallId === hallId)
  ).length;

  if (summary) {
    if (selectedItems.length === 0) {
      summary.textContent = "Select the film versions to import.";
    } else if (modalState.loading) {
      summary.textContent = "Checking whether halls are online, already have this version and have enough free space...";
    } else if (modalState.error) {
      summary.textContent = modalState.error;
    } else if (modalState.check) {
      summary.textContent = `Selected ${selectedItems.length} versions · Needs ${formatBytes(modalState.check.requiredSize)} · ${selectableHalls.length} halls can import`;
    } else {
      summary.textContent = "Select the film versions to import.";
    }
  }

  if (refresh instanceof HTMLButtonElement) {
    refresh.disabled = modalState.loading || modalState.submitting || selectedItems.length === 0;
  }
  if (confirm instanceof HTMLButtonElement) {
    confirm.disabled = modalState.loading || modalState.submitting || selectedItems.length === 0 || selectedCount === 0;
    confirm.innerHTML = modalState.submitting
      ? '<span class="loading loading-spinner loading-xs"></span> Creating'
      : '<i class="fas fa-download"></i> Confirm import';
  }

  if (versionList) {
    if (modalState.items.length === 0) {
      versionList.innerHTML = '<div class="kdm-upload-queue-empty">No importable versions.</div>';
    } else {
      versionList.innerHTML = modalState.items.map((item) => {
        const key = getImportItemKey(item);
        const checked = modalState.selectedKeys.has(key);
        const display = getCplDisplayParts(item);
        return `
          <label class="kdm-upload-queue-item dcp-import-version-item ${modalState.submitting ? "opacity-70" : ""}">
            <div class="kdm-upload-queue-file">
              <input type="checkbox" class="checkbox checkbox-sm" data-dcp-import-version="${escapeHtml(key)}" ${checked ? "checked" : ""} ${modalState.submitting ? "disabled" : ""}>
              <span class="kdm-upload-queue-icon"><i class="fas fa-film"></i></span>
              <div class="min-w-0">
                <div class="font-medium">${escapeHtml(display.movieName)}</div>
                <div class="text-xs text-base-content/65">${escapeHtml(display.version)}</div>
                <div class="mt-1 text-xs text-base-content/55">${escapeHtml(display.detail)}</div>
              </div>
            </div>
            <div class="kdm-upload-queue-meta">
              <span class="badge badge-ghost">${formatDuration(item.durationSeconds, item.durationFrames)}</span>
            </div>
          </label>
        `;
      }).join("");
    }
  }

  if (!list) return;

  if (selectedItems.length === 0) {
    list.innerHTML = '<div class="kdm-upload-queue-empty">Select a film version to check hall status.</div>';
    return;
  }
  if (modalState.loading) {
    list.innerHTML = '<div class="kdm-upload-queue-empty"><span class="loading loading-spinner loading-sm"></span> Checking hall status...</div>';
    return;
  }
  if (modalState.error) {
    list.innerHTML = `<div class="kdm-upload-queue-empty text-error">${escapeHtml(modalState.error)}</div>`;
    return;
  }
  const halls = modalState.check?.halls || [];
  if (halls.length === 0) {
    list.innerHTML = '<div class="kdm-upload-queue-empty">No halls configured yet.</div>';
    return;
  }

  list.innerHTML = halls.map((hall) => {
    const disabled = !hall.selectable || modalState.submitting;
    const checked = modalState.selectedHallIds.has(hall.hallId) && hall.selectable;
    const status = getHallImportStatus(hall);
    return `
      <label class="kdm-upload-queue-item dcp-import-hall-item ${disabled ? "opacity-70" : ""}">
        <div class="kdm-upload-queue-file">
          <input type="checkbox" class="checkbox checkbox-sm" data-dcp-import-hall="${escapeHtml(hall.hallId)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>
          <span class="kdm-upload-queue-icon"><i class="fas ${hall.online ? "fa-server" : "fa-plug-circle-xmark"}"></i></span>
          <div class="min-w-0">
            <div class="font-medium">${escapeHtml(hall.hallName || hall.hallId)}</div>
            <div class="text-xs text-base-content/55">${escapeHtml(hall.deviceId || hall.hallId)}</div>
            <div class="mt-1 text-xs text-base-content/60">
              space ${formatBytes(hall.storage?.freeSpace)} / ${formatBytes(hall.storage?.totalSpace)}
              · Needs ${formatBytes(hall.storage?.requiredSize)}
            </div>
          </div>
        </div>
        <div class="kdm-upload-queue-meta">
          <span class="badge ${status.className}">${status.label}</span>
          ${hall.reason ? `<span class="text-xs text-base-content/60">${escapeHtml(hall.reason)}</span>` : ""}
        </div>
      </label>
    `;
  }).join("");
}

function openDetailModal(key) {
  const dcpPackage = getPackageById(key);
  if (!dcpPackage) {
    setStatus("warning", "Film package not found.", { toast: true });
    return;
  }
  dcpState.detailModal = {
    open: true,
    item: dcpPackage,
  };
  renderDetailModal();
  const modal = document.getElementById("dcpDetailModal");
  if (modal instanceof HTMLDialogElement && !modal.open) {
    modal.showModal();
  }
}

function closeDetailModal() {
  dcpState.detailModal.open = false;
  dcpState.detailModal.item = null;
  const modal = document.getElementById("dcpDetailModal");
  if (modal instanceof HTMLDialogElement && modal.open) {
    modal.close();
  }
}

function renderDetailModal() {
  const dcpPackage = dcpState.detailModal.item;
  const titleNode = document.getElementById("dcpDetailTitle");
  const summaryNode = document.getElementById("dcpDetailSummary");
  const contentNode = document.getElementById("dcpDetailContent");
  if (!contentNode) return;

  if (!dcpPackage) {
    if (titleNode) titleNode.textContent = "Film details";
    if (summaryNode) summaryNode.textContent = "Film package info and versions";
    contentNode.innerHTML = '<div class="kdm-upload-queue-empty">Select a film package.</div>';
    return;
  }

  const status = getPackageStatus(dcpPackage);
  if (titleNode) titleNode.textContent = getPackageMovieTitle(dcpPackage);
  if (summaryNode) summaryNode.textContent = `${dcpPackage.name || "Film package"} · ${Number(dcpPackage.cplCount || 0)} versions`;

  contentNode.innerHTML = `
    <section class="dcp-detail-hero">
      <div>
        <div class="text-sm text-base-content/60">Film package</div>
        <div class="mt-1 text-xl font-bold">${escapeHtml(dcpPackage.name || "-")}</div>
        <div class="mt-2 flex flex-wrap gap-1">
          <span class="badge badge-ghost badge-sm">${Number(dcpPackage.cplCount || 0)} versions</span>
          <span class="badge badge-ghost badge-sm">${formatBytes(dcpPackage.size)}</span>
          <span class="badge badge-ghost badge-sm">${Number(dcpPackage.fileCount || 0)} files</span>
        </div>
      </div>
      <div class="dcp-detail-status">
        <span class="badge ${status.className}">${status.label}</span>
        <span class="text-xs text-base-content/55">${escapeHtml(status.message || "Validation passed; ready for import checks.")}</span>
      </div>
    </section>
    <section class="dcp-detail-section">
      <h4>Film package info</h4>
      <div class="dcp-detail-grid">
        ${renderDetailItem("Film package name", dcpPackage.name)}
        ${renderDetailItem("Storage path", dcpPackage.relativePath)}
        ${renderDetailItem("Package size", formatBytes(dcpPackage.size))}
        ${renderDetailItem("Versions in package", dcpPackage.cplCount ? `${dcpPackage.cplCount}` : "")}
        ${renderDetailItem("File stats", formatPackageFileSummary(dcpPackage))}
        ${renderDetailItem("ASSETMAP", dcpPackage.assetMapPath)}
        ${renderDetailItem("VOLINDEX", dcpPackage.volumeIndexPath)}
        ${renderDetailItem("Updated at", formatFullDateTime(dcpPackage.updatedAt))}
        ${renderDetailItem("Validation result", formatValidationMessages(dcpPackage.validationMessages))}
      </div>
    </section>
    <section class="dcp-detail-section">
      <h4>Film versions in package</h4>
      <div class="dcp-detail-version-list">
        ${renderPackageVersions(dcpPackage)}
      </div>
    </section>
    <section class="dcp-detail-section">
      <h4>Packing list</h4>
      <div class="dcp-detail-grid">
        ${renderPackagePkls(dcpPackage)}
      </div>
    </section>
  `;
}

function getHallImportStatus(hall) {
  if (!hall.online) return { label: "Offline", className: "badge-warning" };
  if (hall.reason?.includes("already has")) return { label: "Already exists", className: "badge-info" };
  if (hall.reason?.includes("space")) return { label: "Not enough space", className: "badge-error" };
  if (!hall.selectable) return { label: "Not importable", className: "badge-error" };
  return { label: "Importable", className: "badge-success" };
}

function renderTaskTable() {
  const body = document.getElementById("dcpTaskTableBody");
  if (!body) return;
  if (dcpState.tasks.length === 0) {
    body.innerHTML = '<tr><td colspan="7" class="text-center text-base-content/60">No film version import tasks.</td></tr>';
    return;
  }
  body.innerHTML = dcpState.tasks.map((task) => {
    const status = getTaskStatus(task);
    const canCancel = isCancellableTaskStatus(task.status);
    return `
      <tr>
        <td data-label="Content">
          <div class="font-medium">${escapeHtml(task.assetTitle || task.assetId || "-")}</div>
          <div class="text-xs text-base-content/55">${escapeHtml(task.metadata?.packageName || task.metadata?.packageRelativePath || "")}</div>
        </td>
        <td data-label="Hall">${escapeHtml(task.hallName || task.hallId || "-")}</td>
        <td data-label="Status"><span class="badge ${status.className}">${status.label}</span>${formatTaskError(task)}</td>
        <td data-label="Progress">${formatTaskProgress(task)}</td>
        <td data-label="Task ID" class="text-xs">${escapeHtml(task.ingestUuid || "-")}</td>
        <td data-label="Updated at">${formatDateTime(task.updatedAt || task.createdAt)}</td>
        <td data-label="Actions">
          ${canCancel
            ? `<button type="button" class="btn btn-sm btn-ghost gap-1" data-dcp-task-cancel="${escapeHtml(task.id || "")}">
                <i class="fas fa-ban"></i>
                Cancel
              </button>`
            : '<span class="text-sm text-base-content/45">-</span>'}
        </td>
      </tr>
    `;
  }).join("");
}

function renderUploadQueue() {
  const list = document.getElementById("dcpUploadQueueList");
  const summary = document.getElementById("dcpUploadSummary");
  const confirm = document.getElementById("dcpUploadConfirm");
  if (summary) {
    const pending = dcpState.uploadQueue.filter((item) => item.status !== "success").length;
    summary.textContent = pending > 0 ? `${pending} film packages waiting to upload` : "No folders waiting to upload";
  }
  if (confirm instanceof HTMLButtonElement) {
    confirm.disabled = dcpState.uploading || dcpState.uploadQueue.filter((item) => item.status !== "success").length === 0;
  }
  if (!list) return;
  if (dcpState.uploadQueue.length === 0) {
    list.innerHTML = '<div class="kdm-upload-queue-empty">Choose a film package folder, or drag a folder onto the page.</div>';
    return;
  }
  list.innerHTML = dcpState.uploadQueue.map((item) => `
    <div class="kdm-upload-queue-item">
      <div class="kdm-upload-queue-file">
        <span class="kdm-upload-queue-icon"><i class="fas ${item.status === "error" ? "fa-triangle-exclamation" : "fa-folder"}"></i></span>
        <div class="min-w-0">
          <div class="truncate font-medium">${escapeHtml(item.packageName)}</div>
          <div class="text-xs text-base-content/55">${item.files.length} files · ${formatBytes(item.size)}</div>
          ${item.error ? `<div class="text-xs text-error">${escapeHtml(item.error)}</div>` : ""}
        </div>
      </div>
      <div class="kdm-upload-queue-meta">
        ${item.status === "uploading" ? `<progress class="progress progress-primary w-28" value="${item.progress}" max="100"></progress>` : ""}
        <span class="badge ${item.status === "success" ? "badge-success" : item.status === "error" ? "badge-error" : item.status === "uploading" ? "badge-warning" : "badge-ghost"}">${formatUploadStatus(item.status)}</span>
      </div>
    </div>
  `).join("");
}

function openUploadModal() {
  renderUploadQueue();
  const modal = document.getElementById("dcpUploadModal");
  if (modal instanceof HTMLDialogElement && !modal.open) {
    modal.showModal();
  }
}

function closeUploadModal() {
  if (dcpState.uploading) return;
  const modal = document.getElementById("dcpUploadModal");
  if (modal instanceof HTMLDialogElement && modal.open) {
    modal.close();
  }
}

function groupDcpFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const rawPath = file.webkitRelativePath || file.relativePath || file.name;
    const normalized = normalizeClientPath(rawPath);
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length < 2) continue;
    const packageName = parts[0];
    const relativePath = parts.slice(1).join("/");
    if (!groups.has(packageName)) {
      groups.set(packageName, { packageName, files: [], size: 0 });
    }
    const group = groups.get(packageName);
    group.files.push({ file, relativePath });
    group.size += file.size || 0;
  }
  return [...groups.values()];
}

function validateDcpUploadGroup(group) {
  if (!group.files.length) return "Folder is empty";
  const paths = new Set(group.files.map((item) => item.relativePath.toLowerCase()));
  if (!paths.has("assetmap")) return "Missing ASSETMAP";
  if (!paths.has("volindex")) return "Missing VOLINDEX";
  const hasXml = [...paths].some((path) => path.endsWith(".xml"));
  const hasMxf = [...paths].some((path) => path.endsWith(".mxf"));
  if (!hasXml) return "Missing PKL/CPL XML";
  if (!hasMxf) return "Missing MXF assets";
  return "";
}

async function collectDroppedFiles(items) {
  const entries = [...items]
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter(Boolean);
  const files = [];
  for (const entry of entries) {
    files.push(...await readDroppedEntry(entry, ""));
  }
  return files;
}

async function readDroppedEntry(entry, prefix) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    file.relativePath = `${prefix}${file.name}`;
    return [file];
  }
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
  const nested = await Promise.all(children.map((child) => readDroppedEntry(child, `${prefix}${entry.name}/`)));
  return nested.flat();
}

function getVisiblePackages() {
  const query = dcpState.filters.query.toLowerCase();
  const status = dcpState.filters.status;
  return [...dcpState.packages]
    .filter((dcpPackage) => {
      if (query && !getPackageSearchText(dcpPackage).includes(query)) return false;
      if (status !== "all" && String(dcpPackage.status || "ok") !== status) return false;
      return true;
    })
    .sort((left, right) => compareText(getPackageMovieTitle(left), getPackageMovieTitle(right)));
}

function getPackageSearchText(dcpPackage) {
  return [
    dcpPackage.name,
    dcpPackage.relativePath,
    ...getPackageCpls(dcpPackage).flatMap((cpl) => [
      cpl.contentTitleText,
      cpl.annotationText,
      cpl.contentKind,
      cpl.editRate,
      cpl.aspectRatio,
    ]),
  ].filter(Boolean).join(" ").toLowerCase();
}

function isCplImportable(cpl) {
  return cpl.packageStatus !== "error" && Boolean(cpl.assetMapPath && cpl.pklUuid);
}

function getCplStatus(cpl) {
  if (cpl.packageStatus === "error") {
    return { label: "Error", className: "badge-error", message: (cpl.packageValidationMessages || []).join(";") };
  }
  if (!cpl.pklUuid) {
    return { label: "Error", className: "badge-error", message: "This version is missing the packing list link needed for import." };
  }
  if (cpl.packageStatus === "warning") {
    return { label: "Has warnings", className: "badge-warning", message: (cpl.packageValidationMessages || []).join(";") };
  }
  return { label: "Importable", className: "badge-success", message: "" };
}

function getPackageStatus(dcpPackage) {
  if (dcpPackage.status === "error") {
    return { label: "Error", className: "badge-error", message: formatValidationMessages(dcpPackage.validationMessages) };
  }
  if (dcpPackage.status === "warning") {
    return { label: "Has warnings", className: "badge-warning", message: formatValidationMessages(dcpPackage.validationMessages) };
  }
  if (getPackageImportItems(dcpPackage).length === 0) {
    return { label: "Not importable", className: "badge-error", message: "This film package has no importable versions." };
  }
  return { label: "Importable", className: "badge-success", message: "" };
}

function getPackageById(packageId) {
  return dcpState.packages.find((item) => item.id === packageId || item.name === packageId) || null;
}

function getPackageCpls(dcpPackage) {
  if (!dcpPackage) return [];
  if (Array.isArray(dcpPackage.cpls)) {
    return dcpPackage.cpls.map((cpl) => ({
      ...cpl,
      packageId: dcpPackage.id,
      packageName: dcpPackage.name,
      packageRelativePath: dcpPackage.relativePath,
      packageStatus: dcpPackage.status,
      packageValidationMessages: dcpPackage.validationMessages,
      packageSize: dcpPackage.size,
      assetMapPath: dcpPackage.assetMapPath,
    }));
  }
  return dcpState.cpls.filter((cpl) => cpl.packageId === dcpPackage.id || cpl.packageName === dcpPackage.name);
}

function getPackageImportItems(dcpPackage) {
  return getPackageCpls(dcpPackage).filter(isCplImportable).map(toImportItem);
}

function getPackageMovieTitle(dcpPackage) {
  const first = getPackageCpls(dcpPackage)[0];
  return first ? getCplDisplayParts(first).movieName : dcpPackage?.name || "-";
}

function formatPackageVersionSummary(dcpPackage) {
  const cpls = getPackageCpls(dcpPackage);
  if (cpls.length === 0) return "No versions parsed";
  const versions = cpls.map((cpl) => getCplDisplayParts(cpl).version).filter(Boolean);
  const preview = versions.slice(0, 2).join(";");
  return versions.length > 2 ? `${preview} etc. ${versions.length} versions` : preview || `${cpls.length} versions`;
}

function renderPackageVersions(dcpPackage) {
  const cpls = getPackageCpls(dcpPackage);
  if (cpls.length === 0) {
    return '<div class="kdm-upload-queue-empty">No film versions parsed.</div>';
  }
  return cpls.map((cpl) => {
    const display = getCplDisplayParts(cpl);
    const status = getCplStatus(cpl);
    return `
      <article class="dcp-detail-version-item">
        <div>
          <div class="font-medium">${escapeHtml(display.version)}</div>
          <div class="mt-1 flex flex-wrap gap-1">
            ${display.badges.map((badge) => `<span class="badge badge-ghost badge-sm">${escapeHtml(badge)}</span>`).join("")}
          </div>
          <div class="mt-1 text-xs text-base-content/55">
            ${escapeHtml(formatDuration(cpl.durationSeconds, cpl.durationFrames))}
            ${cpl.durationFrames ? ` · ${escapeHtml(String(cpl.durationFrames))} frames` : ""}
            ${cpl.reelCount ? ` · ${escapeHtml(String(cpl.reelCount))} Reels` : ""}
          </div>
          <div class="mt-1 text-xs text-base-content/55">${escapeHtml(cpl.relativePath || cpl.fileName || "")}</div>
        </div>
        <div class="dcp-detail-version-meta">
          <span class="badge ${status.className}">${status.label}</span>
          ${status.message ? `<span class="text-xs text-base-content/55">${escapeHtml(status.message)}</span>` : ""}
        </div>
      </article>
    `;
  }).join("");
}

function renderPackagePkls(dcpPackage) {
  const pkls = Array.isArray(dcpPackage?.pkls) ? dcpPackage.pkls : [];
  if (pkls.length === 0) {
    return renderDetailItem("PKL", "Not parsed PKL");
  }
  return pkls.map((pkl, index) => [
    renderDetailItem(`PKL ${index + 1}`, pkl.relativePath || pkl.fileName),
    renderDetailItem("PKL UUID", pkl.uuid),
    renderDetailItem("Linked versions", pkl.cplUuids?.length ? `${pkl.cplUuids.length}` : ""),
    renderDetailItem("PKL Total size", formatBytes(pkl.totalSize)),
  ].join("")).join("");
}

function getPackageForCpl(cpl) {
  return dcpState.packages.find((item) => item.id === cpl.packageId || item.name === cpl.packageName) || null;
}

function getPklForCpl(cpl, dcpPackage = getPackageForCpl(cpl)) {
  const pkls = Array.isArray(dcpPackage?.pkls) ? dcpPackage.pkls : [];
  return pkls.find((pkl) => normalizeUuid(pkl.uuid) === normalizeUuid(cpl.pklUuid)) || null;
}

function renderDetailItem(label, value) {
  return `
    <div class="dcp-detail-item">
      <dt>${escapeHtml(label)}</dt>
      <dd>${escapeHtml(formatDetailValue(value))}</dd>
    </div>
  `;
}

function formatDetailValue(value) {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item || "").trim()).filter(Boolean);
    return items.length > 0 ? items.join(";") : "-";
  }
  const text = String(value ?? "").trim();
  return text || "-";
}

function formatPackageFileSummary(dcpPackage) {
  if (!dcpPackage) return "-";
  const parts = [
    `${Number(dcpPackage.fileCount || 0)} files`,
    `${Number(dcpPackage.xmlCount || 0)} XML`,
    `${Number(dcpPackage.mxfCount || 0)} MXF`,
    `${Number(dcpPackage.cplCount || 0)} versions`,
    `${Number(dcpPackage.pklCount || 0)}  PKL`,
  ];
  return parts.join(" · ");
}

function formatValidationMessages(messages) {
  const list = Array.isArray(messages) ? messages.filter(Boolean) : [];
  return list.length > 0 ? list.join(";") : "Passed";
}

function getTaskStatus(task) {
  const status = String(task.status || "").toLowerCase();
  if (status === "complete") return { label: "Completed", className: "badge-success" };
  if (status === "failed") return { label: "Failed", className: "badge-error" };
  if (status === "cancelled" || status === "canceled") return { label: "Cancelled", className: "badge-neutral" };
  if (status === "removed") return { label: "Removed", className: "badge-neutral" };
  if (status === "paused") return { label: "Paused", className: "badge-warning" };
  if (status === "unreachable") return { label: "Device offline", className: "badge-warning" };
  if (status === "running") return { label: "Ingesting", className: "badge-warning" };
  if (status === "queued" || status === "accepted") return { label: "Queued", className: "badge-info" };
  return { label: "Awaiting confirmation", className: "badge-ghost" };
}

function formatTaskProgress(task) {
  const transferred = Number(task.transferredSize);
  const total = Number(task.totalSize);
  if (Number.isFinite(transferred) && Number.isFinite(total) && total > 0) {
    const percent = Math.min(100, Math.round((transferred / total) * 100));
    return `
      <div class="flex min-w-36 flex-col gap-1">
        <progress class="progress progress-primary w-full" value="${percent}" max="100"></progress>
        <span class="text-xs text-base-content/60">${percent}% · ${formatBytes(transferred)} / ${formatBytes(total)}</span>
      </div>
    `;
  }
  return '<span class="text-sm text-base-content/60">Waiting for server update</span>';
}

function formatTaskError(task) {
  const errors = Array.isArray(task.errorList) ? task.errorList : [];
  if (errors.length === 0) return "";
  const text = errors.map((item) => item.description || item.code || item.assetUri).filter(Boolean).join(";");
  return text ? `<div class="text-xs text-error mt-1">${escapeHtml(text)}</div>` : "";
}

async function refreshDcpTasks() {
  try {
    const payload = await apiGet("/api/dcp/ingest-tasks");
    dcpState.tasks = Array.isArray(payload.tasks) ? payload.tasks : dcpState.tasks;
    renderDcpStats();
    renderTaskTable();
    syncTaskPolling();
  } catch {
    syncTaskPolling();
  }
}

function syncTaskPolling() {
  const hasActiveTasks = dcpState.tasks.some((task) => !isTerminalTaskStatus(task.status));
  if (hasActiveTasks && !dcpState.taskRefreshTimer) {
    dcpState.taskRefreshTimer = window.setInterval(() => {
      void refreshDcpTasks();
    }, 5000);
  }
  if (!hasActiveTasks && dcpState.taskRefreshTimer) {
    window.clearInterval(dcpState.taskRefreshTimer);
    dcpState.taskRefreshTimer = null;
  }
}

async function cancelDcpTask(taskId, button) {
  if (!taskId) return;
  const task = dcpState.tasks.find((item) => item.id === taskId);
  if (!task || !isCancellableTaskStatus(task.status)) return;

  if (button instanceof HTMLButtonElement) {
    button.disabled = true;
  }
  try {
    const payload = await apiPost(`/api/dcp/ingest-tasks/${encodeURIComponent(taskId)}/cancel`, {});
    dcpState.tasks = Array.isArray(payload.tasks) ? payload.tasks : dcpState.tasks;
    setStatus("success", "DCP import task cancelled.", { toast: true });
    renderDcpStats();
    renderTaskTable();
    syncTaskPolling();
  } catch (error) {
    setStatus("error", error instanceof Error ? error.message : "Failed to cancel DCP import task.", { toast: true });
  } finally {
    if (button instanceof HTMLButtonElement) {
      button.disabled = false;
    }
  }
}

function isTerminalTaskStatus(status) {
  return ["complete", "failed", "cancelled", "canceled", "removed"].includes(String(status || "").toLowerCase());
}

function isCancellableTaskStatus(status) {
  return !isTerminalTaskStatus(status);
}

function pruneImportSelection() {
  const valid = new Set(dcpState.cpls.map(getRowKey));
  dcpState.importModal.items = dcpState.importModal.items.filter((item) => valid.has(getImportItemKey(item)));
  for (const key of [...dcpState.importModal.selectedKeys]) {
    if (!valid.has(key)) dcpState.importModal.selectedKeys.delete(key);
  }
}

function syncDetailSelection() {
  const item = dcpState.detailModal.item;
  if (!item) return;
  const next = getPackageById(item.id || item.name) || null;
  dcpState.detailModal.item = next;
}

function getRowKey(cpl) {
  return `${cpl.packageId}||${cpl.uuid}`;
}

function toImportItem(cpl) {
  return {
    ...cpl,
    packageId: cpl.packageId,
    cplUuid: cpl.cplUuid || cpl.uuid,
  };
}

function toImportPayloadItem(item) {
  return {
    packageId: item.packageId,
    cplUuid: item.cplUuid || item.uuid,
  };
}

function getImportItemKey(item) {
  return `${item.packageId}||${item.cplUuid || item.uuid}`;
}

function getSelectedImportItems() {
  const selectedKeys = dcpState.importModal.selectedKeys || new Set();
  return dcpState.importModal.items.filter((item) => selectedKeys.has(getImportItemKey(item)));
}

function getCplTitle(cpl) {
  return cpl.contentTitleText || cpl.annotationText || cpl.fileName || cpl.uuid || "-";
}

function getCplDisplayParts(cpl) {
  const rawTitle = getCplTitle(cpl);
  const parts = rawTitle.split("_").map((part) => part.trim()).filter(Boolean);
  const movieName = parts[0] || rawTitle;
  const version = parts.length > 1
    ? parts.slice(1).join(" · ")
    : cpl.annotationText && cpl.annotationText !== rawTitle
      ? cpl.annotationText
      : cpl.packageName || "-";
  const badges = [
    cpl.contentKind,
    cpl.editRate,
    cpl.aspectRatio,
    formatBytes(cpl.requiredSize),
  ].filter((value) => value && value !== "-");
  const detailParts = [
    cpl.packageName ? `Package: ${cpl.packageName}` : "",
    cpl.reelCount ? `${cpl.reelCount} Reels` : "",
  ].filter(Boolean);
  return {
    movieName,
    version,
    badges,
    detail: detailParts.join(" · ") || "-",
  };
}

function normalizeClientPath(value) {
  return String(value || "").replaceAll("\\", "/").replace(/^\/+/, "");
}

function formatUploadStatus(status) {
  if (status === "success") return "Uploaded";
  if (status === "error") return "Failed";
  if (status === "uploading") return "Uploading";
  return "Waiting";
}

function formatDuration(seconds, frames) {
  const numeric = Number(seconds);
  if (Number.isFinite(numeric) && numeric > 0) {
    const total = Math.round(numeric);
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return `${minutes}:${String(rest).padStart(2, "0")}`;
  }
  return Number.isFinite(Number(frames)) ? `${frames} frames` : "-";
}

function formatCapacityPair(capacity) {
  if (capacity?.error) return "Read failed";
  return `${formatBytes(capacity?.usedSpace)} / ${formatBytes(capacity?.totalSpace)}`;
}

function formatDcpCapacityDesc(capacity, packageBytes) {
  if (capacity?.error) return capacity.error;
  const percent = getCapacityPercent(capacity);
  const prefix = percent === null ? "Used / total capacity" : `Used / total capacity · ${percent}%`;
  return `${prefix} · Available ${formatBytes(capacity?.availableSpace)} · DCP ${formatBytes(packageBytes)}`;
}

function getCapacityPercent(capacity) {
  const used = Number(capacity?.usedSpace);
  const total = Number(capacity?.totalSpace);
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

function formatDateTime(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatFullDateTime(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

function formatBytes(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "-";
  if (numeric < 1024) return `${numeric} B`;
  if (numeric < 1024 * 1024) return `${(numeric / 1024).toFixed(1)} KB`;
  if (numeric < 1024 * 1024 * 1024) return `${(numeric / 1024 / 1024).toFixed(1)} MB`;
  return `${(numeric / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function normalizeUuid(value) {
  return String(value || "").trim().toLowerCase().replace(/^urn:uuid:/, "");
}

function setStatus(type, message, options = {}) {
  const node = document.getElementById("dcpUploadStatus");
  if (!node) return;
  const classMap = {
    success: "alert alert-success",
    error: "alert alert-error",
    warning: "alert alert-warning",
    info: "alert alert-info",
  };
  const iconMap = {
    success: "fa-circle-check",
    error: "fa-circle-xmark",
    warning: "fa-triangle-exclamation",
    info: "fa-circle-info",
  };
  node.className = classMap[type] || classMap.info;
  node.innerHTML = `<i class="fas ${iconMap[type] || iconMap.info}"></i><span>${escapeHtml(message)}</span>`;
  if (options.toast) {
    const toastType = toast[type] ? type : "info";
    toast[toastType](message);
  }
}

function setText(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = String(value);
}

function compareText(left, right) {
  return String(left || "").localeCompare(String(right || ""), "en", { numeric: true, sensitivity: "base" });
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
