/**
 * Pure/top-level local-request host helpers extracted from `server.ts`
 * (BE-R3 remainder). No closure capture, no route/lifecycle coupling: these
 * functions depend only on their string argument.
 */

/**
 * A bind address or Host/Origin hostname is "local" when it is loopback:
 * `localhost`, any `*.localhost` name (RFC 6761), `::1`, or an IPv4 address
 * in 127.0.0.0/8. Everything else (machine IPs, `0.0.0.0`, public names) is
 * not.
 */
export function isLocalHostName(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name === "::1" || name === "::ffff:127.0.0.1") return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (ipv4) return Number(ipv4[1]) === 127;
  return false;
}

/** The hostname part of a `Host` header (port stripped, brackets handled). */
export function hostHeaderName(hostHeader: string): string {
  const trimmed = hostHeader.trim();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end === -1 ? trimmed : trimmed.slice(1, end);
  }
  const idx = trimmed.lastIndexOf(":");
  if (idx !== -1 && /^\d+$/.test(trimmed.slice(idx + 1))) return trimmed.slice(0, idx);
  return trimmed;
}
