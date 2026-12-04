import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { Client as FtpClient } from "basic-ftp";
import type {
  GdcCplDetail,
  GdcCplListOptions,
  GdcCplSummary,
  GdcEventLogInput,
  GdcEventLogResult,
  GdcIngestContentInput,
  GdcIngestFileInput,
  GdcIngestFileResult,
  GdcIngestListItem,
  GdcIngestStatus,
  GdcKdmDetail,
  GdcKdmSummary,
  GdcMovePlaybackInput,
  GdcPlaybackStatus,
  GdcProjectorStatus,
  GdcPutScheduleInput,
  GdcPutScheduleResult,
  GdcPutShowInput,
  GdcPutShowResult,
  GdcScheduleSummary,
  GdcSchedulerStatus,
  GdcServerDateTime,
  GdcServerInfo,
  GdcServerIpList,
  GdcServerSnapshot,
  GdcShowDetail,
  GdcShowSummary,
  GdcStorageInfo,
  GdcTimezoneInfo,
  GdcTriggerAutomationInput,
  GdcValidateCplResult,
  GdcValidateShowResult,
  GdcXmlResponse,
} from "../gdc";
import { child, childBoolean, childNumber, childText, childrenNamed, findFirst, type XmlNode } from "../dolby/xml";
import { BarcoSmsTransport, DEFAULT_BARCO_SMS_PORT } from "./sms-transport";
import { BarcoIcmpClient, BarcoUnsupportedError } from "./icmp-client";
import { DEFAULT_BARCO_ICMP_PORT } from "./icmp-transport";

export interface BarcoSmsClientConfig {
  readonly deviceId: string;
  readonly auditoriumId?: string;
  /** Management IP of the ICMP (same as in AAM). */
  readonly host: string;
  /** Management port, default 43758 (SOAP). */
  readonly port?: number;
  readonly username: string;
  readonly password: string;
  /** Web Commander port, only used to create shows (default 43744). */
  readonly webPort?: number;
  readonly requestTimeoutMs?: number;
}

const PLAYER_STATE: Record<string, string> = {
  Cleared: "IDLE",
  Stopped: "STOPPED",
  Playing: "PLAYING",
  Paused: "PAUSED",
  PreparingToPlay: "PLAYING",
  PreparingToResume: "PLAYING",
  PreparingToPause: "PAUSED",
  PreparingToStop: "STOPPED",
  Positioning: "PAUSED",
  SelectionInProgress: "STOPPED",
  RecoveryPending: "STOPPED",
  RecoveryInProgress: "STOPPED",
  PreparingToClear: "IDLE",
};

const PARSE_TIMEOUT_MS = 10 * 60_000;

/**
 * Barco ICMP / ICMP-X client using the official Barco SMS API v1 (SOAP 1.2, port 43758),
 * the same interface AAM Screenwriter uses. Mirrors GdcClient and returns GDC-shaped data.
 */
export class BarcoSmsClient extends EventEmitter {
  readonly sms: BarcoSmsTransport;
  /** Web Commander client, used only where the SMS API's XML format is unknown (creating shows). */
  readonly web: BarcoIcmpClient;
  private connectionState: "idle" | "connected" | "error" = "idle";

  constructor(readonly config: BarcoSmsClientConfig) {
    super();
    this.sms = new BarcoSmsTransport({
      host: config.host,
      port: config.port ?? DEFAULT_BARCO_SMS_PORT,
      username: config.username,
      password: config.password,
      requestTimeoutMs: config.requestTimeoutMs,
    });
    this.web = new BarcoIcmpClient({
      deviceId: `${config.deviceId}-web`,
      host: config.host,
      port: config.webPort ?? DEFAULT_BARCO_ICMP_PORT,
      username: config.username,
      password: config.password,
      requestTimeoutMs: config.requestTimeoutMs,
    });
  }

  get deviceId(): string {
    return this.config.deviceId;
  }

  get auditoriumId(): string | undefined {
    return this.config.auditoriumId;
  }

  get state(): "idle" | "connected" | "error" {
    return this.connectionState;
  }

  async connect(): Promise<void> {
    await this.mainStatus();
  }

  async disconnect(): Promise<void> {
    await Promise.allSettled([this.sms.logout(), this.web.disconnect()]);
    this.setState("idle");
  }

  // ---------------------------------------------------------------- system

  async heartbeat(): Promise<GdcXmlResponse> {
    await this.mainStatus();
    return ok("GetMainStatus");
  }

  async getSupportedCommands(): Promise<string[]> {
    return [];
  }

  async getServerInfo(): Promise<GdcServerInfo> {
    const [product, main] = await Promise.all([
      this.sms.call("GetProductInformation").then((r) => child(r, "productInfo")),
      this.mainStatus(),
    ]);
    const projectorModel = childText(product, "ProjectorModel");
    return {
      model: [childText(product, "ProductName") ?? childText(product, "Model"), projectorModel && `(${projectorModel})`]
        .filter(Boolean)
        .join(" "),
      serial: childText(product, "SerialNumber"),
      serverTime: childText(main, "LocalTime"),
      version: { software: childText(product, "Version") },
    };
  }

  async getServerDateTime(): Promise<GdcServerDateTime> {
    return { isoDateTime: childText(await this.mainStatus(), "LocalTime") };
  }

  async getTimezoneInfo(): Promise<GdcTimezoneInfo> {
    const offset = childNumber(await this.mainStatus(), "TimeZoneOffsetInMinutes");
    if (offset === undefined) return {};
    const abs = Math.abs(offset);
    return { timezone: `UTC${offset >= 0 ? "+" : "-"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}` };
  }

  async getServerIpList(): Promise<GdcServerIpList> {
    return { ipAddresses: [this.config.host] };
  }

  async getStorageInfo(): Promise<GdcStorageInfo> {
    const status = child(await this.sms.call("GetStorageStatus"), "status");
    const totalSpace = childNumber(status, "TotalSizeInBytes");
    const usedSpace = childNumber(status, "UsedSizeInBytes");
    return {
      totalSpace,
      usedSpace,
      freeSpace: totalSpace !== undefined && usedSpace !== undefined ? totalSpace - usedSpace : undefined,
    };
  }

  async getProjectorStatus(): Promise<GdcProjectorStatus> {
    const status = child(await this.sms.call("GetProjectorStatus"), "status");
    const state = childText(status, "State");
    return {
      connectionState: state === "NotConnected" ? "Disconnected" : state ? "Connected" : "Unknown",
      rawConnectionState: state,
      entries: ["Vendor", "Model", "IsLampOn", "IsDowserClosed", "ActiveMacro", "LampRunTimeInSeconds", "Error"]
        .map((name) => ({ raw: `${name}=${childText(status, name) ?? ""}` })),
    };
  }

  /** "Scheduler enabled" = the ICMP runs its own schedule (player mode Scheduled). */
  async getSchedulerStatus(): Promise<GdcSchedulerStatus> {
    return { enabled: childText(await this.mainStatus(), "PlayerMode") === "Scheduled" };
  }

  async enableScheduler(): Promise<GdcXmlResponse> {
    await this.sms.call("ChangeMode", { newMode: "Scheduled" });
    return ok("ChangeMode");
  }

  async disableScheduler(): Promise<GdcXmlResponse> {
    await this.sms.call("ChangeMode", { newMode: "Manual" });
    return ok("ChangeMode");
  }

  async getServerSnapshot(): Promise<GdcServerSnapshot> {
    const serverInfo = await this.getServerInfo();
    const [storageInfo, timezoneInfo, projectorStatus, schedulerStatus, ipList] = await Promise.all([
      this.getStorageInfo(),
      this.getTimezoneInfo(),
      this.getProjectorStatus(),
      this.getSchedulerStatus(),
      this.getServerIpList(),
    ]);
    return {
      serverInfo,
      dateTime: { isoDateTime: serverInfo.serverTime },
      storageInfo,
      timezoneInfo,
      ipList,
      projectorStatus,
      schedulerStatus,
    };
  }

  // ---------------------------------------------------------------- playback

  async getPlaybackStatus(): Promise<GdcPlaybackStatus> {
    const status = child(await this.sms.call("GetPlayerStatus"), "status");
    const rawState = childText(status, "State") ?? "";
    const isShow = childText(status, "SelectionType") === "Show";
    const selection = normalizeUuid(childText(status, "SelectionId"));
    return {
      state: PLAYER_STATE[rawState] ?? (selection ? "STOPPED" : "IDLE"),
      showUuid: isShow ? selection : undefined,
      showName: childText(status, "Title"),
      showPosition: {
        totalDuration: msToSeconds(childNumber(status, "DurationInMilliseconds")),
        playedDuration: msToSeconds(childNumber(status, "CurrentPositionInMilliseconds")),
        cplIndex: childNumber(status, "CurrentClipIndex"),
      },
      cplUuid: normalizeUuid(childText(status, "CurrentClipId")),
      cplName: childText(status, "CurrentClipTitle"),
      cplPosition: { cplIndex: childNumber(status, "CurrentClipIndex") },
    };
  }

  /** Manual mode is needed to select content by hand (Web Commander and AAM do the same). */
  async loadShow(showUuid: string): Promise<GdcXmlResponse> {
    if (childText(await this.mainStatus(), "PlayerMode") !== "Manual") {
      await this.sms.call("ChangeMode", { newMode: "Manual" });
    }
    await this.sms.call("Select", { selectionType: "Show", selectionId: normalizeUuid(showUuid) ?? showUuid });
    return ok("Select");
  }

  async clearShow(): Promise<GdcXmlResponse> {
    await this.sms.call("Clear");
    return ok("Clear");
  }

  async playShow(): Promise<GdcXmlResponse> {
    await this.sms.call("Play");
    return ok("Play");
  }

  async pausePlayback(): Promise<GdcXmlResponse> {
    await this.sms.call("Pause");
    return ok("Pause");
  }

  async unpausePlayback(): Promise<GdcXmlResponse> {
    await this.sms.call("Resume");
    return ok("Resume");
  }

  async stopPlayback(): Promise<GdcXmlResponse> {
    await this.sms.call("Stop");
    return ok("Stop");
  }

  /**
   * ChangePosition works in Stopped state and, depending on content, in Paused state.
   * If the show is playing, pause, move, then resume.
   */
  async movePlayback(input: GdcMovePlaybackInput): Promise<GdcXmlResponse> {
    const current = await this.getPlaybackStatus();
    const currentMs = (current.showPosition?.playedDuration ?? 0) * 1000;
    let targetMs: number;
    if (input.absolute) targetMs = timecodeToMs(input.absolute);
    else if (typeof input.offset === "number" && Number.isFinite(input.offset)) targetMs = currentMs + input.offset * 1000;
    else throw new Error("movePlayback requires either absolute or offset");
    targetMs = Math.max(0, Math.round(targetMs));

    const wasPlaying = current.state === "PLAYING";
    if (wasPlaying) await this.sms.call("Pause");
    try {
      await this.sms.call("ChangePosition", { newPosition: targetMs });
    } finally {
      if (wasPlaying) await this.sms.call("Resume");
    }
    return ok("ChangePosition");
  }

  /** GotoNextClip / GotoPreviousClip are only accepted in Stopped state. */
  async skipForward(): Promise<GdcXmlResponse> {
    await this.sms.call("GotoNextClip");
    return ok("GotoNextClip");
  }

  async skipBackward(): Promise<GdcXmlResponse> {
    await this.sms.call("GotoPreviousClip");
    return ok("GotoPreviousClip");
  }

  // ---------------------------------------------------------------- automation (cues)

  async getAutomationLabels(): Promise<string[]> {
    const list = child(await this.sms.call("GetCueList"), "list");
    return childrenNamed(list, "CueInformation")
      .filter((cue) => childBoolean(cue, "IsAvailableToUser") !== false)
      .map((cue) => childText(cue, "Title"))
      .filter((title): title is string => Boolean(title));
  }

  async triggerAutomation(input: GdcTriggerAutomationInput): Promise<GdcXmlResponse> {
    await this.sms.call("TriggerCue", { id: input.eventLabel });
    return ok("TriggerCue");
  }

  async getEventLogs(_input: GdcEventLogInput): Promise<GdcEventLogResult> {
    throw new BarcoUnsupportedError("reading logs (the SMS API only exports log files)");
  }

  // ---------------------------------------------------------------- CPL

  async getCplList(_options?: GdcCplListOptions): Promise<GdcCplSummary[]> {
    return childrenNamed(child(await this.sms.call("GetCplList"), "list"), "CplInformation").map((cpl) => ({
      cplUuid: normalizeUuid(childText(cpl, "Id")) ?? childText(cpl, "Id") ?? "",
      ingestDateTime: childText(cpl, "IngestDate"),
    }));
  }

  async getCpl(cplUuid: string): Promise<GdcCplDetail> {
    const id = normalizeUuid(cplUuid) ?? cplUuid;
    const [infoResponse, xmlResponse] = await Promise.all([
      this.sms.call("GetCplInformation", { id }),
      this.sms.call("GetCpl", { id }).catch(() => undefined),
    ]);
    const cpl = child(infoResponse, "cplInformation");
    const width = childNumber(cpl, "MainPictureActiveWidth");
    const numerator = childNumber(cpl, "MainPictureEditRateNumerator");
    const denominator = childNumber(cpl, "MainPictureEditRateDenominator");
    const formatTags: string[] = [];
    if (childBoolean(cpl, "HasImmersiveSoundTrack")) formatTags.push("Immersive");
    if (childBoolean(cpl, "IsEncrypted")) formatTags.push("Encrypted");
    return {
      cplUuid: normalizeUuid(childText(cpl, "Id")),
      annotationText: childText(cpl, "AnnotationText"),
      issueDate: childText(cpl, "IssueDate"),
      issuer: childText(cpl, "Issuer"),
      creator: childText(cpl, "Creator"),
      contentTitleText: childText(cpl, "Title"),
      contentKind: childText(cpl, "ContentKind"),
      durationFrames: childNumber(cpl, "DurationInFrames"),
      durationSeconds: msToSeconds(childNumber(cpl, "DurationInMilliseconds")),
      editRate: numerator && denominator ? `${numerator} ${denominator}` : undefined,
      resolutionLabel: width === undefined ? undefined : width >= 3996 ? "4K" : "2K",
      pictureWidth: width,
      pictureHeight: childNumber(cpl, "MainPictureActiveHeight"),
      screenAspectRatio: childText(cpl, "ScreenAspectRatio"),
      formatTags,
      rawCplXml: childText(xmlResponse, "data") ?? "",
    };
  }

  async validateCpl(cplUuid: string): Promise<GdcValidateCplResult> {
    const cpl = child(await this.sms.call("GetCplInformation", { id: normalizeUuid(cplUuid) ?? cplUuid }), "cplInformation");
    const error = childNumber(cpl, "Error") ?? 0;
    const integrity = childText(cpl, "Integrity");
    return {
      ok: error === 0 && integrity !== "Corrupted" && integrity !== "Incomplete",
      rawXml: `<cpl id="${cplUuid}" error="${error}" integrity="${integrity ?? ""}"/>`,
    };
  }

  async deleteContent(assetUuid: string): Promise<GdcXmlResponse> {
    const id = normalizeUuid(assetUuid) ?? assetUuid;
    await this.assertDeletable("GetDeleteCplErrors", id);
    await this.sms.call("DeleteCpl", { id, deleteKeys: false });
    return ok("DeleteCpl");
  }

  // ---------------------------------------------------------------- KDM

  async getKdmList(): Promise<GdcKdmSummary[]> {
    return childrenNamed(child(await this.sms.call("GetKdmList"), "list"), "KdmInformation").map((kdm) => ({
      assetUuid: normalizeUuid(childText(kdm, "Id")) ?? childText(kdm, "Id") ?? "",
    }));
  }

  async getKdm(assetUuid: string): Promise<GdcKdmDetail> {
    const id = normalizeUuid(assetUuid) ?? assetUuid;
    const [infoResponse, xmlResponse] = await Promise.all([
      this.sms.call("GetKdmInformation", { id }),
      this.sms.call("GetKdm", { id }).catch(() => undefined),
    ]);
    const kdm = child(infoResponse, "kdmInformation");
    return {
      assetUuid: normalizeUuid(childText(kdm, "Id")),
      annotationText: childText(kdm, "AnnotationText"),
      issueDate: childText(kdm, "IssueDate"),
      compositionPlaylistId: normalizeUuid(childText(kdm, "CplId")),
      contentTitleText: childText(kdm, "Title"),
      validAfter: childText(kdm, "NotValidBefore"),
      validBefore: childText(kdm, "NotValidAfter"),
      rawKdmXml: childText(xmlResponse, "data") ?? "",
    };
  }

  async deleteFile(assetUuid: string): Promise<GdcXmlResponse> {
    const id = normalizeUuid(assetUuid) ?? assetUuid;
    await this.assertDeletable("GetDeleteKdmErrors", id);
    await this.sms.call("DeleteKdm", { id });
    return ok("DeleteKdm");
  }

  // ---------------------------------------------------------------- ingest

  /**
   * KDM import: download the KDM from the CineTMS FTP and hand it to the ICMP with AddKdm,
   * which is immediate. Reported back as an already-completed ingest.
   */
  async ingestFile(input: GdcIngestFileInput): Promise<GdcIngestFileResult> {
    const xml = await downloadFtpText(input.source, input.path, input.username, input.password);
    await this.sms.call("AddKdm", { data: xml });
    const kdmId = /<(?:\w+:)?MessageId>\s*(?:urn:uuid:)?([^<\s]+)\s*</i.exec(xml)?.[1];
    return { ingestUuid: `kdm:${kdmId ?? randomUUID()}`, rawXml: "<AddKdm/>" };
  }

  /** DCP import: parse the package folder, then queue every CPL it contains. */
  async ingestContent(input: GdcIngestContentInput): Promise<GdcIngestFileResult> {
    const folderUrl = ftpFolderUrl(input.source, input.path, input.username, input.password);
    await this.sms.call("ParseExternalStorage", {
      url: folderUrl,
      options: { MaximumFolderDepth: 2, AreMxfFilesParsed: false, AreAssetmapSubFoldersParsed: false },
    });

    const deadline = Date.now() + PARSE_TIMEOUT_MS;
    let status: XmlNode | undefined;
    while (Date.now() < deadline) {
      await delay(1_000);
      status = child(await this.sms.call("GetExternalStorageParsingStatus", { url: folderUrl }), "status");
      const state = childText(status, "State");
      const error = childNumber(status, "Error") ?? 0;
      if (error) throw new Error(`Barco ICMP: parsing ${stripCredentials(folderUrl)} failed (error ${error})`);
      if (state === "Completed") break;
      if (state === "Interrupted") throw new Error(`Barco ICMP: parsing ${stripCredentials(folderUrl)} was interrupted`);
    }
    if (childText(status, "State") !== "Completed") {
      await this.sms.call("StopExternalStorageParsing", { url: folderUrl }).catch(() => undefined);
      throw new Error(`Barco ICMP: parsing ${stripCredentials(folderUrl)} timed out`);
    }

    const cpls = childrenNamed(child(status, "CplList"), "CplInformation");
    if (!cpls.length) throw new Error(`Barco ICMP: no CPL found in ${stripCredentials(folderUrl)}`);
    const jobIds: string[] = [];
    for (const cpl of cpls) {
      const response = await this.sms.call("AddIngestJob", {
        jobToAdd: {
          Id: randomUUID(),
          Title: childText(cpl, "Title") ?? childText(cpl, "AnnotationText") ?? "",
          ExternalStorageUrl: folderUrl,
          ItemId: childText(cpl, "Id") ?? "",
          ItemType: "CPL",
        },
      });
      const jobId = childText(response, "jobId");
      if (jobId) jobIds.push(jobId);
    }
    if (!jobIds.length) throw new Error("Barco ICMP: AddIngestJob returned no job id");
    return { ingestUuid: jobIds[0], rawXml: JSON.stringify({ jobIds }) };
  }

  async getIngestList(): Promise<GdcIngestListItem[]> {
    return (await this.ingestJobs()).map((job) => ({ ingestUuid: childText(job, "Id") ?? "" })).filter((item) => item.ingestUuid);
  }

  async getIngestStatus(ingestUuid: string): Promise<GdcIngestStatus> {
    if (ingestUuid.startsWith("kdm:")) {
      // AddKdm is immediate: done if the KDM is now on the server.
      const kdmId = ingestUuid.slice(4).toLowerCase();
      const present = (await this.getKdmList()).some((kdm) => kdm.assetUuid === kdmId);
      return { ingestUuid, assetUuid: kdmId, assetType: "KDM", status: present ? "completed" : "failed", errorList: [], warningList: [], rawXml: "" };
    }
    const job = (await this.ingestJobs()).find((item) => childText(item, "Id") === ingestUuid);
    if (!job) return { ingestUuid, errorList: [], warningList: [], rawXml: "" };
    const total = childNumber(job, "IngestTotalSizeInBytes");
    const remaining = childNumber(job, "IngestRemainingSizeInBytes");
    const error = childNumber(job, "Error") ?? 0;
    const state = childText(job, "State") ?? "";
    return {
      ingestUuid,
      assetUuid: normalizeUuid(childText(job, "ItemId")),
      assetType: childText(job, "ItemType"),
      assetUri: stripCredentials(childText(job, "ExternalStorageUrl")),
      status: state === "Blocked" ? "paused" : state.toLowerCase(),
      transferredSize: total !== undefined && remaining !== undefined ? total - remaining : undefined,
      totalSize: total,
      description: childText(job, "Title"),
      errorList: error ? [{ code: String(error), description: `ICMP error ${error}` }] : [],
      warningList: [],
      rawXml: "",
    };
  }

  async cancelIngest(ingestUuid: string): Promise<GdcXmlResponse> {
    await this.sms.call("AbortIngestJobs", { jobIdList: [ingestUuid] });
    return ok("AbortIngestJobs");
  }

  // ---------------------------------------------------------------- shows

  async getShowList(): Promise<GdcShowSummary[]> {
    return childrenNamed(child(await this.sms.call("GetShowList"), "list"), "ShowInformation").map((show) => ({
      showUuid: normalizeUuid(childText(show, "Id")) ?? childText(show, "Id") ?? "",
    }));
  }

  async getShow(showUuid: string): Promise<GdcShowDetail> {
    const id = normalizeUuid(showUuid) ?? showUuid;
    const [info, both] = await Promise.all([
      this.sms.call("GetShowInformation", { id }).then((r) => child(r, "showInformation")),
      this.sms.call("GetShowAndCplList", { id }),
    ]);
    return {
      showUuid: normalizeUuid(childText(info, "Id")) ?? normalizeUuid(id),
      title: childText(info, "Title"),
      issueDate: childText(info, "IssueDate"),
      cplUuids: childrenNamed(child(both, "cplList"), "CplInformation")
        .map((cpl) => normalizeUuid(childText(cpl, "Id")) ?? "")
        .filter(Boolean),
      rawShowXml: childText(both, "data") ?? "",
    };
  }

  async validateShow(showUuid: string): Promise<GdcValidateShowResult> {
    const info = child(await this.sms.call("GetShowInformation", { id: normalizeUuid(showUuid) ?? showUuid }), "showInformation");
    const error = childNumber(info, "Error") ?? 0;
    const integrity = childText(info, "Integrity");
    return {
      ok: error === 0 && integrity !== "Corrupted" && integrity !== "Incomplete",
      rawXml: `<show id="${showUuid}" error="${error}" integrity="${integrity ?? ""}"/>`,
    };
  }

  /** The SMS API's show XML format is not documented; create shows through Web Commander. */
  async putShow(input: GdcPutShowInput): Promise<GdcPutShowResult> {
    return this.web.putShow(input);
  }

  async deleteShow(showUuid: string): Promise<GdcXmlResponse> {
    const id = normalizeUuid(showUuid) ?? showUuid;
    await this.assertDeletable("GetDeleteShowErrors", id);
    await this.sms.call("DeleteShow", { id });
    return ok("DeleteShow");
  }

  // ---------------------------------------------------------------- ICMP schedule

  /** GetSchedule returns XML in an undocumented format; only the next event is exposed. */
  async getSchedules(): Promise<GdcScheduleSummary[]> {
    const next = await this.getNextSchedule();
    return next ? [next] : [];
  }

  async getSchedule(scheduleUuid: string): Promise<GdcScheduleSummary | undefined> {
    return (await this.getSchedules()).find((item) => item.scheduleUuid === scheduleUuid);
  }

  async getCurrentSchedule(): Promise<GdcScheduleSummary | undefined> {
    return undefined;
  }

  async getNextSchedule(): Promise<GdcScheduleSummary | undefined> {
    const next = child(await this.sms.call("GetNextScheduledEventInformation"), "nextSchedule");
    const start = childText(next, "StartDate");
    const title = childText(next, "Title");
    if (!start || !title) return undefined;
    return { scheduleUuid: `${start}|${title}`, playlistDuration: childNumber(next, "DurationInSeconds"), isoDateTime: start };
  }

  async putSchedule(_input: GdcPutScheduleInput): Promise<GdcPutScheduleResult> {
    throw new BarcoUnsupportedError("creating ICMP schedules");
  }

  async cancelSchedule(_scheduleUuid: string): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("deleting ICMP schedules");
  }

  // ---------------------------------------------------------------- internals

  private async mainStatus(): Promise<XmlNode | undefined> {
    try {
      const status = child(await this.sms.call("GetMainStatus"), "status");
      this.setState("connected");
      return status;
    } catch (error) {
      this.setState("error");
      throw error;
    }
  }

  private async ingestJobs(): Promise<XmlNode[]> {
    return childrenNamed(child(await this.sms.call("GetIngestJobList"), "list"), "IngestJobStatus");
  }

  private async assertDeletable(operation: string, id: string): Promise<void> {
    const errors = childrenNamed(child(await this.sms.call(operation, { id }), "errorList"), "unsignedInt")
      .map((node) => node.text.trim())
      .filter(Boolean);
    if (errors.length) throw new Error(`Barco ICMP refused to delete ${id}: error ${errors.join(", ")}`);
  }

  private setState(state: "idle" | "connected" | "error"): void {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this.emit("state", state);
  }
}

// ------------------------------------------------------------------ helpers

function ok(operation: string): GdcXmlResponse {
  return { status: "OK", rawXml: `<${operation}/>` };
}

function normalizeUuid(value: string | undefined | null): string | undefined {
  const plain = String(value ?? "").trim().replace(/^urn:uuid:/i, "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(plain)) return undefined;
  return plain === "00000000-0000-0000-0000-000000000000" ? undefined : plain;
}

function msToSeconds(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value / 1000);
}

function timecodeToMs(timecode: string, fps = 24): number {
  const [hours = 0, minutes = 0, seconds = 0, frames = 0] = timecode.split(":").map(Number);
  return ((hours * 3600 + minutes * 60 + seconds) + frames / fps) * 1000;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripCredentials(url: string | undefined): string | undefined {
  return url?.replace(/^(\w+:\/\/)[^/@]*@/, "$1");
}

/** Folder URL (with credentials, as the ICMP expects) for a CineTMS FTP source + file path. */
function ftpFolderUrl(source: string, path: string | undefined, username?: string, password?: string): string {
  const url = new URL(source);
  if (!url.username) {
    url.username = encodeURIComponent(username ?? "anonymous");
    url.password = encodeURIComponent(password ?? "anonymous");
  }
  const fullPath = `${url.pathname.replace(/\/+$/, "")}/${String(path ?? "").replace(/^\/+/, "")}`;
  const folder = fullPath.slice(0, fullPath.lastIndexOf("/") + 1) || "/";
  return `${url.protocol}//${url.username}:${url.password}@${url.host}${folder}`;
}

async function downloadFtpText(source: string, path: string | undefined, username?: string, password?: string): Promise<string> {
  const url = new URL(source);
  const client = new FtpClient(15_000);
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  try {
    await client.access({
      host: url.hostname,
      port: url.port ? Number(url.port) : 21,
      user: decodeURIComponent(url.username) || username || "anonymous",
      password: decodeURIComponent(url.password) || password || "anonymous",
    });
    await client.downloadTo(sink, decodeURIComponent(`${url.pathname.replace(/\/+$/, "")}/${String(path ?? "").replace(/^\/+/, "")}`));
  } finally {
    client.close();
  }
  return Buffer.concat(chunks).toString("utf8");
}
