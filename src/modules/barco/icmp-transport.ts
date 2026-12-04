import https from "node:https";
import http from "node:http";

export const DEFAULT_BARCO_ICMP_PORT = 43744;
const SESSION_COOKIE = "SESSIONID_SMS";

export interface BarcoIcmpTransportOptions {
  readonly host: string;
  readonly port?: number;
  /** Web Commander login (same account as in the browser). */
  readonly username?: string;
  readonly password?: string;
  /** ICMP Web Commander uses HTTPS with a self-signed certificate. */
  readonly useHttps?: boolean;
  readonly requestTimeoutMs?: number;
}

export interface BarcoIcmpResponse<TParameters = Record<string, unknown>> {
  readonly command: { readonly name: string; readonly parameters: TParameters };
  readonly errorcode: number;
  readonly success: boolean;
}

export class BarcoIcmpCommandError extends Error {
  constructor(
    readonly commandName: string,
    readonly errorCode: number | undefined,
    readonly rawBody: string,
    readonly detailCode?: number,
  ) {
    super(
      `Barco ICMP ${commandName} failed`
      + (errorCode === undefined ? "" : ` (error ${errorCode}${detailCode ? `/${detailCode}` : ""})`),
    );
    this.name = "BarcoIcmpCommandError";
  }
}

export class BarcoIcmpConnectionError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "BarcoIcmpConnectionError";
  }
}

/**
 * Sends Web Commander style commands:
 *   POST /smscontrol?reqtype=sessioncommand&format=json   login / logout
 *   POST /smscontrol?reqtype=smscommand&format=json       everything else
 *   body: {"command":{"name":"<name>","parameters":<object|null>}}
 * The session id returned by login travels in the SESSIONID_SMS cookie.
 */
export class BarcoIcmpTransport {
  private sessionId: string | null = null;
  private loginPromise: Promise<void> | null = null;

  constructor(readonly options: BarcoIcmpTransportOptions) {}

  get baseUrl(): string {
    const scheme = this.options.useHttps === false ? "http" : "https";
    return `${scheme}://${this.options.host}:${this.options.port ?? DEFAULT_BARCO_ICMP_PORT}`;
  }

  get hasCredentials(): boolean {
    return Boolean(this.options.username);
  }

  async login(): Promise<void> {
    this.loginPromise ??= (async () => {
      try {
        const result = await this.request<{ authenticated?: boolean; sessionid?: string; error?: number }>(
          "sessioncommand",
          "login",
          { username: this.options.username ?? "", password: this.options.password ?? "", location: "" },
          false,
        );
        if (!result.authenticated || !result.sessionid) {
          throw new BarcoIcmpCommandError("login", 1, "", result.error);
        }
        this.sessionId = result.sessionid;
      } finally {
        this.loginPromise = null;
      }
    })();
    return this.loginPromise;
  }

  async logout(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await this.request("sessioncommand", "logout", null, false);
    } finally {
      this.sessionId = null;
    }
  }

  /**
   * Sends a command, logging in first when credentials are set. If a command fails
   * while logged in, the session may have expired: log in again and retry once.
   */
  async send<TParameters = Record<string, unknown>>(
    name: string,
    parameters: Record<string, unknown> | null = null,
  ): Promise<TParameters> {
    if (this.hasCredentials && !this.sessionId) await this.login();
    try {
      return await this.request<TParameters>("smscommand", name, parameters, true);
    } catch (error) {
      if (!(error instanceof BarcoIcmpCommandError) || !this.hasCredentials) throw error;
      this.sessionId = null;
      await this.login();
      return this.request<TParameters>("smscommand", name, parameters, true);
    }
  }

  private async request<TParameters>(
    reqtype: "smscommand" | "sessioncommand",
    name: string,
    parameters: Record<string, unknown> | null,
    requireSuccess: boolean,
  ): Promise<TParameters> {
    const body = JSON.stringify({ command: { name, parameters } });
    const { status, text } = await this.post(`/smscontrol?reqtype=${reqtype}&format=json`, body);
    let parsed: BarcoIcmpResponse<TParameters>;
    try {
      parsed = JSON.parse(text) as BarcoIcmpResponse<TParameters>;
    } catch {
      throw new BarcoIcmpCommandError(name, status, text);
    }
    if (requireSuccess && (!parsed.success || (parsed.errorcode ?? 0) !== 0)) {
      const detail = (parsed.command?.parameters as { error?: number } | undefined)?.error;
      throw new BarcoIcmpCommandError(name, parsed.errorcode, text, detail);
    }
    return parsed.command?.parameters ?? ({} as TParameters);
  }

  private post(path: string, body: string): Promise<{ status: number; text: string }> {
    const useHttps = this.options.useHttps !== false;
    const requestOptions: https.RequestOptions = {
      host: this.options.host,
      port: this.options.port ?? DEFAULT_BARCO_ICMP_PORT,
      path,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Content-Length": Buffer.byteLength(body),
        "X-Requested-With": "XMLHttpRequest",
        Accept: "*/*",
        ...(this.sessionId ? { Cookie: `${SESSION_COOKIE}=${this.sessionId}` } : {}),
      },
      timeout: this.options.requestTimeoutMs ?? 10_000,
      // The ICMP ships a self-signed certificate; this is a LAN device.
      rejectUnauthorized: false,
    };

    return new Promise((resolve, reject) => {
      const request = (useHttps ? https : http).request(requestOptions, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") });
        });
      });
      request.on("timeout", () => request.destroy(new Error("request timed out")));
      request.on("error", (error) => {
        reject(new BarcoIcmpConnectionError(`Cannot reach Barco ICMP ${this.options.host}: ${error.message}`, error));
      });
      request.end(body);
    });
  }
}
