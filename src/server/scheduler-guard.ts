/**
 * Puts a projection server's own scheduler back ON when someone left it OFF (manual mode),
 * e.g. after loading a show by hand on a Barco, so the next scheduled show is not missed.
 *
 * Rules: only halls P.TMS does not manage itself; only after the scheduler has been OFF for the
 * configured time (default 10 min); never while the server is playing or paused.
 */

import { getActivityService } from "./activity-service";
import { listEnabledFilmSchedulerManagedHalls } from "./film-scheduler-store";
import { getNotificationService } from "./notification-service";
import { getRuntimeService } from "./runtime-service";
import { readSchedulerAutoRestoreSettings, type SchedulerAutoRestoreSettings } from "./setup-store";

const CHECK_INTERVAL_MS = 60_000;
const BUSY_STATES = new Set(["PLAY", "PLAYING", "PAUSE", "PAUSED"]);

export class SchedulerGuard {
  private readonly offSince = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private settings: SchedulerAutoRestoreSettings = { enabled: true, minutes: 10 };

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), CHECK_INTERVAL_MS);
    setTimeout(() => void this.tick(), 20_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Someone just switched the scheduler from P.TMS: restart (or clear) the countdown. */
  noteChange(hallId: string, enabled: boolean): void {
    if (enabled) this.offSince.delete(hallId);
    else this.offSince.set(hallId, Date.now());
  }

  /** A manual control was used on this hall: give the operator a full period again. */
  touch(hallId: string): void {
    if (this.offSince.has(hallId)) this.offSince.set(hallId, Date.now());
  }

  /** When the scheduler of this hall will be switched back ON, if it is counting down. */
  autoRestoreAt(hallId: string): string | undefined {
    const since = this.offSince.get(hallId);
    if (since === undefined || !this.settings.enabled) return undefined;
    return new Date(since + this.settings.minutes * 60_000).toISOString();
  }

  getSettings(): SchedulerAutoRestoreSettings {
    return this.settings;
  }

  async reloadSettings(): Promise<SchedulerAutoRestoreSettings> {
    this.settings = await readSchedulerAutoRestoreSettings().catch(() => this.settings);
    return this.settings;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.reloadSettings();
      if (!this.settings.enabled) {
        this.offSince.clear();
        return;
      }
      const runtimeService = getRuntimeService();
      const managed = new Set((await listEnabledFilmSchedulerManagedHalls().catch(() => [])).map((hall) => hall.hallId));
      const now = Date.now();

      for (const runtime of runtimeService.listRuntimeRecords()) {
        const hallId = runtime.registration.hallId;
        if (managed.has(hallId) || runtime.snapshot.connectivity?.state !== "online") {
          this.offSince.delete(hallId);
          continue;
        }
        let enabled: boolean;
        try {
          enabled = await runtimeService.getSchedulerEnabled(hallId);
        } catch {
          continue;
        }
        if (enabled) {
          this.offSince.delete(hallId);
          continue;
        }
        const since = this.offSince.get(hallId) ?? now;
        this.offSince.set(hallId, since);
        if (now - since < this.settings.minutes * 60_000) continue;

        const playbackState = String(runtime.snapshot.playback?.status?.state ?? "").toUpperCase();
        if (BUSY_STATES.has(playbackState)) continue; // wait until the show is stopped

        await this.restore(hallId, runtime.registration.hallName, since);
      }
    } catch (error) {
      console.error("Scheduler guard tick failed:", error);
    } finally {
      this.running = false;
    }
  }

  private async restore(hallId: string, hallName: string | undefined, since: number): Promise<void> {
    const minutesOff = Math.round((Date.now() - since) / 60_000);
    try {
      await getActivityService().capture({
        actorType: "system",
        actorName: "Scheduler guard",
        action: "runtime.control.scheduler-on",
        objectType: "hall",
        objectId: hallId,
        objectName: hallName,
        hallId,
        payload: { reason: "auto-restore", minutesOff },
      }, async () => getRuntimeService().setSchedulerEnabled(hallId, true));
      this.offSince.delete(hallId);
      await getNotificationService().create({
        type: "SERVER_SCHEDULER_RESTORED",
        severity: "info",
        title: `${hallName || hallId}: server scheduler switched back ON`,
        message: `The scheduler had been OFF (manual mode) for ${minutesOff} min, so P.TMS turned it back ON.`,
        source: "runtime",
        hallId,
        dedupeKey: `scheduler-restored:${hallId}:${new Date().toISOString().slice(0, 16)}`,
      }).catch(() => undefined);
    } catch (error) {
      console.error(`Failed to switch the scheduler back on for ${hallId}:`, error);
    }
  }
}

let guard: SchedulerGuard | null = null;

export function getSchedulerGuard(): SchedulerGuard {
  guard ??= new SchedulerGuard();
  return guard;
}
