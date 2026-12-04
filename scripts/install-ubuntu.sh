#!/usr/bin/env bash
# P.TMS installer for Ubuntu 22.04 / 24.04 / 26.04 (also Debian 12+).
#
# Run from the root of the P.TMS source folder:
#   sudo bash scripts/install-ubuntu.sh
#
# Re-running the script upgrades the app and keeps data, settings and the database.
#
# Options:
#   --app-dir DIR          Where the app is installed. Default: /opt/cinetms.
#                          If this is the source folder itself, the app is built in place.
#   --data-dir DIR         Where P.TMS keeps its data (database config, repository).
#                          Use a big disk here, e.g. /data/cinetms. Default: /var/lib/cinetms
#   --port PORT            Web UI port. Default: 80, so the UI opens with just http://<IP>.
#                          An upgrade keeps the port of the existing installation.
#   --ftp-port PORT        Repository FTP port. Default: 2121
#   --pasv-host IP         LAN IP projection servers use to reach this machine (FTP passive mode).
#                          Without it the script lists this machine's IPs and asks
#                          (Enter = the detected IP, or type another IP).
#   --no-mysql             Do not install MySQL (use an existing/external MySQL server).
#   --with-kdm-downloader  Also install the China Film Huaxia KDM downloader (Playwright + Chromium).
#   --no-firewall          Do not open ports in ufw.
#   -h, --help             Show this help.

set -Eeuo pipefail

APP_NAME="cinetms"
APP_DIR="/opt/${APP_NAME}"
APP_USER="${APP_NAME}"
DATA_DIR="/var/lib/${APP_NAME}"
WEB_PORT=""
FTP_PORT=2121
PASV_MIN=41000
PASV_MAX=41100
PASV_HOST=""
INSTALL_MYSQL=1
INSTALL_KDM_DOWNLOADER=0
CONFIGURE_FIREWALL=1
NODE_MAJOR=22
DB_NAME="cinetms"
DB_USER="cinetms"
DB_CREDENTIALS_FILE="/root/${APP_NAME}-database.txt"
SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"

# ---------------------------------------------------------------- helpers

info()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()    { printf '\033[1;32m OK\033[0m %s\n' "$*"; }
warn()  { printf '\033[1;33m !!\033[0m %s\n' "$*" >&2; }
fail()  { printf '\033[1;31mERR\033[0m %s\n' "$*" >&2; exit 1; }
trap 'fail "Installation stopped at line ${LINENO}. Fix the error above and run the script again."' ERR

usage() { awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0; }

is_port() { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= 1 && $1 <= 65535 )); }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-dir) APP_DIR="${2:?--app-dir needs a value}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?--data-dir needs a value}"; shift 2 ;;
    --port) WEB_PORT="${2:?--port needs a value}"; shift 2 ;;
    --ftp-port) FTP_PORT="${2:?--ftp-port needs a value}"; shift 2 ;;
    --pasv-host) PASV_HOST="${2:?--pasv-host needs a value}"; shift 2 ;;
    --no-mysql) INSTALL_MYSQL=0; shift ;;
    --with-kdm-downloader) INSTALL_KDM_DOWNLOADER=1; shift ;;
    --no-firewall) CONFIGURE_FIREWALL=0; shift ;;
    -h|--help) usage ;;
    *) fail "Unknown option: $1 (see --help)" ;;
  esac
done

# No --port: keep the port of an existing installation, otherwise use 80.
if [[ -z "$WEB_PORT" ]]; then
  if [[ -f "$SERVICE_FILE" ]]; then
    WEB_PORT="$(sed -n 's/^Environment=PORT=//p' "$SERVICE_FILE" | head -n1)"
  fi
  [[ -n "$WEB_PORT" ]] || WEB_PORT=80
fi
is_port "$WEB_PORT" || fail "Invalid --port: $WEB_PORT"
is_port "$FTP_PORT" || fail "Invalid --ftp-port: $FTP_PORT"
[[ "$DATA_DIR" = /* ]] || fail "--data-dir must be an absolute path"
[[ "$APP_DIR" = /* && "$APP_DIR" != "/" ]] || fail "--app-dir must be an absolute path"
APP_DIR="${APP_DIR%/}"
if [[ -n "$PASV_HOST" && ! "$PASV_HOST" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
  fail "--pasv-host must be an IPv4 address"
fi

# ---------------------------------------------------------------- checks

[[ $EUID -eq 0 ]] || fail "Run this script with sudo: sudo bash $0"

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -f "$SOURCE_DIR/package.json" && -d "$SOURCE_DIR/src/server" && -d "$SOURCE_DIR/web" ]] \
  || fail "Run the script from inside the P.TMS source folder (scripts/install-ubuntu.sh)."

. /etc/os-release
case "${ID:-}" in
  ubuntu|debian) ;;
  *) [[ "${ID_LIKE:-}" == *debian* ]] || fail "Only Ubuntu/Debian are supported (found ${PRETTY_NAME:-unknown})." ;;
esac
# ---------------------------------------------------------------- this machine's IP

# IPv4 addresses of this machine (no loopback / docker bridges), as "IP interface" lines.
list_lan_ips() {
  ip -o -4 addr show scope global 2>/dev/null \
    | awk '{ split($4, a, "/"); print a[1], $2 }' \
    | grep -Ev ' (docker[0-9]*|br-[0-9a-f]+|veth[0-9a-z]*|virbr[0-9]*|lxcbr[0-9]*)$' || true
}

# IP of the interface that holds the default route.
default_route_ip() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit } }'
}

if [[ -z "$PASV_HOST" ]]; then
  mapfile -t LAN_IPS < <(list_lan_ips)
  DEFAULT_IP="$(default_route_ip)"
  [[ -n "$DEFAULT_IP" || ${#LAN_IPS[@]} -eq 0 ]] || DEFAULT_IP="${LAN_IPS[0]%% *}"

  if [[ -t 0 ]]; then
    # Interactive: show the detected addresses, Enter keeps the default, or type a number / an IP.
    echo
    echo "IP address projection servers use to reach this machine (web UI + content FTP):"
    if (( ${#LAN_IPS[@]} )); then
      for i in "${!LAN_IPS[@]}"; do
        printf '  %d) %s\n' "$((i + 1))" "${LAN_IPS[$i]}"
      done
    else
      echo "  (no address detected)"
    fi
    while true; do
      read -r -p "Choose a number or type an IP${DEFAULT_IP:+ [Enter = ${DEFAULT_IP}]}: " CHOICE
      if [[ -z "$CHOICE" && -n "$DEFAULT_IP" ]]; then
        PASV_HOST="$DEFAULT_IP"
      elif [[ "$CHOICE" =~ ^[0-9]+$ ]] && (( CHOICE >= 1 && CHOICE <= ${#LAN_IPS[@]} )); then
        PASV_HOST="${LAN_IPS[$((CHOICE - 1))]%% *}"
      else
        PASV_HOST="$CHOICE"
      fi
      [[ "$PASV_HOST" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] && break
      echo "  \"${CHOICE}\" is not a valid choice or IPv4 address, try again."
    done
  else
    # Non-interactive (e.g. piped): use the address of the default route.
    [[ -n "$DEFAULT_IP" ]] || fail "Could not find an IPv4 address on this machine; pass it with --pasv-host <IP>."
    PASV_HOST="$DEFAULT_IP"
    (( ${#LAN_IPS[@]} <= 1 )) || warn "Several network addresses found; using ${PASV_HOST}. Use --pasv-host to choose another."
  fi
fi
[[ "$PASV_HOST" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || fail "Invalid IP address: ${PASV_HOST}"

info "Installing P.TMS on ${PRETTY_NAME}"
info "Source: ${SOURCE_DIR} -> ${APP_DIR}, data: ${DATA_DIR}"
info "IP for projection servers: ${PASV_HOST}"

export DEBIAN_FRONTEND=noninteractive

# ---------------------------------------------------------------- base packages

info "Installing base packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg rsync openssl >/dev/null
ok "Base packages"

# ---------------------------------------------------------------- Node.js

current_node_major=0
if command -v node >/dev/null 2>&1; then
  current_node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
fi
if (( current_node_major < NODE_MAJOR )); then
  info "Installing Node.js ${NODE_MAJOR} (NodeSource)"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
ok "Node.js $(node -v), npm $(npm -v)"

# ---------------------------------------------------------------- MySQL

DB_PASSWORD=""
if (( INSTALL_MYSQL )); then
  info "Installing MySQL server"
  if ! dpkg -s mysql-server >/dev/null 2>&1; then
    apt-get install -y -qq mysql-server >/dev/null
  fi
  systemctl enable --now mysql >/dev/null 2>&1 || systemctl enable --now mysqld >/dev/null 2>&1 || true

  # Reuse the password from a previous run so the app keeps working after an upgrade.
  if [[ -f "$DB_CREDENTIALS_FILE" ]]; then
    DB_PASSWORD="$(sed -n 's/^password: //p' "$DB_CREDENTIALS_FILE" | head -n1)"
  fi
  if [[ -z "$DB_PASSWORD" ]]; then
    DB_PASSWORD="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 24)"
  fi

  mysql --protocol=socket -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASSWORD}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL

  umask 077
  cat > "$DB_CREDENTIALS_FILE" <<EOF
P.TMS database (enter these in the setup wizard)
host: 127.0.0.1
port: 3306
database: ${DB_NAME}
username: ${DB_USER}
password: ${DB_PASSWORD}
EOF
  umask 022
  ok "MySQL ready, database '${DB_NAME}', credentials saved in ${DB_CREDENTIALS_FILE}"
else
  warn "Skipping MySQL; the setup wizard will ask for an existing MySQL 8 server."
fi

# ---------------------------------------------------------------- user and folders

if ! id -u "$APP_USER" >/dev/null 2>&1; then
  info "Creating system user ${APP_USER}"
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi

mkdir -p "$APP_DIR" "$DATA_DIR/repository/DCP" "$DATA_DIR/repository/KDM"

# Stop the running service during an upgrade.
if systemctl is-active --quiet "$APP_NAME" 2>/dev/null; then
  info "Stopping running P.TMS for upgrade"
  systemctl stop "$APP_NAME"
fi

if [[ "$(realpath -m "$SOURCE_DIR")" == "$(realpath -m "$APP_DIR")" ]]; then
  info "Building in place in ${APP_DIR}"
else
info "Copying application files"
rsync -a --delete \
  --exclude '.git/' --exclude 'node_modules/' --exclude 'dist/' \
  --exclude '.tms' --exclude 'storage/' --exclude '.claude/' \
  --exclude '.npm/' --exclude '.playwright/' --exclude 'build-info.json' \
  --exclude 'scripts/kdm-auto-download-ts/node_modules/' \
  --exclude 'scripts/kdm-auto-download-ts/dist/' \
  --exclude 'scripts/kdm-auto-download-ts/.state/' \
  "$SOURCE_DIR/" "$APP_DIR/"
fi

# The app keeps its data in <app>/.tms; point that at the data folder.
if [[ -e "$APP_DIR/.tms" && ! -L "$APP_DIR/.tms" ]]; then
  info "Moving existing $APP_DIR/.tms data to $DATA_DIR"
  rsync -a "$APP_DIR/.tms/" "$DATA_DIR/"
  rm -rf "$APP_DIR/.tms"
fi
ln -sfn "$DATA_DIR" "$APP_DIR/.tms"

# Connect the app to the database created above, so the setup wizard starts at the admin account.
# An existing database.json (chosen in the wizard) is never overwritten.
DB_CONFIG_FILE="$DATA_DIR/database.json"
if [[ $INSTALL_MYSQL -eq 1 && -n "$DB_PASSWORD" && ! -f "$DB_CONFIG_FILE" ]]; then
  cat > "$DB_CONFIG_FILE" <<EOF
{
  "host": "127.0.0.1",
  "port": 3306,
  "database": "${DB_NAME}",
  "user": "${DB_USER}",
  "password": "${DB_PASSWORD}"
}
EOF
  ok "App connected to database '${DB_NAME}'"
fi

chown -R "$APP_USER:$APP_USER" "$APP_DIR" "$DATA_DIR"
[[ ! -f "$DB_CONFIG_FILE" ]] || chmod 600 "$DB_CONFIG_FILE"
ok "Files in ${APP_DIR}, data in ${DATA_DIR}"

# ---------------------------------------------------------------- build

run_as_app() {
  runuser -u "$APP_USER" -- env HOME="$APP_DIR" npm_config_cache="$APP_DIR/.npm" PATH="$PATH" "$@"
}

info "Installing dependencies and building (this can take a few minutes)"
(cd "$APP_DIR" && run_as_app npm ci --no-audit --no-fund --loglevel=error)
(cd "$APP_DIR" && run_as_app npm run build --silent)
ok "Application built"

build_commit=""
if command -v git >/dev/null 2>&1 && git -C "$SOURCE_DIR" rev-parse --short HEAD >/dev/null 2>&1; then
  build_commit="$(git -C "$SOURCE_DIR" rev-parse --short HEAD)"
fi
cat > "$APP_DIR/build-info.json" <<EOF
{
  "channel": "ubuntu-installer",
  "commit": "${build_commit}",
  "buildTime": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF
chown "$APP_USER:$APP_USER" "$APP_DIR/build-info.json"

# ---------------------------------------------------------------- optional KDM downloader

if (( INSTALL_KDM_DOWNLOADER )); then
  KDM_DIR="$APP_DIR/scripts/kdm-auto-download-ts"
  info "Installing the KDM downloader (Playwright + Chromium)"
  (cd "$KDM_DIR" && run_as_app npm ci --no-audit --no-fund --loglevel=error)
  # Older Playwright versions do not know newer Ubuntu releases; update if Chromium cannot be installed.
  if ! (cd "$KDM_DIR" && npx --yes playwright install-deps chromium >/dev/null 2>&1); then
    warn "Playwright could not install system libraries; trying the latest Playwright"
    (cd "$KDM_DIR" && run_as_app npm install --no-audit --no-fund --loglevel=error playwright@latest)
    (cd "$KDM_DIR" && npx --yes playwright install-deps chromium >/dev/null) \
      || warn "Chromium system libraries could not be installed; the KDM downloader may not work."
  fi
  (cd "$KDM_DIR" && run_as_app env PLAYWRIGHT_BROWSERS_PATH="$APP_DIR/.playwright" npx --yes playwright install chromium >/dev/null) \
    || warn "Chromium download failed; the KDM downloader may not work."
  (cd "$KDM_DIR" && run_as_app npm run build --silent) || warn "KDM downloader build failed."
  ok "KDM downloader installed"
fi

# ---------------------------------------------------------------- systemd service

# The web port must be free (our own service was stopped above).
if command -v ss >/dev/null 2>&1 && ss -ltnH "sport = :${WEB_PORT}" 2>/dev/null | grep -q .; then
  PORT_OWNER="$(ss -ltnpH "sport = :${WEB_PORT}" 2>/dev/null | grep -o 'users:(("[^"]*"' | head -n1 | cut -d'"' -f2)"
  fail "Port ${WEB_PORT} is already used by ${PORT_OWNER:-another program} (e.g. Apache/Nginx). Stop it, or install with another port: --port 8080"
fi

info "Creating systemd service ${APP_NAME}"
{
  echo "[Unit]"
  echo "Description=P.TMS cinema theatre management system"
  echo "After=network-online.target mysql.service"
  echo "Wants=network-online.target"
  echo
  echo "[Service]"
  echo "Type=simple"
  echo "User=${APP_USER}"
  echo "Group=${APP_USER}"
  echo "WorkingDirectory=${APP_DIR}"
  echo "Environment=NODE_ENV=production"
  echo "Environment=PORT=${WEB_PORT}"
  if (( WEB_PORT < 1024 )); then
    # Lets the unprivileged cinetms user listen on port 80 (or another port below 1024).
    echo "AmbientCapabilities=CAP_NET_BIND_SERVICE"
    echo "CapabilityBoundingSet=CAP_NET_BIND_SERVICE"
  fi
  echo "Environment=FTP_HOST=0.0.0.0"
  echo "Environment=FTP_PORT=${FTP_PORT}"
  echo "Environment=FTP_PASV_MIN=${PASV_MIN}"
  echo "Environment=FTP_PASV_MAX=${PASV_MAX}"
  echo "Environment=FTP_PASV_HOST=${PASV_HOST}"
  echo "Environment=KDM_AUTO_DOWNLOAD_DIR=${APP_DIR}/scripts/kdm-auto-download-ts"
  echo "Environment=KDM_YOLO_MODEL=${APP_DIR}/scripts/kdm-auto-download-ts/best.onnx"
  echo "Environment=KDM_STATE_DIR=${DATA_DIR}/kdm-auto-download"
  echo "Environment=KDM_HEADLESS=1"
  echo "Environment=PLAYWRIGHT_BROWSERS_PATH=${APP_DIR}/.playwright"
  echo "ExecStart=$(command -v node) dist/server/web-server.js"
  echo "Restart=always"
  echo "RestartSec=5"
  echo "LimitNOFILE=65536"
  echo
  echo "[Install]"
  echo "WantedBy=multi-user.target"
} > "$SERVICE_FILE"

systemctl daemon-reload
systemctl enable --now "$APP_NAME" >/dev/null 2>&1
ok "Service enabled (starts automatically at boot)"

# ---------------------------------------------------------------- firewall

if (( CONFIGURE_FIREWALL )) && command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  info "Opening firewall ports"
  ufw allow "${WEB_PORT}/tcp" >/dev/null
  ufw allow "${FTP_PORT}/tcp" >/dev/null
  ufw allow "${PASV_MIN}:${PASV_MAX}/tcp" >/dev/null
  ok "ufw: ${WEB_PORT}, ${FTP_PORT}, ${PASV_MIN}-${PASV_MAX}"
elif (( CONFIGURE_FIREWALL )); then
  warn "ufw is not active; if another firewall is used, open TCP ${WEB_PORT}, ${FTP_PORT} and ${PASV_MIN}-${PASV_MAX}."
fi

# ---------------------------------------------------------------- verify

info "Waiting for the web UI"
for _ in $(seq 1 30); do
  if curl -fs -o /dev/null "http://127.0.0.1:${WEB_PORT}/"; then
    break
  fi
  sleep 1
done
trap - ERR
if ! curl -fsS -o /dev/null "http://127.0.0.1:${WEB_PORT}/"; then
  warn "The web UI is not answering yet. Check the log: journalctl -u ${APP_NAME} -n 100"
  exit 1
fi

echo
ok "P.TMS is running"
if (( WEB_PORT == 80 )); then
  WEB_URL="http://${PASV_HOST}"
else
  WEB_URL="http://${PASV_HOST}:${WEB_PORT}"
fi
echo "   Open:           ${WEB_URL}"
echo "   Repository FTP: ftp://${PASV_HOST}:${FTP_PORT}  (data: ${DATA_DIR}/repository)"
if (( INSTALL_MYSQL )); then
  echo "   Database:      see ${DB_CREDENTIALS_FILE} (sudo cat ${DB_CREDENTIALS_FILE})"
fi
echo
if [[ -f "$DB_CONFIG_FILE" ]]; then
  echo "   First run: open the web UI and create the admin account (the database is already connected)."
else
  echo "   First run: the setup wizard asks for the database, then creates the admin account."
fi
echo "   In System Settings -> Repository & FTP, set the content repository to ${DATA_DIR}/repository"
echo "   (or another big disk). Projection servers reach this machine at ${PASV_HOST}; if that changes,"
echo "   set the projector access address there or run this script again."
echo
echo "   Manage:  sudo systemctl status|restart|stop ${APP_NAME}"
echo "   Logs:    sudo journalctl -u ${APP_NAME} -f"
if [[ -x "$APP_DIR/installTMS.sh" && -d "$APP_DIR/.git" ]]; then
  echo "   Upgrade: cd ${APP_DIR} && sudo ./installTMS.sh"
else
  echo "   Upgrade: copy the new source here and run this script again."
fi
