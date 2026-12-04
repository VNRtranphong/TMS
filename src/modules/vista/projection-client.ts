/**
 * Vista Projection Web Service client (the TMS interface of Vista Cinema).
 *
 *   GET http://<vista>/WSVistaProjection/Service.svc/schedule/<yyyyMMddHHmm>/<yyyyMMddHHmm>
 *
 * Plain HTTP, no login: it is the same call AAM Screenwriter makes ("Vista default" POS device).
 * The answer is a <Schedule> with <Screens>/<Screen>/<Sessions>/<Session>. Times are the
 * cinema's local time, written as yyyyMMddHHmmss.
 */

import { childNumber, childrenNamed, childText, findFirst, parseXml, type XmlNode } from "../dolby/xml";

export interface VistaProjectionClientOptions {
  /** e.g. http://10.20.30.116 (the path /WSVistaProjection/Service.svc is added when missing). */
  readonly baseUrl: string;
  readonly requestTimeoutMs?: number;
}

export interface VistaSession {
  readonly sessionId: string;
  readonly cinemaId: string;
  readonly cinemaName: string;
  readonly screenId: string;
  readonly screenNumber: string;
  readonly screenName: string;
  /** Local time, yyyy-MM-ddTHH:mm:ss. */
  readonly start: string;
  /** Local time when the session ends, cleanup included (Vista SessionComplete). */
  readonly complete: string;
  readonly filmId: string;
  /** Head-office film code, e.g. HO2DTRAIGI. Stable across cinemas; AAM calls it feature_id. */
  readonly hoFilmId: string;
  readonly filmName: string;
  readonly filmShortName: string;
  readonly censor: string;
  readonly featureMinutes: number;
  readonly trailerMinutes: number;
  readonly cinemaAdsMinutes: number;
  readonly cleanUpMinutes: number;
  readonly intermissionMinutes: number;
  readonly totalSeats?: number;
  readonly seatsAvailable?: number;
  readonly seatsSold?: number;
  readonly sessionTypeName: string;
  readonly movieFormatName: string;
  readonly publicSession: boolean;
  readonly attributes: readonly string[];
}

export interface VistaScreen {
  readonly screenId: string;
  readonly screenNumber: string;
  readonly screenName: string;
  readonly totalSeats?: number;
  readonly sessions: readonly VistaSession[];
}

export interface VistaSchedule {
  readonly cinemaId: string;
  readonly cinemaName: string;
  readonly screens: readonly VistaScreen[];
  readonly errors: readonly string[];
}

export class VistaApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "VistaApiError";
  }
}

export class VistaProjectionClient {
  private readonly serviceUrl: string;
  private readonly timeoutMs: number;

  constructor(options: VistaProjectionClientOptions) {
    this.serviceUrl = normalizeServiceUrl(options.baseUrl);
    this.timeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  get url(): string {
    return this.serviceUrl;
  }

  /** Sessions starting between two local times (Date objects are read in this machine's local time). */
  async getSchedule(from: Date, to: Date): Promise<VistaSchedule> {
    const url = `${this.serviceUrl}/schedule/${formatVistaTime(from)}/${formatVistaTime(to)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let text: string;
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/xml" } });
      text = await response.text();
      if (!response.ok) {
        throw new VistaApiError(
          response.status === 404
            ? "Vista Projection Web Service not found at this address (expected /WSVistaProjection/Service.svc)."
            : `Vista answered HTTP ${response.status}.`,
          response.status,
        );
      }
    } catch (error) {
      if (error instanceof VistaApiError) throw error;
      if ((error as Error).name === "AbortError") {
        throw new VistaApiError(`No answer from Vista within ${Math.round(this.timeoutMs / 1000)} s (${this.serviceUrl}).`);
      }
      throw new VistaApiError(`Cannot reach Vista at ${this.serviceUrl}: ${(error as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    return parseVistaSchedule(text);
  }
}

export function parseVistaSchedule(xml: string): VistaSchedule {
  const root = findFirst(parseXml(xml), "Schedule");
  if (!root) {
    throw new VistaApiError("Unexpected answer from Vista (no <Schedule> element).");
  }

  const errors = childrenNamed(root, "Errors").flatMap((node) => collectText(node)).filter(Boolean);
  let cinemaId = "";
  let cinemaName = "";
  const screens: VistaScreen[] = [];

  for (const screenNode of childrenNamed(findFirst(root, "Screens"), "Screen")) {
    const screenId = text(screenNode, "ScreenId");
    const screenNumber = text(screenNode, "ScreenNumber") || screenId;
    const screenName = text(screenNode, "ScreenName") || `Screen ${screenNumber}`;
    const sessions = childrenNamed(findFirst(screenNode, "Sessions"), "Session")
      .map((node) => parseSession(node, { screenId, screenNumber, screenName }))
      .filter((session): session is VistaSession => session !== null);
    if (!cinemaId && sessions[0]) {
      cinemaId = sessions[0].cinemaId;
      cinemaName = sessions[0].cinemaName;
    }
    screens.push({
      screenId,
      screenNumber,
      screenName,
      totalSeats: sessions.find((session) => session.totalSeats !== undefined)?.totalSeats,
      sessions,
    });
  }

  return { cinemaId, cinemaName, screens, errors };
}

function parseSession(
  node: XmlNode,
  screen: { screenId: string; screenNumber: string; screenName: string },
): VistaSession | null {
  const sessionId = text(node, "SessionId");
  const start = parseVistaTime(text(node, "SessionStartString"));
  if (!sessionId || !start) return null;
  const complete = parseVistaTime(text(node, "SessionCompleteString")) ?? start;
  const attributes = [
    ...childrenNamed(findFirst(node, "SessionAttributes"), "string").map((item) => item.text.trim()),
    ...childrenNamed(findFirst(node, "Attributes"), "string").map((item) => item.text.trim()),
  ].filter(Boolean);

  return {
    sessionId,
    cinemaId: text(node, "CinemaId"),
    cinemaName: text(node, "CinemaName"),
    screenId: text(node, "ScreenId") || screen.screenId,
    screenNumber: text(node, "ScreenNumber") || screen.screenNumber,
    screenName: text(node, "CinemaScreenName") || screen.screenName,
    start,
    complete,
    filmId: text(node, "FilmId"),
    hoFilmId: text(node, "HOFilmId") || text(node, "FilmId"),
    filmName: text(node, "FilmName"),
    filmShortName: text(node, "FilmShortName"),
    censor: text(node, "FilmCensor"),
    featureMinutes: childNumber(node, "FeatureMinutes") ?? 0,
    trailerMinutes: childNumber(node, "TrailerMinutes") ?? 0,
    cinemaAdsMinutes: childNumber(node, "CinemaAdsMinutes") ?? 0,
    cleanUpMinutes: childNumber(node, "CleanUpMinutes") ?? 0,
    intermissionMinutes: childNumber(node, "IntermissionMinutes") ?? 0,
    totalSeats: childNumber(node, "TotalSeats"),
    seatsAvailable: childNumber(node, "TotalSeatsAvailable"),
    seatsSold: childNumber(node, "TotalSeatsSold"),
    sessionTypeName: text(node, "SessionTypeName"),
    movieFormatName: text(node, "MovieFormatName"),
    publicSession: text(node, "PublicSession").toLowerCase() !== "false",
    attributes,
  };
}

function text(node: XmlNode | undefined, name: string): string {
  return (childText(node, name) ?? "").trim();
}

function collectText(node: XmlNode): string[] {
  return [node.text.trim(), ...node.children.flatMap(collectText)];
}

function normalizeServiceUrl(baseUrl: string): string {
  let url = baseUrl.trim();
  if (!url) throw new VistaApiError("Enter the Vista server address.");
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  url = url.replace(/\/+$/, "");
  if (!/\/Service\.svc$/i.test(url)) {
    url = /\/WSVistaProjection$/i.test(url) ? `${url}/Service.svc` : `${url}/WSVistaProjection/Service.svc`;
  }
  return url;
}

/** yyyyMMddHHmm in this machine's local time. */
export function formatVistaTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** yyyyMMddHHmm[ss] -> yyyy-MM-ddTHH:mm:ss */
export function parseVistaTime(value: string): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second = "00"] = match;
  return `${year}-${month}-${day}T${hour}:${minute}:${second}`;
}
