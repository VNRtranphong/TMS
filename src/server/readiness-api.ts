import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody, sendJson } from "./http";
import { requireSession } from "./session";
import { getReadinessService } from "./readiness-service";

export async function handleReadinessApi(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (!pathname.startsWith("/api/readiness")) {
    return false;
  }

  await requireSession(request);
  const service = getReadinessService();

  if (request.method === "GET" && pathname === "/api/readiness") {
    sendJson(response, 200, { ok: true, report: service.getReport() });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/readiness/run") {
    const body = await readJsonBody(request).catch(() => ({} as Record<string, unknown>));
    const report = await service.run(Number(body.windowHours ?? 24));
    sendJson(response, 200, { ok: true, report });
    return true;
  }

  return false;
}
