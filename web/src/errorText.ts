import { ApiError } from './api'

/**
 * Format an unknown thrown value for user-visible display.
 * Preserves ApiError messages; unwraps plain Error messages; stringifies
 * other values.
 */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error) return e.message
  return String(e)
}