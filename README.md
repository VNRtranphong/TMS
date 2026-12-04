# CineTMS

CineTMS is an automated projection control system for cinema operations. It brings ticketing schedules, hall equipment, playback status, film packages, CPLs, KDMs and run logs into a single web console, so on-duty staff switch between systems less, and it automatically handles show preparation and status checks at key moments.

The project is currently in **Beta stage**. Due to limited personal time and test conditions, only the following combination is currently supported:

- **Ticketing system: Finixx (Phoenix Jiaying)**
- **Projection server: GDC**
- **Projection server (experimental): Dolby IMS1000/2000/3000** (Doremi SOAP API, port 10000)
- **Projection server (experimental): Barco ICMP / ICMP-X** (Barco SMS API, port 43758)

Other ticketing systems and projection equipment are not supported yet. You are welcome to build on the existing modules, add new device protocols or submit improvements.

> This is a personal project with no affiliation or official partnership with GDC, Finixx or other vendors. Before deploying, confirm that device interfaces, SDKs and network access comply with vendor licensing and your cinema’s internal security policies.

## Screenshots

### Home - cinema operations overview

![CineTMS Cinema operations overview](./docs/images/dashboard.png)

### Film Schedule

![CineTMS Film schedule page](./docs/images/film-schedule.png)

## Key Features

- **Centralized hall control**: view GDC online status, playback status, playlists, CPLs, KDMs, device logs and runtime info.
- **Automatic scheduling**: create schedules from ticketing sessions and show templates, and prepare loading, playback and status checks on time.
- **Content repository**: manage film packages and KDMs in one place, and serve content to projection servers over a built-in read-only FTP.
- **Notifications and activity log**: log issues such as devices going offline, failed ingests and interrupted schedules, and send notifications to external devices via ServerChan.

## Workflow

```text
Ticketing sessions
       ↓
Sync halls, films and schedules
       ↓
Validate DCP / CPL / KDM / show templates
       ↓
Generate and monitor automated show tasks
       ↓
Playback preparation and status checks
       ↓
Alert notifications and activity log
```

## Quick Start

### Prerequisites

Before deploying, prepare:

- A host that can reach the projection server network;
- Each hall’s projection server (GDC, Dolby IMS or Barco ICMP) is on the LAN and reachable from the host. Choose the model, management IP/port and, for Dolby/Barco, the management username/password under System Settings → Hall Connections;
- A working **MySQL Database**; MySQL 8 is recommended (others untested), install it yourself if needed;
- Node.js 22;
- npm (installed with Node.js).


### Install on Ubuntu (one script)

First install (the app lives in `/TMS`):

```bash
sudo git clone https://github.com/VNRtranphong/TMS.git /TMS
cd /TMS
sudo ./installTMS.sh
```

To upgrade later, run `cd /TMS && sudo ./installTMS.sh` again: it pulls the latest code from GitHub,
rebuilds and restarts the service, and keeps all data. Options of `scripts/install-ubuntu.sh`
can be added, e.g. `sudo ./installTMS.sh --data-dir /data/cinetms`.

Without git, copy the source folder to the server and run `sudo bash scripts/install-ubuntu.sh`
(installs into `/opt/cinetms`).

The script lists this machine's IP addresses and asks which one projection servers use to reach it
(Enter = the detected IP, or type another IP). Pass `--pasv-host <IP>` to skip the question.

The script installs Node.js 22 and MySQL, creates the database and a `cinetms` system user,
builds the app into `/opt/cinetms`, keeps data in the `--data-dir` folder, creates the
`cinetms` systemd service (starts at boot) and opens the ports in ufw. The database password
is saved in `/root/cinetms-database.txt`; enter it in the setup wizard on first launch.
Run the same command again to upgrade; data and settings are kept. See `--help` for options
(`--no-mysql`, `--with-kdm-downloader`, `--port`, `--ftp-port`, `--no-firewall`).
The web UI listens on port 80, so it opens with just `http://<server IP>`; use `--port 8080` if port 80 is taken.

### Run with Node.js

```bash
git clone https://github.com/1105821037/CineTMS.git
cd CineTMS
npm ci
npm run build
npm run start:web
```

Open in a browser:

```text
http://localhost:4173
```

To change the web port:

```powershell
$env:PORT = "8080"
npm run start:web
```

Linux/macOS:

```bash
PORT=8080 npm run start:web
```


## Project Structure

```text
src/
  modules/finixx/        Finixx protocol, signing and client
  modules/gdc/           GDC connection, protocol and SDK
  modules/dolby/         Dolby IMS client (experimental, see its README)
  modules/barco/         Barco ICMP client (experimental, see its README)
  runtime/               Hall runtime, status polling and command dispatch
  server/                Web API, scheduling, assets, notifications and data storage
web/                     Web Console pages, styles and front-end logic
scripts/
  kdm-auto-download-ts/  KDM downloader
```

## Development

Install dependencies and build:

```bash
npm ci
npm run build
```

Start the compiled service:

```bash
npm run start:web
```

Main tech stack:

- Node.js + TypeScript
- Vanilla HTML, JavaScript and Tailwind/DaisyUI
- MySQL


## Notes

- It has only been developed and tested with Finixx + GDC; Dolby IMS and Barco ICMP support is new and has not yet been tested on real units;
- Cinema networks, GDC software versions and Finixx deployments may differ;
- Automation drives real projection equipment, so test thoroughly outside business hours before going live;
- The project is still in Beta; do not use it for critical production workflows without validation;
- Forks and extensions welcome!

## License

This project is released under the [Apache License 2.0](./LICENSE) license.
