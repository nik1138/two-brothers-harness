/**
 * Recently deleted sessions (trash) — pure view model.
 *
 * Formats trash entries for the "Recently deleted…" dialog and translates
 * backend failures into honest operator copy. No DOM, no backend imports.
 */

import { relativeTime } from './chat'
import type { SessionTrashEntry } from './types'

/** Display row for one trash entry (normalized from the API). */
export interface TrashViewEntry {
  id: string
  name: string
  deletedAt: string
  /** Bytes of the deleted session files, when known; null when missing/non-finite. */
  bytes: number | null
}

/** Normalize a trash entry from the API (tolerant). */
export function normalizeTrashEntry(raw: unknown): TrashViewEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const name = typeof r.name === 'string' ? r.name : ''
  if (!id || !name) return null
  const deletedAt = typeof r.deleted_at === 'string' ? r.deleted_at : ''
  const bytes = typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes >= 0 ? Math.floor(r.bytes) : null
  return { id, name, deletedAt, bytes }
}

/** Sort entries newest-first by deleted_at (unknown/missing timestamps last). */
export function sortTrashEntriesNewestFirst(entries: readonly TrashViewEntry[]): TrashViewEntry[] {
  return [...entries].sort((a, b) => {
    const ta = Date.parse(a.deletedAt)
    const tb = Date.parse(b.deletedAt)
    const aValid = Number.isFinite(ta)
    const bValid = Number.isFinite(tb)
    if (aValid && bValid) return tb - ta
    if (aValid) return -1
    if (bValid) return 1
    return a.name.localeCompare(b.name)
  })
}

/** Human age string from deleted_at, falling back to the raw value or "unknown time". */
export function formatTrashDeletedAt(deletedAt: string): string {
  if (!deletedAt) return 'unknown time'
  const ms = Date.parse(deletedAt)
  if (!Number.isFinite(ms)) return deletedAt
  const rel = relativeTime(ms / 1000)
  return rel || deletedAt
}

/** Human-readable size. */
export function formatTrashBytes(bytes: number | null): string {
  if (bytes == null) return 'size unknown'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
  const gb = mb / 1024
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`
}

/** Copy for when the backend does not support trash routes (404). */
export function trashUnsupportedMessage(): string {
  return 'Recently deleted is not available on this backend.'
}

/** Copy for when the trash list cannot be loaded. */
export function trashListLoadFailureMessage(status?: number): string {
  if (status === 404) return trashUnsupportedMessage()
  if (status === 0) return 'The backend is unreachable — could not load recently deleted sessions.'
  return `Could not load recently deleted sessions (HTTP ${status ?? 'error'}).`
}

/** Copy when a trash entry is gone on a backend that supports trash. */
export function trashEntryMissingMessage(): string {
  return 'This deleted session is no longer available.'
}

/** Copy for restoring a trashed session. */
export function trashRestoreFailureMessage(status?: number, detail?: string): string {
  const d = typeof detail === 'string' ? detail.trim() : ''
  if (status === 404) return trashEntryMissingMessage()
  if (status === 409) return d || 'A session with that name already exists.'
  if (status === 0) return 'The backend is unreachable — nothing was restored.'
  return d || `Could not restore session (HTTP ${status ?? 'error'}).`
}

/** Copy for permanently deleting one trash entry. */
export function trashPurgeFailureMessage(status?: number, detail?: string): string {
  const d = typeof detail === 'string' ? detail.trim() : ''
  if (status === 404) return trashEntryMissingMessage()
  if (status === 0) return 'The backend is unreachable — nothing was deleted.'
  return d || `Could not delete permanently (HTTP ${status ?? 'error'}).`
}

/** Notice shown after a successful restore from the undo toast. */
export function trashRestoredNotice(name: string): string {
  return `Restored "${name}" to the session list.`
}

/** Notice shown after deleting a session with no trash metadata (older backend). */
export const trashNoUndoMessage = 'This backend does not support undo for deleted sessions.'

/** Notice when delete succeeded and trash metadata exists (for the undo toast body context). */
export function trashUndoAvailableHint(): string {
  return 'You can undo this delete.'
}