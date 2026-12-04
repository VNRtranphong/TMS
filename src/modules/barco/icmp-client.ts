import { EventEmitter } from "node:events";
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
import { BarcoIcmpTransport, DEFAULT_BARCO_ICMP_PORT } from "./icmp-transport";

export interface BarcoIcmpClientConfig {
  readonly deviceId: string;
  readonly auditoriumId?: string;
  readonly host: string;
  readonly port?: number;
  readonly useHttps?: boolean;
  readonly requestTimeoutMs?: number;
  /** Web Commander account. Required: the ICMP rejects commands without a session. */
  readonly username?: string;
  readonly password?: string;
}

export class BarcoUnsupportedError extends Error {
  constructor(feature: string) {
    super(`Barco ICMP: ${feature} is not supported yet (command not captured).`);
    this.name = "BarcoUnsupportedError";
  }
}

export type BarcoConnectionState = "idle" | "connected" | "error";

/* Shapes seen in Web Commander traffic from an ICMP-X (fields we use only). */
interface MainStatus {
  auditoriumName?: string;
  localTime?: number;
  timeZoneOffsetInMinutes?: number;
  playerMode?: number;
  playerState?: number;
  localStorageTotalSizeInBytes?: number;
  localStorageUsedSizeInBytes?: number;
  isProjectorLampOn?: boolean;
  isProjectorDowserClosed?: boolean;
  projectorState?: number;
  projectorActiveMacro?: string;
  mainErrorState?: number;
}

interface PlayerStatus {
  state?: number;
  mode?: number;
  selectionId?: string;
  selectionType?: number;
  title?: string;
  durationInMilliseconds?: number;
  currentPositionInMilliseconds?: number;
  currentClipTitle?: string;
  currentClipIndex?: number;
  playerError?: number;
}

interface CplItem {
  id: string;
  title?: string;
  annotationText?: string;
  contentKind?: string;
  issuer?: string;
  creator?: string;
  issueDate?: number;
  ingestDate?: number;
  durationInFrames?: number;
  durationInMilliseconds?: number;
  mainPictureEditRateNumerator?: number;
  mainPictureEditRateDenominator?: number;
  mainPictureActiveWidth?: number;
  mainPictureActiveHeight?: number;
  screenAspectRatio?: string;
  dimension?: string;
  isEncrypted?: boolean;
  hasImmersiveSoundTrack?: boolean;
  error?: number;
  validity?: number;
}

interface KdmItem {
  id: string;
  cplId?: string;
  title?: string;
  annotationText?: string;
  issueDate?: number;
  notValidBefore?: number;
  notValidAfter?: number;
  namespace?: string;
}

interface ShowItem {
  id: string;
  title?: string;
  issueDate?: number;
  durationInMilliseconds?: number;
  error?: number;
  validity?: number;
}

interface IngestJob {
  id: string;
  itemId?: string;
  itemType?: number;
  title?: string;
  state?: number;
  error?: number;
  externalStorageUrl?: string;
  ingestTotalSizeInBytes?: number;
  ingestRemainingSizeInBytes?: number;
  startDate?: number;
  endDate?: number;
}

/** playerState values observed: 0 nothing selected, 4 stopped, 5 playing, 6 paused, 8 starting, 9 stopping. */
const PLAYER_STATE: Record<number, string> = {
  0: "IDLE",
  4: "STOPPED",
  5: "PLAYING",
  6: "PAUSED",
  8: "PLAYING",
  9: "STOPPED",
};

interface IcmpShow {
  id?: string;
  contentTitleText?: string;
  issueDate?: string;
  issuer?: string;
  creator?: string;
  clipItems?: Array<{
    clipType?: number | string;
    id?: string;
    title?: string;
    cueItems?: Array<{ title?: string; offsetInMilliSeconds?: number }>;
  }>;
}

/** clipType 2 = composition (CPL) clip in a show. */
const CLIP_TYPE_CPL = 2;
const DEFAULT_FPS = 24;

const MODE_MANUAL = 0;
const MODE_SCHEDULER = 1;

/**
 * Client for Barco ICMP / ICMP-X media servers, using the same JSON commands as
 * Barco Web Commander (HTTPS port 43744). Mirrors GdcClient and returns GDC-shaped data.
 */
export class BarcoIcmpClient extends EventEmitter {
  readonly transport: BarcoIcmpTransport;
  private connectionState: BarcoConnectionState = "idle";

  constructor(readonly config: BarcoIcmpClientConfig) {
    super();
    this.transport = new BarcoIcmpTransport({
      host: config.host,
      port: config.port ?? DEFAULT_BARCO_ICMP_PORT,
      useHttps: config.useHttps,
      requestTimeoutMs: config.requestTimeoutMs,
      username: config.username,
      password: config.password,
    });
  }

  get deviceId(): string {
    return this.config.deviceId;
  }

  get auditoriumId(): string | undefined {
    return this.config.auditoriumId;
  }

  get state(): BarcoConnectionState {
    return this.connectionState;
  }

  async connect(): Promise<void> {
    await this.mainStatus();
  }

  async disconnect(): Promise<void> {
    await this.transport.logout().catch(() => undefined);
    this.setState("idle");
  }

  // ---------------------------------------------------------------- system

  async heartbeat(): Promise<GdcXmlResponse> {
    await this.mainStatus();
    return ok("getMainStatus");
  }

  async getSupportedCommands(): Promise<string[]> {
    return [];
  }

  async getServerInfo(): Promise<GdcServerInfo> {
    const [main, projector] = await Promise.all([this.mainStatus(), this.projectorStatus().catch(() => undefined)]);
    return {
      model: projector?.model ? `Barco ICMP (${projector.vendor ?? "Barco"} ${projector.model})` : "Barco ICMP",
      serial: undefined,
      serverTime: epochToIso(main.localTime),
    };
  }

  async getServerDateTime(): Promise<GdcServerDateTime> {
    return { isoDateTime: epochToIso((await this.mainStatus()).localTime) };
  }

  async getTimezoneInfo(): Promise<GdcTimezoneInfo> {
    const offset = (await this.mainStatus()).timeZoneOffsetInMinutes;
    if (offset === undefined) return {};
    const sign = offset >= 0 ? "+" : "-";
    const abs = Math.abs(offset);
    return { timezone: `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}` };
  }

  async getServerIpList(): Promise<GdcServerIpList> {
    return { ipAddresses: [this.config.host] };
  }

  async getStorageInfo(): Promise<GdcStorageInfo> {
    const result = await this.transport.send<{
      storageStateInformation?: { totalSizeInBytes?: number; usedSizeInBytes?: number };
    }>("getStorageState");
    const totalSpace = result.storageStateInformation?.totalSizeInBytes;
    const usedSpace = result.storageStateInformation?.usedSizeInBytes;
    return {
      totalSpace,
      usedSpace,
      freeSpace: totalSpace !== undefined && usedSpace !== undefined ? totalSpace - usedSpace : undefined,
    };
  }

  async getProjectorStatus(): Promise<GdcProjectorStatus> {
    const projector = await this.projectorStatus();
    const connected = (projector.projectorState ?? 0) > 0 && (projector.error ?? 0) === 0;
    return {
      connectionState: connected ? "Connected" : projector.projectorState === 0 ? "Disconnected" : "Unknown",
      rawConnectionState: String(projector.projectorState ?? ""),
      entries: [
        { raw: `model=${projector.model ?? ""}` },
        { raw: `lamp=${projector.isLampOn ? "on" : "off"}` },
        { raw: `dowser=${projector.isDowserClosed ? "closed" : "open"}` },
        { raw: `macro=${projector.activeMacro ?? ""}` },
        { raw: `lampRunTimeHours=${Math.round((projector.lampRunTimeInSeconds ?? 0) / 3600)}` },
      ],
    };
  }

  /** "Scheduler enabled" means the ICMP runs its own schedule (player mode 1). */
  async getSchedulerStatus(): Promise<GdcSchedulerStatus> {
    return { enabled: (await this.mainStatus()).playerMode === MODE_SCHEDULER };
  }

  async enableScheduler(): Promise<GdcXmlResponse> {
    await this.transport.send("changeMode", { mode: MODE_SCHEDULER });
    return ok("changeMode");
  }

  async disableScheduler(): Promise<GdcXmlResponse> {
    await this.transport.send("changeMode", { mode: MODE_MANUAL });
    return ok("changeMode");
  }

  async getServerSnapshot(): Promise<GdcServerSnapshot> {
    const [serverInfo, storageInfo, timezoneInfo, projectorStatus, schedulerStatus] = await Promise.all([
      this.getServerInfo(),
      this.getStorageInfo(),
      this.getTimezoneInfo(),
      this.getProjectorStatus(),
      this.getSchedulerStatus(),
    ]);
    return {
      serverInfo,
      dateTime: { isoDateTime: serverInfo.serverTime },
      storageInfo,
      timezoneInfo,
      ipList: await this.getServerIpList(),
      projectorStatus,
      schedulerStatus,
    };
  }

  // ---------------------------------------------------------------- playback

  async getPlaybackStatus(): Promise<GdcPlaybackStatus> {
    const result = await this.transport.send<{ playerstatus?: PlayerStatus }>("getPlayerStatus");
    const status = result.playerstatus ?? {};
    const hasSelection = Boolean(status.selectionId) && status.selectionType !== 0;
    const rawState = status.state ?? 0;
    return {
      state: PLAYER_STATE[rawState] ?? (hasSelection ? "STOPPED" : "IDLE"),
      showUuid: status.selectionType === 1 ? normalizeUuid(status.selectionId) : undefined,
      showName: status.title || undefined,
      showPosition: {
        totalDuration: msToSeconds(status.durationInMilliseconds),
        playedDuration: msToSeconds(status.currentPositionInMilliseconds),
        cplIndex: status.currentClipIndex,
      },
      cplName: status.currentClipTitle || undefined,
      cplPosition: { cplIndex: status.currentClipIndex },
    };
  }

  /**
   * Web Commander switches the player to manual mode before selecting a show;
   * CineTMS does the same, which pauses the ICMP's own scheduler.
   */
  async loadShow(showUuid: string): Promise<GdcXmlResponse> {
    const main = await this.mainStatus();
    if (main.playerMode !== MODE_MANUAL) {
      await this.transport.send("changeMode", { mode: MODE_MANUAL });
    }
    await this.transport.send("selectItemOnPlayer", { id: normalizeUuid(showUuid) ?? showUuid, itemtype: "show" });
    return ok("selectItemOnPlayer");
  }

  async clearShow(): Promise<GdcXmlResponse> {
    await this.transport.send("clearItemOnPlayer");
    return ok("clearItemOnPlayer");
  }

  async playShow(): Promise<GdcXmlResponse> {
    await this.transport.send("play", { status: "" });
    return ok("play");
  }

  async unpausePlayback(): Promise<GdcXmlResponse> {
    return this.playShow();
  }

  async pausePlayback(): Promise<GdcXmlResponse> {
    // "pauze" is the command name the ICMP really uses.
    await this.transport.send("pauze", { status: "" });
    return ok("pauze");
  }

  async stopPlayback(): Promise<GdcXmlResponse> {
    await this.transport.send("stop", { status: "" });
    return ok("stop");
  }

  async movePlayback(_input: GdcMovePlaybackInput): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("seeking");
  }

  async skipForward(): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("skip forward");
  }

  async skipBackward(): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("skip backward");
  }

  // ---------------------------------------------------------------- automation (cues)

  async getAutomationLabels(): Promise<string[]> {
    const result = await this.transport.send<{
      cueinformation?: { cuelist?: Array<{ title?: string; isAvailableToUser?: boolean }> };
    }>("getCueList");
    return (result.cueinformation?.cuelist ?? [])
      .filter((cue) => cue.title && cue.isAvailableToUser !== false)
      .map((cue) => cue.title as string);
  }

  /** Runs a cue by its title, like the cue buttons in Web Commander. */
  async triggerAutomation(input: GdcTriggerAutomationInput): Promise<GdcXmlResponse> {
    await this.transport.send("triggerCue", { id: input.eventLabel });
    return ok("triggerCue");
  }

  async getEventLogs(input: GdcEventLogInput): Promise<GdcEventLogResult> {
    void input;
    throw new BarcoUnsupportedError("reading logs");
  }

  // ---------------------------------------------------------------- CPL

  async getCplList(_options?: GdcCplListOptions): Promise<GdcCplSummary[]> {
    return (await this.cplItems()).map((item) => ({
      cplUuid: normalizeUuid(item.id) ?? item.id,
      ingestDateTime: epochToIso(item.ingestDate),
    }));
  }

  async getCpl(cplUuid: string): Promise<GdcCplDetail> {
    const target = normalizeUuid(cplUuid);
    const item = (await this.cplItems()).find((cpl) => normalizeUuid(cpl.id) === target);
    if (!item) throw new Error(`Barco ICMP: CPL ${cplUuid} not found`);
    const width = item.mainPictureActiveWidth;
    const height = item.mainPictureActiveHeight;
    const editRate = item.mainPictureEditRateNumerator && item.mainPictureEditRateDenominator
      ? `${item.mainPictureEditRateNumerator} ${item.mainPictureEditRateDenominator}`
      : undefined;
    const formatTags: string[] = [];
    if (item.dimension) formatTags.push(item.dimension);
    if (item.hasImmersiveSoundTrack) formatTags.push("Immersive");
    if (item.isEncrypted) formatTags.push("Encrypted");
    return {
      cplUuid: normalizeUuid(item.id),
      annotationText: item.annotationText,
      issueDate: epochToIso(item.issueDate),
      issuer: item.issuer,
      creator: item.creator,
      contentTitleText: item.title,
      contentKind: item.contentKind,
      durationFrames: item.durationInFrames,
      durationSeconds: msToSeconds(item.durationInMilliseconds),
      editRate,
      isStereoscopic: item.dimension === "3D",
      resolutionLabel: width === undefined ? undefined : width >= 3996 ? "4K" : "2K",
      pictureWidth: width,
      pictureHeight: height,
      screenAspectRatio: item.screenAspectRatio,
      formatTags,
      rawCplXml: "",
    };
  }

  /** The ICMP reports validity per CPL; error 0 means it can play (KDM permitting). */
  async validateCpl(cplUuid: string): Promise<GdcValidateCplResult> {
    const target = normalizeUuid(cplUuid);
    const item = (await this.cplItems()).find((cpl) => normalizeUuid(cpl.id) === target);
    return {
      ok: Boolean(item) && (item?.error ?? 0) === 0,
      rawXml: `<cpl id="${cplUuid}" found="${Boolean(item)}" error="${item?.error ?? ""}" validity="${item?.validity ?? ""}"/>`,
    };
  }

  async deleteContent(_assetUuid: string): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("deleting CPLs");
  }

  // ---------------------------------------------------------------- KDM

  async getKdmList(): Promise<GdcKdmSummary[]> {
    return (await this.kdmItems()).map((item) => ({ assetUuid: normalizeUuid(item.id) ?? item.id }));
  }

  async getKdm(assetUuid: string): Promise<GdcKdmDetail> {
    const target = normalizeUuid(assetUuid);
    const item = (await this.kdmItems()).find((kdm) => normalizeUuid(kdm.id) === target);
    if (!item) throw new Error(`Barco ICMP: KDM ${assetUuid} not found`);
    return {
      assetUuid: normalizeUuid(item.id),
      annotationText: item.annotationText,
      issueDate: epochToIso(item.issueDate),
      compositionPlaylistId: normalizeUuid(item.cplId),
      contentTitleText: item.title,
      validAfter: epochToIso(item.notValidBefore),
      validBefore: epochToIso(item.notValidAfter),
      rawKdmXml: "",
    };
  }

  async deleteFile(_assetUuid: string): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("deleting KDMs");
  }

  // ---------------------------------------------------------------- ingest

  async ingestFile(_input: GdcIngestFileInput): Promise<GdcIngestFileResult> {
    throw new BarcoUnsupportedError("starting an ingest");
  }

  async ingestContent(_input: GdcIngestContentInput): Promise<GdcIngestFileResult> {
    throw new BarcoUnsupportedError("starting an ingest");
  }

  async getIngestList(): Promise<GdcIngestListItem[]> {
    return (await this.ingestJobs()).map((job) => ({ ingestUuid: job.id }));
  }

  async getIngestStatus(ingestUuid: string): Promise<GdcIngestStatus> {
    const job = (await this.ingestJobs()).find((item) => item.id === ingestUuid);
    if (!job) return { ingestUuid, errorList: [], warningList: [], rawXml: "" };
    const total = job.ingestTotalSizeInBytes;
    const remaining = job.ingestRemainingSizeInBytes;
    return {
      ingestUuid: job.id,
      assetUuid: normalizeUuid(job.itemId),
      assetUri: stripCredentials(job.externalStorageUrl),
      status: mapIngestState(job),
      transferredSize: total !== undefined && remaining !== undefined ? total - remaining : undefined,
      totalSize: total,
      description: job.title,
      errorList: job.error ? [{ code: String(job.error), description: `ICMP error ${job.error}` }] : [],
      warningList: [],
      rawXml: "",
    };
  }

  async cancelIngest(ingestUuid: string): Promise<GdcXmlResponse> {
    await this.transport.send("abortIngestJobs", { ids: [ingestUuid] });
    return ok("abortIngestJobs");
  }

  // ---------------------------------------------------------------- shows

  async getShowList(): Promise<GdcShowSummary[]> {
    return (await this.showItems()).map((item) => ({ showUuid: normalizeUuid(item.id) ?? item.id }));
  }

  async getShow(showUuid: string): Promise<GdcShowDetail> {
    const result = await this.transport.send<{ show?: IcmpShow }>("getShow", { id: normalizeUuid(showUuid) ?? showUuid });
    const show = result.show ?? {};
    const cplClips = (show.clipItems ?? []).filter((clip) => Number(clip.clipType) === CLIP_TYPE_CPL);
    return {
      showUuid: normalizeUuid(show.id ?? showUuid),
      title: show.contentTitleText,
      issueDate: show.issueDate,
      issuer: show.issuer,
      creator: show.creator,
      cplUuids: cplClips.map((clip) => normalizeUuid(clip.id) ?? clip.id ?? "").filter(Boolean),
      segments: cplClips.map((clip) => ({
        cplUuid: normalizeUuid(clip.id) ?? clip.id ?? "",
        commands: (clip.cueItems ?? []).map((cue) => ({
          label: cue.title ?? "",
          offsetFrames: Math.round(((cue.offsetInMilliSeconds ?? 0) / 1000) * DEFAULT_FPS),
          editRate: `${DEFAULT_FPS} 1`,
        })),
      })),
      rawShowXml: JSON.stringify(show),
    };
  }

  async validateShow(showUuid: string): Promise<GdcValidateShowResult> {
    const target = normalizeUuid(showUuid);
    const item = (await this.showItems()).find((show) => normalizeUuid(show.id) === target);
    return {
      ok: Boolean(item) && (item?.error ?? 0) === 0,
      rawXml: `<show id="${showUuid}" found="${Boolean(item)}" error="${item?.error ?? ""}" validity="${item?.validity ?? ""}"/>`,
    };
  }

  /**
   * Creates a show with Web Commander's addShow command. Cue offsets are converted
   * from frames to milliseconds. Pre-show commands are attached to the first clip.
   * Passing showUuid sends it as the show id (editing an existing show is untested).
   */
  async putShow(input: GdcPutShowInput): Promise<GdcPutShowResult> {
    const segments = input.segments?.length
      ? input.segments
      : (input.cplUuids ?? []).map((cplUuid) => ({ cplUuid, commands: [] }));
    if (!segments.length) throw new Error("Barco ICMP: a show needs at least one CPL");

    const cpls = new Map((await this.cplItems()).map((cpl) => [normalizeUuid(cpl.id), cpl]));
    const clipItems = segments.map((segment, index) => {
      const cpl = cpls.get(normalizeUuid(segment.cplUuid));
      if (!cpl) throw new Error(`Barco ICMP: CPL ${segment.cplUuid} is not on this server`);
      const commands = [...(index === 0 ? input.preShowCommands ?? [] : []), ...(segment.commands ?? [])];
      return {
        clipType: CLIP_TYPE_CPL,
        durationInMilliSeconds: cpl.durationInMilliseconds,
        id: normalizeUuid(cpl.id),
        kind: String(cpl.contentKind ?? "").toLowerCase(),
        title: cpl.title,
        validity: cpl.validity,
        durationInFrames: cpl.durationInFrames,
        cueItems: commands.map((command) => ({
          id: "",
          offsetInMilliSeconds: framesToMs(command.offsetFrames ?? 0, command.editRate),
          title: command.label,
          iconTag: "",
          expectedShowDurationInMilliseconds: 0,
        })),
      };
    });

    const result = await this.transport.send<IcmpShow>("addShow", {
      show: {
        contentTitleText: input.title,
        annotationText: "",
        clipItems,
        creator: input.creator ?? "CineTMS",
        id: input.showUuid ? normalizeUuid(input.showUuid) ?? input.showUuid : "",
        issueDate: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
        issuer: input.issuer ?? "CineTMS",
        rowAddedAtIndex: 0,
      },
    });
    const showUuid = normalizeUuid(result.id);
    if (!showUuid) throw new Error("Barco ICMP addShow did not return a show id");
    return { showUuid, contentVersionId: showUuid, showXml: JSON.stringify(result) };
  }

  async deleteShow(_showUuid: string): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("deleting shows");
  }

  // ---------------------------------------------------------------- ICMP schedule (read only)

  async getSchedules(): Promise<GdcScheduleSummary[]> {
    const now = new Date();
    const start = new Date(now.getTime() - 24 * 3600 * 1000);
    const end = new Date(now.getTime() + 7 * 24 * 3600 * 1000);
    const result = await this.transport.send<{
      schedule?: { scheduledShows?: Array<{ showId?: string; showTitle?: string; showStartTime?: string; durationInSeconds?: number }> };
    }>("getSchedule", { startDate: toLocalIso(start), endDate: toLocalIso(end) });
    return (result.schedule?.scheduledShows ?? []).map((item) => ({
      scheduleUuid: `${item.showStartTime ?? ""}|${item.showTitle ?? ""}`,
      showContentVersionId: normalizeUuid(item.showId),
      playlistDuration: item.durationInSeconds,
      isoDateTime: item.showStartTime,
    }));
  }

  async getSchedule(scheduleUuid: string): Promise<GdcScheduleSummary | undefined> {
    return (await this.getSchedules()).find((item) => item.scheduleUuid === scheduleUuid);
  }

  async getCurrentSchedule(): Promise<GdcScheduleSummary | undefined> {
    const now = Date.now();
    return (await this.getSchedules()).find((item) => {
      const startAt = Date.parse(item.isoDateTime ?? "");
      return Number.isFinite(startAt) && startAt <= now && now < startAt + (item.playlistDuration ?? 0) * 1000;
    });
  }

  async getNextSchedule(): Promise<GdcScheduleSummary | undefined> {
    const now = Date.now();
    return (await this.getSchedules())
      .filter((item) => Date.parse(item.isoDateTime ?? "") > now)
      .sort((a, b) => Date.parse(a.isoDateTime ?? "") - Date.parse(b.isoDateTime ?? ""))[0];
  }

  async putSchedule(_input: GdcPutScheduleInput): Promise<GdcPutScheduleResult> {
    throw new BarcoUnsupportedError("creating ICMP schedules");
  }

  async cancelSchedule(_scheduleUuid: string): Promise<GdcXmlResponse> {
    throw new BarcoUnsupportedError("deleting ICMP schedules");
  }

  // ---------------------------------------------------------------- internals

  private async mainStatus(): Promise<MainStatus> {
    try {
      const result = await this.transport.send<{ mainstatus?: MainStatus }>("getMainStatus");
      this.setState("connected");
      return result.mainstatus ?? {};
    } catch (error) {
      this.setState("error");
      throw error;
    }
  }

  private async projectorStatus() {
    const result = await this.transport.send<{
      projectorStatus?: {
        model?: string;
        vendor?: string;
        isLampOn?: boolean;
        isDowserClosed?: boolean;
        activeMacro?: string;
        projectorState?: number;
        lampRunTimeInSeconds?: number;
        error?: number;
      };
    }>("getProjectorStatus");
    return result.projectorStatus ?? {};
  }

  private async cplItems(): Promise<CplItem[]> {
    const result = await this.transport.send<{ cplinformation?: { cpllist?: CplItem[] } }>("getCplList");
    return result.cplinformation?.cpllist ?? [];
  }

  private async kdmItems(): Promise<KdmItem[]> {
    const result = await this.transport.send<{ kdminformation?: { kdmlist?: KdmItem[] } }>("getKdmList");
    return result.kdminformation?.kdmlist ?? [];
  }

  private async showItems(): Promise<ShowItem[]> {
    const result = await this.transport.send<{ showinformation?: { showlist?: ShowItem[] } }>("getShowList");
    return result.showinformation?.showlist ?? [];
  }

  private async ingestJobs(): Promise<IngestJob[]> {
    const result = await this.transport.send<{ ingestJobList?: { ingestJoblist?: IngestJob[] } }>("getIngestJobList");
    return result.ingestJobList?.ingestJoblist ?? [];
  }

  private setState(state: BarcoConnectionState): void {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this.emit("state", state);
  }
}

// ------------------------------------------------------------------ helpers

function ok(command: string): GdcXmlResponse {
  return { status: "OK", rawXml: `<${command}/>` };
}

export function normalizeUuid(value: string | undefined | null): string | undefined {
  const plain = String(value ?? "").trim().replace(/^urn:uuid:/i, "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(plain)) return undefined;
  return plain === "00000000-0000-0000-0000-000000000000" ? undefined : plain;
}

function epochToIso(seconds: number | undefined): string | undefined {
  if (!seconds || !Number.isFinite(seconds) || seconds > 4_102_444_800) return undefined;
  return new Date(seconds * 1000).toISOString();
}

function msToSeconds(value: number | undefined): number | undefined {
  return value === undefined || !Number.isFinite(value) ? undefined : Math.round(value / 1000);
}

function framesToMs(frames: number, editRate?: string): number {
  const [numerator, denominator] = String(editRate ?? `${DEFAULT_FPS} 1`).split(/\s+/).map(Number);
  const fps = numerator && denominator ? numerator / denominator : DEFAULT_FPS;
  return Math.round((frames / fps) * 1000);
}

function toLocalIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const local = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return `${local.slice(0, 11)}00:00:00${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function stripCredentials(url: string | undefined): string | undefined {
  return url?.replace(/^(\w+:\/\/)[^/@]*@/, "$1");
}

/** Only state 2 (finished) was observed; other values are a best guess until captured. */
function mapIngestState(job: IngestJob): string {
  if (job.error) return "failed";
  if (job.state === 2 || (job.endDate && job.ingestRemainingSizeInBytes === 0)) return "completed";
  if ((job.ingestRemainingSizeInBytes ?? 0) > 0 && job.startDate) return "running";
  return "pending";
}
