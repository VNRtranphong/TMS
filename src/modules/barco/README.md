# Barco ICMP module (experimental)

Two clients for Barco ICMP / ICMP-X. Both mirror `GdcClient` and return GDC-shaped data.

- **`BarcoSmsClient` (use this)**: the official **Barco SMS API v1**, SOAP 1.2 on the
  management port **43758**, the same interface AAM Screenwriter uses. Built from the WSDL
  served by the unit (`https://<icmp>:43758/?wsdl`). The login is bound to the HTTP
  connection, so the client keeps one keep-alive connection and logs in again if needed.
- **`BarcoIcmpClient`**: the JSON commands Barco Web Commander sends on port 43744
  (`/smscontrol`). Built from browser captures. `BarcoSmsClient` uses it only to create shows,
  because the SMS API's show XML format is not documented.

Checked against mock servers only. **Not yet tested live and not yet wired into the hall runtime.**

## Test against a real ICMP (read-only)

```bash
npm run build
BARCO_HOST=172.16.116.11 BARCO_USER=admin BARCO_PASSWORD=xxxx npm run start:barco-smoke
# Web Commander API instead:
BARCO_API=web BARCO_HOST=172.16.116.11 BARCO_USER=admin BARCO_PASSWORD=xxxx npm run start:barco-smoke
```

## SMS API mapping (`BarcoSmsClient`)

| CineTMS / GDC | SMS operation |
| --- | --- |
| login | Login(userName, password, sessionInfo) |
| heartbeat, time, scheduler mode | GetMainStatus |
| server info | GetProductInformation |
| storage | GetStorageStatus |
| projector | GetProjectorStatus |
| playback status | GetPlayerStatus (Cleared/Stopped/Playing/Paused/...) |
| load show | ChangeMode(Manual) + Select(Show, id) |
| play / pause / resume / stop / clear | Play, Pause, Resume, Stop, Clear |
| seek | Pause + ChangePosition(ms) + Resume |
| skip clip | GotoNextClip / GotoPreviousClip (Stopped state only) |
| ICMP scheduler on/off | ChangeMode(Scheduled / Manual) |
| cues | GetCueList / TriggerCue(title) |
| CPL / KDM / show lists and details | GetCplList, GetCplInformation, GetCpl, GetKdmList, GetKdmInformation, GetKdm, GetShowList, GetShowInformation, GetShowAndCplList |
| delete | GetDelete{Cpl,Kdm,Show}Errors + DeleteCpl / DeleteKdm / DeleteShow |
| DCP ingest | ParseExternalStorage + GetExternalStorageParsingStatus + AddIngestJob (returns jobId) per CPL |
| KDM ingest | download the KDM from the CineTMS FTP, then AddKdm(xml) (immediate) |
| ingest status / cancel | GetIngestJobList / AbortIngestJobs |
| create show | Web Commander addShow (see `BarcoIcmpClient`) |

## Not supported yet

Reading logs (the API only exports log files), the ICMP schedule (GetSchedule/UpdateSchedule
use an undocumented XML format; only the next event is read).

Do not publish the WSDL or the HAR captures: they belong to Barco / contain credentials.
