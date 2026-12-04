import https from "node:https";
import http from "node:http";
import { escapeXml, findFirst, parseXml, type XmlNode } from "../dolby/xml";

/** Barco SMS API v1 (SOAP 1.2) — the TMS management port, as used by AAM Screenwriter. */
export const DEFAULT_BARCO_SMS_PORT = 43758;
const SMS_NAMESPACE = "http://www.barco.com/sms/sms_1";

export interface BarcoSmsTransportOptions {
  readonly host: string;
  readonly port?: number;
  readonly username: string;
  readonly password: string;
  readonly useHttps?: boolean;
  readonly requestTimeoutMs?: number;
}

/** A SOAP field value: scalars, repeated elements (arrays) or nested elements (objects). */
export type SmsValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | readonly SmsValue[]
  | { readonly [key: string]: SmsValue };

export class BarcoSmsError extends Error {
  constructor(
    readonly operation: string,
    readonly resultCode: number | undefined,
    readonly detail: string,
  ) {
    super(`Barco SMS ${operation} failed${resultCode === undefined ? "" : ` (result ${resultCode})`}${detail ? `: ${detail}` : ""}`);
    this.name = "BarcoSmsError";
  }
}

export class BarcoSmsConnectionError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "BarcoSmsConnectionError";
  }
}

/**
 * The SMS API keeps the login "for the current connection", so requests go over a single
 * keep-alive connection. If a command is rejected (for example after the connection was
 * re-opened), log in again and retry once.
 */
export class BarcoSmsTransport {
  private readonly agent: http.Agent;
  private readonly cookies = new Map<string, string>();
  private loggedIn = false;
  private loginPromise: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly options: BarcoSmsTransportOptions) {
    const agentOptions = { keepAlive: true, maxSockets: 1, keepAliveMsecs: 10_000 };
    this.agent = options.useHttps === false
      ? new http.Agent(agentOptions)
      : new https.Agent({ ...agentOptions, rejectUnauthorized: false });
  }

  get baseUrl(): string {
    return `${this.options.useHttps === false ? "http" : "https"}://${this.options.host}:${this.options.port ?? DEFAULT_BARCO_SMS_PORT}`;
  }

  async login(): Promise<void> {
    this.loginPromise ??= (async () => {
      try {
        const response = await this.post("Login", {
          userName: this.options.username,
          password: this.options.password,
          sessionInfo: "CineTMS",
        });
        const code = resultCode(response, "Login");
        if (code !== 0) throw new BarcoSmsError("Login", code, "check the management username/password");
        this.loggedIn = true;
      } finally {
        this.loginPromise = null;
      }
    })();
    return this.loginPromise;
  }

  async logout(): Promise<void> {
    if (!this.loggedIn) return;
    this.loggedIn = false;
    try {
      await this.post("Logout", {});
    } finally {
      this.agent.destroy();
    }
  }

  /** Calls an operation and returns its <OperationResponse> element; throws if the result code is not 0. */
  async call(operation: string, fields: Record<string, SmsValue> = {}): Promise<XmlNode> {
    const run = async () => {
      if (!this.loggedIn) await this.login();
      let response = await this.post(operation, fields);
      let code = resultCode(response, operation);
      if (code !== 0) {
        this.loggedIn = false;
        await this.login();
        response = await this.post(operation, fields);
        code = resultCode(response, operation);
      }
      if (code !== 0) throw new BarcoSmsError(operation, code, "");
      return response;
    };
    // One request at a time on the session connection.
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async post(operation: string, fields: Record<string, SmsValue>): Promise<XmlNode> {
    const body = [
      "<?xml version=\"1.0\" encoding=\"utf-8\"?>",
      "<soap12:Envelope xmlns:soap12=\"http://www.w3.org/2003/05/soap-envelope\">",
      "<soap12:Body>",
      `<${operation} xmlns="${SMS_NAMESPACE}">${serialize(fields)}</${operation}>`,
      "</soap12:Body>",
      "</soap12:Envelope>",
    ].join("");
    const cookieHeader = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const useHttps = this.options.useHttps !== false;

    const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const request = (useHttps ? https : http).request(
        {
          host: this.options.host,
          port: this.options.port ?? DEFAULT_BARCO_SMS_PORT,
          path: "/",
          method: "POST",
          agent: this.agent,
          headers: {
            "Content-Type": `application/soap+xml; charset=utf-8; action="${SMS_NAMESPACE}/${operation}"`,
            "Content-Length": Buffer.byteLength(body),
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          timeout: this.options.requestTimeoutMs ?? 15_000,
        },
        (response) => {
          const setCookie = response.headers["set-cookie"] ?? [];
          for (const cookie of setCookie) {
            const [pair] = cookie.split(";");
            const [name, ...rest] = pair.split("=");
            if (name) this.cookies.set(name.trim(), rest.join("="));
          }
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        },
      );
      request.on("timeout", () => request.destroy(new Error("request timed out")));
      request.on("error", (error) => {
        this.loggedIn = false;
        reject(new BarcoSmsConnectionError(`Cannot reach Barco SMS API ${this.options.host}: ${error.message}`, error));
      });
      request.end(body);
    });

    const document = parseXml(text);
    const fault = findFirst(document, "Fault");
    if (fault) {
      const reason = findFirst(fault, "Text")?.text.trim() || findFirst(fault, "faultstring")?.text.trim() || `HTTP ${status}`;
      throw new BarcoSmsError(operation, undefined, reason);
    }
    const payload = findFirst(document, `${operation}Response`);
    if (!payload) throw new BarcoSmsError(operation, undefined, `unexpected response (HTTP ${status})`);
    return payload;
  }
}

function resultCode(response: XmlNode, operation: string): number {
  const value = findFirst(response, `${operation}Result`)?.text.trim();
  return value === undefined ? -1 : Number(value);
}

/** Arrays repeat the element named by `item` inside a wrapper, e.g. idList -> <string>..</string>. */
function serialize(fields: Record<string, SmsValue>): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([name, value]) => `<${name}>${serializeValue(value)}</${name}>`)
    .join("");
}

function serializeValue(value: SmsValue): string {
  if (Array.isArray(value)) return value.map((item) => `<string>${serializeValue(item)}</string>`).join("");
  if (typeof value === "object" && value !== null) return serialize(value as Record<string, SmsValue>);
  return escapeXml(String(value));
}
