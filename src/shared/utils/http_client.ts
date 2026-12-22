/**
 * HTTP client utility: Supports automatic HTTPS → HTTP fallback
 *
 * Automatically tries HTTP when HTTPS request fails (e.g., certificate issues)
 */

import * as https from "https";
import * as http from "http";
import { debugLog } from "./logger";
import { parseStrictIpv4 } from "./wsl";

export type Protocol = "https" | "http";

function isLoopbackOrPrivateIpv4Octets(a: number, b: number): boolean {
  return a === 127
    || a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168);
}

export function normalizeRequestHostname(hostname: string): string {
  return hostname.trim().replace(/^\[(.*)\]$/, "$1");
}

/**
 * Returns true only for loopback addresses or RFC 1918 private IPv4 addresses
 * (used by WSL2 NAT host connections). Non-local hosts never disable TLS
 * certificate verification or downgrade from HTTPS to plaintext HTTP.
 */
export function isLocalOrPrivateHost(hostname: string): boolean {
  const normalized = normalizeRequestHostname(hostname).toLowerCase();
  const hostNoDot = normalized.endsWith(".") ? normalized.slice(0, -1) : normalized;
  if (hostNoDot === "localhost" || normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") {
    return true;
  }

  const ipv4Octets = parseStrictIpv4(normalized);
  if (ipv4Octets) {
    return isLoopbackOrPrivateIpv4Octets(ipv4Octets[0], ipv4Octets[1]);
  }

  if (normalized.startsWith("::ffff:")) {
    const mappedSuffix = normalized.slice("::ffff:".length);
    const mappedIpv4 = parseStrictIpv4(mappedSuffix);
    if (mappedIpv4) {
      return isLoopbackOrPrivateIpv4Octets(mappedIpv4[0], mappedIpv4[1]);
    }
    const hexMatch = mappedSuffix.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const a = (hi >> 8) & 0xff;
      const b = hi & 0xff;
      return isLoopbackOrPrivateIpv4Octets(a, b);
    }
  }

  return false;
}

export interface HttpRequestOptions {
  hostname: string;
  port: number;
  path: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeout?: number;
  /** Whether to allow fallback to HTTP (default true) */
  allowFallback?: boolean;
}

export interface HttpResponse<T = unknown> {
  statusCode: number;
  data: T;
  /** Actually used protocol */
  protocol: Protocol;
}

/**
 * Records protocol state for each host:port
 * Once HTTPS fails and successfully falls back to HTTP, subsequent requests use HTTP directly
 */
const protocolCache = new Map<string, Protocol>();

/**
 * Get cached protocol, defaults to HTTPS
 */
function getCachedProtocol(hostname: string, port: number): Protocol {
  const key = `${hostname}:${port}`;
  return protocolCache.get(key) || "https";
}

/**
 * Set protocol cache
 */
function setCachedProtocol(hostname: string, port: number, protocol: Protocol): void {
  const key = `${hostname}:${port}`;
  protocolCache.set(key, protocol);
}

/**
 * Send HTTP/HTTPS request (with automatic fallback)
 */
export async function httpRequest<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  const { port, allowFallback = true } = options;
  const normalizedHostname = normalizeRequestHostname(options.hostname);
  const normalizedOptions: HttpRequestOptions = { ...options, hostname: normalizedHostname };
  const trustedLocal = isLocalOrPrivateHost(normalizedHostname);
  const effectiveAllowFallback = trustedLocal && allowFallback;

  // Non-local hosts always use verified HTTPS and never downgrade to HTTP
  if (!trustedLocal) {
    return doRequest<T>(normalizedOptions, "https", false);
  }

  // Check cached protocol
  const cachedProtocol = getCachedProtocol(normalizedHostname, port);

  // If cached is HTTP, use HTTP directly
  if (cachedProtocol === "http") {
    return requestWithProtocolFallback<T>(normalizedOptions, "http", "https", effectiveAllowFallback);
  }

  // Try HTTPS
  return requestWithProtocolFallback<T>(normalizedOptions, "https", "http", effectiveAllowFallback);
}

async function requestWithProtocolFallback<T>(
  options: HttpRequestOptions,
  primaryProtocol: Protocol,
  fallbackProtocol: Protocol,
  allowFallback: boolean
): Promise<HttpResponse<T>> {
  const { hostname, port } = options;
  try {
    return await doRequest<T>(options, primaryProtocol, true);
  } catch (primaryError) {
    if (allowFallback) {
      debugLog(`${primaryProtocol.toUpperCase()} failed for ${hostname}:${port}, trying ${fallbackProtocol.toUpperCase()} fallback...`);
      try {
        const result = await doRequest<T>(options, fallbackProtocol, true);
        // A TLS port answers plaintext with 400. Unless the HTTPS attempt showed that the port
        // speaks plaintext, it failed for another reason (e.g. a timeout): report that instead
        // of remembering HTTP for this port
        if (fallbackProtocol === "http" && result.statusCode === 400
          && !/wrong version number/i.test(String(primaryError))) throw primaryError;
        setCachedProtocol(hostname, port, fallbackProtocol);
        debugLog(`${fallbackProtocol.toUpperCase()} fallback succeeded for ${hostname}:${port}`);
        return result;
      } catch {
        throw primaryError;
      }
    }
    throw primaryError;
  }
}

/**
 * Send a single request
 */
function doRequest<T>(options: HttpRequestOptions, protocol: Protocol, allowSelfSigned: boolean): Promise<HttpResponse<T>> {
  const { port, path, method, headers = {}, body, timeout = 5000 } = options;
  const hostname = normalizeRequestHostname(options.hostname);

  return new Promise((resolveOnce, rejectOnce) => {
    let settled = false;
    const resolve = (value: HttpResponse<T>) => { if (!settled) { settled = true; resolveOnce(value); } };
    const reject = (error: Error) => { if (!settled) { settled = true; rejectOnce(error); } };
    const requestModule = protocol === "https" ? https : http;

    const requestOptions: https.RequestOptions | http.RequestOptions = {
      hostname,
      port,
      path,
      method,
      headers: {
        "Content-Type": "application/json",
        ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}),
        ...headers,
      },
      timeout,
      agent: false, // Bypass any global agents/proxies to ensure direct connection to localhost/IP
      // SECURITY NOTE: rejectUnauthorized: false is permitted ONLY when allowSelfSigned is true
      // (verified loopback or RFC 1918 WSL host IP) so local self-signed certs work without
      // weakening TLS verification for remote hosts.
      ...(protocol === "https" && allowSelfSigned ? { rejectUnauthorized: false } : {}),
    };

    const req = requestModule.request(requestOptions, (res) => {
      let responseBody = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (responseBody += chunk));
      res.on("error", (err) => {
        reject(new Error(`${protocol.toUpperCase()} response failed: ${err.message}`));
      });
      res.on("close", () => {
        if (!res.complete) reject(new Error(`${protocol.toUpperCase()} response aborted`));
      });
      res.on("end", () => {
        const statusCode = res.statusCode || 0;
        try {
          const data = responseBody ? JSON.parse(responseBody) as T : ({} as T);
          resolve({
            statusCode,
            data,
            protocol,
          });
        } catch {
          // If JSON parse fails but status is 4xx/5xx, it might be an HTML error page
          if (statusCode >= 400) {
            resolve({
              statusCode,
              data: { error: `HTTP ${statusCode}: ${responseBody.substring(0, 100)}` } as unknown as T,
              protocol
            });
          } else {
            reject(new Error(`Invalid JSON response: ${responseBody.substring(0, 100)}`));
          }
        }
      });
    });

    req.on("error", (err) => {
      reject(new Error(`${protocol.toUpperCase()} request failed: ${err.message}`));
    });

    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`${protocol.toUpperCase()} request timeout`));
    });

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

/**
 * Test if port is available (HTTPS first, with automatic fallback)
 */
export async function testPort(
  hostname: string,
  port: number,
  path: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ success: boolean; protocol: Protocol; statusCode: number; error?: string }> {
  try {
    const response = await httpRequest<unknown>({
      hostname,
      port,
      path,
      method: "POST",
      headers,
      body,
      timeout: 5000,
      allowFallback: true,
    });
    return {
      success: response.statusCode === 200,
      protocol: response.protocol,
      statusCode: response.statusCode
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return { success: false, protocol: "https", statusCode: 0, error: errorMsg };
  }
}

/**
 * Clear protocol cache (for testing or reset)
 */
export function clearProtocolCache(): void {
  protocolCache.clear();
}
