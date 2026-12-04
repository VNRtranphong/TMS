import { apiGet, apiPost, getRuntimeHalls } from "../api.js";
import { toast } from "../toast.js";
import { refreshComplexBrand } from "../layout.js";

export async function initSettingsPage() {
  const tasks = [];

  if (document.getElementById("miscSettingsRoot")) {
    tasks.push(initMiscSettings());
  }

  if (document.getElementById("storageSettingsRoot")) {
    tasks.push(initStorageSettings());
  }

  if (document.getElementById("ticketingSettingsRoot")) {
    tasks.push(initTicketingSettings());
  }

  if (document.getElementById("hallSettingsRoot")) {
    tasks.push(initHallSettings());
  }

  if (document.getElementById("externalNotificationSettingsRoot")) {
    tasks.push(initExternalNotificationSettings());
  }

  if (document.getElementById("complexSettingsRoot")) {
    tasks.push(initComplexSettings());
  }

  await Promise.all(tasks);
}

// ── External Notification Settings ──────────────────────────────

const notificationSeverityOptions = [
  ["info", "Info"],
  ["warning", "Warning"],
  ["error", "Error"],
  ["critical", "Critical"],
];

const externalNotificationChannelOptions = [
  ["serverchan-v3", "ServerChan v3"],
  ["serverchan-turbo", "ServerChan Turbo"],
];

const externalNotificationEventTree = [
  {
    key: "all",
    label: "All notifications",
    children: [
      {
        key: "runtime.device",
        label: "Device status",
        children: [
          { key: "runtime.device.offline", label: "Device offline" },
          { key: "runtime.device.online", label: "Device online" },
        ],
      },
      {
        key: "runtime.ingest",
        label: "Content import",
        children: [
          { key: "runtime.ingest.completed", label: "Import complete" },
          { key: "runtime.ingest.failed", label: "Import failed" },
        ],
      },
      {
        key: "ticketing.schedule-auto",
        label: "Auto scheduling",
        children: [
          { key: "ticketing.schedule-auto.added", label: "Schedule auto-added" },
          { key: "ticketing.schedule-auto.cancelled", label: "Schedule auto-cancelled" },
          { key: "ticketing.schedule-auto.failed", label: "Auto scheduling failed" },
        ],
      },
      {
        key: "system.film-schedule",
        label: "Schedule execution",
        children: [
          { key: "system.film-schedule.play-started", label: "Start playback" },
          { key: "system.film-schedule.show-corrected", label: "Playlist auto-fix" },
          { key: "system.film-schedule.temporary-show", label: "Create temporary playlist" },
          { key: "system.film-schedule.action-failed", label: "Schedule action failed" },
          { key: "system.film-schedule.failed", label: "Schedule not run" },
          { key: "system.film-schedule.monitor-lost", label: "Show monitoring interrupted" },
          { key: "system.film-schedule.monitor-timeout", label: "Show monitoring timed out" },
          { key: "system.film-schedule.aborted", label: "Show exited abnormally" },
        ],
      },
    ],
  },
];

const externalNotificationEventOptions = flattenExternalNotificationEventTree(externalNotificationEventTree);

const externalNotificationState = {
  settings: {
    enabled: true,
    channels: [],
    policies: [],
  },
};

async function initExternalNotificationSettings() {
  bindExternalNotificationEvents();
  renderExternalNotificationLoading();

  try {
    const payload = await apiGet("/api/external-notifications/settings");
    externalNotificationState.settings = normalizeExternalNotificationSettings(payload.settings);
    renderExternalNotificationSettings();
  } catch (error) {
    showError("externalNotificationStatus", errorMessage(error, "Failed to load external notification settings."));
    externalNotificationState.settings = normalizeExternalNotificationSettings(null);
    renderExternalNotificationSettings();
  }
}

function bindExternalNotificationEvents() {
  const root = document.getElementById("externalNotificationSettingsRoot");
  if (!root || root.dataset.bound === "true") return;
  root.dataset.bound = "true";

  document.getElementById("externalNotificationEnabled")?.addEventListener("change", (event) => {
    externalNotificationState.settings.enabled = Boolean(event.target.checked);
  });
  document.getElementById("externalNotificationSave")?.addEventListener("click", () => void saveExternalNotificationSettings());
  document.getElementById("addExternalNotificationChannel")?.addEventListener("click", addExternalNotificationChannel);
  document.getElementById("addExternalNotificationPolicy")?.addEventListener("click", addExternalNotificationPolicy);

  root.addEventListener("input", (event) => {
    if (!(event.target instanceof HTMLElement)) return;
    handleExternalNotificationInput(event.target);
  });
  root.addEventListener("change", (event) => {
    if (!(event.target instanceof HTMLElement)) return;
    handleExternalNotificationChange(event.target);
  });
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (button instanceof HTMLElement) {
      void handleExternalNotificationButton(button);
    }
  });
}

function renderExternalNotificationLoading() {
  const channels = document.getElementById("externalNotificationChannels");
  const policies = document.getElementById("externalNotificationPolicies");
  const loading = `
    <div class="external-notification-empty">
      <span class="loading loading-spinner loading-sm"></span>
    </div>
  `;
  if (channels) channels.innerHTML = loading;
  if (policies) policies.innerHTML = loading;
}

function normalizeExternalNotificationSettings(settings) {
  return {
    enabled: settings?.enabled !== false,
    channels: Array.isArray(settings?.channels) ? settings.channels.map(normalizeExternalNotificationChannel) : [],
    policies: Array.isArray(settings?.policies) ? settings.policies.map(normalizeExternalNotificationPolicy) : [],
  };
}

function normalizeExternalNotificationChannel(channel) {
  const type = normalizeExternalNotificationChannelType(channel?.type);
  return {
    id: channel?.id || newClientId("channel"),
    name: channel?.name || describeExternalNotificationChannelType(type),
    type,
    enabled: channel?.enabled !== false,
    config: {
      sendKey: channel?.config?.sendKey || "",
    },
    createdAt: channel?.createdAt,
    updatedAt: channel?.updatedAt,
  };
}

function normalizeExternalNotificationChannelType(type) {
  if (type === "serverchan-v3" || type === "serverchan-turbo") {
    return type;
  }
  return "serverchan-v3";
}

function describeExternalNotificationChannelType(type) {
  return type === "serverchan-turbo" ? "ServerChan Turbo" : "ServerChan v3";
}

function getExternalNotificationChannelHelpUrl(type) {
  return type === "serverchan-turbo" ? "https://sct.ftqq.com/" : "https://sc3.ft07.com/";
}

function normalizeExternalNotificationPolicy(policy) {
  const eventKeys = Array.isArray(policy?.eventKeys)
    ? policy.eventKeys.filter((key) => externalNotificationEventOptions.some((item) => item.key === key))
    : [];
  return {
    id: policy?.id || newClientId("policy"),
    name: policy?.name || "Unnamed policy",
    enabled: policy?.enabled !== false,
    channelIds: Array.isArray(policy?.channelIds) ? [...policy.channelIds] : [],
    eventKeys: eventKeys.length ? eventKeys : ["all"],
    minSeverity: normalizeNotificationSeverity(policy?.minSeverity),
    createdAt: policy?.createdAt,
    updatedAt: policy?.updatedAt,
  };
}

function normalizeNotificationSeverity(severity) {
  return notificationSeverityOptions.some(([value]) => value === severity) ? severity : "warning";
}

function renderExternalNotificationSettings() {
  const enabled = document.getElementById("externalNotificationEnabled");
  if (enabled) enabled.checked = externalNotificationState.settings.enabled;
  renderExternalNotificationChannels();
  renderExternalNotificationPolicies();
}

function renderExternalNotificationChannels() {
  const container = document.getElementById("externalNotificationChannels");
  if (!container) return;

  const channels = externalNotificationState.settings.channels;
  if (channels.length === 0) {
    container.innerHTML = `
      <div class="external-notification-empty">
        <span>No notification channels</span>
      </div>
    `;
    return;
  }

  container.innerHTML = channels.map((channel) => `
    <article class="external-notification-item" data-channel-id="${escapeHtml(channel.id)}">
      <div class="external-notification-item-head">
        <div class="external-notification-item-title">
          <i class="fas fa-paper-plane"></i>
          <span>${escapeHtml(channel.name || describeExternalNotificationChannelType(channel.type))}</span>
          <span class="badge badge-sm">${escapeHtml(describeExternalNotificationChannelType(channel.type))}</span>
          <span class="badge badge-sm">${channel.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <input type="checkbox" class="toggle toggle-primary toggle-sm" data-channel-enabled ${channel.enabled ? "checked" : ""}>
      </div>
      <div class="external-notification-form-grid">
        <label class="external-notification-field">
          <span>Channel name</span>
          <input class="input input-bordered input-sm" data-channel-field="name" value="${escapeHtml(channel.name)}" autocomplete="off">
        </label>
        <label class="external-notification-field">
          <span>Notification channel</span>
          <select class="select select-bordered select-sm" data-channel-field="type">
            ${externalNotificationChannelOptions.map(([value, label]) => `
              <option value="${escapeHtml(value)}" ${channel.type === value ? "selected" : ""}>${escapeHtml(label)}</option>
            `).join("")}
          </select>
          <a class="external-notification-help-link" href="${escapeHtml(getExternalNotificationChannelHelpUrl(channel.type))}" target="_blank" rel="noopener noreferrer">
            <i class="fas fa-arrow-up-right-from-square"></i>
            Open ${escapeHtml(describeExternalNotificationChannelType(channel.type))} Website
          </a>
        </label>
        <label class="external-notification-field">
          <span>Key</span>
          <input class="input input-bordered input-sm" data-channel-field="sendKey" value="${escapeHtml(channel.config.sendKey)}" autocomplete="off" placeholder="${channel.type === "serverchan-v3" ? "sctp... Format SendKey" : "ServerChan Turbo SendKey"}">
        </label>
      </div>
      <div class="external-notification-actions">
        <button class="btn btn-ghost btn-sm" type="button" data-channel-test="${escapeHtml(channel.id)}">
          <i class="fas fa-vial"></i>
          Test
        </button>
        <button class="btn btn-ghost btn-sm text-error" type="button" data-channel-delete="${escapeHtml(channel.id)}">
          <i class="fas fa-trash"></i>
        </button>
      </div>
    </article>
  `).join("");
}

function renderExternalNotificationPolicies() {
  const container = document.getElementById("externalNotificationPolicies");
  if (!container) return;

  const policies = externalNotificationState.settings.policies;
  if (policies.length === 0) {
    container.innerHTML = `
      <div class="external-notification-empty">
        <span>No notification policies</span>
      </div>
    `;
    return;
  }

  container.innerHTML = policies.map((policy) => `
    <article class="external-notification-item" data-policy-id="${escapeHtml(policy.id)}">
      <div class="external-notification-item-head">
        <div class="external-notification-item-title">
          <i class="fas fa-filter"></i>
          <span>${escapeHtml(policy.name || "Unnamed policy")}</span>
          <span class="badge badge-sm">${escapeHtml(describeExternalNotificationPolicyEvents(policy.eventKeys))}</span>
          <span class="badge badge-sm">${policy.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <input type="checkbox" class="toggle toggle-primary toggle-sm" data-policy-enabled ${policy.enabled ? "checked" : ""}>
      </div>
      <div class="external-notification-form-grid">
        <label class="external-notification-field">
          <span>Policy name</span>
          <input class="input input-bordered input-sm" data-policy-field="name" value="${escapeHtml(policy.name)}" autocomplete="off">
        </label>
        <label class="external-notification-field">
          <span>Minimum level</span>
          <select class="select select-bordered select-sm" data-policy-field="minSeverity">
            ${notificationSeverityOptions.map(([value, label]) => `
              <option value="${escapeHtml(value)}" ${policy.minSeverity === value ? "selected" : ""}>${escapeHtml(label)}</option>
            `).join("")}
          </select>
        </label>
      </div>
      ${renderExternalNotificationEventTree(policy)}
      ${renderExternalNotificationChannelChecks(policy)}
      <div class="external-notification-actions">
        <button class="btn btn-ghost btn-sm text-error" type="button" data-policy-delete="${escapeHtml(policy.id)}">
          <i class="fas fa-trash"></i>
        </button>
      </div>
    </article>
  `).join("");
  syncExternalNotificationEventTreeState();
}

function renderExternalNotificationChannelChecks(policy) {
  const channels = externalNotificationState.settings.channels;
  return `
    <div class="external-notification-field">
      <span>Forwarding channels</span>
      <div class="external-notification-check-grid">
        ${channels.length === 0 ? '<span class="text-xs text-base-content/55">No channels available</span>' : channels.map((channel) => `
          <label>
            <input type="checkbox" class="checkbox checkbox-xs" data-policy-channel="${escapeHtml(channel.id)}" ${policy.channelIds.includes(channel.id) ? "checked" : ""}>
            ${escapeHtml(channel.name || describeExternalNotificationChannelType(channel.type))}
          </label>
        `).join("")}
      </div>
    </div>
  `;
}

function renderExternalNotificationEventTree(policy) {
  return `
    <div class="external-notification-field">
      <span>Events</span>
      <div class="external-notification-event-tree">
        ${externalNotificationEventTree.map((node) => renderExternalNotificationEventNode(node, policy.eventKeys, 0)).join("")}
      </div>
    </div>
  `;
}

function renderExternalNotificationEventNode(node, selectedKeys, depth) {
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  const checked = isExternalNotificationEventNodeChecked(node, selectedKeys);
  const depthClass = `is-depth-${Math.min(Math.max(Number(depth) || 0, 0), 2)}`;
  return `
    <div class="external-notification-event-node ${depthClass}">
      <label>
        <input type="checkbox" class="checkbox checkbox-xs" data-policy-event="${escapeHtml(node.key)}" ${checked ? "checked" : ""}>
        <span>${escapeHtml(node.label)}</span>
      </label>
    </div>
    ${hasChildren ? node.children.map((child) => renderExternalNotificationEventNode(child, selectedKeys, depth + 1)).join("") : ""}
  `;
}

function handleExternalNotificationInput(target) {
  const channelId = target.closest("[data-channel-id]")?.dataset.channelId;
  if (channelId && target.dataset.channelField) {
    const channel = findExternalNotificationChannel(channelId);
    if (!channel) return;
    if (target.dataset.channelField === "sendKey") {
      channel.config.sendKey = target.value;
    } else if (target.dataset.channelField === "type") {
      channel.type = normalizeExternalNotificationChannelType(target.value);
      if (!channel.name || externalNotificationChannelOptions.some(([, label]) => label === channel.name)) {
        channel.name = describeExternalNotificationChannelType(channel.type);
      }
    } else {
      channel[target.dataset.channelField] = target.value;
    }
    return;
  }

  const policyId = target.closest("[data-policy-id]")?.dataset.policyId;
  if (policyId && target.dataset.policyField) {
    const policy = findExternalNotificationPolicy(policyId);
    if (!policy) return;
    policy[target.dataset.policyField] = target.value;
  }
}

function handleExternalNotificationChange(target) {
  const channelId = target.closest("[data-channel-id]")?.dataset.channelId;
  if (channelId && target.dataset.channelField) {
    handleExternalNotificationInput(target);
    if (target.dataset.channelField === "type") {
      renderExternalNotificationSettings();
    }
    return;
  }

  if (channelId && target.dataset.channelEnabled !== undefined) {
    const channel = findExternalNotificationChannel(channelId);
    if (channel) {
      channel.enabled = target.checked;
      renderExternalNotificationChannels();
    }
    return;
  }

  const policyId = target.closest("[data-policy-id]")?.dataset.policyId;
  if (!policyId) return;
  const policy = findExternalNotificationPolicy(policyId);
  if (!policy) return;

  if (target.dataset.policyEnabled !== undefined) {
    policy.enabled = target.checked;
    renderExternalNotificationPolicies();
  } else if (target.dataset.policyChannel) {
    toggleListValue(policy.channelIds, target.dataset.policyChannel, target.checked);
  } else if (target.dataset.policyEvent) {
    togglePolicyEventKey(policy, target.dataset.policyEvent, target.checked);
    renderExternalNotificationPolicies();
  } else if (target.dataset.policyField) {
    handleExternalNotificationInput(target);
    renderExternalNotificationPolicies();
  }
}

async function handleExternalNotificationButton(button) {
  if (button.dataset.channelDelete) {
    deleteExternalNotificationChannel(button.dataset.channelDelete);
  } else if (button.dataset.policyDelete) {
    deleteExternalNotificationPolicy(button.dataset.policyDelete);
  } else if (button.dataset.channelTest) {
    await testExternalNotificationChannel(button.dataset.channelTest, button);
  }
}

function addExternalNotificationChannel() {
  externalNotificationState.settings.channels.push({
    id: newClientId("channel"),
    name: "ServerChan v3",
    type: "serverchan-v3",
    enabled: true,
    config: { sendKey: "" },
  });
  renderExternalNotificationSettings();
}

function addExternalNotificationPolicy() {
  const firstChannel = externalNotificationState.settings.channels[0]?.id;
  externalNotificationState.settings.policies.push({
    id: newClientId("policy"),
    name: "Critical failures only",
    enabled: true,
    channelIds: firstChannel ? [firstChannel] : [],
    eventKeys: ["runtime.device.offline", "system.film-schedule.aborted"],
    minSeverity: "error",
  });
  renderExternalNotificationPolicies();
}

function deleteExternalNotificationChannel(channelId) {
  externalNotificationState.settings.channels = externalNotificationState.settings.channels.filter((channel) => channel.id !== channelId);
  externalNotificationState.settings.policies = externalNotificationState.settings.policies.map((policy) => ({
    ...policy,
    channelIds: policy.channelIds.filter((id) => id !== channelId),
  }));
  renderExternalNotificationSettings();
}

function deleteExternalNotificationPolicy(policyId) {
  externalNotificationState.settings.policies = externalNotificationState.settings.policies.filter((policy) => policy.id !== policyId);
  renderExternalNotificationPolicies();
}

async function saveExternalNotificationSettings() {
  const button = document.getElementById("externalNotificationSave");
  const original = button?.innerHTML || "";
  hideExternalNotificationStatus();
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';
  }

  try {
    const payload = await apiPost("/api/external-notifications/settings", externalNotificationState.settings);
    externalNotificationState.settings = normalizeExternalNotificationSettings(payload.settings);
    renderExternalNotificationSettings();
    toast.success("External notification settings saved.");
  } catch (error) {
    showError("externalNotificationStatus", errorMessage(error, "Failed to save external notification settings."));
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

async function testExternalNotificationChannel(channelId, button) {
  const channel = findExternalNotificationChannel(channelId);
  if (!channel) return;
  hideExternalNotificationStatus();

  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = '<span class="loading loading-spinner loading-xs"></span> Testing';

  try {
    await apiPost("/api/external-notifications/test", { channel });
    toast.success("Test notification sent.");
  } catch (error) {
    showError("externalNotificationStatus", errorMessage(error, "Test send failed."));
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

function findExternalNotificationChannel(channelId) {
  return externalNotificationState.settings.channels.find((channel) => channel.id === channelId);
}

function findExternalNotificationPolicy(policyId) {
  return externalNotificationState.settings.policies.find((policy) => policy.id === policyId);
}

function toggleListValue(list, value, checked) {
  const index = list.indexOf(value);
  if (checked && index === -1) {
    list.push(value);
  } else if (!checked && index !== -1) {
    list.splice(index, 1);
  }
}

function togglePolicyEventKey(policy, eventKey, checked) {
  const node = findExternalNotificationEventNode(externalNotificationEventTree, eventKey);
  if (!node) return;

  if (checked && node.key === "all") {
    policy.eventKeys = ["all"];
    return;
  }

  const selectedKeys = policy.eventKeys.includes("all")
    ? collectExternalNotificationEventKeys(externalNotificationEventTree[0])
    : policy.eventKeys.filter((key) => externalNotificationEventOptions.some((item) => item.key === key));
  const affectedKeys = collectExternalNotificationEventKeys(node);

  if (checked) {
    affectedKeys.forEach((key) => toggleListValue(selectedKeys, key, true));
  } else {
    const removedKeys = new Set([
      ...affectedKeys,
      ...collectExternalNotificationEventAncestorKeys(eventKey),
    ]);
    policy.eventKeys = selectedKeys.filter((key) => !removedKeys.has(key));
    return;
  }

  policy.eventKeys = compactExternalNotificationEventKeys(selectedKeys);
}

function newClientId(prefix) {
  const id = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${id}`;
}

function hideExternalNotificationStatus() {
  document.getElementById("externalNotificationStatus")?.classList.add("hidden");
}

function flattenExternalNotificationEventTree(nodes) {
  return nodes.flatMap((node) => [
    { key: node.key, label: node.label },
    ...flattenExternalNotificationEventTree(node.children || []),
  ]);
}

function findExternalNotificationEventNode(nodes, eventKey) {
  for (const node of nodes) {
    if (node.key === eventKey) {
      return node;
    }
    const child = findExternalNotificationEventNode(node.children || [], eventKey);
    if (child) {
      return child;
    }
  }
  return null;
}

function collectExternalNotificationEventKeys(node) {
  return [
    node.key,
    ...(node.children || []).flatMap((child) => collectExternalNotificationEventKeys(child)),
  ];
}

function collectExternalNotificationEventAncestorKeys(eventKey, nodes = externalNotificationEventTree, ancestors = []) {
  for (const node of nodes) {
    if (node.key === eventKey) {
      return ancestors;
    }
    const childAncestors = collectExternalNotificationEventAncestorKeys(
      eventKey,
      node.children || [],
      [...ancestors, node.key],
    );
    if (childAncestors.length > 0) {
      return childAncestors;
    }
  }
  return [];
}

function compactExternalNotificationEventKeys(eventKeys) {
  const validKeys = [...new Set(eventKeys)]
    .filter((key) => externalNotificationEventOptions.some((item) => item.key === key));
  const allKeys = collectExternalNotificationEventKeys(externalNotificationEventTree[0]);
  if (validKeys.includes("all") || allKeys.every((key) => validKeys.includes(key))) {
    return ["all"];
  }
  return validKeys;
}

function isExternalNotificationEventNodeChecked(node, selectedKeys) {
  if (!Array.isArray(selectedKeys) || selectedKeys.includes("all")) {
    return true;
  }
  if (selectedKeys.includes(node.key)) {
    return true;
  }
  if (collectExternalNotificationEventAncestorKeys(node.key).some((key) => selectedKeys.includes(key))) {
    return true;
  }
  const children = node.children || [];
  return children.length > 0 && children.every((child) => isExternalNotificationEventNodeChecked(child, selectedKeys));
}

function isExternalNotificationEventNodeIndeterminate(node, selectedKeys) {
  const children = node.children || [];
  if (children.length === 0 || isExternalNotificationEventNodeChecked(node, selectedKeys)) {
    return false;
  }
  return children.some((child) => (
    isExternalNotificationEventNodeChecked(child, selectedKeys)
    || isExternalNotificationEventNodeIndeterminate(child, selectedKeys)
  ));
}

function syncExternalNotificationEventTreeState() {
  document.querySelectorAll("#externalNotificationPolicies [data-policy-event]").forEach((input) => {
    if (!(input instanceof HTMLInputElement)) return;
    const policyId = input.closest("[data-policy-id]")?.dataset.policyId;
    const policy = findExternalNotificationPolicy(policyId);
    const node = findExternalNotificationEventNode(externalNotificationEventTree, input.dataset.policyEvent);
    input.checked = Boolean(policy && node && isExternalNotificationEventNodeChecked(node, policy.eventKeys));
    input.indeterminate = Boolean(policy && node && isExternalNotificationEventNodeIndeterminate(node, policy.eventKeys));
  });
}

function describeExternalNotificationPolicyEvents(eventKeys) {
  const compactedEventKeys = compactExternalNotificationEventKeys(Array.isArray(eventKeys) ? eventKeys : []);
  if (compactedEventKeys.includes("all")) {
    return "All notifications";
  }
  if (compactedEventKeys.length === 0) {
    return "No events selected";
  }

  const labels = compactedEventKeys
    .map((key) => externalNotificationEventOptions.find((item) => item.key === key)?.label || key)
    .filter(Boolean);
  if (labels.length <= 2) {
    return labels.join(",");
  }
  return `${labels.slice(0, 2).join(",")} etc. ${labels.length} items`;
}

// ── Misc Settings ──────────────────────────────────────────────

const miscSettingsItems = [
  {
    key: "hideDangerousAutomationCommands",
    label: "Filter dangerous automation commands",
    desc: "Hide high-risk automation labels (fire alarm, GPI/GPO, etc.) so they cannot be triggered by accident on the runtime page.",
    type: "toggle",
  },
  {
    key: "autoCorrectShowUuid",
    label: "Try to auto-fix show playlists",
    desc: "When a schedule fails to load its playlist, first look on the server for a playlist matching the snapshot’s CPLs and commands and use it instead.",
    type: "toggle",
  },
  {
    key: "allowTemporaryShow",
    label: "Allow a temporary show playlist when none is found",
    desc: "When a schedule fails to load its playlist and the snapshot’s CPLs and automation commands are available, allow creating a temporary playlist to keep the schedule running.",
    type: "toggle",
  },
];

async function initMiscSettings() {
  renderMiscSettings();

  try {
    const settings = await apiGet("/api/system/settings");
    setChecked("setting_hideDangerousAutomationCommands", Boolean(settings.automation?.hideDangerousCommands));
    setChecked("setting_autoCorrectShowUuid", Boolean(settings.filmScheduler?.recovery?.autoCorrectShowUuid));
    setChecked("setting_allowTemporaryShow", Boolean(settings.filmScheduler?.recovery?.allowTemporaryShow));
    const usernameInput = document.getElementById("zyhxKdmUsername");
    const passwordInput = document.getElementById("zyhxKdmPassword");
    const status = document.getElementById("zyhxKdmAccountStatus");
    if (usernameInput) usernameInput.value = settings.zyhxKdm?.username || "";
    if (passwordInput) passwordInput.placeholder = settings.zyhxKdm?.hasPassword ? "Saved; leave blank to keep unchanged" : "Enter the China Film Huaxia password";
    if (status) status.textContent = settings.zyhxKdm?.hasPassword ? "Configured" : "Not configured";
  } catch (error) {
    showError("miscSettingsStatus", errorMessage(error, "Failed to load settings."));
  }
}

function renderMiscSettings() {
  const container = document.getElementById("miscSettingsList");
  if (!container) return;

  container.innerHTML = miscSettingsItems.map((item) => {
    if (item.type === "toggle") {
      return `
        <div class="misc-settings-item">
          <div class="misc-settings-copy">
            <div class="item-label">${escapeHtml(item.label)}</div>
            <div class="item-desc">${escapeHtml(item.desc)}</div>
          </div>
          <input type="checkbox" id="setting_${item.key}" class="toggle toggle-primary" data-setting-key="${item.key}">
        </div>
      `;
    }
    return "";
  }).join("");

  container.insertAdjacentHTML("afterbegin", `
    <div class="misc-settings-item">
      <div class="misc-settings-copy">
        <div class="item-label">Switch the server scheduler back ON automatically</div>
        <div class="item-desc">If a hall's projection server is left in manual mode (scheduler OFF), turn its scheduler back ON after this many minutes, once nothing is playing. Halls managed by P.TMS are skipped.</div>
      </div>
      <div class="flex items-center gap-2">
        <input type="number" id="schedulerGuardMinutes" class="input input-bordered input-sm w-20" min="1" max="240" value="10" aria-label="Minutes">
        <span class="text-xs text-base-content/60">min</span>
        <input type="checkbox" id="schedulerGuardEnabled" class="toggle toggle-primary" checked aria-label="Enabled">
      </div>
    </div>
  `);
  void loadSchedulerGuardSettings();
  document.getElementById("schedulerGuardEnabled")?.addEventListener("change", () => void saveSchedulerGuardSettings());
  document.getElementById("schedulerGuardMinutes")?.addEventListener("change", () => void saveSchedulerGuardSettings());

  container.querySelectorAll("[data-setting-key]").forEach((toggle) => {
    toggle.addEventListener("change", () => void saveMiscSetting(toggle.dataset.settingKey, toggle.checked));
  });

  document.getElementById("zyhxKdmAccountForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveZyhxKdmAccount();
  });
}

async function saveMiscSetting(key, value) {
  const toggle = document.querySelector(`[data-setting-key="${key}"]`);
  if (toggle) toggle.disabled = true;

  try {
    await apiPost("/api/system/settings", { [key]: value });
  } catch (error) {
    if (toggle) toggle.checked = !value;
    showError("miscSettingsStatus", errorMessage(error, "Save failed."));
  } finally {
    if (toggle) toggle.disabled = false;
  }
}

async function saveZyhxKdmAccount() {
  const usernameInput = document.getElementById("zyhxKdmUsername");
  const passwordInput = document.getElementById("zyhxKdmPassword");
  const button = document.getElementById("zyhxKdmAccountSave");
  const status = document.getElementById("zyhxKdmAccountStatus");
  const username = usernameInput?.value.trim() || "";
  const password = passwordInput?.value || "";

  if (!username) {
    showError("miscSettingsStatus", "Enter the China Film Huaxia account.");
    return;
  }

  const original = button?.innerHTML || "";
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';
  }

  try {
    const payload = { zyhxKdmUsername: username };
    if (password) payload.zyhxKdmPassword = password;
    await apiPost("/api/system/settings", payload);
    if (passwordInput) {
      passwordInput.value = "";
      passwordInput.placeholder = "Saved; leave blank to keep unchanged";
    }
    if (status) status.textContent = "Configured";
    toast.success("China Film Huaxia key account saved.");
  } catch (error) {
    showError("miscSettingsStatus", errorMessage(error, "Save failed."));
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

// ── Storage Settings ──────────────────────────────────────────────

const repositoryPickerState = {
  currentPath: "",
  displayPath: "",
  rootPath: "",
  parentPath: null,
  selectable: false,
  highlightPath: "",
  entries: [],
};

async function initStorageSettings() {
  const form = document.getElementById("storageForm");
  if (form && form.dataset.bound !== "true") {
    form.dataset.bound = "true";
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void saveStorageSettings();
    });
  }

  bindStorageAccessMode();
  bindStorageCopyButton();
  bindRepositoryPicker();

  try {
    const payload = await apiGet("/api/system/settings");
    const repositoryInput = document.getElementById("repositoryPath");
    if (repositoryInput) repositoryInput.value = payload.repositoryPath || "";
    const projectorHostInput = document.getElementById("projectorAccessHost");
    if (projectorHostInput) projectorHostInput.value = payload.projectorAccessHost || "";
    setStorageAccessMode(payload.projectorAccessHost ? "manual" : "auto");
    renderFtpAccount(payload.ftpAccount);
    renderRepositoryCapacity(payload.repositoryCapacity);
    renderFtpStatus(payload.ftp, payload.projectorAccessHost, payload.repositoryCapacity);
  } catch (error) {
    renderRepositoryCapacity(null);
    renderFtpStatus(null);
    showError("systemSettingsStatus", errorMessage(error, "Failed to load system settings."));
  }
}

async function saveStorageSettings() {
  const repositoryPath = document.getElementById("repositoryPath")?.value.trim() || "";
  const accessMode = document.querySelector('input[name="storageAccessMode"]:checked')?.value || "auto";
  const projectorAccessHost = accessMode === "manual"
    ? document.getElementById("projectorAccessHost")?.value.trim() || ""
    : "";
  if (!repositoryPath && !projectorAccessHost) return;
  if (projectorAccessHost && !isValidProjectorAccessHost(projectorAccessHost)) {
    toast.warning("Projector access address must be an IPv4 address or domain name.", { title: "Invalid address format" });
    return;
  }

  const btn = document.getElementById("storageSubmit");
  const original = btn?.innerHTML || "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';
  }

  try {
    const ftpUsername = document.getElementById("ftpAccountUsername")?.value.trim() || "";
    const ftpPassword = document.getElementById("ftpAccountPassword")?.value || "";
    const payload = await apiPost("/api/system/settings", {
      repositoryPath,
      projectorAccessHost,
      ftpUsername,
      ...(ftpPassword ? { ftpPassword } : {}),
    });
    renderFtpAccount(payload.ftpAccount);
    const repositoryInput = document.getElementById("repositoryPath");
    if (repositoryInput) repositoryInput.value = payload.repositoryPath || repositoryPath;
    const projectorHostInput = document.getElementById("projectorAccessHost");
    if (projectorHostInput) projectorHostInput.value = payload.projectorAccessHost || "";
    setStorageAccessMode(payload.projectorAccessHost ? "manual" : "auto");
    renderRepositoryCapacity(payload.repositoryCapacity);
    renderFtpStatus(payload.ftp, payload.projectorAccessHost, payload.repositoryCapacity);
    if (payload.warning) {
      showError("systemSettingsStatus", payload.warning);
    }
  } catch (error) {
    showError("systemSettingsStatus", errorMessage(error, "Failed to save system settings."));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  }
}

/** The stored FTP password is never sent back; the field shows a hint instead. */
function renderFtpAccount(account) {
  const usernameInput = document.getElementById("ftpAccountUsername");
  const passwordInput = document.getElementById("ftpAccountPassword");
  if (usernameInput) usernameInput.value = account?.username || "";
  if (passwordInput) {
    passwordInput.value = "";
    passwordInput.placeholder = account?.hasPassword ? "Saved; leave blank to keep unchanged" : "";
  }
}

function bindStorageAccessMode() {
  document.querySelectorAll('input[name="storageAccessMode"]').forEach((radio) => {
    if (radio.dataset.bound === "true") return;
    radio.dataset.bound = "true";
    radio.addEventListener("change", () => syncStorageAccessMode());
  });
  syncStorageAccessMode();
}

function setStorageAccessMode(mode) {
  const selected = mode === "manual" ? "manual" : "auto";
  const radio = document.querySelector(`input[name="storageAccessMode"][value="${selected}"]`);
  if (radio) radio.checked = true;
  syncStorageAccessMode();
}

function syncStorageAccessMode() {
  const mode = document.querySelector('input[name="storageAccessMode"]:checked')?.value || "auto";
  const input = document.getElementById("projectorAccessHost");
  const field = input?.closest(".storage-host-field");
  if (!input || !field) return;

  const isManual = mode === "manual";
  input.disabled = !isManual;
  input.placeholder = isManual ? "" : "Auto-detected by the service";
  field.classList.toggle("is-disabled", !isManual);
}

function isValidProjectorAccessHost(value) {
  return isValidIpv4Address(value) || isValidDomainName(value);
}

function isValidIpv4Address(value) {
  const parts = value.split(".");
  if (parts.length !== 4) return false;

  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith("0")) return false;
    const octet = Number(part);
    return Number.isInteger(octet) && octet >= 0 && octet <= 255;
  });
}

function isValidDomainName(value) {
  if (value.length > 253 || value.includes("..")) return false;

  const normalized = value.endsWith(".") ? value.slice(0, -1) : value;
  if (!normalized.includes(".")) return false;

  return normalized.split(".").every((label) => (
    label.length >= 1
    && label.length <= 63
    && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)
  ));
}

function bindStorageCopyButton() {
  const button = document.getElementById("ftpCopyEndpoint");
  if (!button || button.dataset.bound === "true") return;

  button.dataset.bound = "true";
  button.addEventListener("click", async () => {
    const endpoint = button.dataset.endpoint || "";
    if (!endpoint) return;

    const original = button.innerHTML;
    try {
      await copyText(endpoint);
      button.innerHTML = '<i class="fas fa-check"></i>Copied';
      window.setTimeout(() => {
        button.innerHTML = original;
      }, 1400);
    } catch {
      button.innerHTML = '<i class="fas fa-triangle-exclamation"></i>Copy failed';
      window.setTimeout(() => {
        button.innerHTML = original;
      }, 1400);
    }
  });
}

function bindRepositoryPicker() {
  const openButton = document.getElementById("openRepositoryPicker");
  const modal = document.getElementById("repositoryPickerModal");
  if (!openButton || !modal || modal.dataset.bound === "true") return;

  modal.dataset.bound = "true";
  openButton.addEventListener("click", () => {
    void openRepositoryPicker();
  });

  modal.querySelectorAll("[data-picker-close]").forEach((button) => {
    button.addEventListener("click", closeRepositoryPicker);
  });

  document.getElementById("repositoryPickerRoot")?.addEventListener("click", () => {
    if (repositoryPickerState.rootPath) {
      void loadRepositoryPickerDirectory(repositoryPickerState.rootPath);
    }
  });
  document.getElementById("repositoryPickerUp")?.addEventListener("click", () => {
    if (repositoryPickerState.parentPath) {
      void loadRepositoryPickerDirectory(repositoryPickerState.parentPath);
    }
  });
  document.getElementById("repositoryPickerNewFolder")?.addEventListener("click", showRepositoryCreateForm);
  document.getElementById("repositoryPickerCreateCancel")?.addEventListener("click", hideRepositoryCreateForm);
  document.getElementById("repositoryPickerCreateConfirm")?.addEventListener("click", () => {
    void createRepositoryFolder();
  });
  document.getElementById("repositoryPickerFolderName")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void createRepositoryFolder();
    }
  });
  document.getElementById("repositoryPickerUse")?.addEventListener("click", () => {
    if (!repositoryPickerState.currentPath) return;
    const input = document.getElementById("repositoryPath");
    if (input) input.value = repositoryPickerState.currentPath;
    closeRepositoryPicker();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.classList.contains("hidden")) {
      closeRepositoryPicker();
    }
  });
}

async function openRepositoryPicker() {
  const modal = document.getElementById("repositoryPickerModal");
  if (!modal) return;

  modal.classList.remove("hidden");
  const currentPath = document.getElementById("repositoryPath")?.value.trim() || "";
  hideRepositoryCreateForm();
  await loadRepositoryPickerDirectory(currentPath);
}

function closeRepositoryPicker() {
  document.getElementById("repositoryPickerModal")?.classList.add("hidden");
  hideRepositoryCreateForm();
}

async function loadRepositoryPickerDirectory(path) {
  const list = document.getElementById("repositoryPickerList");
  if (!list) return;

  list.innerHTML = `
    <div class="storage-picker-empty">
      <span class="loading loading-spinner loading-sm"></span>
      Reading folder
    </div>
  `;

  try {
    const query = path ? `?path=${encodeURIComponent(path)}` : "";
    const payload = await apiGet(`/api/system/directories${query}`);
    repositoryPickerState.currentPath = payload.path || "";
    repositoryPickerState.displayPath = payload.displayPath || payload.path || "";
    repositoryPickerState.rootPath = payload.rootPath || "";
    repositoryPickerState.parentPath = payload.parentPath || null;
    repositoryPickerState.selectable = Boolean(payload.selectable);
    repositoryPickerState.entries = Array.isArray(payload.entries) ? payload.entries : [];
    if (!repositoryPickerState.entries.some((entry) => entry.path === repositoryPickerState.highlightPath)) {
      repositoryPickerState.highlightPath = "";
    }
    hideRepositoryCreateForm();
    renderRepositoryPicker();
  } catch (error) {
    repositoryPickerState.currentPath = path || "";
    repositoryPickerState.displayPath = path || "";
    repositoryPickerState.rootPath = "";
    repositoryPickerState.parentPath = null;
    repositoryPickerState.selectable = false;
    repositoryPickerState.highlightPath = "";
    repositoryPickerState.entries = [];
    renderRepositoryPicker(errorMessage(error, "Failed to read folder."));
  }
}

function showRepositoryCreateForm() {
  const form = document.getElementById("repositoryPickerCreate");
  const input = document.getElementById("repositoryPickerFolderName");
  if (!form || !input || !repositoryPickerState.currentPath) return;

  form.classList.remove("hidden");
  input.value = "";
  input.focus();
}

function hideRepositoryCreateForm() {
  const form = document.getElementById("repositoryPickerCreate");
  const input = document.getElementById("repositoryPickerFolderName");
  form?.classList.add("hidden");
  if (input) input.value = "";
}

async function createRepositoryFolder() {
  const input = document.getElementById("repositoryPickerFolderName");
  const button = document.getElementById("repositoryPickerCreateConfirm");
  const name = input?.value.trim() || "";
  if (!name || !repositoryPickerState.currentPath) return;

  const original = button?.innerHTML || "";
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="loading loading-spinner loading-xs"></span> Creating';
  }

  try {
    const payload = await apiPost("/api/system/directories", {
      parentPath: repositoryPickerState.currentPath,
      name,
    });
    repositoryPickerState.highlightPath = payload.createdPath || "";
    hideRepositoryCreateForm();
    await loadRepositoryPickerDirectory(repositoryPickerState.currentPath);
  } catch (error) {
    renderRepositoryPicker(errorMessage(error, "Failed to create folder."));
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

function renderRepositoryPicker(errorText = "") {
  const currentLabel = document.getElementById("repositoryPickerCurrentLabel");
  const currentPath = document.getElementById("repositoryPickerCurrentPath");
  const list = document.getElementById("repositoryPickerList");
  const rootButton = document.getElementById("repositoryPickerRoot");
  const upButton = document.getElementById("repositoryPickerUp");
  const useButton = document.getElementById("repositoryPickerUse");
  const createButton = document.getElementById("repositoryPickerNewFolder");
  if (!currentLabel || !currentPath || !list || !rootButton || !upButton || !useButton || !createButton) return;

  currentLabel.textContent = "Current location";
  currentPath.textContent = repositoryPickerState.displayPath || repositoryPickerState.currentPath || "Reading the current repository folder";
  rootButton.disabled = !repositoryPickerState.rootPath || repositoryPickerState.rootPath === repositoryPickerState.currentPath;
  upButton.disabled = !repositoryPickerState.parentPath;
  useButton.disabled = !repositoryPickerState.selectable;
  createButton.disabled = !repositoryPickerState.currentPath || repositoryPickerState.currentPath === repositoryPickerState.rootPath;

  if (errorText) {
    list.innerHTML = `
      <div class="storage-picker-empty">
        <i class="fas fa-triangle-exclamation"></i>
        ${escapeHtml(errorText)}
      </div>
    `;
    return;
  }

  if (repositoryPickerState.entries.length === 0) {
    list.innerHTML = `
      <div class="storage-picker-empty">
        <i class="fas fa-folder-open"></i>
        This folder has no subfolders to browse
      </div>
    `;
    return;
  }

  list.innerHTML = repositoryPickerState.entries.map((entry) => `
    <button class="storage-picker-row ${entry.path === repositoryPickerState.highlightPath ? "is-created" : ""}" type="button" data-picker-path="${escapeHtml(entry.path)}">
      <i class="fas ${entry.type === "drive" ? "fa-hard-drive" : "fa-folder"}"></i>
      <span>
        <strong>${escapeHtml(entry.name)}</strong>
        <span>${escapeHtml(entry.path)}</span>
      </span>
      <i class="fas fa-chevron-right"></i>
    </button>
  `).join("");

  list.querySelectorAll("[data-picker-path]").forEach((button) => {
    button.addEventListener("click", () => {
      void loadRepositoryPickerDirectory(button.dataset.pickerPath || "");
    });
  });
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function formatBytes(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return "-";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = numeric;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function getStorageCapacityPercent(capacity) {
  const used = Number(capacity?.usedSpace);
  const total = Number(capacity?.totalSpace);
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

function renderRepositoryCapacity(capacity) {
  const value = document.getElementById("repositoryCapacityValue");
  const progress = document.getElementById("repositoryCapacityProgress");
  const desc = document.getElementById("repositoryCapacityDesc");

  if (!value || !progress || !desc) return;

  if (!capacity) {
    value.textContent = "Reading";
    progress.value = 0;
    desc.textContent = "Waiting for repository capacity data.";
    return;
  }

  if (capacity.error) {
    value.textContent = "Read failed";
    progress.value = 0;
    desc.textContent = capacity.error;
    return;
  }

  const percent = getStorageCapacityPercent(capacity);
  value.textContent = `${formatBytes(capacity.usedSpace)} / ${formatBytes(capacity.totalSpace)}`;
  progress.value = percent;
  desc.textContent = `Used / total capacity · Available ${formatBytes(capacity.availableSpace)} · ${percent}% Used`;
}

function renderFtpStatus(ftp, projectorAccessHost = "", repositoryCapacity = null) {
  const badge = document.getElementById("ftpBadge");
  const meta = document.getElementById("ftpMeta");
  const warning = document.getElementById("ftpWarning");
  const hero = document.getElementById("storageServiceHero");
  const endpointEl = document.getElementById("ftpEndpoint");
  const accessSummary = document.getElementById("ftpAccessSummary");
  const message = document.getElementById("ftpServiceMessage");
  const copyButton = document.getElementById("ftpCopyEndpoint");
  if (!badge || !meta || !warning) return;

  if (!ftp) {
    badge.className = "badge badge-outline";
    badge.textContent = "Unknown";
    hero?.setAttribute("data-state", "unknown");
    if (endpointEl) endpointEl.textContent = "ftp://--";
    if (accessSummary) accessSummary.textContent = "Waiting for service status";
    if (message) message.textContent = "Once configured, TMS uses this folder as the entry point for show content.";
    if (copyButton) {
      copyButton.disabled = true;
      copyButton.dataset.endpoint = "";
    }
    meta.innerHTML = "";
    warning.classList.add("hidden");
    return;
  }

  const labels = { running: "Running", starting: "Starting", stopped: "Stopped", error: "Error" };
  const badges = { running: "badge badge-success", starting: "badge badge-warning", stopped: "badge badge-ghost", error: "badge badge-error" };

  badge.className = badges[ftp.state] || "badge badge-outline";
  badge.textContent = labels[ftp.state] || ftp.state || "Unknown";
  hero?.setAttribute("data-state", ftp.state || "unknown");

  const endpoint = `ftp://${ftp.passiveHost || ftp.host}:${ftp.port}`;
  const login = [ftp.anonymous ? "anonymous" : "", ftp.username ? `account "${ftp.username}"` : ""]
    .filter(Boolean)
    .join(" + ") + " (read-only)";
  const passive = ftp.passiveHost
    ? `${ftp.passiveHost}:${ftp.passivePortRange?.min}-${ftp.passivePortRange?.max}`
    : "-";
  const accessHost = projectorAccessHost || ftp.passiveHost || ftp.host || "";

  if (endpointEl) endpointEl.textContent = endpoint;
  if (accessSummary) {
    accessSummary.textContent = projectorAccessHost
      ? `Projectors use the manual address ${projectorAccessHost}`
      : `Auto-detect access address ${accessHost || "-"}`;
  }
  if (message) {
    message.textContent = ftp.state === "running"
      ? `Projectors can reach it via ${endpoint} Reading the current content repository.`
      : "When the service status changes, the FTP endpoint projectors should use appears here.";
  }
  if (copyButton) {
    copyButton.disabled = !endpoint || ftp.state !== "running";
    copyButton.dataset.endpoint = endpoint;
  }

  meta.innerHTML = `
    ${renderStorageDiagnosticItem("FTP Address", endpoint)}
    ${renderStorageDiagnosticItem("Projector access address", projectorAccessHost || "Auto-detect")}
    ${renderStorageDiagnosticItem("Login method", login)}
    ${renderStorageDiagnosticItem("Root", ftp.rootPath || "-")}
    ${renderStorageDiagnosticItem("Total capacity", repositoryCapacity?.error ? "Read failed" : formatBytes(repositoryCapacity?.totalSpace))}
    ${renderStorageDiagnosticItem("Used capacity", repositoryCapacity?.error ? "-" : formatBytes(repositoryCapacity?.usedSpace))}
    ${renderStorageDiagnosticItem("Available capacity", repositoryCapacity?.error ? "-" : formatBytes(repositoryCapacity?.availableSpace))}
    ${renderStorageDiagnosticItem("Passive mode address", passive)}
  `;

  if (ftp.message) {
    warning.classList.remove("hidden");
    warning.querySelector("span").textContent = ftp.message;
  } else {
    warning.classList.add("hidden");
  }
}

function renderStorageDiagnosticItem(label, value) {
  return `
    <div class="storage-diagnostic-item">
      <span>${escapeHtml(label)}</span>
      <strong title="${escapeHtml(value)}">${escapeHtml(value)}</strong>
    </div>
  `;
}

// ── Ticketing Settings ──────────────────────────────────────────

const ticketingProviders = [
  ["vista", "Vista (Projection Web Service)"],
  ["finixx", "Finixx"],
];

const ticketingState = {
  editing: false,
  provider: "finixx",
  baseUrl: "",
  serviceUsername: "",
  hasPassword: false,
  hasApiKey: false,
  cinemaInfo: null,
  draft: createTicketingDraft(),
};

function createTicketingDraft(overrides = {}) {
  return {
    provider: "vista",
    baseUrl: "",
    serviceUsername: "",
    servicePassword: "",
    serviceApiKey: "",
    hasPassword: false,
    hasApiKey: false,
    tested: false,
    cinemaInfo: null,
    ...overrides,
  };
}

async function initTicketingSettings() {
  try {
    const response = await apiGet("/api/system/ticketing");
    if (response.finixx?.baseUrl) {
      ticketingState.provider = response.finixx.provider === "vista" ? "vista" : "finixx";
      ticketingState.baseUrl = response.finixx.baseUrl;
      ticketingState.serviceUsername = response.finixx.serviceUsername || "";
      ticketingState.hasPassword = Boolean(response.finixx.hasPassword);
      ticketingState.hasApiKey = Boolean(response.finixx.hasApiKey);
      ticketingState.cinemaInfo = response.finixx.cinemaInfo || null;
    }
  } catch (error) {
    showError("ticketingSettingsStatus", errorMessage(error, "Failed to load ticketing system settings."));
  }
  renderTicketingCard();
}

function renderTicketingCard() {
  const container = document.getElementById("ticketingCard");
  if (!container) return;

  if (!ticketingState.baseUrl && !ticketingState.editing) {
    container.innerHTML = `
      <div class="rounded-box border border-dashed border-base-300 bg-base-100 p-6 text-center">
        <p class="text-sm text-base-content/70">Ticketing system connection not configured yet.</p>
        <button type="button" class="btn btn-primary btn-sm mt-3" id="ticketingStartEdit">
          <i class="fas fa-plus"></i>
          Configure connection
        </button>
      </div>
    `;
    document.getElementById("ticketingStartEdit").addEventListener("click", () => {
      ticketingState.editing = true;
      ticketingState.draft = createTicketingDraft();
      renderTicketingCard();
    });
    return;
  }

  container.innerHTML = ticketingState.editing
    ? renderTicketingEdit()
    : renderTicketingReadonly();
  bindTicketingCardEvents();
}

function renderTicketingReadonly() {
  const info = ticketingState.cinemaInfo;
  const cinemaName = info?.locationName ? escapeHtml(info.locationName) : "-";
  const cinemaCode = info?.locationCode ? escapeHtml(info.locationCode) : "-";
  const wsName = info?.workstationName ? escapeHtml(info.workstationName) : "-";
  const wsId = info?.workstationId ? escapeHtml(info.workstationId) : "-";

  return `
    <article class="module-card settings-connection-card">
      <div class="icon-box"><i class="fas fa-ticket"></i></div>
      <div class="flex-1 min-w-0">
        <div class="settings-connection-head">
          <h4>${cinemaName}</h4>
          ${info ? '<span class="badge badge-success badge-sm">Connected</span>' : '<span class="badge badge-ghost badge-sm">Not verified</span>'}
        </div>
        <div class="settings-connection-meta">
          <span>System: ${escapeHtml(describeTicketingProvider(ticketingState.provider))}</span>
          <span>Address: ${escapeHtml(ticketingState.baseUrl)}</span>
          ${ticketingState.provider === "vista" ? `
            <span>Cinema code: ${cinemaCode}</span>
          ` : `
            <span>Service account: ${escapeHtml(ticketingState.serviceUsername || "-")}</span>
            <span>Service password: ${ticketingState.hasPassword ? "Configured" : "Not configured"}</span>
            <span>API Key: ${ticketingState.hasApiKey ? "Configured" : "Not configured"}</span>
            <span>Cinema code: ${cinemaCode}</span>
            <span>Workstation: ${wsName} (${wsId})</span>
          `}
        </div>
      </div>
      <div class="flex gap-1 flex-shrink-0 self-start">
        <button type="button" class="btn btn-ghost btn-sm" id="ticketingEditBtn" title="Edit">
          <i class="fas fa-pen"></i>
        </button>
      </div>
    </article>
  `;
}

function renderTicketingEdit() {
  const draft = ticketingState.draft;
  return `
    <article class="panel space-y-4">
      <div class="flex items-center gap-3">
        <div class="icon-box"><i class="fas fa-ticket"></i></div>
        <h4 class="font-bold">Ticketing system connection</h4>
      </div>

      <label class="setup-field">
        <span>Ticketing system</span>
        <select class="select select-bordered w-full" id="ticketingDraftProvider">
          ${ticketingProviders.map(([value, label]) => `<option value="${value}" ${draft.provider === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select>
      </label>

      <label class="setup-field">
        <span>${draft.provider === "vista" ? "Vista server address" : "Ticketing system address"}</span>
        <input class="input input-bordered w-full" id="ticketingDraftUrl" value="${escapeHtml(draft.baseUrl)}" placeholder="${draft.provider === "vista" ? "http://10.20.30.116" : "http://127.0.0.1:8080"}">
        ${draft.provider === "vista" ? '<small class="text-base-content/60">The Vista server AAM reads from. No login is needed: TMS reads the schedule from /WSVistaProjection/Service.svc.</small>' : ""}
      </label>

      ${draft.provider === "vista" ? "" : `
      <label class="setup-field">
        <span>Service username</span>
        <input class="input input-bordered w-full" id="ticketingDraftUsername" value="${escapeHtml(draft.serviceUsername)}" autocomplete="username" placeholder="Enter the vendor-provided service username">
      </label>

      <label class="setup-field">
        <span>Service password</span>
        <input class="input input-bordered w-full" id="ticketingDraftPassword" type="password" value="${escapeHtml(draft.servicePassword)}" autocomplete="new-password" placeholder="${draft.hasPassword ? "Saved; leave blank to keep unchanged" : "Enter the vendor-provided service password"}">
      </label>

      <label class="setup-field">
        <span>API Key</span>
        <input class="input input-bordered w-full" id="ticketingDraftApiKey" type="password" value="${escapeHtml(draft.serviceApiKey)}" autocomplete="off" placeholder="${draft.hasApiKey ? "Saved; leave blank to keep unchanged" : "Enter the vendor-provided API Key"}">
        <small class="text-base-content/60">Enter the ticketing system credentials provided by the vendor.</small>
      </label>
      `}

      <div class="setup-test-panel">
        <button type="button" class="btn btn-primary btn-sm" id="ticketingTestBtn">
          <i class="fas fa-plug"></i>
          ${draft.tested ? "Retest" : "Test connection"}
        </button>
        <div id="ticketingTestResult" class="setup-test-result${draft.tested ? " success" : ""}">
          ${draft.tested ? '<i class="fas fa-check-circle"></i>Connected' : '<i class="fas fa-circle-info"></i>Test the connection before saving.'}
        </div>
      </div>

      ${draft.tested && draft.cinemaInfo ? renderTicketingDeviceInfo(draft.cinemaInfo) : ""}

      <div class="flex justify-end gap-2 border-t border-base-300 pt-3">
        <button type="button" class="btn btn-ghost btn-sm" id="ticketingCancelBtn">Cancel</button>
        <button type="button" class="btn btn-primary btn-sm" id="ticketingSaveBtn" ${draft.tested ? "" : "disabled"}>
          <i class="fas fa-floppy-disk"></i>
          Save
        </button>
      </div>
    </article>
  `;
}

function renderTicketingDeviceInfo(info) {
  if (!info) return "";
  const fields = [
    { label: "Cinema name", value: info.locationName },
    { label: "Cinema code", value: info.locationCode },
    { label: "Workstation name", value: info.workstationName },
    { label: "Workstation ID", value: info.workstationId },
    { label: "Schedule", value: info.sessionSummary },
  ].filter((f) => f.value);
  if (fields.length === 0) return "";
  return `
    <div class="setup-info-card">
      <div class="setup-info-title"><i class="fas fa-building"></i><span>Connected cinema</span></div>
      <div class="setup-info-grid">
        ${fields.map((f) => `<div><span>${f.label}</span><strong>${escapeHtml(String(f.value))}</strong></div>`).join("")}
      </div>
    </div>
  `;
}

function bindTicketingCardEvents() {
  const editBtn = document.getElementById("ticketingEditBtn");
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      ticketingState.editing = true;
      ticketingState.draft = createTicketingDraft({
        provider: ticketingState.provider,
        baseUrl: ticketingState.baseUrl,
        serviceUsername: ticketingState.serviceUsername,
        hasPassword: ticketingState.hasPassword,
        hasApiKey: ticketingState.hasApiKey,
        tested: false,
        cinemaInfo: null,
      });
      renderTicketingCard();
    });
  }

  document.getElementById("ticketingDraftProvider")?.addEventListener("change", (event) => {
    ticketingState.draft.provider = event.target.value === "vista" ? "vista" : "finixx";
    ticketingState.draft.tested = false;
    ticketingState.draft.cinemaInfo = null;
    renderTicketingCard();
  });
  bindTicketingDraftInput("ticketingDraftUrl", "baseUrl");
  bindTicketingDraftInput("ticketingDraftUsername", "serviceUsername");
  bindTicketingDraftInput("ticketingDraftPassword", "servicePassword");
  bindTicketingDraftInput("ticketingDraftApiKey", "serviceApiKey");

  const testBtn = document.getElementById("ticketingTestBtn");
  if (testBtn) testBtn.addEventListener("click", () => void testTicketingConnection());

  const cancelBtn = document.getElementById("ticketingCancelBtn");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => {
      ticketingState.editing = false;
      renderTicketingCard();
    });
  }

  const saveBtn = document.getElementById("ticketingSaveBtn");
  if (saveBtn) saveBtn.addEventListener("click", () => void saveTicketingConfig());
}

function bindTicketingDraftInput(elementId, draftKey) {
  const input = document.getElementById(elementId);
  if (!input) return;
  input.addEventListener("input", () => {
    ticketingState.draft[draftKey] = input.value;
    ticketingState.draft.tested = false;
    ticketingState.draft.cinemaInfo = null;
    const result = document.getElementById("ticketingTestResult");
    if (result) {
      result.classList.remove("success", "error");
      result.innerHTML = '<i class="fas fa-circle-info"></i>Settings changed; test the connection again.';
    }
    const saveBtn = document.getElementById("ticketingSaveBtn");
    if (saveBtn) saveBtn.disabled = true;
  });
}

async function testTicketingConnection() {
  const btn = document.getElementById("ticketingTestBtn");
  const baseUrl = ticketingState.draft.baseUrl.trim();
  const serviceUsername = ticketingState.draft.serviceUsername.trim();
  const servicePassword = ticketingState.draft.servicePassword;
  const serviceApiKey = ticketingState.draft.serviceApiKey;
  if (!baseUrl) {
    setHallTestResult(document.getElementById("ticketingTestResult"), "error", "Enter the ticketing system address first.");
    return;
  }
  const provider = ticketingState.draft.provider === "vista" ? "vista" : "finixx";
  if (provider === "finixx" && !serviceUsername) {
    setHallTestResult(document.getElementById("ticketingTestResult"), "error", "Enter the service username.");
    return;
  }
  if (provider === "finixx" && !servicePassword && !ticketingState.draft.hasPassword) {
    setHallTestResult(document.getElementById("ticketingTestResult"), "error", "Enter the service password.");
    return;
  }
  if (provider === "finixx" && !serviceApiKey && !ticketingState.draft.hasApiKey) {
    setHallTestResult(document.getElementById("ticketingTestResult"), "error", "Enter the API Key.");
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Testing';
  setHallTestResult(document.getElementById("ticketingTestResult"), "", "Testing connection...");

  try {
    const result = await apiPost("/api/setup/finixx/test", {
      provider,
      baseUrl,
      serviceUsername,
      servicePassword,
      serviceApiKey,
    });
    ticketingState.draft.tested = true;
    ticketingState.draft.cinemaInfo = result.cinemaInfo || null;
    renderTicketingCard();
  } catch (error) {
    ticketingState.draft.tested = false;
    ticketingState.draft.cinemaInfo = null;
    setHallTestResult(document.getElementById("ticketingTestResult"), "error", errorMessage(error, "Connection test failed."));
    btn.innerHTML = '<i class="fas fa-plug"></i> Test connection';
    btn.disabled = false;
  }
}

async function saveTicketingConfig() {
  const btn = document.getElementById("ticketingSaveBtn");
  if (!ticketingState.draft.tested) return;

  btn.disabled = true;
  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';

  try {
    const response = await apiPost("/api/system/ticketing", {
      provider: ticketingState.draft.provider,
      baseUrl: ticketingState.draft.baseUrl.trim(),
      serviceUsername: ticketingState.draft.serviceUsername.trim(),
      servicePassword: ticketingState.draft.servicePassword,
      serviceApiKey: ticketingState.draft.serviceApiKey,
      cinemaInfo: ticketingState.draft.cinemaInfo,
    });
    ticketingState.provider = response.finixx.provider === "vista" ? "vista" : "finixx";
    ticketingState.baseUrl = response.finixx.baseUrl;
    ticketingState.serviceUsername = response.finixx.serviceUsername || "";
    ticketingState.hasPassword = Boolean(response.finixx.hasPassword);
    ticketingState.hasApiKey = Boolean(response.finixx.hasApiKey);
    ticketingState.cinemaInfo = response.finixx.cinemaInfo || null;
    ticketingState.editing = false;
    ticketingHallOptions = null;
    renderTicketingCard();
  } catch (error) {
    showError("ticketingSettingsStatus", errorMessage(error, "Save failed."));
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-floppy-disk"></i> Save';
  }
}

// ── Hall Settings ──────────────────────────────────────────────

const hallsState = {
  halls: [],
  editingIndex: -1,
  editDraft: null,
};

const addHallState = {
  step: 0,
  ticketingHalls: [],
  selectedHall: null,
  manualName: "",
  serverType: "gdc",
  host: "",
  port: "49153",
  username: "",
  password: "",
  tested: false,
  gdcDeviceInfo: null,
};

/** Projection server families and their default management ports. */
const SERVER_TYPES = [
  { value: "gdc", label: "GDC", port: "49153" },
  { value: "dolby", label: "Dolby IMS (IMS1000 / IMS2000 / IMS3000)", port: "10000" },
  { value: "barco", label: "Barco ICMP / ICMP-X", port: "43758" },
];

function normalizeServerTypeValue(value) {
  return SERVER_TYPES.some((item) => item.value === value) ? value : "gdc";
}

function serverTypeLabel(value) {
  return SERVER_TYPES.find((item) => item.value === normalizeServerTypeValue(value))?.label || "GDC";
}

function defaultServerPort(value) {
  return SERVER_TYPES.find((item) => item.value === normalizeServerTypeValue(value))?.port || "49153";
}

function renderServerTypeOptions(selected) {
  return SERVER_TYPES.map((item) => `
    <option value="${item.value}" ${item.value === normalizeServerTypeValue(selected) ? "selected" : ""}>${escapeHtml(item.label)}</option>
  `).join("");
}

/** Builds the connection-test / save payload fields shared by the edit form and the add dialog. */
function buildServerConnectionFields(source) {
  const serverType = normalizeServerTypeValue(source.serverType);
  return {
    serverType,
    host: String(source.host || "").trim(),
    port: String(source.port || "").trim(),
    username: serverType === "gdc" ? undefined : String(source.username || "").trim(),
    password: serverType === "gdc" || !source.password ? undefined : source.password,
  };
}

async function initHallSettings() {
  const addBtn = document.getElementById("hallAddBtn");
  if (addBtn && addBtn.dataset.bound !== "true") {
    addBtn.dataset.bound = "true";
    addBtn.addEventListener("click", () => void openAddHallModal());
  }
  bindAddHallModalEvents();

  try {
    const response = await apiGet("/api/system/halls");
    hallsState.halls = Array.isArray(response.halls) ? response.halls : [];
    try {
      const runtimeHalls = await getRuntimeHalls();
      mergeRuntimeStatus(runtimeHalls);
    } catch { /* optional */ }
    renderHallList();
  } catch (error) {
    showError("hallSettingsStatus", errorMessage(error, "Failed to load hall settings."));
  }
}

async function reloadHallList() {
  try {
    const response = await apiGet("/api/system/halls");
    hallsState.halls = Array.isArray(response.halls) ? response.halls : [];
    hallsState.editingIndex = -1;
    hallsState.editDraft = null;
    try {
      const runtimeHalls = await getRuntimeHalls(true);
      mergeRuntimeStatus(runtimeHalls);
    } catch { /* optional */ }
    renderHallList();
  } catch { /* keep current list */ }
}

function mergeRuntimeStatus(runtimeHalls) {
  if (!Array.isArray(runtimeHalls)) return;
  const runtimeMap = new Map();
  for (const rh of runtimeHalls) {
    const hallId = rh.registration?.hallId;
    if (hallId) runtimeMap.set(hallId, rh);
  }
  for (const hall of hallsState.halls) {
    const runtime = runtimeMap.get(hall.id) || runtimeMap.get(hall.finixxHallId);
    hall._runtimeState = runtime ? (runtime.snapshot?.connectivity?.state || "unknown") : undefined;
  }
}

// ── Hall List Rendering ──

function renderHallList() {
  const listEl = document.getElementById("hallSettingsList");
  if (!listEl) return;

  if (hallsState.halls.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-box border border-dashed border-base-300 bg-base-100 p-6 text-sm text-base-content/70 text-center">
        No halls configured yet.
      </div>
    `;
    return;
  }

  listEl.innerHTML = hallsState.halls.map((hall, index) =>
    hallsState.editingIndex === index
      ? renderHallCardEdit(hall, index)
      : renderHallCardReadonly(hall, index)
  ).join("");

  bindHallListEvents();
}

function renderHallCardReadonly(hall, index) {
  const stateBadge = hall._runtimeState
    ? `<span class="${getStateBadgeClass(hall._runtimeState)}">${escapeHtml(describeState(hall._runtimeState))}</span>`
    : '<span class="badge badge-ghost badge-sm">Unknown</span>';
  const endpoint = hall.host ? `${escapeHtml(hall.host)}:${escapeHtml(String(hall.port || defaultServerPort(hall.serverType)))}` : "Not configured";
  const serial = hall.gdcDeviceInfo?.serial ? escapeHtml(hall.gdcDeviceInfo.serial) : "-";

  return `
    <article class="module-card settings-connection-card" data-hall-index="${index}">
      <div class="icon-box"><i class="fas fa-clapperboard"></i></div>
      <div class="flex-1 min-w-0">
        <div class="settings-connection-head">
          <h4>${escapeHtml(hall.name)}</h4>
          ${stateBadge}
        </div>
        <div class="settings-connection-meta">
          <span>Server: ${escapeHtml(serverTypeLabel(hall.serverType))}</span>
          <span>Management address: ${endpoint}</span>
          <span>Device code: ${serial}</span>
        </div>
      </div>
      <div class="flex gap-1 flex-shrink-0 self-start">
        <button type="button" class="btn btn-ghost btn-sm" data-hall-edit="${index}" title="Edit">
          <i class="fas fa-pen"></i>
        </button>
        <button type="button" class="btn btn-ghost btn-sm text-error" data-hall-delete="${index}" title="Delete">
          <i class="fas fa-trash"></i>
        </button>
      </div>
    </article>
  `;
}

function renderHallCardEdit(hall, index) {
  const draft = hallsState.editDraft;
  return `
    <article class="panel space-y-4" data-hall-index="${index}">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-3">
          <div class="icon-box"><i class="fas fa-clapperboard"></i></div>
          <div>
            <h4 class="font-bold">${escapeHtml(hall.name)}</h4>
          </div>
        </div>
      </div>

      <label class="setup-field">
        <span>Ticketing hall code</span>
        <input class="input input-bordered w-full" data-edit-ticketing="${index}" list="ticketingHallOptions" value="${escapeHtml(draft.finixxHallId || "")}" placeholder="e.g. 2 (Vista screen number)" autocomplete="off">
        <small class="text-base-content/60">Links this hall to the hall/screen of the ticketing system, so its sessions land on this hall.</small>
        <datalist id="ticketingHallOptions">${renderTicketingHallOptions()}</datalist>
      </label>

      <label class="setup-field">
        <span>Model</span>
        <select class="select select-bordered w-full" data-edit-type="${index}">
          ${renderServerTypeOptions(draft.serverType)}
        </select>
      </label>

      <div class="grid grid-cols-[1fr_8rem] gap-3">
        <label class="setup-field">
          <span>Management IP</span>
          <input class="input input-bordered w-full" data-edit-host="${index}" value="${escapeHtml(draft.host || "")}" placeholder="192.168.10.11">
        </label>
        <label class="setup-field">
          <span>Management port</span>
          <input class="input input-bordered w-full" data-edit-port="${index}" value="${escapeHtml(String(draft.port || ""))}" placeholder="${defaultServerPort(draft.serverType)}">
        </label>
      </div>

      ${draft.serverType !== "gdc" ? `
        <div class="grid grid-cols-2 gap-3">
          <label class="setup-field">
            <span>Management username</span>
            <input class="input input-bordered w-full" data-edit-username="${index}" value="${escapeHtml(draft.username || "")}" placeholder="admin" autocomplete="off">
          </label>
          <label class="setup-field">
            <span>Management password</span>
            <input type="password" class="input input-bordered w-full" data-edit-password="${index}" value="${escapeHtml(draft.password || "")}"
              placeholder="${hall.hasPassword ? "Saved; leave blank to keep unchanged" : ""}" autocomplete="new-password">
          </label>
        </div>
      ` : ""}

      <div class="setup-test-panel">
        <button type="button" class="btn btn-primary btn-sm" data-edit-test="${index}">
          <i class="fas fa-plug"></i>
          ${draft.tested ? "Retest" : "Test connection"}
        </button>
        <div class="setup-test-result${draft.tested ? " success" : ""}" data-edit-result="${index}">
          ${draft.tested ? '<i class="fas fa-check-circle"></i>Connected' : '<i class="fas fa-circle-info"></i>Not tested yet. You can save without testing.'}
        </div>
      </div>

      ${draft.tested ? `<div>${renderGdcDeviceInfo(draft.gdcDeviceInfo)}</div>` : ""}

      <div class="flex justify-end gap-2 border-t border-base-300 pt-3">
        <button type="button" class="btn btn-ghost btn-sm" data-edit-cancel="${index}">Cancel</button>
        <button type="button" class="btn btn-primary btn-sm" data-edit-save="${index}">
          <i class="fas fa-floppy-disk"></i>
          Save
        </button>
      </div>
    </article>
  `;
}

function bindHallListEvents() {
  document.querySelectorAll("[data-hall-edit]").forEach((btn) => {
    btn.addEventListener("click", () => startEditHall(Number(btn.dataset.hallEdit)));
  });
  document.querySelectorAll("[data-hall-delete]").forEach((btn) => {
    btn.addEventListener("click", () => void deleteHall(Number(btn.dataset.hallDelete)));
  });

  document.querySelectorAll("[data-edit-host], [data-edit-port], [data-edit-username], [data-edit-password]").forEach((input) => {
    input.addEventListener("input", () => {
      const draft = hallsState.editDraft;
      if (input.dataset.editHost !== undefined) draft.host = input.value;
      else if (input.dataset.editPort !== undefined) draft.port = input.value;
      else if (input.dataset.editUsername !== undefined) draft.username = input.value;
      else draft.password = input.value;
      invalidateEditHallTest(Number(input.dataset.editHost ?? input.dataset.editPort ?? input.dataset.editUsername ?? input.dataset.editPassword));
    });
  });
  document.querySelectorAll("[data-edit-ticketing]").forEach((input) => {
    input.addEventListener("input", () => {
      hallsState.editDraft.finixxHallId = input.value;
    });
  });
  document.querySelectorAll("[data-edit-type]").forEach((select) => {
    select.addEventListener("change", () => {
      const draft = hallsState.editDraft;
      const previousDefault = defaultServerPort(draft.serverType);
      draft.serverType = normalizeServerTypeValue(select.value);
      if (!draft.port || String(draft.port) === previousDefault) draft.port = defaultServerPort(draft.serverType);
      draft.tested = false;
      draft.gdcDeviceInfo = null;
      renderHallList();
    });
  });
  document.querySelectorAll("[data-edit-test]").forEach((btn) => {
    btn.addEventListener("click", () => void testEditHall(Number(btn.dataset.editTest), btn));
  });
  document.querySelectorAll("[data-edit-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => cancelEditHall());
  });
  document.querySelectorAll("[data-edit-save]").forEach((btn) => {
    btn.addEventListener("click", () => void saveEditHall(Number(btn.dataset.editSave), btn));
  });
}

// ── Per-Hall Edit ──

/** Any change to the connection settings requires a new test, without re-rendering the form (keeps focus). */
function invalidateEditHallTest(index) {
  const draft = hallsState.editDraft;
  if (!draft) return;
  draft.tested = false;
  draft.gdcDeviceInfo = null;
  setHallTestResult(document.querySelector(`[data-edit-result="${index}"]`), "", "Not tested yet. You can save without testing.");
}

function startEditHall(index) {
  const hall = hallsState.halls[index];
  if (!hall) return;
  hallsState.editingIndex = index;
  hallsState.editDraft = {
    finixxHallId: hall.finixxHallId || hall.id,
    serverType: normalizeServerTypeValue(hall.serverType),
    host: hall.host || "",
    port: hall.port || defaultServerPort(hall.serverType),
    username: hall.username || "",
    password: "",
    tested: Boolean(hall.tested),
    gdcDeviceInfo: hall.gdcDeviceInfo || null,
  };
  renderHallList();
  void loadTicketingHallOptions();
}

// Halls/screens known to the ticketing system, offered when linking a hall.
let ticketingHallOptions = null;

async function loadTicketingHallOptions() {
  if (ticketingHallOptions) return;
  try {
    const config = await apiGet("/api/system/ticketing");
    if (!config.finixx?.baseUrl) return;
    const result = await apiPost("/api/setup/finixx/test", {});
    ticketingHallOptions = Array.isArray(result.halls) ? result.halls : [];
    const list = document.getElementById("ticketingHallOptions");
    if (list) list.innerHTML = renderTicketingHallOptions();
  } catch {
    /* optional: the field still takes a typed code */
  }
}

function renderTicketingHallOptions() {
  return (ticketingHallOptions || []).map((hall) => {
    const code = hall.finixxHallId || hall.id;
    return `<option value="${escapeHtml(code)}">${escapeHtml(hall.name || code)}</option>`;
  }).join("");
}

function cancelEditHall() {
  hallsState.editingIndex = -1;
  hallsState.editDraft = null;
  renderHallList();
}

async function testEditHall(index, btn) {
  const draft = hallsState.editDraft;
  if (!draft.host || !draft.port) {
    const resultEl = document.querySelector(`[data-edit-result="${index}"]`);
    setHallTestResult(resultEl, "error", "Enter the address and port first.");
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Testing';
  const resultEl = document.querySelector(`[data-edit-result="${index}"]`);
  setHallTestResult(resultEl, "", "Testing connection...");

  try {
    const hall = hallsState.halls[index];
    const response = await apiPost("/api/setup/gdc/test", {
      ...buildServerConnectionFields(draft),
      finixxHallId: hall?.finixxHallId || hall?.id,
    });
    draft.tested = true;
    draft.gdcDeviceInfo = response.deviceInfo || null;
    renderHallList();
  } catch (error) {
    draft.tested = false;
    draft.gdcDeviceInfo = null;
    setHallTestResult(resultEl, "error", errorMessage(error, "Connection test failed."));
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-plug"></i> Test connection';
  }
}

async function saveEditHall(index, btn) {
  const hall = hallsState.halls[index];
  const draft = hallsState.editDraft;
  if (!hall || !draft) return;
  if (!String(draft.host || "").trim()) {
    setHallTestResult(document.querySelector(`[data-edit-result="${index}"]`), "error", "Enter the server address.");
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';

  try {
    await apiPost("/api/system/halls/save", {
      id: hall.id,
      name: hall.name,
      finixxHallId: String(draft.finixxHallId || "").trim() || hall.finixxHallId,
      previousFinixxHallId: hall.finixxHallId,
      ...buildServerConnectionFields(draft),
      tested: Boolean(draft.tested),
      gdcDeviceInfo: draft.gdcDeviceInfo,
    });
    await reloadHallList();
  } catch (error) {
    showError("hallSettingsStatus", errorMessage(error, "Save failed."));
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-floppy-disk"></i> Save';
  }
}

// ── Per-Hall Delete ──

async function deleteHall(index) {
  const hall = hallsState.halls[index];
  if (!hall) return;
  if (!confirm(`Delete the hall"${hall.name}"binding?`)) return;

  try {
    await apiPost("/api/system/halls/delete", { finixxHallId: hall.finixxHallId || hall.id });
    await reloadHallList();
  } catch (error) {
    showError("hallSettingsStatus", errorMessage(error, "Delete failed."));
  }
}

// ── Add Hall Modal ──

function bindAddHallModalEvents() {
  const modal = document.getElementById("addHallModal");
  if (!modal || modal.dataset.bound === "true") return;
  modal.dataset.bound = "true";

  document.getElementById("addHallCancelBtn").addEventListener("click", closeAddHallModal);
  document.getElementById("addHallBackBtn").addEventListener("click", addHallGoBack);
  document.getElementById("addHallNextBtn").addEventListener("click", addHallGoNext);
  document.getElementById("addHallSaveBtn").addEventListener("click", () => void saveAddHall());
  document.getElementById("addHallTestBtn").addEventListener("click", () => void testAddHall());
  const manualName = document.getElementById("addHallManualName");
  manualName?.addEventListener("input", (event) => {
    addHallState.manualName = event.target.value;
    if (addHallState.manualName.trim()) {
      addHallState.selectedHall = null;
      renderAddHallList();
    }
    updateAddHallNextButton();
  });
  manualName?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addHallGoNext();
    }
  });

  const fieldMap = {
    addHallHost: "host",
    addHallPort: "port",
    addHallUsername: "username",
    addHallPassword: "password",
  };
  for (const [elementId, key] of Object.entries(fieldMap)) {
    document.getElementById(elementId)?.addEventListener("input", (event) => {
      addHallState[key] = event.target.value;
      addHallState.tested = false;
      addHallState.gdcDeviceInfo = null;
      updateAddHallStep1UI();
    });
  }
  document.getElementById("addHallType")?.addEventListener("change", (event) => {
    const previousDefault = defaultServerPort(addHallState.serverType);
    addHallState.serverType = normalizeServerTypeValue(event.target.value);
    if (!addHallState.port || addHallState.port === previousDefault) {
      addHallState.port = defaultServerPort(addHallState.serverType);
      document.getElementById("addHallPort").value = addHallState.port;
    }
    addHallState.tested = false;
    addHallState.gdcDeviceInfo = null;
    document.getElementById("addHallDeviceInfo").innerHTML = "";
    updateAddHallStep1UI();
  });
}

async function openAddHallModal() {
  resetAddHallState();
  const modal = document.getElementById("addHallModal");
  modal.showModal();
  showAddHallStep(0);

  const manualName = document.getElementById("addHallManualName");
  if (manualName) {
    manualName.value = "";
    manualName.focus();
  }
  updateAddHallNextButton();
  setStatusMessage("addHallListStatus", "info", "Checking the ticketing system...");
  document.getElementById("addHallList").innerHTML = "";

  try {
    const ticketingConfig = await apiGet("/api/system/ticketing");
    if (!ticketingConfig.finixx?.baseUrl) {
      setStatusMessage("addHallListStatus", "info", "No ticketing connection: type the hall name above. Halls can be linked to the ticketing system later.");
      return;
    }
    setStatusMessage("addHallListStatus", "info", "Fetching hall list from the ticketing system...");
    const result = await apiPost("/api/setup/finixx/test", { baseUrl: ticketingConfig.finixx.baseUrl });
    addHallState.ticketingHalls = Array.isArray(result.halls) ? result.halls : [];

    if (addHallState.ticketingHalls.length === 0) {
      setStatusMessage("addHallListStatus", "warning", "No hall list was returned by the ticketing system; type the hall name above.");
      return;
    }

    setStatusMessage("addHallListStatus", "success", `Fetched ${addHallState.ticketingHalls.length} halls.`);
    renderAddHallList();
  } catch (error) {
    setStatusMessage("addHallListStatus", "warning", `${errorMessage(error, "Failed to fetch hall list.")} You can still type the hall name above.`);
  }
}

function updateAddHallNextButton() {
  const button = document.getElementById("addHallNextBtn");
  if (button) button.disabled = !addHallState.selectedHall && !addHallState.manualName.trim();
}

function closeAddHallModal() {
  document.getElementById("addHallModal").close();
  resetAddHallState();
}

function resetAddHallState() {
  addHallState.step = 0;
  addHallState.ticketingHalls = [];
  addHallState.selectedHall = null;
  addHallState.manualName = "";
  addHallState.serverType = "gdc";
  addHallState.host = "";
  addHallState.port = "49153";
  addHallState.username = "";
  addHallState.password = "";
  addHallState.tested = false;
  addHallState.gdcDeviceInfo = null;
}

function showAddHallStep(step) {
  addHallState.step = step;
  document.getElementById("addHallStep0").classList.toggle("hidden", step !== 0);
  document.getElementById("addHallStep1").classList.toggle("hidden", step !== 1);
  document.getElementById("addHallBackBtn").classList.toggle("hidden", step === 0);
  document.getElementById("addHallNextBtn").classList.toggle("hidden", step !== 0);
  document.getElementById("addHallSaveBtn").classList.toggle("hidden", step !== 1);

  if (step === 1) {
    document.getElementById("addHallSelectedName").textContent = addHallState.selectedHall?.name || "-";
    document.getElementById("addHallType").value = addHallState.serverType;
    document.getElementById("addHallHost").value = addHallState.host;
    document.getElementById("addHallPort").value = addHallState.port;
    document.getElementById("addHallUsername").value = addHallState.username;
    document.getElementById("addHallPassword").value = addHallState.password;
    document.getElementById("addHallDeviceInfo").innerHTML = "";
    updateAddHallStep1UI();
  }
}

function renderAddHallList() {
  const listEl = document.getElementById("addHallList");
  const existingIds = new Set(hallsState.halls.map((h) => h.finixxHallId || h.id));

  listEl.innerHTML = addHallState.ticketingHalls.map((hall, i) => {
    const hallId = hall.finixxHallId || hall.id;
    const exists = existingIds.has(hallId);
    const selected = addHallState.selectedHall?.id === hall.id;
    const cls = exists
      ? "opacity-50 cursor-not-allowed"
      : selected
        ? "border-primary bg-primary/8 cursor-pointer"
        : "hover:border-primary/40 cursor-pointer";

    return `
      <div class="rounded-box border border-base-300 p-3 flex items-center gap-3 transition-colors ${cls}"
           data-add-hall-pick="${exists ? "" : i}" ${exists ? "" : 'role="button" tabindex="0"'}>
        <div class="w-8 h-8 bg-primary/12 rounded-lg flex items-center justify-center text-primary text-sm">
          <i class="fas fa-clapperboard"></i>
        </div>
        <div class="flex-1 min-w-0">
          <div class="font-medium text-sm">${escapeHtml(hall.name)}</div>
          <div class="text-xs text-base-content/50">${escapeHtml(hallId)}</div>
        </div>
        ${exists ? '<span class="badge badge-ghost badge-sm">Configured</span>' : ""}
        ${selected ? '<i class="fas fa-check-circle text-primary"></i>' : ""}
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-add-hall-pick]").forEach((el) => {
    const idx = el.dataset.addHallPick;
    if (idx === "") return;
    el.addEventListener("click", () => {
      addHallState.selectedHall = addHallState.ticketingHalls[Number(idx)];
      addHallState.manualName = "";
      const manualInput = document.getElementById("addHallManualName");
      if (manualInput) manualInput.value = "";
      renderAddHallList();
      updateAddHallNextButton();
    });
  });

  updateAddHallNextButton();
}

function addHallGoBack() {
  if (addHallState.selectedHall?.manual) addHallState.selectedHall = null;
  addHallState.tested = false;
  addHallState.gdcDeviceInfo = null;
  addHallState.host = "";
  addHallState.port = defaultServerPort(addHallState.serverType);
  showAddHallStep(0);
}

function addHallGoNext() {
  const manualName = addHallState.manualName.trim();
  if (!addHallState.selectedHall && manualName) {
    const duplicate = hallsState.halls.some((hall) => String(hall.name || "").trim().toLowerCase() === manualName.toLowerCase());
    if (duplicate) {
      setStatusMessage("addHallListStatus", "error", `A hall named "${manualName}" already exists.`);
      return;
    }
    const id = `local-${Date.now().toString(36)}`;
    addHallState.selectedHall = { id, finixxHallId: id, name: manualName, manual: true };
  }
  if (!addHallState.selectedHall) return;
  showAddHallStep(1);
}

function updateAddHallStep1UI() {
  const testResult = document.getElementById("addHallTestResult");
  const saveBtn = document.getElementById("addHallSaveBtn");
  document.getElementById("addHallCredentials")?.classList.toggle("hidden", addHallState.serverType === "gdc");
  const hasAddress = Boolean(addHallState.host.trim() && addHallState.port.trim());
  if (addHallState.tested) {
    setHallTestResult(testResult, "success", "Connected.");
  } else {
    setHallTestResult(testResult, "", hasAddress
      ? "Not tested yet. You can save now and the hall connects when the server is reachable."
      : "Enter the server address.");
  }
  saveBtn.disabled = !hasAddress;
}

async function testAddHall() {
  const btn = document.getElementById("addHallTestBtn");
  const host = addHallState.host.trim();
  const port = addHallState.port.trim();
  const testResult = document.getElementById("addHallTestResult");

  if (!host || !port) {
    setHallTestResult(testResult, "error", "Enter the address and port first.");
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Testing';
  setHallTestResult(testResult, "", "Testing connection...");

  try {
    const response = await apiPost("/api/setup/gdc/test", buildServerConnectionFields(addHallState));
    addHallState.tested = true;
    addHallState.gdcDeviceInfo = response.deviceInfo || null;
    document.getElementById("addHallDeviceInfo").innerHTML = renderGdcDeviceInfo(response.deviceInfo);
    updateAddHallStep1UI();
    btn.innerHTML = '<i class="fas fa-rotate"></i> Retest';
  } catch (error) {
    addHallState.tested = false;
    addHallState.gdcDeviceInfo = null;
    document.getElementById("addHallDeviceInfo").innerHTML = "";
    setHallTestResult(testResult, "error", errorMessage(error, "Connection test failed."));
    btn.innerHTML = '<i class="fas fa-plug"></i> Test connection';
  } finally {
    btn.disabled = false;
  }
}

async function saveAddHall() {
  if (!addHallState.selectedHall || !addHallState.host.trim() || !addHallState.port.trim()) return;
  const btn = document.getElementById("addHallSaveBtn");
  btn.disabled = true;
  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';

  try {
    const hall = addHallState.selectedHall;
    await apiPost("/api/system/halls/save", {
      id: hall.id,
      name: hall.name,
      finixxHallId: hall.finixxHallId || hall.id,
      ...buildServerConnectionFields(addHallState),
      tested: addHallState.tested,
      gdcDeviceInfo: addHallState.gdcDeviceInfo,
    });
    closeAddHallModal();
    await reloadHallList();
  } catch (error) {
    showError("hallSettingsStatus", errorMessage(error, "Failed to add hall."));
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-floppy-disk"></i> Save';
  }
}

// ── Hall Shared Helpers ──

function renderGdcDeviceInfo(deviceInfo) {
  const fields = [
    { label: "Device code", value: deviceInfo?.serial, emphasized: true },
    { label: "Model", value: deviceInfo?.model },
    { label: "Software version", value: deviceInfo?.softwareVersion },
    { label: "Firmware version", value: deviceInfo?.firmwareVersion },
  ].filter((item) => item.value);

  if (fields.length === 0) {
    return '<div class="hall-device-info"><div class="is-serial"><span>Device code</span><strong>Not fetched</strong></div></div>';
  }

  return `
    <div class="hall-device-info">
      ${fields.map((item) => `
        <div class="${item.emphasized ? "is-serial" : ""}">
          <span>${item.label}</span>
          <strong>${escapeHtml(String(item.value))}</strong>
        </div>
      `).join("")}
    </div>
  `;
}

function setHallTestResult(el, type, message) {
  if (!el) return;
  el.classList.remove("success", "error");
  if (type) el.classList.add(type);
  const icon = type === "success" ? "fa-check-circle" : type === "error" ? "fa-circle-xmark" : "fa-circle-info";
  el.innerHTML = `<i class="fas ${icon}"></i>${escapeHtml(message)}`;
}

function getStateBadgeClass(state) {
  const map = {
    online: "badge badge-success badge-sm",
    offline: "badge badge-error badge-sm",
    unknown: "badge badge-ghost badge-sm",
  };
  return map[state] || map.unknown;
}

function describeState(state) {
  const map = {
    online: "Online", offline: "Offline", unknown: "Unknown",
  };
  return map[state] || "Unknown";
}

// ── Shared Utilities ──────────────────────────────────────────

function showError(id, message) {
  const node = document.getElementById(id);
  if (!node) return;
  node.classList.remove("hidden");
  node.querySelector("span").textContent = message;
}

function hideError(id) {
  document.getElementById(id)?.classList.add("hidden");
}

function setStatusMessage(id, type, message) {
  const node = document.getElementById(id);
  if (!node) return;

  const classMap = { success: "alert alert-success", error: "alert alert-error", warning: "alert alert-warning", info: "alert alert-info" };
  const iconMap = { success: "fa-circle-check", error: "fa-circle-xmark", warning: "fa-triangle-exclamation", info: "fa-circle-info" };

  node.className = classMap[type] || classMap.info;
  node.innerHTML = `<i class="fas ${iconMap[type] || iconMap.info}"></i><span>${escapeHtml(message)}</span>`;
}

function setChecked(id, value) {
  const input = document.getElementById(id);
  if (input) input.checked = value;
}

function errorMessage(error, fallback) {
  return error instanceof Error ? error.message : fallback;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ── Complex Setup ───────────────────────────────────────────────

const complexLanguageSuggestions = [
  "Vietnamese", "English", "French", "German", "Spanish", "Italian", "Portuguese", "Russian",
  "Chinese (Mandarin)", "Chinese (Cantonese)", "Japanese", "Korean", "Thai", "Indonesian",
  "Malay", "Hindi", "Tagalog", "Khmer", "Lao", "Arabic",
];

const complexCountrySuggestions = [
  "Vietnam", "United Kingdom", "United States", "Australia", "Singapore", "Thailand", "Malaysia",
  "Indonesia", "Philippines", "Cambodia", "Laos", "South Korea", "Japan", "China", "Hong Kong",
  "Taiwan", "India", "France", "Germany",
];

const complexState = {
  audioLanguages: [],
  subtitleLanguages: [],
  logo: null,
};

async function initComplexSettings() {
  fillDatalist("complexLanguageOptions", complexLanguageSuggestions);
  fillDatalist("complexCountryOptions", complexCountrySuggestions);
  fillTimezoneSelect("Asia/Ho_Chi_Minh");

  document.querySelectorAll("[data-language-list]").forEach((field) => {
    const key = field.dataset.languageList;
    const input = field.querySelector("input");
    const add = () => {
      const value = input.value.trim();
      if (!value) return;
      const exists = complexState[key].some((item) => item.toLowerCase() === value.toLowerCase());
      if (!exists) complexState[key].push(value);
      input.value = "";
      renderComplexLanguages();
    };
    field.querySelector("[data-language-add]")?.addEventListener("click", add);
    input?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        add();
      }
    });
    field.querySelector(".complex-language-items")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-language-remove]");
      if (!button) return;
      complexState[key].splice(Number(button.dataset.languageRemove), 1);
      renderComplexLanguages();
    });
  });

  document.getElementById("complexLogoFile")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      showError("complexSettingsStatus", "The logo must be a PNG, JPEG or WebP image.");
      return;
    }
    if (file.size > 500 * 1024) {
      showError("complexSettingsStatus", "The logo is too large (max 500 KB).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      complexState.logo = String(reader.result || "");
      hideError("complexSettingsStatus");
      renderComplexLogo();
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("complexLogoRemove")?.addEventListener("click", () => {
    complexState.logo = null;
    renderComplexLogo();
  });

  document.getElementById("complexForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveComplexSettings();
  });

  try {
    const { complex } = await apiGet("/api/system/complex");
    applyComplexSettings(complex);
  } catch (error) {
    showError("complexSettingsStatus", errorMessage(error, "Failed to load complex settings."));
  }
}

function applyComplexSettings(complex) {
  document.getElementById("complexName").value = complex?.name || "";
  document.getElementById("complexCountry").value = complex?.country || "";
  fillTimezoneSelect(complex?.timezone || "Asia/Ho_Chi_Minh");
  complexState.audioLanguages = [...(complex?.audioLanguages || [])];
  complexState.subtitleLanguages = [...(complex?.subtitleLanguages || [])];
  complexState.logo = complex?.logo || null;
  renderComplexLanguages();
  renderComplexLogo();
}

async function saveComplexSettings() {
  const button = document.getElementById("complexSave");
  const original = button?.innerHTML || "";
  hideError("complexSettingsStatus");
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Saving';
  }

  try {
    const { complex } = await apiPost("/api/system/complex", {
      name: document.getElementById("complexName").value,
      timezone: document.getElementById("complexTimezone").value,
      country: document.getElementById("complexCountry").value,
      audioLanguages: complexState.audioLanguages,
      subtitleLanguages: complexState.subtitleLanguages,
      logo: complexState.logo,
    });
    applyComplexSettings(complex);
    void refreshComplexBrand(complex);
    toast.success("Complex details saved.");
  } catch (error) {
    showError("complexSettingsStatus", errorMessage(error, "Save failed."));
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

function renderComplexLanguages() {
  document.querySelectorAll("[data-language-list]").forEach((field) => {
    const items = complexState[field.dataset.languageList];
    const list = field.querySelector(".complex-language-items");
    if (!list) return;
    list.innerHTML = items.map((item, index) => `
      <li class="complex-language-item">
        <span>${escapeHtml(item)}</span>
        <button type="button" class="btn btn-ghost btn-xs" data-language-remove="${index}" aria-label="Remove ${escapeHtml(item)}">
          <i class="fas fa-trash"></i>
        </button>
      </li>
    `).join("");
  });
}

function renderComplexLogo() {
  const preview = document.getElementById("complexLogoPreview");
  if (!preview) return;
  preview.innerHTML = complexState.logo
    ? `<img src="${escapeHtml(complexState.logo)}" alt="Cinema logo">`
    : '<span class="text-sm text-base-content/50">No logo</span>';
  const remove = document.getElementById("complexLogoRemove");
  if (remove) remove.disabled = !complexState.logo;
}

function fillDatalist(id, values) {
  const list = document.getElementById(id);
  if (list) list.innerHTML = values.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("");
}

function fillTimezoneSelect(selected) {
  const select = document.getElementById("complexTimezone");
  if (!select) return;
  let zones = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = ["Asia/Ho_Chi_Minh", "Asia/Bangkok", "Asia/Singapore", "UTC"];
  }
  if (selected && !zones.includes(selected)) zones = [selected, ...zones];
  select.innerHTML = zones.map((zone) => `<option value="${escapeHtml(zone)}" ${zone === selected ? "selected" : ""}>${escapeHtml(zone)}</option>`).join("");
}

function describeTicketingProvider(provider) {
  return provider === "vista" ? "Vista" : "Finixx";
}

async function loadSchedulerGuardSettings() {
  try {
    const { settings } = await apiGet("/api/system/scheduler-guard");
    const enabled = document.getElementById("schedulerGuardEnabled");
    const minutes = document.getElementById("schedulerGuardMinutes");
    if (enabled) enabled.checked = Boolean(settings?.enabled);
    if (minutes) minutes.value = String(settings?.minutes ?? 10);
  } catch (error) {
    showError("miscSettingsStatus", errorMessage(error, "Failed to load the scheduler setting."));
  }
}

async function saveSchedulerGuardSettings() {
  const enabled = document.getElementById("schedulerGuardEnabled");
  const minutes = document.getElementById("schedulerGuardMinutes");
  try {
    const { settings } = await apiPost("/api/system/scheduler-guard", {
      enabled: Boolean(enabled?.checked),
      minutes: Number(minutes?.value || 10),
    });
    if (minutes) minutes.value = String(settings.minutes);
    toast.success(settings.enabled ? `Scheduler goes back ON after ${settings.minutes} min in manual mode.` : "Automatic scheduler restore is off.");
  } catch (error) {
    showError("miscSettingsStatus", errorMessage(error, "Save failed."));
    await loadSchedulerGuardSettings();
  }
}
