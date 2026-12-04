# Dolby IMS module (experimental)

Client for Dolby IMS1000 / IMS2000 / IMS3000 (Doremi SOAP API, HTTP port 10000).
`DolbyImsClient` has the same methods as `GdcClient` and returns the same GDC-shaped
data, so the rest of CineTMS can use either server type.

Status: written from the IMS3000 WSDL files and checked against a mock server only.
**Not yet tested on a real unit and not yet wired into the hall runtime.**

## Test against a real IMS (read-only)

```bash
npm run build
DOLBY_HOST=192.168.1.50 DOLBY_USER=admin DOLBY_PASSWORD=xxxx npm run start:dolby-smoke
```

The smoke test only reads data. It never loads, plays, ingests or deletes anything.

## Mapping

| CineTMS / GDC | Dolby IMS (service/operation) |
| --- | --- |
| heartbeat | SessionManagement/WhoAmI (auto re-login on expired session) |
| server info | SystemInformation/GetProductInformation |
| storage | StorageManagement/GetStorageList (`/data`, MB -> bytes) |
| projector status | SystemOverview/GetSystemOverview |
| playback status | ShowControl/GetShowStatus (Play/Pause/Stop -> PLAYING/PAUSED/STOPPED/IDLE) |
| load / play / pause / eject | ShowControl/LoadShowAsset, Play, Pause, Eject |
| stop | Eject + LoadShowAsset (the IMS has no stop command) |
| seek / skip | ShowControl/JumpForward/JumpBackward/SkipForward/SkipBackward (paused around the jump) |
| automation labels / trigger | MacroManagement/GetMacroList + GetMacroInfo / RunMacro |
| CPL list / detail / validate / delete | CPLManagement |
| KDM list / detail / delete | KDMManagement |
| ingest (DCP via ASSETMAP, KDM) | IngestManagement/CreateIngestTask from the CineTMS FTP |
| show playlists | SPLManagement (read and delete only) |
| event logs | LogManagement/QueryLog (System database) |
| IMS scheduler | ScheduleManagement |

## Known gaps

- Creating or editing show playlists (`putShow`) is not implemented: the Doremi SPL XML
  format has to be confirmed with a real SPL exported from the unit.
- Ingest takes the whole package from its ASSETMAP; GDC can pick a single PKL.
- Do not commit the Dolby WSDL files to a public repository: their licence forbids redistribution.
