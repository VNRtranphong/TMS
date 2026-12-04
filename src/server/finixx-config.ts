import type { FinixxConfig } from "./setup-store";
import { ApiError, readOptionalString } from "./http";

export interface ResolvedFinixxConfig {
  readonly provider: "finixx" | "vista";
  readonly baseUrl: string;
  readonly serviceUsername: string;
  readonly servicePassword: string;
  readonly serviceApiKey: string;
  readonly cinemaInfo?: unknown;
}

export function resolveFinixxConfig(
  input: Record<string, unknown>,
  current?: FinixxConfig | null,
): ResolvedFinixxConfig {
  const providerInput = readOptionalString(input, "provider") ?? current?.provider;
  const provider = providerInput === "vista" ? "vista" : "finixx";
  const baseUrl = readOptionalString(input, "baseUrl") ?? current?.baseUrl;
  if (provider === "vista") {
    if (!baseUrl) throw new ApiError(400, "Enter the Vista server address, e.g. http://10.20.30.116");
    // Vista Projection Web Service needs no login.
    return { provider, baseUrl, serviceUsername: "", servicePassword: "", serviceApiKey: "", cinemaInfo: input.cinemaInfo ?? current?.cinemaInfo };
  }

  const serviceUsername = readOptionalString(input, "serviceUsername") ?? current?.serviceUsername;
  const servicePassword = readOptionalString(input, "servicePassword") ?? current?.servicePassword;
  const serviceApiKey = readOptionalString(input, "serviceApiKey") ?? current?.serviceApiKey;

  if (!baseUrl) throw new ApiError(400, "Enter the ticketing system address.");
  if (!serviceUsername) throw new ApiError(400, "Enter the ticketing system service username.");
  if (!servicePassword) throw new ApiError(400, "Enter the ticketing system service password.");
  if (!serviceApiKey) throw new ApiError(400, "Enter the ticketing system API Key.");

  return {
    provider,
    baseUrl,
    serviceUsername,
    servicePassword,
    serviceApiKey,
    cinemaInfo: input.cinemaInfo ?? current?.cinemaInfo,
  };
}

export function requireStoredFinixxConfig(config: FinixxConfig | null): ResolvedFinixxConfig {
  return resolveFinixxConfig({}, config);
}

export function sanitizeFinixxConfig(config: FinixxConfig | null): Record<string, unknown> | null {
  if (!config) return null;
  return {
    provider: config.provider === "vista" ? "vista" : "finixx",
    baseUrl: config.baseUrl,
    serviceUsername: config.serviceUsername ?? "",
    hasPassword: Boolean(config.servicePassword),
    hasApiKey: Boolean(config.serviceApiKey),
    cinemaInfo: config.cinemaInfo,
  };
}
