/**
 * Read-only connection test for a Barco ICMP / ICMP-X.
 * It only reads information; it never selects, plays, ingests or deletes anything.
 *
 * Usage (after `npm run build`):
 *   BARCO_HOST=172.16.116.21 BARCO_USER=admin BARCO_PASSWORD=xxxx npm run start:barco-smoke
 * Windows PowerShell:
 *   $env:BARCO_HOST="172.16.116.21"; $env:BARCO_USER="admin"; $env:BARCO_PASSWORD="xxxx"; npm run start:barco-smoke
 * Uses the Barco SMS SOAP API on the management port (43758, like AAM).
 * Optional: BARCO_PORT (default 43758), BARCO_API=web to test the Web Commander JSON API (port 43744) instead.
 */
import { BarcoIcmpClient, BarcoIcmpCommandError, BarcoSmsClient, BarcoSmsError } from "../modules/barco";

async function step(label: string, action: () => Promise<unknown>): Promise<void> {
  const startedAt = Date.now();
  try {
    const result = await action();
    console.log(`\n[OK] ${label} (${Date.now() - startedAt} ms)`);
    console.dir(result, { depth: 4, maxArrayLength: 10 });
  } catch (error) {
    console.log(`\n[FAIL] ${label}`);
    if (error instanceof BarcoSmsError) {
      console.log(`  ${error.message}`);
    } else if (error instanceof BarcoIcmpCommandError) {
      console.log(`  error code: ${error.errorCode}`);
      console.log(`  raw response: ${error.rawBody.slice(0, 1500)}`);
    } else {
      console.log(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function main(): Promise<void> {
  const host = process.env.BARCO_HOST;
  if (!host) {
    console.error("Set BARCO_HOST first.");
    process.exitCode = 1;
    return;
  }
  const port = process.env.BARCO_PORT ? Number(process.env.BARCO_PORT) : undefined;
  const useWebApi = process.env.BARCO_API === "web";
  const client = useWebApi
    ? new BarcoIcmpClient({
      deviceId: "barco-smoke",
      host,
      port,
      username: process.env.BARCO_USER,
      password: process.env.BARCO_PASSWORD,
      requestTimeoutMs: 15_000,
    })
    : new BarcoSmsClient({
      deviceId: "barco-smoke",
      host,
      port,
      username: process.env.BARCO_USER ?? "",
      password: process.env.BARCO_PASSWORD ?? "",
      requestTimeoutMs: 15_000,
    });

  console.log(
    `Testing Barco ICMP at ${client instanceof BarcoSmsClient ? `${client.sms.baseUrl} (SMS SOAP API)` : `${client.transport.baseUrl} (Web Commander API)`}`,
  );
  await step("Heartbeat (getMainStatus)", () => client.heartbeat());
  await step("Server info", () => client.getServerInfo());
  await step("Storage", () => client.getStorageInfo());
  await step("Projector status", () => client.getProjectorStatus());
  await step("Scheduler (player mode)", () => client.getSchedulerStatus());
  await step("Playback status", () => client.getPlaybackStatus());
  await step("Cues", () => client.getAutomationLabels());
  await step("Shows", async () => {
    const shows = await client.getShowList();
    return { count: shows.length, first: shows[0] && (await client.getShow(shows[0].showUuid)) };
  });
  await step("CPLs", async () => {
    const cpls = await client.getCplList();
    return { count: cpls.length, first: cpls[0] && (await client.getCpl(cpls[0].cplUuid)) };
  });
  await step("KDMs", async () => {
    const kdms = await client.getKdmList();
    return { count: kdms.length, first: kdms[0] && (await client.getKdm(kdms[0].assetUuid)) };
  });
  await step("Ingest jobs", async () => {
    const jobs = await client.getIngestList();
    return { count: jobs.length, first: jobs[0] && (await client.getIngestStatus(jobs[0].ingestUuid)) };
  });
  await step("ICMP schedule", () => client.getSchedules());
  await client.disconnect();
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
