/**
 * Content overview (Screenwriter-style "Content" page): CPLs on every hall's server.
 * Repository packages, KDMs and transfer tasks come from the existing /api/dcp and /api/kdm
 * endpoints; the page merges them by CPL uuid.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "./http";
import { getRuntimeService } from "./runtime-service";
import { requireSession } from "./session";

const HALL_TIMEOUT_MS = 45_000;

export async function handleContentApi(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (!pathname.startsWith("/api/content")) {
    return false;
  }
  await requireSession(request);

  if (request.method === "GET" && pathname === "/api/content/hall-cpls") {
    const runtimeService = getRuntimeService();
    const halls = await Promise.all(runtimeService.listRuntimeRecords().map(async (runtime) => {
      const hallId = runtime.registration.hallId;
      const base = {
        hallId,
        hallName: runtime.registration.hallName,
        serverType: runtime.registration.profile ?? "gdc",
        online: runtime.snapshot.connectivity?.state === "online",
      };
      if (!base.online) {
        return { ...base, cpls: [], error: "Server offline" };
      }
      try {
        const cpls = await withTimeout(runtimeService.listCplSummaries(hallId), HALL_TIMEOUT_MS);
        return { ...base, cpls };
      } catch (error) {
        return { ...base, cpls: [], error: error instanceof Error ? error.message : String(error) };
      }
    }));
    sendJson(response, 200, { ok: true, halls });
    return true;
  }

  return false;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer within ${Math.round(ms / 1000)} s`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}
