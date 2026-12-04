import { EventEmitter } from "node:events";
import type {
  GdcCplDetail,
  GdcCplListOptions,
  GdcCplSummary,
  GdcEventLogEntry,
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
import {
  DolbySoapClient,
  DEFAULT_DOLBY_IMS_PORT,
  type DolbyConnectionState,
} from "./soap-client";
import {
  child,
  childBoolean,
  childNumber,
  childText,
  childrenNamed,
  findFirst,
  type XmlNode,
} from "./xml";

const NS_INGEST = "http://www.doremilabs.com/dc/dcp/ws/v1/schemas/ingestmanagement";
const NS_LOG = "http://www.doremilabs.com/dc/dcp/ws/v1/schemas/logmanagement";
const NS_SCHEDULE = "http://www.doremilabs.com/dc/dcp/ws/v1/schemas/schedulemanagement";
const BYTES_PER_MB = 1024 * 1024;

export interface DolbyImsClientConfig {
  readonly deviceId: string;
  readonly auditoriumId?: string;
  readonly host: string;
  readonly port?: number;
  readonly username: string;
  readonly password: string;
  readonly useHttps?: boolean;
  readonly requestTimeoutMs?: number;
}

export class DolbyUnsupportedError extends Error {
  constructor(feature: string) {
    super(`Dolby IMS: ${feature} is not supported yet.`);
    this.name = "DolbyUnsupportedError";
  }
}

/**
 * Client for Dolby IMS1000/IMS2000/IMS3000 (Doremi SOAP API, port 10000).
 * Its public methods mirror GdcClient and return the same GDC-shaped data, so the
 * rest of the TMS can treat both server types the same way.
 */
export class DolbyImsClient extends EventEmitter {
  readonly soap: DolbySoapClient;
  private macroTitleCache: string[] | null = null;

  constructor(readonly config: DolbyImsClientConfig) {
    super();
    this.soap = new DolbySoapClient({
      host: config.host,
      port: config.port ?? DEFAULT_DOLBY_IMS_PORT,
      username: config.username,
      password: config.password,
      useHttps: config.useHttps,
      requestTimeoutMs: config.requestTimeoutMs,
    });
    this.soap.on("state", (state) => this.emit("state", state));
  }

  get deviceId(): string {
    return this.config.deviceId;
  }

  get auditoriumId(): string | undefined {
    return this.config.auditoriumId;
  }

  get state(): DolbyConnectionState {
    return this.soap.currentState;
  }

  connect(): Promise<void> {
    return this.soap.connect();
  }

  disconnect(): Promise<void> {
    return this.soap.disconnect();
  }

  // ---------------------------------------------------------------- system

  async heartbeat(): Promise<GdcXmlResponse> {
    await this.soap.call("SessionManagement", "WhoAmI");
    return ok("WhoAmI");
  }

  async getSupportedCommands(): Promise<string[]> {
    return [];
  }

  async getServerInfo(): Promise<GdcServerInfo> {
    const response = await this.soap.call("SystemInformation", "GetProductInformation");
    const info = findFirst(response, "productInformation");
    let serverTime: string | undefined;
    try {
      serverTime = (await this.getServerDateTime()).isoDateTime;
    } catch {
      serverTime = undefined;
    }
    return {
      model: childText(info, "productName"),
      serial: childText(info, "serialNumber"),
      serverTime,
      version: {
        software: childText(info, "mainSoftwareVersion") ?? childText(info, "bundleVersion"),
        firmware: childText(info, "mainFirmwareVersion"),
      },
    };
  }

  async getServerDateTime(): Promise<GdcServerDateTime> {
    const overview = await this.soap.call("SystemOverview", "GetSystemOverview");
    return { isoDateTime: childText(overview, "time") };
  }

  async getTimezoneInfo(): Promise<GdcTimezoneInfo> {
    return {};
  }

  async getServerIpList(): Promise<GdcServerIpList> {
    return { ipAddresses: [this.config.host] };
  }

  async getStorageInfo(): Promise<GdcStorageInfo> {
    const response = await this.soap.call("StorageManagement", "GetStorageList");
    const storages = childrenNamed(findFirst(response, "storageList"), "storage");
    const content = storages.find((item) => childText(item, "name") === "/data")
      ?? storages.sort((a, b) => (childNumber(b, "capacity") ?? 0) - (childNumber(a, "capacity") ?? 0))[0];
    const capacityMb = childNumber(content, "capacity");
    const fullness = childNumber(content, "fullness");
    if (capacityMb === undefined) return {};
    const totalSpace = capacityMb * BYTES_PER_MB;
    const usedSpace = fullness === undefined ? undefined : Math.round(totalSpace * fullness / 100);
    return {
      totalSpace,
      usedSpace,
      freeSpace: usedSpace === undefined ? undefined : totalSpace - usedSpace,
    };
  }

  async getProjectorStatus(): Promise<GdcProjectorStatus> {
    const overview = await this.soap.call("SystemOverview", "GetSystemOverview");
    const projector = child(overview, "projector");
    const status = childText(projector, "status");
    const entries = projector
      ? projector.children.map((item) => ({ raw: `${item.name}=${item.text.trim()}` }))
      : [];
    return {
      connectionState: status === "Normal" || status === "Warning"
        ? "Connected"
        : status === "Error"
          ? "Disconnected"
          : "Unknown",
      rawConnectionState: status,
      entries,
    };
  }

  async getSchedulerStatus(): Promise<GdcSchedulerStatus> {
    const response = await this.soap.call("ScheduleManagement", "GetSchedulerStatus");
    return { enabled: findFirst(response, "schedulerStatus")?.text.trim() === "Running" };
  }

  async getServerSnapshot(): Promise<GdcServerSnapshot> {
    const [serverInfo, storageInfo, ipList, projectorStatus, schedulerStatus] = await Promise.all([
      this.getServerInfo(),
      this.getStorageInfo(),
      this.getServerIpList(),
      this.getProjectorStatus(),
      this.getSchedulerStatus(),
    ]);
    return {
      serverInfo,
      dateTime: { isoDateTime: serverInfo.serverTime },
      storageInfo,
      timezoneInfo: {},
      ipList,
      projectorStatus,
      schedulerStatus,
    };
  }

  // ---------------------------------------------------------------- automation (macros)

  async getAutomationLabels(): Promise<string[]> {
    const response = await this.soap.call("MacroManagement", "GetMacroList");
    const uuids = childrenNamed(findFirst(response, "macroList"), "uuid").map((node) => node.text.trim());
    const titles: string[] = [];
    for (const uuid of uuids) {
      const info = await this.soap.call("MacroManagement", "GetMacroInfo", { uuid });
      const title = childText(findFirst(info, "macroInfo"), "title");
      if (title) titles.push(title);
    }
    this.macroTitleCache = titles;
    return titles;
  }

  async triggerAutomation(input: GdcTriggerAutomationInput): Promise<GdcXmlResponse> {
    const response = await this.soap.call("MacroManagement", "RunMacro", { name: input.eventLabel });
    const completion = findFirst(response, "completion")?.text.trim();
    if (completion && completion !== "Executed") {
      throw new Error(`Dolby IMS macro "${input.eventLabel}" returned ${completion}`);
    }
    return ok("RunMacro");
  }

  // ---------------------------------------------------------------- logs

  async getEventLogs(input: GdcEventLogInput): Promise<GdcEventLogResult> {
    const day = input.date.slice(0, 10);
    const response = await this.soap.call("LogManagement", "QueryLog", {
      databaseId: "System",
      offset: 0,
      count: 1000,
      descendingOrder: false,
      filters: {
        namespace: NS_LOG,
        fields: {
          lowTimestamp: `${day}T00:00:00`,
          highTimestamp: `${day}T23:59:59`,
        },
      },
    });
    const entries: GdcEventLogEntry[] = childrenNamed(findFirst(response, "recordList"), "record").map((record) => {
      const attributes: Record<string, string> = {};
      for (const property of childrenNamed(child(record, "recPropertyList"), "property")) {
        const name = childText(property, "propertyName");
        if (name) attributes[name] = childText(property, "propertyValue") ?? "";
      }
      const recDate = childText(record, "recDate") ?? "";
      return {
        date: recDate.slice(0, 10) || day,
        time: recDate.slice(11, 19) || undefined,
        type: [childText(record, "recClass"), childText(record, "recType"), childText(record, "recSubtype")]
          .filter(Boolean)
          .join("/"),
        status: childText(record, "recPriority"),
        annotation: childText(record, "recKeywords"),
        contentName: attributes.CompositionTitle ?? attributes.ContentTitleText,
        contentUuid: normalizeUuid(attributes.CompositionId ?? attributes.CplId),
        splUuid: normalizeUuid(attributes.ShowPlaylistId ?? attributes.SplId),
        kdmUuid: normalizeUuid(attributes.KdmId),
        attributes,
        rawXml: "",
      };
    });
    return { date: day, entries, rawXml: "" };
  }

  // ---------------------------------------------------------------- CPL

  async getCplList(_options?: GdcCplListOptions): Promise<GdcCplSummary[]> {
    const response = await this.soap.call("CPLManagement", "GetCPLList");
    return childrenNamed(findFirst(response, "cplList"), "cplId")
      .map((node) => ({ cplUuid: normalizeUuid(node.text) ?? "" }))
      .filter((item) => item.cplUuid);
  }

  async getCpl(cplUuid: string): Promise<GdcCplDetail> {
    const [infoResponse, contentResponse] = await Promise.all([
      this.soap.call("CPLManagement", "GetCPLInfo", { cplId: toUrn(cplUuid) }),
      this.soap.call("CPLManagement", "GetCPLContent", { cplId: toUrn(cplUuid) }).catch(() => undefined),
    ]);
    const info = findFirst(infoResponse, "cplInfo");
    const rawCplXml = decodeBase64(findFirst(contentResponse, "content")?.text);
    const durationFrames = childNumber(info, "durationEdits");
    const fps = childNumber(info, "editRateFPS");
    const width = childNumber(info, "pictureWidth");
    const height = childNumber(info, "pictureHeight");
    const editRate = child(info, "editRate");
    const formatTags = childrenNamed(child(info, "propertyList"), "property").map((node) => node.text.trim());
    return {
      cplUuid: normalizeUuid(childText(info, "uuid")) ?? normalizeUuid(cplUuid),
      annotationText: readXmlTag(rawCplXml, "AnnotationText"),
      issueDate: readXmlTag(rawCplXml, "IssueDate"),
      issuer: readXmlTag(rawCplXml, "Issuer"),
      creator: readXmlTag(rawCplXml, "Creator"),
      contentTitleText: childText(info, "contentTitleText"),
      contentKind: childText(info, "contentKind"),
      durationFrames,
      durationSeconds: durationFrames !== undefined && fps ? Math.round(durationFrames / fps) : undefined,
      editRate: editRate ? `${childText(editRate, "numerator")} ${childText(editRate, "denominator")}` : undefined,
      isStereoscopic: childBoolean(info, "is3D"),
      resolutionLabel: width === undefined ? undefined : width >= 3996 ? "4K" : "2K",
      pictureWidth: width,
      pictureHeight: height,
      aspectRatioLabel: width && height ? aspectLabel(width, height) : undefined,
      formatTags,
      rawCplXml,
    };
  }

  async validateCpl(cplUuid: string): Promise<GdcValidateCplResult> {
    const response = await this.soap.call("CPLManagement", "ValidateCPL", { cplId: toUrn(cplUuid), checkStrength: 0 });
    const status = childText(response, "status");
    const errorCode = childNumber(response, "errorCode") ?? 0;
    return {
      ok: errorCode === 0 && (status === "Normal" || status === "Warning" || status === undefined),
      rawXml: `<ValidateCPL status="${status ?? ""}" errorCode="${errorCode}">${childText(response, "errorString") ?? ""}</ValidateCPL>`,
    };
  }

  async deleteContent(assetUuid: string): Promise<GdcXmlResponse> {
    await this.soap.call("CPLManagement", "DeleteCPL", { cplId: toUrn(assetUuid) });
    return ok("DeleteCPL");
  }

  // ---------------------------------------------------------------- KDM

  async getKdmList(): Promise<GdcKdmSummary[]> {
    const response = await this.soap.call("KDMManagement", "GetKDMList");
    return childrenNamed(findFirst(response, "kdmList"), "kdmId")
      .map((node) => ({ assetUuid: normalizeUuid(node.text) ?? "" }))
      .filter((item) => item.assetUuid);
  }

  async getKdm(assetUuid: string): Promise<GdcKdmDetail> {
    const [infoResponse, contentResponse] = await Promise.all([
      this.soap.call("KDMManagement", "GetKDMInfo", { kdmId: toUrn(assetUuid) }),
      this.soap.call("KDMManagement", "GetKDMContent", { kdmId: toUrn(assetUuid) }).catch(() => undefined),
    ]);
    const info = findFirst(infoResponse, "kdmInfo");
    const rawKdmXml = decodeBase64(findFirst(contentResponse, "content")?.text);
    return {
      assetUuid: normalizeUuid(childText(info, "uuid")) ?? normalizeUuid(assetUuid),
      messageType: readXmlTag(rawKdmXml, "MessageType"),
      annotationText: readXmlTag(rawKdmXml, "AnnotationText"),
      issueDate: readXmlTag(rawKdmXml, "IssueDate"),
      compositionPlaylistId: normalizeUuid(childText(info, "cplId")),
      contentTitleText: readXmlTag(rawKdmXml, "ContentTitleText"),
      validAfter: childText(info, "notValidBeforeString"),
      validBefore: childText(info, "notValidAfterString"),
      rawKdmXml,
    };
  }

  /** GDC uses DELETE_FILE for KDMs; on the IMS that is DeleteKDM. */
  async deleteFile(assetUuid: string): Promise<GdcXmlResponse> {
    await this.soap.call("KDMManagement", "DeleteKDM", { kdmId: toUrn(assetUuid) });
    return ok("DeleteKDM");
  }

  // ---------------------------------------------------------------- ingest

  async ingestFile(input: GdcIngestFileInput): Promise<GdcIngestFileResult> {
    const contentType = mapContentType(input.assetType ?? input.fileType, input.path);
    return this.createIngestTask(input.source, input.path, contentType, input.username, input.password);
  }

  /**
   * GDC can ingest a single PKL from a package. The IMS ingests from the ASSETMAP,
   * which brings in every PKL the package contains.
   */
  async ingestContent(input: GdcIngestContentInput): Promise<GdcIngestFileResult> {
    const contentType = mapContentType(input.assetType, input.path);
    return this.createIngestTask(input.source, input.path, contentType, input.username, input.password);
  }

  async getIngestList(): Promise<GdcIngestListItem[]> {
    const response = await this.soap.call("IngestManagement", "GetIngestTaskList");
    return childrenNamed(findFirst(response, "taskList"), "ingestTask")
      .map((task) => ({ ingestUuid: childText(task, "taskId") ?? "" }))
      .filter((item) => item.ingestUuid);
  }

  async getIngestStatus(ingestUuid: string): Promise<GdcIngestStatus> {
    let statusResponse: XmlNode;
    try {
      statusResponse = await this.soap.call("IngestManagement", "GetIngestTaskStatus", { taskId: ingestUuid });
    } catch (error) {
      // An unknown task id is reported as a missing remote task, like GDC does.
      return { ingestUuid, errorList: [], warningList: [], rawXml: error instanceof Error ? error.message : "" };
    }
    const status = findFirst(statusResponse, "taskStatus");
    const infoResponse = await this.soap.call("IngestManagement", "GetIngestTaskInfo", { taskId: ingestUuid }).catch(() => undefined);
    const parameters = findFirst(infoResponse, "taskParameters");
    const errorCount = childNumber(status, "errorCount") ?? 0;
    const errorList = errorCount > 0 ? await this.readIngestErrors(ingestUuid) : [];
    const totalProgress = childNumber(status, "totalProgress");
    return {
      ingestUuid,
      assetUri: childText(parameters, "uri"),
      assetType: childText(parameters, "contentType"),
      status: childText(status, "state")?.toLowerCase(),
      transferredSize: totalProgress,
      totalSize: totalProgress === undefined ? undefined : 100,
      description: childText(status, "currentAction"),
      errorList,
      warningList: [],
      rawXml: "",
    };
  }

  async cancelIngest(ingestUuid: string): Promise<GdcXmlResponse> {
    await this.soap.call("IngestManagement", "CancelIngestTask", { taskId: ingestUuid });
    return ok("CancelIngestTask");
  }

  private async createIngestTask(
    source: string,
    path: string | undefined,
    contentType: string,
    username?: string,
    password?: string,
  ): Promise<GdcIngestFileResult> {
    const uri = joinUri(source, path);
    const response = await this.soap.call("IngestManagement", "CreateIngestTask", {
      taskParameters: {
        namespace: NS_INGEST,
        fields: { uri, contentType, username, password, rawOptions: "" },
      },
      taskProperties: {
        namespace: NS_INGEST,
        fields: { description: `CineTMS ingest ${contentType}`, creator: "CineTMS" },
      },
    });
    const ingestUuid = findFirst(response, "taskId")?.text.trim();
    if (!ingestUuid) throw new Error("Dolby IMS CreateIngestTask did not return a taskId");
    return { ingestUuid, rawXml: "" };
  }

  private async readIngestErrors(ingestUuid: string) {
    try {
      const response = await this.soap.call("IngestManagement", "GetIngestTaskEventList", { taskId: ingestUuid });
      return childrenNamed(findFirst(response, "eventList"), "event")
        .filter((event) => /error|critical/i.test(childText(event, "level") ?? ""))
        .map((event) => ({ description: childText(event, "message"), code: childText(event, "level") }));
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------- playback

  async getPlaybackStatus(): Promise<GdcPlaybackStatus> {
    const response = await this.soap.call("ShowControl", "GetShowStatus");
    const status = findFirst(response, "showStatus");
    const showUuid = normalizeUuid(childText(status, "splId"));
    return {
      state: mapShowState(childText(status, "stateInfo"), Boolean(showUuid)),
      showUuid,
      showName: childText(status, "splTitle"),
      showPosition: {
        totalDuration: childNumber(status, "splDuration"),
        playedDuration: childNumber(status, "splPosition"),
      },
      cplUuid: normalizeUuid(childText(status, "cplId")),
      cplName: childText(status, "cplTitle"),
      cplPosition: {
        totalDuration: childNumber(status, "elementDuration"),
        playedDuration: childNumber(status, "elementPosition"),
      },
    };
  }

  async loadShow(showUuid: string): Promise<GdcXmlResponse> {
    await this.soap.call("ShowControl", "LoadShowAsset", { splId: toUrn(showUuid) });
    return ok("LoadShowAsset");
  }

  async clearShow(): Promise<GdcXmlResponse> {
    await this.soap.call("ShowControl", "Eject");
    return ok("Eject");
  }

  async playShow(): Promise<GdcXmlResponse> {
    await this.soap.call("ShowControl", "Play");
    return ok("Play");
  }

  async pausePlayback(): Promise<GdcXmlResponse> {
    await this.soap.call("ShowControl", "Pause");
    return ok("Pause");
  }

  async unpausePlayback(): Promise<GdcXmlResponse> {
    return this.playShow();
  }

  /** The IMS has no "stop": eject and reload the same show so it sits at 00:00, stopped. */
  async stopPlayback(): Promise<GdcXmlResponse> {
    const current = await this.getPlaybackStatus();
    await this.soap.call("ShowControl", "Eject");
    if (current.showUuid) {
      await this.soap.call("ShowControl", "LoadShowAsset", { splId: toUrn(current.showUuid) });
    }
    return ok("Stop");
  }

  /** Jump commands require the show to be paused, so pause, jump, then resume if it was playing. */
  async movePlayback(input: GdcMovePlaybackInput): Promise<GdcXmlResponse> {
    const current = await this.getPlaybackStatus();
    let delta: number;
    if (input.absolute) {
      const target = timecodeToSeconds(input.absolute);
      delta = target - (current.showPosition?.playedDuration ?? 0);
    } else if (typeof input.offset === "number" && Number.isFinite(input.offset)) {
      delta = Math.trunc(input.offset);
    } else {
      throw new Error("movePlayback requires either absolute or offset");
    }
    if (delta === 0) return ok("Jump");
    return this.whilePaused(current, async () => {
      await this.soap.call("ShowControl", delta > 0 ? "JumpForward" : "JumpBackward", { offset: Math.abs(Math.round(delta)) });
    });
  }

  async skipForward(): Promise<GdcXmlResponse> {
    const current = await this.getPlaybackStatus();
    return this.whilePaused(current, () => this.soap.call("ShowControl", "SkipForward").then(() => undefined));
  }

  async skipBackward(): Promise<GdcXmlResponse> {
    const current = await this.getPlaybackStatus();
    return this.whilePaused(current, () => this.soap.call("ShowControl", "SkipBackward").then(() => undefined));
  }

  private async whilePaused(current: GdcPlaybackStatus, action: () => Promise<void>): Promise<GdcXmlResponse> {
    const wasPlaying = current.state === "PLAYING";
    if (wasPlaying) await this.soap.call("ShowControl", "Pause");
    try {
      await action();
    } finally {
      if (wasPlaying) await this.soap.call("ShowControl", "Play");
    }
    return ok("Jump");
  }

  // ---------------------------------------------------------------- show playlists (SPL)

  async getShowList(): Promise<GdcShowSummary[]> {
    const response = await this.soap.call("SPLManagement", "GetSPLList");
    return childrenNamed(findFirst(response, "splList"), "splId")
      .map((node) => ({ showUuid: normalizeUuid(node.text) ?? "" }))
      .filter((item) => item.showUuid);
  }

  async getShow(showUuid: string): Promise<GdcShowDetail> {
    const [infoResponse, contentResponse] = await Promise.all([
      this.soap.call("SPLManagement", "GetSPLInfo", { splId: toUrn(showUuid) }),
      this.soap.call("SPLManagement", "GetSPLContent", { splId: toUrn(showUuid) }),
    ]);
    const info = findFirst(infoResponse, "splInfo");
    const rawShowXml = decodeBase64(findFirst(contentResponse, "content")?.text);
    return {
      showUuid: normalizeUuid(childText(info, "uuid")) ?? normalizeUuid(showUuid),
      title: childText(info, "title"),
      issueDate: readXmlTag(rawShowXml, "IssueDate"),
      issuer: readXmlTag(rawShowXml, "Issuer"),
      creator: readXmlTag(rawShowXml, "Creator"),
      cplUuids: extractCompositionIds(rawShowXml),
      rawShowXml,
    };
  }

  async deleteShow(showUuid: string): Promise<GdcXmlResponse> {
    await this.soap.call("SPLManagement", "DeleteSPL", { splId: toUrn(showUuid) });
    return ok("DeleteSPL");
  }

  async validateShow(showUuid: string): Promise<GdcValidateShowResult> {
    const show = await this.getShow(showUuid);
    const results = await Promise.all(show.cplUuids.map((uuid) => this.validateCpl(uuid)));
    return {
      ok: results.every((result) => result.ok),
      rawXml: results.map((result) => result.rawXml).join(""),
    };
  }

  /** Writing Doremi SPL XML needs a real sample from the unit first; see README. */
  async putShow(_input: GdcPutShowInput): Promise<GdcPutShowResult> {
    throw new DolbyUnsupportedError("creating/editing show playlists");
  }

  // ---------------------------------------------------------------- IMS built-in scheduler

  async getSchedules(): Promise<GdcScheduleSummary[]> {
    const response = await this.soap.call("ScheduleManagement", "GetScheduleList");
    const ids = childrenNamed(findFirst(response, "scheduleList"), "scheduleId").map((node) => node.text.trim());
    const items = await Promise.all(ids.map((id) => this.getSchedule(id)));
    return items.filter((item): item is GdcScheduleSummary => Boolean(item));
  }

  async getSchedule(scheduleUuid: string): Promise<GdcScheduleSummary | undefined> {
    try {
      const response = await this.soap.call("ScheduleManagement", "GetScheduleInfo", { scheduleId: scheduleUuid });
      const info = findFirst(response, "scheduleInfo");
      return {
        scheduleUuid,
        showContentVersionId: normalizeUuid(childText(info, "splId")),
        playlistDuration: childNumber(info, "duration"),
        isoDateTime: childText(info, "timeStart"),
      };
    } catch {
      return undefined;
    }
  }

  async getCurrentSchedule(): Promise<GdcScheduleSummary | undefined> {
    const now = Date.now();
    const schedules = await this.getSchedules();
    return schedules.find((item) => {
      const start = Date.parse(item.isoDateTime ?? "");
      return Number.isFinite(start) && start <= now && now < start + (item.playlistDuration ?? 0) * 1000;
    });
  }

  async getNextSchedule(): Promise<GdcScheduleSummary | undefined> {
    const now = Date.now();
    return (await this.getSchedules())
      .filter((item) => Date.parse(item.isoDateTime ?? "") > now)
      .sort((a, b) => Date.parse(a.isoDateTime ?? "") - Date.parse(b.isoDateTime ?? ""))[0];
  }

  async putSchedule(input: GdcPutScheduleInput): Promise<GdcPutScheduleResult> {
    await this.soap.call("ScheduleManagement", "CreateSchedule", {
      scheduleInfo: {
        namespace: NS_SCHEDULE,
        fields: { splId: toUrn(input.showUuid), timeStart: input.isoDateTime },
      },
    });
    const created = (await this.getSchedules()).find((item) => item.isoDateTime === input.isoDateTime);
    return {
      scheduleUuid: created?.scheduleUuid ?? "",
      showContentVersionId: input.showContentVersionId,
      isoDateTime: input.isoDateTime,
    };
  }

  async cancelSchedule(scheduleUuid: string): Promise<GdcXmlResponse> {
    await this.soap.call("ScheduleManagement", "DeleteSchedule", { scheduleId: scheduleUuid });
    return ok("DeleteSchedule");
  }

  async enableScheduler(): Promise<GdcXmlResponse> {
    await this.soap.call("ScheduleManagement", "StartScheduler");
    return ok("StartScheduler");
  }

  async disableScheduler(): Promise<GdcXmlResponse> {
    await this.soap.call("ScheduleManagement", "StopScheduler");
    return ok("StopScheduler");
  }
}

// ------------------------------------------------------------------ helpers

function ok(operation: string): GdcXmlResponse {
  return { status: "OK", rawXml: `<${operation}/>` };
}

export function normalizeUuid(value: string | undefined | null): string | undefined {
  const trimmed = String(value ?? "").trim().replace(/^urn:uuid:/i, "").toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed) ? trimmed : undefined;
}

export function toUrn(uuid: string): string {
  const plain = normalizeUuid(uuid) ?? uuid.trim();
  return plain.startsWith("urn:uuid:") ? plain : `urn:uuid:${plain}`;
}

function mapShowState(state: string | undefined, hasShow: boolean): string {
  if (state === "Play") return "PLAYING";
  if (state === "Pause") return "PAUSED";
  return hasShow ? "STOPPED" : "IDLE";
}

function mapContentType(assetType: string | undefined, path: string | undefined): string {
  const type = String(assetType ?? "").toUpperCase();
  const fileName = String(path ?? "").split("/").pop()?.toUpperCase() ?? "";
  if (type === "KDM" || type === "KEY") return "KeyMessage";
  if (type === "CPL") return "CompositionPlaylist";
  if (type === "SPL" || type === "SHOW") return "ShowPlaylist";
  if (fileName.startsWith("ASSETMAP")) return "Assetmap";
  if (type === "PKL") return "PackagingList";
  if (fileName.endsWith(".ZIP")) return "ZipFile";
  return "Assetmap";
}

function joinUri(source: string, path: string | undefined): string {
  if (!path) return source;
  const base = source.replace(/\/+$/, "");
  return `${base}${path.startsWith("/") ? "" : "/"}${path}`;
}

function decodeBase64(value: string | undefined): string {
  if (!value) return "";
  try {
    return Buffer.from(value.trim(), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function readXmlTag(xml: string, tagName: string): string | undefined {
  const match = new RegExp(`<(?:\\w+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tagName}>`, "i").exec(xml);
  const value = match?.[1]?.trim();
  return value || undefined;
}

function extractCompositionIds(splXml: string): string[] {
  const ids = new Set<string>();
  const pattern = /<(?:\w+:)?(?:CompositionPlaylistId|CplId|CompositionId)[^>]*>\s*([^<]+?)\s*</gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(splXml)) !== null) {
    const uuid = normalizeUuid(match[1]);
    if (uuid) ids.add(uuid);
  }
  return [...ids];
}

function timecodeToSeconds(timecode: string, fps = 24): number {
  const parts = timecode.split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  const [hours = 0, minutes = 0, seconds = 0, frames = 0] = parts;
  return hours * 3600 + minutes * 60 + seconds + frames / fps;
}

function aspectLabel(width: number, height: number): string {
  const ratio = width / height;
  if (Math.abs(ratio - 2.39) < 0.05) return "Scope";
  if (Math.abs(ratio - 1.85) < 0.05) return "Flat";
  if (Math.abs(ratio - 1.9) < 0.05) return "Full";
  return ratio.toFixed(2);
}
