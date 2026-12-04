import { listFilmScheduleEntries, type FilmScheduleEntry } from "./film-schedule-store";
import { listKdmAssets, type KdmAssetRecord } from "./kdm-store";
import { getNotificationService } from "./notification-service";
import { getRuntimeService, type RuntimeKdmRecord } from "./runtime-service";

/**
 * Show readiness check (like AAM Screenwriter's playback readiness):
 * for every scheduled show in the coming hours, verify that the hall's projection
 * server is online, the playlist exists on it, every CPL of the playlist is on the
 * server, and a KDM valid for the whole show is on the server.
 */

export type ReadinessLevel = "ok" | "warning" | "error";

export type ReadinessIssueCode =
  | "hall-not-configured"
  | "server-offline"
  | "check-failed"
  | "no-playlist-in-template"
  | "playlist-missing"
  | "cpl-missing"
  | "kdm-missing"
  | "kdm-not-yet-valid"
  | "kdm-expired"
  | "kdm-expires-during-show"
  | "kdm-in-repository"
  | "kdm-unconfirmed";

export interface ReadinessIssue {
  readonly level: Exclude<ReadinessLevel, "ok">;
  readonly code: ReadinessIssueCode;
  readonly message: string;
  readonly cplUuid?: string;
}

export interface ReadinessCpl {
  readonly cplUuid: string;
  readonly title?: string;
  readonly present: boolean;
  readonly kdm: "not-needed" | "valid" | "missing" | "invalid" | "repository" | "unknown";
  readonly kdmValidAfter?: string;
  readonly kdmValidBefore?: string;
}

export interface ShowReadiness {
  readonly entryId: string;
  readonly hallId: string;
  readonly hallName: string;
  readonly filmName: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly showUuid?: string;
  readonly playlistName?: string;
  readonly level: ReadinessLevel;
  readonly issues: readonly ReadinessIssue[];
  readonly cpls: readonly ReadinessCpl[];
}

export interface ReadinessReport {
  readonly checkedAt?: string;
  readonly windowHours: number;
  readonly running: boolean;
  readonly error?: string;
  readonly summary: { readonly ok: number; readonly warning: number; readonly error: number };
  readonly shows: readonly ShowReadiness[];
}

const DEFAULT_WINDOW_HOURS = 24;
const MAX_WINDOW_HOURS = 7 * 24;
const CHECK_INTERVAL_MS = 30 * 60_000;
const FIRST_CHECK_DELAY_MS = 90_000;
const DEFAULT_SHOW_SECONDS = 3 * 3600;

/** Data read once per hall per run. */
interface HallContext {
  readonly online: boolean;
  readonly configured: boolean;
  readonly error?: string;
  readonly showUuids: ReadonlySet<string>;
  readonly cplUuids: ReadonlySet<string>;
  readonly kdmsByCpl: ReadonlyMap<string, readonly RuntimeKdmRecord[]>;
}

export class ReadinessService {
  private report: ReadinessReport = {
    windowHours: DEFAULT_WINDOW_HOURS,
    running: false,
    summary: { ok: 0, warning: 0, error: 0 },
    shows: [],
  };
  private runningPromise: Promise<ReadinessReport> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  /** KDM details never change, so keep them between runs (key: hallId + KDM id). */
  private readonly kdmDetailCache = new Map<string, RuntimeKdmRecord>();

  start(): void {
    if (this.timer) return;
    this.firstTimer = setTimeout(() => void this.run().catch(() => undefined), FIRST_CHECK_DELAY_MS);
    this.timer = setInterval(() => void this.run().catch(() => undefined), CHECK_INTERVAL_MS);
    this.firstTimer.unref?.();
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = null;
    this.firstTimer = null;
  }

  getReport(): ReadinessReport {
    return { ...this.report, running: Boolean(this.runningPromise) };
  }

  /** Runs a check (or joins the one in progress). */
  run(windowHours = DEFAULT_WINDOW_HOURS): Promise<ReadinessReport> {
    this.runningPromise ??= this.execute(clampWindow(windowHours)).finally(() => {
      this.runningPromise = null;
    });
    return this.runningPromise;
  }

  private async execute(windowHours: number): Promise<ReadinessReport> {
    const now = Date.now();
    try {
      const entries = await listUpcomingEntries(now, windowHours);
      const repositoryKdms = await listKdmAssets().catch(() => [] as KdmAssetRecord[]);
      const hallContexts = new Map<string, Promise<HallContext>>();
      const shows: ShowReadiness[] = [];

      for (const entry of entries) {
        if (!hallContexts.has(entry.hallId)) hallContexts.set(entry.hallId, this.readHallContext(entry.hallId));
        const context = await hallContexts.get(entry.hallId)!;
        shows.push(await this.checkEntry(entry, context, repositoryKdms));
      }

      this.report = {
        checkedAt: new Date().toISOString(),
        windowHours,
        running: false,
        summary: {
          ok: shows.filter((show) => show.level === "ok").length,
          warning: shows.filter((show) => show.level === "warning").length,
          error: shows.filter((show) => show.level === "error").length,
        },
        shows,
      };
      await this.notify(shows);
    } catch (error) {
      this.report = {
        ...this.report,
        checkedAt: new Date().toISOString(),
        windowHours,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return this.getReport();
  }

  private async readHallContext(hallId: string): Promise<HallContext> {
    const runtimeService = getRuntimeService();
    const runtime = runtimeService.getRuntimeRecord(hallId);
    const empty = { showUuids: new Set<string>(), cplUuids: new Set<string>(), kdmsByCpl: new Map() };
    if (!runtime) return { ...empty, online: false, configured: false };
    if (runtime.snapshot.connectivity.state !== "online") return { ...empty, online: false, configured: true };

    try {
      const [showUuids, cplUuids, kdmIds] = await Promise.all([
        runtimeService.listShowUuids(hallId),
        runtimeService.listCplUuids(hallId),
        runtimeService.listKdmAssetUuids(hallId),
      ]);

      // Fetch details only for KDMs not seen before.
      const missing = kdmIds.filter((id) => !this.kdmDetailCache.has(`${hallId}:${normalizeUuid(id)}`));
      if (missing.length) {
        const details = await runtimeService.listKdmDetails(hallId);
        for (const detail of details) {
          if (!detail.error) this.kdmDetailCache.set(`${hallId}:${normalizeUuid(detail.assetUuid)}`, detail);
        }
      }

      const kdmsByCpl = new Map<string, RuntimeKdmRecord[]>();
      for (const id of kdmIds) {
        const detail = this.kdmDetailCache.get(`${hallId}:${normalizeUuid(id)}`);
        const cpl = normalizeUuid(detail?.compositionPlaylistId);
        if (!detail || !cpl) continue;
        kdmsByCpl.set(cpl, [...(kdmsByCpl.get(cpl) ?? []), detail]);
      }

      return {
        online: true,
        configured: true,
        showUuids: new Set(showUuids.map(normalizeUuid)),
        cplUuids: new Set(cplUuids.map(normalizeUuid)),
        kdmsByCpl,
      };
    } catch (error) {
      return { ...empty, online: true, configured: true, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async checkEntry(
    entry: FilmScheduleEntry,
    hall: HallContext,
    repositoryKdms: readonly KdmAssetRecord[],
  ): Promise<ShowReadiness> {
    const rule = asRecord(entry.ruleSnapshot);
    const startMs = Date.parse(entry.startTime);
    const endMs = resolveEndMs(entry, rule, startMs);
    const ref = findPlaylistRef(rule, entry.hallId);
    const snapshotDetail = findSnapshotDetail(rule, entry.hallId);
    const issues: ReadinessIssue[] = [];
    const cpls: ReadinessCpl[] = [];

    const base = {
      entryId: entry.id,
      hallId: entry.hallId,
      hallName: entry.hallName,
      filmName: entry.filmName,
      startTime: entry.startTime,
      endTime: new Date(endMs).toISOString(),
      showUuid: ref?.playlistId,
      playlistName: ref?.playlistName,
    };
    const finish = (): ShowReadiness => ({
      ...base,
      level: issues.some((issue) => issue.level === "error") ? "error" : issues.length ? "warning" : "ok",
      issues,
      cpls,
    });

    if (!hall.configured) {
      issues.push({ level: "error", code: "hall-not-configured", message: "This hall has no projection server configured." });
      return finish();
    }
    if (!hall.online) {
      issues.push({ level: "error", code: "server-offline", message: "Projection server is offline; content cannot be checked." });
      return finish();
    }
    if (hall.error) {
      issues.push({ level: "warning", code: "check-failed", message: `Could not read the server: ${hall.error}` });
      return finish();
    }
    if (!ref?.playlistId) {
      issues.push({ level: "error", code: "no-playlist-in-template", message: "The film show template has no playlist for this hall." });
      return finish();
    }
    if (!hall.showUuids.has(normalizeUuid(ref.playlistId))) {
      issues.push({
        level: "error",
        code: "playlist-missing",
        message: `Playlist "${ref.playlistName || ref.playlistId}" is not on the server.`,
      });
    }

    // CPLs: from the template snapshot, or from the live playlist if no snapshot.
    let cplList = readSnapshotCpls(snapshotDetail);
    let liveValidation: Map<string, boolean> | undefined;
    if (!cplList.length && hall.showUuids.has(normalizeUuid(ref.playlistId))) {
      const inspection = await getRuntimeService().inspectShow(entry.hallId, ref.playlistId).catch(() => undefined);
      cplList = (inspection?.cpls ?? []).map((cpl) => ({ cplUuid: cpl.cplUuid, title: cpl.contentTitleText || cpl.annotationText }));
      liveValidation = new Map((inspection?.cpls ?? []).map((cpl) => [normalizeUuid(cpl.cplUuid), cpl.validation.ok]));
    }

    for (const cpl of cplList) {
      const cplId = normalizeUuid(cpl.cplUuid);
      const title = cpl.title || cplId;
      if (!hall.cplUuids.has(cplId)) {
        issues.push({ level: "error", code: "cpl-missing", message: `CPL "${title}" is not on the server.`, cplUuid: cplId });
        cpls.push({ cplUuid: cplId, title: cpl.title, present: false, kdm: "unknown" });
        continue;
      }

      const deviceKdms = hall.kdmsByCpl.get(cplId) ?? [];
      if (deviceKdms.length) {
        const covering = deviceKdms.find((kdm) => covers(kdm.validAfter, kdm.validBefore, startMs, endMs));
        if (covering) {
          cpls.push({ cplUuid: cplId, title: cpl.title, present: true, kdm: "valid", kdmValidAfter: covering.validAfter, kdmValidBefore: covering.validBefore });
          continue;
        }
        const best = pickClosestKdm(deviceKdms, startMs);
        issues.push(describeInvalidKdm(best, title, cplId, startMs, endMs));
        cpls.push({ cplUuid: cplId, title: cpl.title, present: true, kdm: "invalid", kdmValidAfter: best.validAfter, kdmValidBefore: best.validBefore });
        continue;
      }

      // No KDM on the server: a KDM in the CineTMS repository for this hall may be waiting to be imported.
      const repositoryKdm = repositoryKdms.find((kdm) => (
        normalizeUuid(kdm.compositionPlaylistId) === cplId
        && kdm.targetHall?.hallId === entry.hallId
        && covers(kdm.validAfter, kdm.validBefore, startMs, endMs)
      ));
      if (repositoryKdm) {
        issues.push({
          level: "warning",
          code: "kdm-in-repository",
          message: `KDM for "${title}" is in the CineTMS repository but not yet imported to the server.`,
          cplUuid: cplId,
        });
        cpls.push({ cplUuid: cplId, title: cpl.title, present: true, kdm: "repository", kdmValidAfter: repositoryKdm.validAfter, kdmValidBefore: repositoryKdm.validBefore });
        continue;
      }

      // No KDM anywhere: fine if the CPL is not encrypted. The server's CPL validation tells us.
      liveValidation ??= await this.readValidation(entry.hallId, ref.playlistId);
      const valid = liveValidation.get(cplId);
      if (valid === true) {
        cpls.push({ cplUuid: cplId, title: cpl.title, present: true, kdm: "not-needed" });
      } else if (valid === false) {
        issues.push({ level: "error", code: "kdm-missing", message: `No valid KDM for "${title}" on the server.`, cplUuid: cplId });
        cpls.push({ cplUuid: cplId, title: cpl.title, present: true, kdm: "missing" });
      } else {
        issues.push({ level: "warning", code: "kdm-unconfirmed", message: `Could not confirm whether "${title}" needs a KDM.`, cplUuid: cplId });
        cpls.push({ cplUuid: cplId, title: cpl.title, present: true, kdm: "unknown" });
      }
    }

    return finish();
  }

  private async readValidation(hallId: string, showUuid: string): Promise<Map<string, boolean>> {
    const inspection = await getRuntimeService().inspectShow(hallId, showUuid).catch(() => undefined);
    return new Map((inspection?.cpls ?? []).map((cpl) => [normalizeUuid(cpl.cplUuid), cpl.validation.ok]));
  }

  /** One notification per show and problem; repeats update the same notification. */
  private async notify(shows: readonly ShowReadiness[]): Promise<void> {
    const service = getNotificationService();
    for (const show of shows) {
      for (const issue of show.issues) {
        if (issue.level !== "error") continue;
        await service.create({
          type: "SHOW_NOT_READY",
          severity: "error",
          source: "system",
          title: `Show not ready: ${show.hallName} ${formatLocalTime(show.startTime)}`,
          message: `${show.filmName}: ${issue.message}`,
          objectType: "film-schedule",
          objectId: show.entryId,
          hallId: show.hallId,
          dedupeKey: `readiness:${show.entryId}:${issue.code}:${issue.cplUuid ?? ""}`,
          payload: { startTime: show.startTime, code: issue.code, cplUuid: issue.cplUuid },
        }).catch((error) => {
          console.error("Failed to create readiness notification:", error);
        });
      }
    }
  }
}

// ------------------------------------------------------------------ helpers

async function listUpcomingEntries(nowMs: number, windowHours: number): Promise<FilmScheduleEntry[]> {
  const endMs = nowMs + windowHours * 3600_000;
  const dates: string[] = [];
  for (let day = new Date(nowMs); day.getTime() <= endMs + 86_400_000; day = new Date(day.getTime() + 86_400_000)) {
    dates.push(toLocalDate(day));
  }
  const lists = await Promise.all([...new Set(dates)].map((date) => listFilmScheduleEntries(date)));
  return lists
    .flat()
    .filter((entry) => {
      const start = Date.parse(entry.startTime);
      return Number.isFinite(start) && start >= nowMs && start <= endMs;
    })
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.hallName.localeCompare(b.hallName));
}

function resolveEndMs(entry: FilmScheduleEntry, rule: Record<string, unknown>, startMs: number): number {
  const explicit = entry.endTime ? Date.parse(entry.endTime) : NaN;
  if (Number.isFinite(explicit) && explicit > startMs) return explicit;
  const detail = findSnapshotDetail(rule, entry.hallId);
  const seconds = (Array.isArray(detail?.segmentDetails) ? detail!.segmentDetails : [])
    .map((item) => Number(asRecord(item).durationSeconds))
    .filter((value) => Number.isFinite(value) && value > 0)
    .reduce((sum, value) => sum + value, 0);
  return startMs + (seconds > 0 ? seconds : DEFAULT_SHOW_SECONDS) * 1000;
}

function findPlaylistRef(rule: Record<string, unknown>, hallId: string) {
  const refs = Array.isArray(rule.playlistRefs) ? rule.playlistRefs.map(asRecord) : [];
  const ref = refs.find((item) => item.hallId === hallId);
  if (!ref) return undefined;
  return {
    playlistId: typeof ref.playlistId === "string" ? ref.playlistId : "",
    playlistName: typeof ref.playlistName === "string" ? ref.playlistName : undefined,
  };
}

function findSnapshotDetail(rule: Record<string, unknown>, hallId: string): Record<string, unknown> | undefined {
  const snapshot = asRecord(rule.playlistSnapshot);
  const details = Array.isArray(snapshot.details) ? snapshot.details.map(asRecord) : [];
  return details.find((detail) => detail.hallId === hallId) ?? details[0];
}

function readSnapshotCpls(detail: Record<string, unknown> | undefined): Array<{ cplUuid: string; title?: string }> {
  const segments = Array.isArray(detail?.segments) ? detail!.segments.map(asRecord) : [];
  const segmentDetails = Array.isArray(detail?.segmentDetails) ? detail!.segmentDetails.map(asRecord) : [];
  return segments
    .map((segment, index) => {
      const info = segmentDetails[index] ?? {};
      const title = [info.contentTitleText, info.annotationText].find((value) => typeof value === "string" && value);
      return { cplUuid: String(segment.cplUuid || ""), title: title as string | undefined };
    })
    .filter((item) => normalizeUuid(item.cplUuid));
}

function covers(validAfter: string | undefined, validBefore: string | undefined, startMs: number, endMs: number): boolean {
  const from = validAfter ? Date.parse(validAfter) : NaN;
  const to = validBefore ? Date.parse(validBefore) : NaN;
  return (!Number.isFinite(from) || from <= startMs) && (!Number.isFinite(to) || to >= endMs);
}

function pickClosestKdm(kdms: readonly RuntimeKdmRecord[], startMs: number): RuntimeKdmRecord {
  return [...kdms].sort((a, b) => {
    const distance = (kdm: RuntimeKdmRecord) => {
      const from = Date.parse(kdm.validAfter ?? "");
      const to = Date.parse(kdm.validBefore ?? "");
      if (Number.isFinite(from) && from > startMs) return from - startMs;
      if (Number.isFinite(to) && to < startMs) return startMs - to;
      return 0;
    };
    return distance(a) - distance(b);
  })[0];
}

function describeInvalidKdm(
  kdm: RuntimeKdmRecord,
  title: string,
  cplUuid: string,
  startMs: number,
  endMs: number,
): ReadinessIssue {
  const from = Date.parse(kdm.validAfter ?? "");
  const to = Date.parse(kdm.validBefore ?? "");
  if (Number.isFinite(from) && from > startMs) {
    return { level: "error", code: "kdm-not-yet-valid", message: `KDM for "${title}" only becomes valid at ${formatLocalTime(kdm.validAfter!)}.`, cplUuid };
  }
  if (Number.isFinite(to) && to < startMs) {
    return { level: "error", code: "kdm-expired", message: `KDM for "${title}" expired at ${formatLocalTime(kdm.validBefore!)}.`, cplUuid };
  }
  if (Number.isFinite(to) && to < endMs) {
    return { level: "error", code: "kdm-expires-during-show", message: `KDM for "${title}" expires during the show (${formatLocalTime(kdm.validBefore!)}).`, cplUuid };
  }
  return { level: "error", code: "kdm-missing", message: `No KDM for "${title}" covers the show time.`, cplUuid };
}

function clampWindow(hours: number): number {
  return Number.isFinite(hours) ? Math.min(MAX_WINDOW_HOURS, Math.max(1, Math.round(hours))) : DEFAULT_WINDOW_HOURS;
}

function normalizeUuid(value: string | undefined | null): string {
  return String(value ?? "").trim().replace(/^urn:uuid:/i, "").toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function toLocalDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatLocalTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${toLocalDate(date)} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

let readinessServiceSingleton: ReadinessService | null = null;

export function getReadinessService(): ReadinessService {
  readinessServiceSingleton ??= new ReadinessService();
  return readinessServiceSingleton;
}
