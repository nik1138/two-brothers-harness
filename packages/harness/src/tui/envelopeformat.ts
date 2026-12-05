/**
 * Small pure helpers shared by envelope text projections (model block
 * projection and app line-buffer projection). Keep behavior-stable: callers
 * own clipping/fallback/display contracts.
 */

export function textField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return value === undefined || value === null ? "" : String(value);
}

export function optionalLine(label: string, value: string): string {
  return value.trim() === "" ? "" : `${label}: ${value}`;
}

export function joinSections(sections: string[]): string {
  return sections.filter((section) => section.trim() !== "").join("\n");
}

export function msgList(value: unknown, label: string): string {
  if (!Array.isArray(value) || value.length === 0) return "";
  return joinSections([`${label}:`, ...value.map((item) => `  - ${String(item)}`)]);
}

export function jsonFallback(payload: Record<string, unknown>): string {
  try {
    return JSON.stringify(payload);
  } catch {
    return String(payload);
  }
}
