import { GdcClient, type GdcClientConfig } from "../modules/gdc";
import { DolbyImsClient } from "../modules/dolby";
import { BarcoSmsClient } from "../modules/barco";

/** Projection server families CineTMS can drive. */
export type HallServerType = "gdc" | "dolby" | "barco";

export const DEFAULT_SERVER_PORTS: Record<HallServerType, number> = {
  gdc: 43728,
  dolby: 10000,
  barco: 43758,
};

export function normalizeServerType(value: unknown): HallServerType {
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "dolby" || text === "doremi" || text === "ims") return "dolby";
  if (text === "barco" || text === "icmp") return "barco";
  return "gdc";
}

/**
 * The part of GdcClient the TMS runtime uses. GdcClient, DolbyImsClient and
 * BarcoSmsClient all provide it and return the same GDC-shaped data.
 */
export type HallDeviceClient = Pick<
  GdcClient,
  | "deviceId"
  | "auditoriumId"
  | "connect"
  | "disconnect"
  | "heartbeat"
  | "getSupportedCommands"
  | "getAutomationLabels"
  | "getEventLogs"
  | "triggerAutomation"
  | "getServerInfo"
  | "getCplList"
  | "getCpl"
  | "getKdmList"
  | "getKdm"
  | "deleteFile"
  | "deleteContent"
  | "ingestFile"
  | "ingestContent"
  | "getIngestStatus"
  | "getIngestList"
  | "cancelIngest"
  | "getPlaybackStatus"
  | "loadShow"
  | "clearShow"
  | "playShow"
  | "pausePlayback"
  | "unpausePlayback"
  | "stopPlayback"
  | "movePlayback"
  | "skipForward"
  | "skipBackward"
  | "getSchedules"
  | "getSchedule"
  | "getCurrentSchedule"
  | "getNextSchedule"
  | "putSchedule"
  | "cancelSchedule"
  | "enableScheduler"
  | "disableScheduler"
  | "validateCpl"
  | "getServerDateTime"
  | "getStorageInfo"
  | "getTimezoneInfo"
  | "getServerIpList"
  | "getSchedulerStatus"
  | "getProjectorStatus"
  | "getServerSnapshot"
  | "getShowList"
  | "getShow"
  | "putShow"
  | "deleteShow"
  | "validateShow"
> & { on(event: "error", listener: (error: unknown) => void): unknown };

export interface HallDeviceClientConfig extends GdcClientConfig {
  readonly serverType?: HallServerType;
  readonly username?: string;
  readonly password?: string;
}

/** Creates a stand-alone client (used for connection tests). */
export function createHallDeviceClient(config: HallDeviceClientConfig): HallDeviceClient {
  const serverType = config.serverType ?? "gdc";
  if (serverType === "dolby") {
    return new DolbyImsClient({
      deviceId: config.deviceId,
      auditoriumId: config.auditoriumId,
      host: config.host,
      port: config.port ?? DEFAULT_SERVER_PORTS.dolby,
      username: config.username ?? "",
      password: config.password ?? "",
      requestTimeoutMs: config.requestTimeoutMs,
    });
  }
  if (serverType === "barco") {
    return new BarcoSmsClient({
      deviceId: config.deviceId,
      auditoriumId: config.auditoriumId,
      host: config.host,
      port: config.port ?? DEFAULT_SERVER_PORTS.barco,
      username: config.username ?? "",
      password: config.password ?? "",
      requestTimeoutMs: config.requestTimeoutMs,
    });
  }
  return new GdcClient(config);
}

/** Keeps one client per hall device and replaces it when the hall's connection settings change. */
export class HallDeviceClientManager {
  private readonly clients = new Map<string, { client: HallDeviceClient; config: HallDeviceClientConfig }>();

  upsertClient(config: HallDeviceClientConfig): HallDeviceClient {
    const existing = this.clients.get(config.deviceId);
    if (existing) {
      if (sameConfig(existing.config, config)) return existing.client;
      this.clients.delete(config.deviceId);
      void existing.client.disconnect().catch((error) => {
        console.warn(`[device] failed to disconnect stale client ${config.deviceId}:`, error);
      });
    }

    const client = createHallDeviceClient(config);
    client.on("error", (error) => {
      console.warn(`[device] ${config.serverType ?? "gdc"} client ${config.deviceId} (${config.host}) error:`, error);
    });
    this.clients.set(config.deviceId, { client, config });
    return client;
  }

  getClient(deviceId: string): HallDeviceClient | undefined {
    return this.clients.get(deviceId)?.client;
  }

  listClients(): HallDeviceClient[] {
    return [...this.clients.values()].map((entry) => entry.client);
  }

  async removeClient(deviceId: string): Promise<void> {
    const entry = this.clients.get(deviceId);
    if (!entry) return;
    this.clients.delete(deviceId);
    await entry.client.disconnect();
  }

  async disconnectAll(): Promise<void> {
    await Promise.allSettled(this.listClients().map((client) => client.disconnect()));
  }
}

function sameConfig(current: HallDeviceClientConfig, next: HallDeviceClientConfig): boolean {
  return (
    (current.serverType ?? "gdc") === (next.serverType ?? "gdc")
    && current.auditoriumId === next.auditoriumId
    && current.host === next.host
    && current.port === next.port
    && current.username === next.username
    && current.password === next.password
    && current.connectTimeoutMs === next.connectTimeoutMs
    && current.requestTimeoutMs === next.requestTimeoutMs
  );
}
