const STATUS_CONFIG = {
  info: {
    className: "alert alert-info",
    icon: "fa-circle-info",
  },
  success: {
    className: "alert alert-success",
    icon: "fa-circle-check",
  },
  warning: {
    className: "alert alert-warning",
    icon: "fa-triangle-exclamation",
  },
  error: {
    className: "alert alert-error",
    icon: "fa-circle-xmark",
  },
};

const HALL_OFFLINE_MESSAGES = {
  playlist: "The hall device is offline; playlists, CPLs and automation commands cannot be read.",
  cpl: "The hall device is offline; CPLs on the device cannot be read.",
  kdm: "The hall device is offline; KDMs on the device cannot be read.",
  log: "The hall device is offline; server logs cannot be read.",
};

const HALL_NOT_FOUND_MESSAGE = "Current hall not found; select a hall again from the left.";
const HALL_NOT_FOUND_PATTERNS = [
  /runtime hall not found/i,
  /unknown hall runtime/i,
  /Target hall not found/,
];

export function getHallOfflineMessage(section) {
  return HALL_OFFLINE_MESSAGES[section] || "The hall device is offline; device data cannot be read.";
}

export function getHallNotFoundMessage() {
  return HALL_NOT_FOUND_MESSAGE;
}

export function getHallStatusErrorMessage(error, fallback) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (HALL_NOT_FOUND_PATTERNS.some((pattern) => pattern.test(message))) {
    return HALL_NOT_FOUND_MESSAGE;
  }
  return message || fallback;
}

export function renderStatusAlert(node, { type = "info", message = "", icon = "" } = {}) {
  if (!node) {
    return;
  }

  const config = STATUS_CONFIG[type] || STATUS_CONFIG.info;
  node.className = config.className;
  node.innerHTML = `<i class="fas ${icon || config.icon}"></i><span>${escapeHtml(message)}</span>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
