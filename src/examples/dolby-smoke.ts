/**
 * Read-only connection test for a Dolby IMS1000/2000/3000.
 * It only reads information; it never loads, plays, ingests or deletes anything.
 *
 * Usage (after `npm run build`):
 *   DOLBY_HOST=192.168.1.50 DOLBY_USER=admin DOLBY_PASSWORD=xxxx npm run start:dolby-smoke
 * Windows PowerShell:
 *   $env:DOLBY_HOST="192.168.1.50"; $env:DOLBY_USER="admin"; $env:DOLBY_PASSWORD="xxxx"; npm run start:dolby-smoke
 * Optional: DOLBY_PORT (default 10000), DOLBY_HTTPS=1
 */
import { DolbyImsClient, DolbySoapFault } from "../modules/dolby";

async function step(label: string, action: () => Promise<unknown>): Promise<void> {
  const startedAt = Date.now();
  try {
    const result = await action();
    console.log(`\n[OK] ${label} (${Date.now() - startedAt} ms)`);
    console.dir(result, { depth: 4, maxArrayLength: 10 });
  } catch (error) {
    console.log(`\n[FAIL] ${label}`);
    if (error instanceof DolbySoapFault) {
      console.log(`  fault: ${error.faultString}`);
      console.log(`  raw response: ${error.rawXml.slice(0, 1500)}`);
    } else {
      console.log(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function main(): Promise<void> {
  const host = process.env.DOLBY_HOST;
  const username = process.env.DOLBY_USER;
  const password = process.env.DOLBY_PASSWORD;
  if (!host || !username || password === undefined) {
    console.error("Set DOLBY_HOST, DOLBY_USER and DOLBY_PASSWORD first.");
    process.exitCode = 1;
    return;
  }

  const client = new DolbyImsClient({
    deviceId: "dolby-smoke",
    host,
    port: process.env.DOLBY_PORT ? Number(process.env.DOLBY_PORT) : undefined,
    username,
    password,
    useHttps: process.env.DOLBY_HTTPS === "1",
    requestTimeoutMs: 15_000,
  });

  console.log(`Testing Dolby IMS at ${client.soap.baseUrl}`);
  await step("Login + heartbeat", () => client.heartbeat());
  await step("Server info", () => client.getServerInfo());
  await step("Storage", () => client.getStorageInfo());
  await step("Projector status", () => client.getProjectorStatus());
  await step("Scheduler status", () => client.getSchedulerStatus());
  await step("Playback status", () => client.getPlaybackStatus());
  await step("Automation (macros)", () => client.getAutomationLabels());

  await step("Show playlists (SPL)", async () => {
    const shows = await client.getShowList();
    const first = shows[0] ? await client.getShow(shows[0].showUuid) : undefined;
    return {
      count: shows.length,
      first: first && { ...first, rawShowXml: first.rawShowXml.slice(0, 2000) },
    };
  });

  await step("CPLs", async () => {
    const cpls = await client.getCplList();
    const first = cpls[0] ? await client.getCpl(cpls[0].cplUuid) : undefined;
    return { count: cpls.length, first: first && { ...first, rawCplXml: `${first.rawCplXml.length} chars` } };
  });

  await step("KDMs", async () => {
    const kdms = await client.getKdmList();
    const first = kdms[0] ? await client.getKdm(kdms[0].assetUuid) : undefined;
    return { count: kdms.length, first: first && { ...first, rawKdmXml: `${first.rawKdmXml.length} chars` } };
  });

  await step("Ingest tasks", () => client.getIngestList());
  await step("Today's logs", async () => {
    const result = await client.getEventLogs({ date: new Date().toISOString().slice(0, 10) });
    return { count: result.entries.length, sample: result.entries.slice(0, 3) };
  });

  await client.disconnect();
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
