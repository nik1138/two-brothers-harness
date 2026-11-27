/**
 * Credential/endpoint origin boundary.
 *
 * A base URL and its API key are one pair. This module owns URL validation,
 * origin comparison and the only supported pair fallback so callers cannot
 * accidentally combine a URL from one source with a key from another.
 */

export interface CredentialPair {
  baseUrl: string;
  apiKey: string;
}

/** A refusal safe to show to an operator: it never contains key material. */
export class CredentialOriginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialOriginError";
  }
}

function parseHttpUrl(value: string, label: string): URL {
  // Ordinary surrounding spaces are tolerated, but control characters and
  // backslashes are never repaired away before validation.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) {
    throw new CredentialOriginError(`${label} must not contain backslashes, whitespace or control characters`);
  }
  const text = value.trim();
  if (!text) throw new CredentialOriginError(`${label} is required`);
  if (/[\\\u0000-\u0020\u007f]/.test(text)) {
    throw new CredentialOriginError(`${label} must not contain backslashes, whitespace or control characters`);
  }
  // WHATWG URL parsing repairs forms such as `http:///host` into a valid URL.
  // Require an explicit authority so an ambiguous endpoint cannot be silently
  // reinterpreted (and possibly rebound to a different credential origin).
  if (/^https?:\/\//i.test(text) && !/^https?:\/\/[^/?#]+/i.test(text)) {
    throw new CredentialOriginError(`${label} must be an absolute, unambiguous HTTP(S) URL`);
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new CredentialOriginError(`${label} must be an absolute, unambiguous HTTP(S) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new CredentialOriginError(`${label} must use http or https`);
  }
  if (url.username || url.password) {
    throw new CredentialOriginError(`${label} must not contain embedded credentials`);
  }
  if (!url.hostname) throw new CredentialOriginError(`${label} must include a host`);
  return url;
}

/** Validate an endpoint base URL and remove trailing slashes. */
export function normalizeEndpointBaseUrl(value: string, label = "base URL"): string {
  const url = parseHttpUrl(value, label);
  if (url.search || url.hash) {
    throw new CredentialOriginError(`${label} must not contain a query string or fragment`);
  }
  return url.toString().replace(/\/+$/, "");
}

/** The normalized origin of an HTTP(S) request URL (queries/paths are ignored). */
export function httpUrlOrigin(value: string, label = "URL"): string {
  return parseHttpUrl(value, label).origin;
}

export function sameHttpOrigin(left: string, right: string): boolean {
  return httpUrlOrigin(left, "first endpoint") === httpUrlOrigin(right, "second endpoint");
}

/**
 * Resolve an endpoint against the explicitly paired shared Config.
 *
 * A complete endpoint pair wins. An empty endpoint inherits the shared pair.
 * A URL-only endpoint may inherit the shared key only on the same origin; a
 * key-only endpoint or shared key is invalid. Explicit clearance prevents
 * same-origin fallback from restoring authentication. Cross-origin borrowing
 * is refused.
 */
export function resolveCredentialPair(
  endpoint: Partial<CredentialPair> | null | undefined,
  shared: Partial<CredentialPair> | null | undefined,
  label = "endpoint",
  apiKeyCleared = false,
): CredentialPair {
  const endpointBase = (endpoint?.baseUrl ?? "").trim();
  const endpointKey = endpoint?.apiKey ?? "";
  const sharedBase = (shared?.baseUrl ?? "").trim();
  const sharedKey = shared?.apiKey ?? "";
  const hasEndpointKey = endpointKey.trim() !== "";
  const hasSharedKey = sharedKey.trim() !== "";
  if (hasSharedKey && !sharedBase) {
    throw new CredentialOriginError(
      "shared API key has no base URL; set the shared base URL or explicitly clear the API key",
    );
  }
  if (apiKeyCleared && hasEndpointKey) {
    throw new CredentialOriginError(`${label} API key and explicit key clearance are mutually exclusive`);
  }
  const sharedPair = sharedBase
    ? {
        baseUrl: normalizeEndpointBaseUrl(sharedBase, "shared base URL"),
        apiKey: apiKeyCleared || !hasSharedKey ? "" : sharedKey,
      }
    : { baseUrl: "", apiKey: "" };

  if (!endpointBase && !hasEndpointKey) return sharedPair;
  if (endpointBase && !hasEndpointKey) {
    const baseUrl = normalizeEndpointBaseUrl(endpointBase, `${label} base URL`);
    if (hasSharedKey && !apiKeyCleared) {
      if (!sameHttpOrigin(baseUrl, sharedBase)) {
        throw new CredentialOriginError(
          `${label} base URL belongs to a different origin than the shared API key; ` +
            "set the endpoint's API key or explicitly clear the shared credential",
        );
      }
      return { baseUrl, apiKey: sharedKey };
    }
    return { baseUrl, apiKey: "" };
  }
  if (!endpointBase) {
    throw new CredentialOriginError(
      `${label} API key has no base URL; set the endpoint's base URL or clear the API key`,
    );
  }
  return {
    baseUrl: normalizeEndpointBaseUrl(endpointBase, `${label} base URL`),
    apiKey: endpointKey,
  };
}

/** Fail before headers are attached if request construction left the configured origin. */
export function assertRequestOrigin(baseUrl: string, requestUrl: string, label = "request"): void {
  if (!sameHttpOrigin(baseUrl, requestUrl)) {
    throw new CredentialOriginError(
      `${label} URL belongs to a different origin than the configured credential endpoint; request refused`,
    );
  }
}

/** Require both halves of an environment/CLI connection pair, or neither. */
export function assertCompleteCredentialPair(
  baseUrl: string,
  apiKey: string,
  label: string,
): void {
  const hasBase = baseUrl.trim() !== "";
  const hasKey = apiKey.trim() !== "";
  if (hasBase !== hasKey) {
    throw new CredentialOriginError(
      `${label} base URL and API key must be supplied together (or both omitted)`,
    );
  }
  if (hasBase) normalizeEndpointBaseUrl(baseUrl, `${label} base URL`);
}
