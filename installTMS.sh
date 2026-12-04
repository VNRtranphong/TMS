#!/usr/bin/env bash
# One-command P.TMS install / upgrade for Ubuntu.
#
#   sudo ./installTMS.sh
#
# - Gets the latest code from GitHub into /TMS (first run: clone, later runs: update).
# - Builds and installs P.TMS in /TMS, with MySQL, the systemd service and the firewall rules.
# - Asks which IP of this machine the projection servers should use.
# Data (settings, database config, DCP/KDM repository) stays in /var/lib/cinetms, so running
# this again only upgrades the app.
#
# Any option of scripts/install-ubuntu.sh can be added, e.g.:
#   sudo ./installTMS.sh --data-dir /data/cinetms     (repository on a big disk)
#   sudo ./installTMS.sh --port 8080                  (if port 80 is taken)

set -Eeuo pipefail

REPO_URL="${TMS_REPO_URL:-https://github.com/VNRtranphong/TMS.git}"
BRANCH="main"
INSTALL_DIR="${TMS_INSTALL_DIR:-/TMS}"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m !!\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31mERR\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || fail "Run with sudo: sudo ./installTMS.sh"

if ! command -v git >/dev/null 2>&1; then
  info "Installing git"
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git >/dev/null
fi

# /TMS is owned by the cinetms service user after an install; let root use git there.
git_tms() { git -c safe.directory="$INSTALL_DIR" -C "$INSTALL_DIR" "$@"; }

if [[ -d "$INSTALL_DIR/.git" ]]; then
  info "Updating ${INSTALL_DIR} from GitHub"
  git_tms fetch --quiet origin "$BRANCH"
  if [[ -n "$(git_tms status --porcelain --untracked-files=no)" ]]; then
    warn "Files in ${INSTALL_DIR} were edited by hand; saving them with 'git stash' before updating."
    git_tms -c user.name=installTMS -c user.email=installTMS@localhost stash push --quiet \
      -m "installTMS $(date '+%F %T')"
  fi
  git_tms checkout --quiet "$BRANCH" 2>/dev/null || git_tms checkout --quiet -B "$BRANCH" "origin/$BRANCH"
  git_tms reset --quiet --hard "origin/$BRANCH"
elif [[ -f "$INSTALL_DIR/package.json" && -f "$INSTALL_DIR/scripts/install-ubuntu.sh" ]]; then
  warn "${INSTALL_DIR} is not a git copy; installing the files that are there (no update from GitHub)."
elif [[ -e "$INSTALL_DIR" && -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]]; then
  fail "${INSTALL_DIR} exists and is not P.TMS. Move or empty it, then run again."
else
  info "Downloading P.TMS into ${INSTALL_DIR}"
  if [[ -d "$INSTALL_DIR" ]]; then rmdir "$INSTALL_DIR"; fi   # empty folder only
  git clone --quiet --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
fi

# Keep the scripts runnable as ./installTMS.sh even when they were committed from Windows
# without the executable bit; git is told to ignore file modes so this is not a local edit.
if [[ -d "$INSTALL_DIR/.git" ]]; then
  git_tms config core.fileMode false
fi
chmod +x "$INSTALL_DIR/installTMS.sh" "$INSTALL_DIR"/scripts/*.sh 2>/dev/null || true

info "Version: $(git_tms log -1 --format='%h %s (%cd)' --date=short 2>/dev/null || echo 'local files')"

exec bash "$INSTALL_DIR/scripts/install-ubuntu.sh" --app-dir "$INSTALL_DIR" "$@"
