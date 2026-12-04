import https from "node:https";
import http from "node:http";

export const DEFAULT_BARCO_ICMP_PORT = 43744;

export interface BarcoIcmpTransportOptions {
  readonly host: string;
  readonly port?: number;
  /** ICMP Web Commander uses HTTPS with a self-signed certificate. */
  readonly useHttps?: boolean;
  readonly requestTimeoutMs?: number;
  /** Extra cookie string, e.g. copied from a logged-in Web Commander session, if the unit requires one. */
  readonly cookie?: string;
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
  ) {
    super(`Barco ICMP ${commandName} failed${errorCode === undefined ? "" : ` (error ${errorCode})`}`);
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
 *   POST /smscontrol?reqtype=smscommand&format=json
 *   body: {"command":{"name":"<name>","parameters":<object|null>}}
 */
export class BarcoIcmpTransport {
  private readonly cookies = new Map<string, string>();

  constructor(readonly options: BarcoIcmpTransportOptions) {
    for (const part of String(options.cookie ?? "").split(";")) {
      const [name, ...rest] = part.trim().split("=");
      if (name && rest.length) this.cookies.set(name, rest.join("="));
    }
  }

  get baseUrl(): string {
    const scheme = this.options.useHttps === false ? "http" : "https";
    return `${scheme}://${this.options.host}:${this.options.port ?? DEFAULT_BARCO_ICMP_PORT}`;
  }

  async send<TParameters = Record<string, unknown>>(
    name: string,
    parameters: Record<string, unknown> | null = null,
  ): Promise<TParameters> {
    const body = JSON.stringify({ command: { name, parameters } });
    const { status, text, setCookies } = await this.post("/smscontrol?reqtype=smscommand&format=json", body);
    for (const cookie of setCookies) {
      const [pair] = cookie.split(";");
      const [cookieName, ...rest] = pair.split("=");
      if (cookieName) this.cookies.set(cookieName.trim(), rest.join("="));
    }
    if (status === 401 || status === 403) {
      throw new BarcoIcmpCommandError(name, status, text);
    }

    let parsed: BarcoIcmpResponse<TParameters>;
    try {
      parsed = JSON.parse(text) as BarcoIcmpResponse<TParameters>;
    } catch {
      throw new BarcoIcmpCommandError(name, status, text);
    }
    if (!parsed.success || (parsed.errorcode ?? 0) !== 0) {
      throw new BarcoIcmpCommandError(name, parsed.errorcode, text);
    }
    return parsed.command?.parameters ?? ({} as TParameters);
  }

  private post(path: string, body: string): Promise<{ status: number; text: string; setCookies: string[] }> {
    const useHttps = this.options.useHttps !== false;
    const cookieHeader = [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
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
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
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
          const setCookie = response.headers["set-cookie"];
          resolve({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString("utf8"),
            setCookies: Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [],
          });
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
