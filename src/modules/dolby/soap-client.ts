import { EventEmitter } from "node:events";
import { escapeXml, findFirst, parseXml, type XmlNode } from "./xml";

export const DEFAULT_DOLBY_IMS_PORT = 10000;
const OPERATION_NAMESPACE = "http://www.doremilabs.com/dc/dcp/ws/v1_0";

export interface DolbySoapClientOptions {
  readonly host: string;
  readonly port?: number;
  readonly username: string;
  readonly password: string;
  readonly useHttps?: boolean;
  readonly requestTimeoutMs?: number;
}

export type DolbyConnectionState = "idle" | "connecting" | "connected" | "disconnected" | "error";

/**
 * A request parameter. Strings are escaped; nested objects become nested elements.
 * Nested elements are qualified with `namespace` when given, because the IMS
 * schemas declare elementFormDefault="qualified" for their complex types.
 */
export type SoapValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | { readonly namespace?: string; readonly fields: Record<string, SoapValue> };

export class DolbySoapFault extends Error {
  constructor(
    readonly operation: string,
    readonly faultString: string,
    readonly rawXml: string,
  ) {
    super(`Dolby IMS ${operation} failed: ${faultString}`);
    this.name = "DolbySoapFault";
  }
}

export class DolbyConnectionError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "DolbyConnectionError";
  }
}

const SESSION_FAULT_PATTERN = /session not found|not authenticated|invalid session|bad session/i;

export class DolbySoapClient extends EventEmitter {
  private sessionId: string | null = null;
  private loginPromise: Promise<string> | null = null;
  private state: DolbyConnectionState = "idle";

  constructor(readonly options: DolbySoapClientOptions) {
    super();
  }

  get currentState(): DolbyConnectionState {
    return this.state;
  }

  get baseUrl(): string {
    const scheme = this.options.useHttps ? "https" : "http";
    return `${scheme}://${this.options.host}:${this.options.port ?? DEFAULT_DOLBY_IMS_PORT}/dc/dcp/ws/v1`;
  }

  async connect(): Promise<void> {
    await this.ensureSession();
  }

  async disconnect(): Promise<void> {
    const sessionId = this.sessionId;
    this.sessionId = null;
    if (sessionId) {
      try {
        await this.post("SessionManagement", "Logout", { sessionId });
      } catch {
        // The unit may already have dropped the session; nothing else to do.
      }
    }
    this.setState("disconnected");
  }

  /** Calls an operation that takes a sessionId, logging in (again) when needed. */
  async call(service: string, operation: string, fields: Record<string, SoapValue> = {}): Promise<XmlNode> {
    const sessionId = await this.ensureSession();
    try {
      return await this.post(service, operation, { sessionId, ...fields });
    } catch (error) {
      if (error instanceof DolbySoapFault && SESSION_FAULT_PATTERN.test(error.faultString)) {
        this.sessionId = null;
        const freshSession = await this.ensureSession();
        return this.post(service, operation, { sessionId: freshSession, ...fields });
      }
      throw error;
    }
  }

  private async ensureSession(): Promise<string> {
    if (this.sessionId) return this.sessionId;
    this.loginPromise ??= (async () => {
      this.setState("connecting");
      try {
        const response = await this.post("SessionManagement", "Login", {
          username: this.options.username,
          password: this.options.password,
        });
        const sessionId = findFirst(response, "sessionId")?.text.trim();
        if (!sessionId) {
          throw new DolbyConnectionError("Dolby IMS login response did not contain a sessionId");
        }
        this.sessionId = sessionId;
        this.setState("connected");
        return sessionId;
      } catch (error) {
        this.setState("error");
        throw error;
      } finally {
        this.loginPromise = null;
      }
    })();
    return this.loginPromise;
  }

  private async post(service: string, operation: string, fields: Record<string, SoapValue>): Promise<XmlNode> {
    const envelope = buildEnvelope(operation, fields);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.requestTimeoutMs ?? 10_000);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/${service}`, {
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          SOAPAction: "\"\"",
        },
        body: envelope,
        signal: controller.signal,
      });
    } catch (error) {
      this.setState("error");
      const reason = controller.signal.aborted ? "request timed out" : error instanceof Error ? error.message : String(error);
      throw new DolbyConnectionError(`Cannot reach Dolby IMS ${this.options.host} (${service}/${operation}): ${reason}`, error);
    } finally {
      clearTimeout(timer);
    }

    const rawXml = await response.text();
    const document = parseXml(rawXml);
    const fault = findFirst(document, "Fault");
    if (fault) {
      const faultString = findFirst(fault, "faultstring")?.text.trim()
        || findFirst(fault, "Text")?.text.trim()
        || `HTTP ${response.status}`;
      throw new DolbySoapFault(`${service}/${operation}`, faultString, rawXml);
    }
    if (!response.ok) {
      throw new DolbySoapFault(`${service}/${operation}`, `HTTP ${response.status}`, rawXml);
    }

    const body = findFirst(document, "Body");
    const payload = body?.children[0];
    if (!payload) {
      throw new DolbySoapFault(`${service}/${operation}`, "empty SOAP body", rawXml);
    }
    return payload;
  }

  private setState(state: DolbyConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit("state", state);
  }
}

function buildEnvelope(operation: string, fields: Record<string, SoapValue>): string {
  return [
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
    "<soapenv:Envelope xmlns:soapenv=\"http://schemas.xmlsoap.org/soap/envelope/\">",
    "<soapenv:Body>",
    `<v1:${operation} xmlns:v1="${OPERATION_NAMESPACE}">`,
    serializeFields(fields),
    `</v1:${operation}>`,
    "</soapenv:Body>",
    "</soapenv:Envelope>",
  ].join("");
}

function serializeFields(fields: Record<string, SoapValue>, namespace?: string): string {
  const prefix = namespace ? "n:" : "";
  const nsAttribute = namespace ? ` xmlns:n="${namespace}"` : "";
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([name, value]) => {
      if (typeof value === "object" && value !== null) {
        return `<${name}>${serializeFields(value.fields, value.namespace)}</${name}>`;
      }
      return `<${prefix}${name}${nsAttribute}>${escapeXml(String(value))}</${prefix}${name}>`;
    })
    .join("");
}
