/**
 * One entry point for the ticketing (POS) system, whichever product the cinema uses.
 *
 * The schedule pages, show templates and the auto scheduler were written for Finixx, so the Vista
 * adapter hands them the same shape: session records with filmCd / cinemaCd (hall) / showDate /
 * showTimeInt, film records by code, and hall seat counts in getSystemSettings().hallsInfo.
 */

import { VistaProjectionClient, type VistaSchedule, type VistaSession } from "../modules/vista/projection-client";
import { getTicketingFinixxClient } from "./finixx-client-service";
import type { FinixxConfig } from "./setup-store";

export type TicketingProvider = "finixx" | "vista";

export interface TicketingScheduleResult {
  readonly sessions: unknown;
  readonly filmCds: readonly string[];
  readonly filmsByCode: Readonly<Record<string, { readonly raw: Record<string, unknown> }>>;
}

export interface TicketingClient {
  readonly provider: TicketingProvider;
  getScheduleWithFilms(request: { readonly showDate: string }): Promise<TicketingScheduleResult>;
  /** Finixx-shaped settings: hallsInfo.halls[] = { cinemaCd, cinemaName, seatsCount }. */
  getSystemSettings(): Record<string, unknown>;
}

export function ticketingProviderOf(config: { readonly provider?: string } | null | undefined): TicketingProvider {
  return config?.provider === "vista" ? "vista" : "finixx";
}

export function ticketingProviderLabel(provider: TicketingProvider): string {
  return provider === "vista" ? "Vista" : "Finixx";
}

export async function getTicketingClient(
  config: FinixxConfig,
  requestTimeoutMs = 15_000,
): Promise<TicketingClient> {
  if (ticketingProviderOf(config) === "vista") {
    return new VistaTicketingClient(config.baseUrl, requestTimeoutMs);
  }

  const finixx = await getTicketingFinixxClient({
    baseUrl: config.baseUrl,
    serviceUsername: config.serviceUsername ?? "",
    servicePassword: config.servicePassword ?? "",
    serviceApiKey: config.serviceApiKey ?? "",
    requestTimeoutMs,
  });
  return {
    provider: "finixx",
    getScheduleWithFilms: (request) => finixx.getScheduleWithFilms(request),
    getSystemSettings: () => finixx.getSystemSettings() as unknown as Record<string, unknown>,
  };
}

/** Sessions that start before this hour belong to the previous business day (late shows). */
const BUSINESS_DAY_START_HOUR = 6;

export class VistaTicketingClient implements TicketingClient {
  readonly provider = "vista" as const;
  private readonly client: VistaProjectionClient;
  private screens = new Map<string, { cinemaName: string; seatsCount?: number }>();
  private lastSchedule: VistaSchedule | null = null;

  constructor(baseUrl: string, requestTimeoutMs: number) {
    this.client = new VistaProjectionClient({ baseUrl, requestTimeoutMs });
  }

  /** Raw Vista schedule for an explicit local time range (used by the connection test). */
  async fetchSchedule(from: Date, to: Date): Promise<VistaSchedule> {
    const schedule = await this.client.getSchedule(from, to);
    this.remember(schedule);
    return schedule;
  }

  async getScheduleWithFilms(request: { readonly showDate: string }): Promise<TicketingScheduleResult> {
    const [year, month, day] = request.showDate.split("-").map(Number);
    const from = new Date(year, month - 1, day, BUSINESS_DAY_START_HOUR, 0, 0, 0);
    const to = new Date(year, month - 1, day + 1, BUSINESS_DAY_START_HOUR, 0, 0, 0);
    const schedule = await this.fetchSchedule(from, to);

    const sessions: Record<string, unknown>[] = [];
    const filmsByCode: Record<string, { raw: Record<string, unknown> }> = {};
    for (const screen of schedule.screens) {
      for (const session of screen.sessions) {
        const showTimeInt = businessShowTimeInt(session.start, request.showDate);
        if (showTimeInt === undefined) continue;
        const filmCd = session.hoFilmId || session.filmId;
        sessions.push({
          refSeqNo: session.sessionId,
          sessionCode: session.sessionId,
          filmCd,
          cinemaCd: session.screenNumber,
          hallName: session.screenName,
          showDate: request.showDate,
          showTimeInt,
          freeSeatsCount: session.seatsAvailable,
          soldSeatsCount: session.seatsSold,
          totalSeats: session.totalSeats,
          sessionType: session.sessionTypeName,
          vistaSessionId: session.sessionId,
          vistaFilmId: session.filmId,
        });
        filmsByCode[filmCd] = { raw: vistaFilmRecord(session, filmCd) };
      }
    }

    return {
      sessions: { sessions },
      filmCds: Object.keys(filmsByCode),
      filmsByCode,
    };
  }

  getSystemSettings(): Record<string, unknown> {
    return {
      hallsInfo: {
        halls: [...this.screens.entries()]
          .sort(([left], [right]) => left.localeCompare(right, "en", { numeric: true }))
          .map(([cinemaCd, screen]) => ({ cinemaCd, cinemaName: screen.cinemaName, seatsCount: screen.seatsCount })),
      },
      vista: this.lastSchedule ? { cinemaId: this.lastSchedule.cinemaId, cinemaName: this.lastSchedule.cinemaName } : null,
    };
  }

  private remember(schedule: VistaSchedule): void {
    this.lastSchedule = schedule;
    for (const screen of schedule.screens) {
      this.screens.set(screen.screenNumber, { cinemaName: screen.screenName, seatsCount: screen.totalSeats });
    }
  }
}

function vistaFilmRecord(session: VistaSession, filmCd: string): Record<string, unknown> {
  const visual = /^(2D|3D|4DX|IMAX|SCREENX)/i.exec(session.filmShortName)?.[1]?.toUpperCase();
  // Running time the hall is busy with this film: from the session start to Vista's
  // "session complete" minus the cleanup gap; fall back to feature + trailers + ads.
  const busyMinutes = minutesBetween(session.start, session.complete) - session.cleanUpMinutes;
  const duration = busyMinutes > 0
    ? busyMinutes
    : session.featureMinutes + session.trailerMinutes + session.cinemaAdsMinutes + session.intermissionMinutes;
  return {
    filmCd,
    filmLongTitle: session.filmName,
    filmShortTitle: session.filmShortName,
    filmName: session.filmName,
    filmDuration: duration || session.featureMinutes || 120,
    featureMinutes: session.featureMinutes,
    dimensional: visual,
    rating: session.censor,
    vistaFilmId: session.filmId,
  };
}

/** HHMM of a local start time; hours 24-29 for sessions after midnight of the business day. */
function businessShowTimeInt(start: string, showDate: string): number | undefined {
  const date = start.slice(0, 10);
  const hour = Number(start.slice(11, 13));
  const minute = Number(start.slice(14, 16));
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return undefined;
  if (date === showDate) return hour * 100 + minute;
  const [year, month, day] = showDate.split("-").map(Number);
  const next = new Date(year, month - 1, day + 1);
  const nextDate = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
  if (date === nextDate && hour < BUSINESS_DAY_START_HOUR) return (hour + 24) * 100 + minute;
  return undefined;
}

function minutesBetween(start: string, end: string): number {
  const toMs = (value: string) => new Date(`${value}`).getTime();
  const diff = (toMs(end) - toMs(start)) / 60_000;
  return Number.isFinite(diff) ? Math.round(diff) : 0;
}
