import {
  apiGet,
  apiPost,
  getActivities,
  getNotificationSummary,
  getNotifications,
  getRuntimeHalls,
  openEventStream,
  openRealtimeSocket,
} from "../api.js";
import { appState } from "../state.js";
import { disposeReadinessPanel, initReadinessPanel } from "./readiness-panel.js";

const INTERPOLATION_INTERVAL_MS = 250;
const REALTIME_RECONNECT_MS = 5_000;
const dismissedReminderStorageKey = "tms.dismissedConfigReminders";

const homeState = {
  halls: [],
  stream: null,
  realtimeSocket: null,
  realtimeReconnectTimer: null,
  realtimeActive: false,
  interpolationTimer: null,
  playbackSamples: new Map(),
  showMetaByHallId: new Map(),
  notifications: [],
  notificationSummary: null,
  activities: [],
  repositoryCapacity: null,
  configStatus: {
    settings: null,
    ticketing: null,
    notifications: null,
  },
  assetCounts: {
    kdm: null,
    dcp: null,
  },
  loading: false,
  error: "",
  lastUpdatedAt: "",
};

const homeDom = {
  root: null,
  stats: null,
  grid: null,
  empty: null,
  error: null,
  configReminders: null,
  summary: null,
  refreshButton: null,
  lastUpdated: null,
  notificationList: null,
  notificationBadge: null,
  activityTableBody: null,
};

export async function initHomePage() {
  cacheHomeDom();
  bindHomeEvents();
  await refreshHomeOverview();
  syncPlaybackSamples();
  void hydrateHomeShowMeta();
  await refreshHomeFeed();
  connectRuntimeStream();
  homeState.realtimeActive = true;
  connectRealtimeSocket();
  startInterpolationTicker();
  renderHomeOverview();
  void initReadinessPanel();
}

export function disposeHomePage() {
  homeState.stream?.close();
  homeState.stream = null;
  homeState.realtimeSocket?.close();
  homeState.realtimeSocket = null;
  homeState.realtimeActive = false;
  clearRealtimeReconnectTimer();
  stopInterpolationTicker();
  homeState.playbackSamples.clear();
  disposeReadinessPanel();
}

function cacheHomeDom() {
  homeDom.root = document.getElementById("homeOverviewPage");
  homeDom.stats = document.getElementById("homeOverviewStats");
  homeDom.grid = document.getElementById("homeOverviewGrid");
  homeDom.empty = document.getElementById("homeOverviewEmpty");
  homeDom.error = document.getElementById("homeOverviewError");
  homeDom.configReminders = document.getElementById("homeConfigReminders");
  homeDom.summary = document.getElementById("homeOverviewSummary");
  homeDom.refreshButton = document.getElementById("homeOverviewRefresh");
  homeDom.lastUpdated = document.getElementById("homeOverviewLastUpdated");
  homeDom.notificationList = document.getElementById("homeNotificationList");
  homeDom.notificationBadge = document.getElementById("homeNotificationBadge");
  homeDom.activityTableBody = document.getElementById("homeActivityTableBody");
}

function bindHomeEvents() {
  if (!homeDom.root || homeDom.root.dataset.bound === "true") {
    return;
  }

  homeDom.root.dataset.bound = "true";

  homeDom.refreshButton?.addEventListener("click", async () => {
    await withRefreshButton(async () => {
      await refreshHomeOverview(true);
      await refreshHomeFeed();
      renderHomeOverview();
    });
  });

  homeDom.grid?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }

    const card = event.target.closest("[data-hall-link]");
    if (!(card instanceof HTMLElement)) {
      return;
    }

    const href = card.dataset.hallLink;
    if (!href) {
      return;
    }

    window.location.hash = href;
  });

  homeDom.grid?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    if (!(event.target instanceof Element)) {
      return;
    }

    const card = event.target.closest("[data-hall-link]");
    if (!(card instanceof HTMLElement) || !card.dataset.hallLink) {
      return;
    }

    event.preventDefault();
    window.location.hash = card.dataset.hallLink;
  });

  homeDom.configReminders?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }

    const button = event.target.closest("[data-dismiss-config-reminder]");
    if (!(button instanceof HTMLElement)) {
      return;
    }

    event.preventDefault();
    dismissConfigReminder(button.dataset.dismissConfigReminder);
  });
}

async function refreshHomeFeed() {
  const [notifications, summary, activities] = await Promise.all([
    getNotifications({ activeOnly: true, limit: 5 }).catch(() => []),
    getNotificationSummary().catch(() => null),
    getActivities({ limit: 10 }).catch(() => []),
  ]);

  homeState.notifications = notifications;
  homeState.notificationSummary = summary;
  homeState.activities = activities;
}

async function refreshHomeOverview(force = false) {
  homeState.loading = true;
  homeState.error = "";

  try {
    const [halls, settings, ticketing, notificationSettings, kdmPayload, dcpPayload] = await Promise.all([
      getRuntimeHalls(force),
      apiGet("/api/system/settings").catch(() => null),
      apiGet("/api/system/ticketing").catch(() => null),
      apiGet("/api/external-notifications/settings").catch(() => null),
      apiGet("/api/kdm/assets").catch(() => null),
      apiGet("/api/dcp/assets").catch(() => null),
    ]);
    homeState.halls = halls;
    homeState.repositoryCapacity = settings?.repositoryCapacity || homeState.repositoryCapacity;
    homeState.configStatus = {
      settings,
      ticketing,
      notifications: notificationSettings?.settings || null,
    };
    homeState.assetCounts = {
      kdm: Array.isArray(kdmPayload?.assets) ? kdmPayload.assets.length : homeState.assetCounts.kdm,
      dcp: Array.isArray(dcpPayload?.packages) ? dcpPayload.packages.length : homeState.assetCounts.dcp,
    };
    homeState.lastUpdatedAt = new Date().toISOString();
    if (force) {
      homeState.showMetaByHallId.clear();
    }
    syncPlaybackSamples();
  } catch (error) {
    homeState.error = error instanceof Error ? error.message : "Failed to load hall status.";
  } finally {
    homeState.loading = false;
  }
}

function connectRuntimeStream() {
  homeState.stream?.close();
  homeState.stream = openEventStream("/api/runtime/stream");

  homeState.stream.addEventListener("bootstrap", (event) => {
    const payload = parseSseData(event.data);
    homeState.halls = Array.isArray(payload?.halls) ? payload.halls : [];
    homeState.lastUpdatedAt = new Date().toISOString();
    appState.runtimeHallsCache = Promise.resolve(homeState.halls);
    syncPlaybackSamples();
    void hydrateHomeShowMeta();
    renderHomeOverview();
  });

  homeState.stream.addEventListener("snapshot", (event) => {
    const record = parseSseData(event.data);
    if (!record?.registration?.hallId) {
      return;
    }

    const next = [...homeState.halls];
    const index = next.findIndex((hall) => hall.registration.hallId === record.registration.hallId);
    if (index >= 0) {
      next[index] = record;
    } else {
      next.push(record);
    }

    homeState.halls = next;
    homeState.lastUpdatedAt = new Date().toISOString();
    appState.runtimeHallsCache = Promise.resolve(homeState.halls);
    syncPlaybackSampleForHall(record);
    void hydrateHomeShowMeta([record.registration.hallId]);
    renderHomeOverview();
  });

  homeState.stream.onerror = () => {
    if (!homeState.halls.length) {
      homeState.error = "Live connection lost; waiting to reconnect.";
      renderHomeOverview();
    }
  };
}

function connectRealtimeSocket() {
  if (!homeState.realtimeActive) {
    return;
  }

  clearRealtimeReconnectTimer();
  homeState.realtimeSocket?.close();

  const socket = openRealtimeSocket();
  homeState.realtimeSocket = socket;

  socket.addEventListener("message", (event) => {
    const message = parseSseData(event.data);
    if (!message?.type) {
      return;
    }

    if (message.type === "notification") {
      mergeNotification(message.payload);
      renderHomeFeed();
      return;
    }

    if (message.type === "notification-summary") {
      homeState.notificationSummary = message.payload || null;
      renderHomeNotifications();
      return;
    }

    if (message.type === "activity") {
      mergeActivity(message.payload);
      renderHomeActivities();
    }
  });

  socket.addEventListener("close", scheduleRealtimeReconnect);
  socket.addEventListener("error", scheduleRealtimeReconnect);
}

function scheduleRealtimeReconnect() {
  if (!homeState.realtimeActive) {
    return;
  }

  if (homeState.realtimeReconnectTimer) {
    return;
  }

  homeState.realtimeReconnectTimer = window.setTimeout(() => {
    homeState.realtimeReconnectTimer = null;
    connectRealtimeSocket();
  }, REALTIME_RECONNECT_MS);
}

function clearRealtimeReconnectTimer() {
  if (homeState.realtimeReconnectTimer) {
    window.clearTimeout(homeState.realtimeReconnectTimer);
    homeState.realtimeReconnectTimer = null;
  }
}

async function withRefreshButton(action) {
  if (!homeDom.refreshButton) {
    await action();
    return;
  }

  const original = homeDom.refreshButton.innerHTML;
  homeDom.refreshButton.disabled = true;
  homeDom.refreshButton.innerHTML = '<span class="loading loading-spinner loading-sm"></span>Refreshing';

  try {
    await action();
  } catch (error) {
    homeState.error = error instanceof Error ? error.message : "Failed to refresh hall status.";
    renderHomeOverview();
  } finally {
    homeDom.refreshButton.disabled = false;
    homeDom.refreshButton.innerHTML = original;
  }
}

function renderHomeOverview() {
  renderError();
  renderConfigReminders();
  renderStats();
  renderMeta();
  renderGrid();
  renderRepositoryStorage();
  renderHomeFeed();
}

function renderConfigReminders() {
  if (!homeDom.configReminders) {
    return;
  }

  const reminders = buildConfigReminders();
  if (reminders.length === 0) {
    homeDom.configReminders.classList.add("hidden");
    homeDom.configReminders.innerHTML = "";
    return;
  }

  homeDom.configReminders.classList.remove("hidden");
  homeDom.configReminders.innerHTML = `
    <div class="home-config-reminders-head">
      <div>
        <h3><i class="fas fa-screwdriver-wrench"></i> Setup reminders</h3>
        <p>These can be configured later, but the related features will be affected.</p>
      </div>
      <span class="badge badge-warning">${reminders.length}</span>
    </div>
    <div class="home-config-reminder-list">
      ${reminders.map((item) => `
        <article class="home-config-reminder">
          <span class="home-config-reminder-icon ${escapeHtml(item.tone)}"><i class="fas ${escapeHtml(item.icon)}"></i></span>
          <a class="home-config-reminder-copy" href="${escapeHtml(item.href)}">
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(item.description)}</span>
          </a>
          ${item.dismissible ? `
            <button class="btn btn-ghost btn-xs" type="button" data-dismiss-config-reminder="${escapeHtml(item.id)}">
              Don’t remind again
            </button>
          ` : '<i class="fas fa-arrow-right"></i>'}
        </article>
      `).join("")}
    </div>
  `;
}

function buildConfigReminders() {
  const reminders = [];
  const settings = homeState.configStatus.settings;
  const ticketing = homeState.configStatus.ticketing;
  const notifications = homeState.configStatus.notifications;
  const dismissed = readDismissedConfigReminders();

  if (!ticketing?.finixx?.baseUrl) {
    reminders.push({
      title: "Ticketing system not configured",
      description: "Ticketing schedule sync, the film list and choosing halls from the ticketing system need a ticketing connection (Vista or Finixx). Halls and servers work without it.",
      href: "#/settings-ticketing",
      icon: "fa-ticket",
      tone: "is-warning",
    });
  }

  if (homeState.halls.length === 0) {
    reminders.push({
      title: "Halls and servers not connected yet",
      description: "Hall control, playlists, DCP/KDM import and automated shows require hall connections to be configured.",
      href: "#/settings-halls",
      icon: "fa-video",
      tone: "is-error",
    });
  }

  if (settings?.repositoryCapacity?.error) {
    reminders.push({
      title: "Repository not accessible",
      description: settings.repositoryCapacity.error,
      href: "#/settings-storage",
      icon: "fa-folder-tree",
      tone: "is-error",
    });
  } else if (settings?.ftp?.message) {
    reminders.push({
      title: "FTP Access address needs confirmation",
      description: settings.ftp.message,
      href: "#/settings-storage",
      icon: "fa-network-wired",
      tone: "is-warning",
    });
  }

  const enabledChannels = Array.isArray(notifications?.channels)
    ? notifications.channels.filter((channel) => channel.enabled !== false && channel.config?.sendKey)
    : [];
  if (notifications && enabledChannels.length === 0 && !dismissed.has("external-notifications")) {
    reminders.push({
      id: "external-notifications",
      title: "External notification channel not configured",
      description: "Events such as devices going offline, failed imports and schedule errors will only be kept inside the system.",
      href: "#/settings-notifications",
      icon: "fa-bell",
      tone: "is-info",
      dismissible: true,
    });
  }

  return reminders;
}

function dismissConfigReminder(id) {
  if (!id) {
    return;
  }

  const dismissed = readDismissedConfigReminders();
  dismissed.add(id);
  localStorage.setItem(dismissedReminderStorageKey, JSON.stringify([...dismissed]));
  renderConfigReminders();
}

function readDismissedConfigReminders() {
  try {
    const parsed = JSON.parse(localStorage.getItem(dismissedReminderStorageKey) || "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function renderHomeFeed() {
  renderHomeNotifications();
  renderHomeActivities();
}

function renderError() {
  if (!homeDom.error) {
    return;
  }

  if (!homeState.error) {
    homeDom.error.classList.add("hidden");
    homeDom.error.innerHTML = "";
    return;
  }

  homeDom.error.classList.remove("hidden");
  homeDom.error.innerHTML = `
    <div class="alert alert-error shadow-sm">
      <i class="fas fa-circle-xmark"></i>
      <span>${escapeHtml(homeState.error)}</span>
    </div>
  `;
}

function renderStats() {
  if (!homeDom.stats) {
    return;
  }

  const metrics = summarizeHalls(homeState.halls);
  const values = [
    `${metrics.online} / ${metrics.total || 0}`,
    metrics.playing,
    homeState.assetCounts.kdm,
    homeState.assetCounts.dcp,
  ];

  homeDom.stats.querySelectorAll(".stat-value").forEach((node, index) => {
    node.textContent = String(values[index] ?? "-");
  });
}

function renderMeta() {
  const metrics = summarizeHalls(homeState.halls);

  if (homeDom.summary) {
    homeDom.summary.textContent = metrics.total
      ? `Online ${metrics.online} , playing ${metrics.playing} , paused ${metrics.paused} , offline ${metrics.offline} , unknown ${metrics.unknown} `
      : "No runtime data";
  }

  if (homeDom.lastUpdated) {
    if (homeState.loading) {
      homeDom.lastUpdated.textContent = "Refreshing data...";
      return;
    }

    homeDom.lastUpdated.textContent = homeState.lastUpdatedAt
      ? `Last updated: ${formatDateTime(homeState.lastUpdatedAt)}`
      : "Waiting for data...";
  }
}

function renderGrid() {
  if (!homeDom.grid || !homeDom.empty) {
    return;
  }

  if (!homeState.halls.length) {
    homeDom.empty.classList.remove("hidden");
    homeDom.grid.innerHTML = "";
    return;
  }

  homeDom.empty.classList.add("hidden");
  homeDom.grid.innerHTML = homeState.halls
    .map((hall) => buildHallCard(hall))
    .join("");
}

function renderHomeNotifications() {
  if (homeDom.notificationBadge) {
    const unread = homeState.notificationSummary?.unread ?? homeState.notifications.filter((item) => item.status === "unread").length;
    homeDom.notificationBadge.textContent = String(unread);
    homeDom.notificationBadge.className = unread > 0
      ? "badge badge-error"
      : "badge badge-ghost";
  }

  if (!homeDom.notificationList) {
    return;
  }

  if (!homeState.notifications.length) {
    homeDom.notificationList.innerHTML = `
      <div class="alert alert-success">
        <i class="fas fa-circle-check"></i>
        <span class="text-sm">No notifications need attention</span>
      </div>
    `;
    return;
  }

  homeDom.notificationList.innerHTML = homeState.notifications
    .slice(0, 5)
    .map((notification) => `
      <article class="home-notification-item ${notification.status === "unread" ? "is-unread" : ""}">
        <div class="home-notification-icon ${getNotificationSeverityClass(notification.severity)}">
          <i class="fas ${getNotificationSeverityIcon(notification.severity)}"></i>
        </div>
        <div class="min-w-0">
          <div class="home-notification-title">${escapeHtml(notification.title)}</div>
          <div class="home-notification-message home-clamp-2">${escapeHtml(notification.message)}</div>
          <div class="home-notification-meta">${formatDateTime(notification.occurredAt)}</div>
        </div>
      </article>
    `)
    .join("");
}

function renderHomeActivities() {
  if (!homeDom.activityTableBody) {
    return;
  }

  if (!homeState.activities.length) {
    homeDom.activityTableBody.innerHTML = `
      <tr>
        <td colspan="4" class="text-sm text-base-content/60">No recent activity</td>
      </tr>
    `;
    return;
  }

  homeDom.activityTableBody.innerHTML = homeState.activities
    .slice(0, 10)
    .map((activity) => `
      <tr>
        <td data-label="Time" class="text-sm text-base-content/70">${formatDateTime(activity.occurredAt)}</td>
        <td data-label="Actions">
          <span class="badge badge-ghost">${escapeHtml(formatActivityAction(activity.action))}</span>
        </td>
        <td data-label="Target">
          <div class="font-medium">${escapeHtml(resolveActivityObject(activity))}</div>
          <div class="text-xs text-base-content/55">${escapeHtml(activity.actorName || activity.actorType || "-")}</div>
        </td>
        <td data-label="Status">
          <span class="badge ${activity.status === "success" ? "badge-success" : "badge-error"}">
            ${activity.status === "success" ? "Success" : "Failed"}
          </span>
          ${activity.resultMessage ? `<div class="mt-1 max-w-md text-xs text-error">${escapeHtml(activity.resultMessage)}</div>` : ""}
        </td>
      </tr>
    `)
    .join("");
}

function renderRepositoryStorage() {
  const label = document.getElementById("homeRepositoryStorageLabel");
  const value = document.getElementById("homeRepositoryStorageValue");
  const progress = document.getElementById("homeRepositoryStorageProgress");
  const desc = document.getElementById("homeRepositoryStorageDesc");
  const capacity = homeState.repositoryCapacity;

  if (label) label.textContent = "Repository capacity";
  if (!capacity) {
    if (value) value.textContent = "Reading";
    if (progress instanceof HTMLProgressElement) progress.value = 0;
    if (desc) desc.textContent = "Waiting for repository capacity data.";
    return;
  }

  if (capacity.error) {
    if (value) value.textContent = "Read failed";
    if (progress instanceof HTMLProgressElement) progress.value = 0;
    if (desc) desc.textContent = capacity.error;
    return;
  }

  const percent = getStoragePercent(capacity);
  if (value) value.textContent = `${formatStorage(capacity.usedSpace)} / ${formatStorage(capacity.totalSpace)}`;
  if (progress instanceof HTMLProgressElement) progress.value = percent;
  if (desc) {
    desc.textContent = `Used / total capacity · Available ${formatStorage(capacity.availableSpace)} · ${percent}% Used`;
  }
}

function buildHallCard(hall) {
  const hallId = hall.registration.hallId;
  const hallName = hall.registration.hallName || hallId;
  const playback = hall.snapshot.playback?.status || {};
  const showMeta = homeState.showMetaByHallId.get(hallId) || null;
  const serverInfo = hall.snapshot.serverInfo || {};
  const progress = getHomeInterpolatedPlayback(hallId, playback);
  const status = getHallStatus(hall);
  const projectorStatus = serverInfo.projectorStatus?.connectionState || "Unknown";
  const storage = serverInfo.storageInfo || {};
  const href = `#/hall-control/${encodeURIComponent(hallId)}`;

  return `
    <article
      class="card home-hall-card bg-base-100 transition hover:-translate-y-0.5 hover:shadow-xl cursor-pointer"
      data-hall-link="${escapeHtml(href)}"
      tabindex="0"
      role="link"
      aria-label="Enter ${escapeHtml(hallName)}"
    >
      <div class="card-body gap-4">
        <div class="home-hall-top">
          <div class="min-w-0 space-y-2">
            <h3 class="card-title text-xl">${escapeHtml(hallName)}</h3>
            <p class="home-clamp-2 text-sm leading-6 text-base-content/60">${escapeHtmlPreservingSpaces(resolveCurrentTitle(hall))}</p>
          </div>
          <div class="badge ${status.badgeClass}">${status.label}</div>
        </div>

        <div class="home-hall-panels">
          <div class="home-soft-panel home-progress-panel">
            <div class="home-progress-head">
              <span>Playback progress</span>
              <span class="home-progress-time" data-playback-label="${escapeHtml(hallId)}">${progress.label}</span>
            </div>
            <progress
              class="progress ${status.progressClass} w-full"
              value="${progress.value}"
              max="100"
              data-playback-progress="${escapeHtml(hallId)}"
            ></progress>
            <div class="home-cpl-inline home-clamp-2">
              <strong>${escapeHtml(resolveCplLabel(playback, showMeta))}</strong>
            </div>
          </div>
          <div class="home-device-panel">
            <div class="home-device-badges">
              <div class="badge ${getConnectivityBadgeClass(hall)} badge-outline">${getConnectivityLabel(hall)}</div>
              <div class="badge ${projectorStatus === "Connected" ? "badge-success" : "badge-ghost"} badge-outline">
                Projector ${escapeHtml(projectorStatus)}
              </div>
            </div>
            <div class="home-device-storage">Storage ${formatStorage(storage.totalSpace - storage.freeSpace)} / ${formatStorage(storage.totalSpace)}</div>
          </div>
        </div>

        <div class="home-footer card-actions justify-between items-center border-t border-base-300 pt-3 text-sm text-base-content/60">
          <span>${escapeHtml(resolveServerLabel(hall))}</span>
          <span class="home-footer-link inline-flex items-center gap-2 text-primary">
            Go to hall page
            <i class="fas fa-arrow-right"></i>
          </span>
        </div>
      </div>
    </article>
  `;
}

function mergeNotification(notification) {
  if (!notification?.id) {
    return;
  }

  const next = homeState.notifications.filter((item) => item.id !== notification.id);
  if (notification.status === "unread" || notification.status === "read") {
    next.unshift(notification);
  }
  homeState.notifications = next
    .sort((left, right) => Date.parse(right.occurredAt || "") - Date.parse(left.occurredAt || ""))
    .slice(0, 5);
}

function mergeActivity(activity) {
  if (!activity?.id) {
    return;
  }

  homeState.activities = [
    activity,
    ...homeState.activities.filter((item) => item.id !== activity.id),
  ]
    .sort((left, right) => Date.parse(right.occurredAt || "") - Date.parse(left.occurredAt || ""))
    .slice(0, 10);
}

function summarizeHalls(halls) {
  return halls.reduce((summary, hall) => {
    const playbackState = normalizePlaybackState(hall.snapshot.playback?.status?.state);
    const connectivityState = hall.snapshot.connectivity?.state;
    const isOnline = connectivityState === "online";
    const isUnknown = !connectivityState || connectivityState === "unknown";
    const projectorReady = hall.snapshot.serverInfo?.projectorStatus?.connectionState === "Connected";

    summary.total += 1;
    summary.online += isOnline ? 1 : 0;
    summary.unknown += isUnknown ? 1 : 0;
    summary.offline += !isOnline && !isUnknown ? 1 : 0;
    summary.projectorReady += projectorReady ? 1 : 0;
    summary.playing += playbackState === "PLAYING" ? 1 : 0;
    summary.paused += playbackState === "PAUSED" ? 1 : 0;

    return summary;
  }, {
    total: 0,
    online: 0,
    offline: 0,
    unknown: 0,
    projectorReady: 0,
    playing: 0,
    paused: 0,
  });
}

function getHallStatus(hall) {
  const connectivityState = hall.snapshot.connectivity?.state;
  const isOnline = connectivityState === "online";
  const projectorConnected = hall.snapshot.serverInfo?.projectorStatus?.connectionState === "Connected";
  const playback = hall.snapshot.playback?.status || {};
  const playbackState = normalizePlaybackState(playback.state);

  if (!isOnline) {
    if (!connectivityState || connectivityState === "unknown") {
      return {
        label: "Checking",
        detail: "Waiting for server heartbeat",
        badgeClass: "badge-warning",
        progressClass: "progress-warning",
      };
    }

    return {
      label: "Offline",
      detail: hall.snapshot.connectivity?.probePhase === "slowRetry"
        ? "Server heartbeat lost"
        : "Auto-detecting in the background",
      badgeClass: "badge-error",
      progressClass: "progress-error",
    };
  }

  if (!projectorConnected) {
    return {
      label: "To check",
      detail: "Projector not connected",
      badgeClass: "badge-warning",
      progressClass: "progress-warning",
    };
  }

  if (playbackState === "PLAYING") {
    return {
      label: "Playing",
      detail: "Playing current content",
      badgeClass: "badge-success",
      progressClass: "progress-success",
    };
  }

  if (playbackState === "PAUSED") {
    return {
      label: "Paused",
      detail: "Playback paused",
      badgeClass: "badge-warning",
      progressClass: "progress-warning",
    };
  }

  if (playback.showUuid || playback.showName) {
    return {
      label: "Stop",
      detail: "Show playlist loaded, ready to play",
      badgeClass: "badge-error",
      progressClass: "progress-primary",
    };
  }

  return {
    label: "Stop",
    detail: "Nothing is playing",
    badgeClass: "badge-error",
    progressClass: "progress-primary",
  };
}

function getPlaybackProgress(playback) {
  const position = playback.cplPosition || playback.showPosition || {};
  const total = safeNumber(position.totalDuration);
  const played = safeNumber(position.playedDuration);

  if (!total) {
    return {
      value: 0,
      label: "No progress",
    };
  }

  const percent = Math.min(Math.max((played / total) * 100, 0), 100);
  return {
    value: Math.round(percent),
    label: `${formatSeconds(played)} / ${formatSeconds(total)}`,
  };
}

function getHomeInterpolatedPlayback(hallId, playback) {
  const position = playback.cplPosition || playback.showPosition || {};
  const total = safeNumber(position.totalDuration);
  const fallbackPlayed = safeNumber(position.playedDuration);
  const sample = homeState.playbackSamples.get(hallId);
  const played = sample
    ? getInterpolatedPlayedSeconds(sample)
    : fallbackPlayed;

  if (!total) {
    return {
      value: 0,
      label: "No progress",
    };
  }

  const percent = Math.min(Math.max((played / total) * 100, 0), 100);
  return {
    value: Math.round(percent),
    label: `${formatSeconds(played)} / ${formatSeconds(total)}`,
  };
}

function resolveCurrentTitle(hall) {
  const playback = hall.snapshot.playback?.status || {};

  return playback.showName
    || playback.cplName
    || "No content";
}

function resolveCplTitle(playback) {
  return playback.cplName || "Not fetched";
}

function resolveCplLabel(playback, showMeta) {
  const index = Number.isFinite(playback?.cplPosition?.cplIndex) ? playback.cplPosition.cplIndex + 1 : null;
  const total = Number.isFinite(showMeta?.cplCount) ? showMeta.cplCount : null;
  const range = index && total ? `(${index}/${total})` : index ? `(${index}/-)` : "";
  const title = resolveCplTitle(playback);
  return `Current CPL${range}: ${title}`;
}

function resolveServerLabel(hall) {
  const serverInfo = hall.snapshot.serverInfo?.info || {};
  return serverInfo.serial || `${hall.registration.host}:${hall.registration.port}`;
}

function getConnectivityLabel(hall) {
  const state = hall.snapshot.connectivity?.state;
  const type = serverTypeLabel(hall.registration?.profile);
  if (state === "online") {
    return `${type} Online`;
  }
  if (!state || state === "unknown") {
    return `${type} Unknown`;
  }
  return `${type} Offline`;
}

function getConnectivityBadgeClass(hall) {
  const state = hall.snapshot.connectivity?.state;
  if (state === "online") {
    return "badge-success";
  }
  if (!state || state === "unknown") {
    return "badge-warning";
  }
  return "badge-error";
}

function normalizePlaybackState(state) {
  const normalized = String(state || "").toUpperCase();
  if (normalized === "PLAYING" || normalized === "RUNNING" || normalized === "PLAY") {
    return "PLAYING";
  }
  if (normalized === "PAUSED" || normalized === "PAUSE") {
    return "PAUSED";
  }
  return "STOPPED";
}

function isPlaybackAdvancing(playbackState) {
  const state = String(playbackState || "").toUpperCase();
  return state === "PLAYING" || state === "RUNNING" || state === "PLAY";
}

function formatSeconds(value) {
  const totalSeconds = Math.max(Math.round(safeNumber(value)), 0);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [
    String(hours).padStart(2, "0"),
    String(minutes).padStart(2, "0"),
    String(seconds).padStart(2, "0"),
  ].join(":");
}

function formatStorage(value) {
  if (!Number.isFinite(value) || value <= 0) {
    return "-";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let index = 0;

  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }

  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function getStoragePercent(capacity) {
  const used = Number(capacity?.usedSpace);
  const total = Number(capacity?.totalSpace);
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value || "-");
  }

  return new Intl.DateTimeFormat("en-GB", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function getNotificationSeverityClass(severity) {
  if (severity === "critical" || severity === "error") {
    return "is-error";
  }
  if (severity === "warning") {
    return "is-warning";
  }
  return "is-info";
}

function getNotificationSeverityIcon(severity) {
  if (severity === "critical" || severity === "error") {
    return "fa-triangle-exclamation";
  }
  if (severity === "warning") {
    return "fa-circle-exclamation";
  }
  return "fa-circle-info";
}

function formatActivityAction(action) {
  const labels = {
    "auth.login": "Log in",
    "auth.logout": "Exit",
    "system.settings.update": "Update system settings",
    "system.ticketing.update": "Update ticketing settings",
    "system.halls.replace": "Update hall list",
    "system.hall.save": "Save halls",
    "system.hall.delete": "Delete hall",
    "notification.read": "Notification read",
    "notification.dismiss": "Dismiss notification",
    "notification.resolve": "Resolve notification",
    "notification.read-all": "Mark all read",
    "runtime.control.load-show": "Load show playlist",
    "runtime.control.play": "Play",
    "runtime.control.pause": "Pause",
    "runtime.control.resume": "Resume",
    "runtime.control.stop": "Stop",
    "runtime.control.next-cpl": "Next CPL",
    "runtime.control.previous-cpl": "Previous CPL",
    "runtime.control.move-playback": "Seek",
    "runtime.control.trigger-automation": "Trigger automation",
    "kdm.ingest.create": "Create KDM import",
    "kdm.ingest.reuse": "Reuse KDM import",
    "kdm.ingest.complete": "KDM Import complete",
    "kdm.ingest.fail": "KDM Import failed",
  };
  return labels[action] || action || "-";
}

function resolveActivityObject(activity) {
  return activity.objectName
    || activity.objectId
    || activity.hallId
    || activity.objectType
    || "-";
}

async function hydrateHomeShowMeta(targetHallIds = []) {
  const hallIds = targetHallIds.length > 0
    ? targetHallIds
    : homeState.halls.map((hall) => hall.registration.hallId);

  const tasks = hallIds
    .map((hallId) => homeState.halls.find((hall) => hall.registration.hallId === hallId))
    .filter(Boolean)
    .filter((hall) => hall.snapshot.playback?.status?.showUuid)
    .filter((hall) => !homeState.showMetaByHallId.has(hall.registration.hallId))
    .map(async (hall) => {
      const hallId = hall.registration.hallId;
      const showUuid = hall.snapshot.playback?.status?.showUuid;
      if (!showUuid) {
        return;
      }

      const shows = appState.cinemaShowsCache.get(hallId)
        || await loadShowsForHall(hallId).catch(() => []);
      const current = shows.find((show) => show.showUuid === showUuid);
      if (!current) {
        return;
      }

      homeState.showMetaByHallId.set(hallId, {
        showUuid,
        cplCount: current.cplCount,
      });
    });

  if (tasks.length === 0) {
    return;
  }

  await Promise.allSettled(tasks);
  renderHomeOverview();
}

async function loadShowsForHall(hallId) {
  const result = await apiPost(`/api/runtime/halls/${encodeURIComponent(hallId)}/shows`, {});
  const shows = Array.isArray(result.shows) ? result.shows : [];
  appState.cinemaShowsCache.set(hallId, shows);
  return shows;
}

function syncPlaybackSamples() {
  const activeHallIds = new Set(homeState.halls.map((hall) => hall.registration.hallId));

  for (const hall of homeState.halls) {
    syncPlaybackSampleForHall(hall);
  }

  for (const hallId of homeState.playbackSamples.keys()) {
    if (!activeHallIds.has(hallId)) {
      homeState.playbackSamples.delete(hallId);
    }
  }
}

function syncPlaybackSampleForHall(hall) {
  const hallId = hall.registration.hallId;
  const playback = hall.snapshot.playback?.status || {};
  const position = playback.cplPosition || playback.showPosition || {};
  const total = safeNumber(position.totalDuration);
  const played = safeNumber(position.playedDuration);
  const playbackState = String(playback.state || "");

  if (!total) {
    homeState.playbackSamples.delete(hallId);
    return;
  }

  const previous = homeState.playbackSamples.get(hallId);
  if (
    previous
    && previous.played === played
    && previous.total === total
    && previous.playbackState === playbackState
  ) {
    return;
  }

  homeState.playbackSamples.set(hallId, {
    played,
    total,
    playbackState,
    sampledAt: Date.now(),
  });
}

function getInterpolatedPlayedSeconds(sample) {
  if (!sample) {
    return 0;
  }

  if (!isPlaybackAdvancing(sample.playbackState)) {
    return clampNumber(sample.played, 0, sample.total || 0);
  }

  const elapsed = Math.max((Date.now() - sample.sampledAt) / 1000, 0);
  return clampNumber(sample.played + elapsed, 0, sample.total || 0);
}

function startInterpolationTicker() {
  stopInterpolationTicker();
  homeState.interpolationTimer = window.setInterval(() => {
    renderInterpolatedPlaybackProgress();
  }, INTERPOLATION_INTERVAL_MS);
}

function stopInterpolationTicker() {
  if (homeState.interpolationTimer) {
    window.clearInterval(homeState.interpolationTimer);
    homeState.interpolationTimer = null;
  }
}

function renderInterpolatedPlaybackProgress() {
  for (const hall of homeState.halls) {
    const hallId = hall.registration.hallId;
    const playback = hall.snapshot.playback?.status || {};
    const progress = getHomeInterpolatedPlayback(hallId, playback);
    const progressNode = document.querySelector(`[data-playback-progress="${cssEscape(hallId)}"]`);
    const labelNode = document.querySelector(`[data-playback-label="${cssEscape(hallId)}"]`);

    if (progressNode instanceof HTMLProgressElement) {
      progressNode.value = progress.value;
    }

    if (labelNode) {
      labelNode.textContent = progress.label;
    }
  }
}

function safeNumber(value) {
  return Number.isFinite(value) ? value : 0;
}

function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function cssEscape(value) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }

  return String(value).replaceAll('"', '\\"');
}

function parseSseData(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeHtmlPreservingSpaces(value) {
  return escapeHtml(value).replace(/ {2,}/g, (spaces) => "&nbsp;".repeat(spaces.length));
}

function serverTypeLabel(profile) {
  if (profile === "barco") return "Barco";
  if (profile === "dolby") return "Dolby IMS";
  return "GDC";
}
