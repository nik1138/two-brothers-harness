// Focused tests for src/sessionStatus.ts — run directly:
//   node --import ./tests/register-ts.mjs tests/sessionStatus.test.ts
// The derivation is pure; the lastSeen persistence takes an injected
// Storage-like backend. The deletion/recreation races drive the REAL poll
// helpers (`pollSessionList`, `pollRunSnapshot`) through the ledger with
// immediate (non-delayed) fetchers and assert the resulting shell projections
// (caches, dropped-steering notice, live runs, undo target). The cap/bound
// tests deliberately read the ledger's public count getters (`pendingReadCount`,
// `tombstoneCount`, `capturedWorkspaceCount`, `incarnationOf`) — those are part
// of the module's API, not internals.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MAX_CAPTURED_WORKSPACES,
  MAX_LAST_SEEN,
  RUN_READ_TIMEOUT_MS,
  RunRecordLedger,
  SESSION_SEEN_STORAGE_KEY,
  deriveSessionStatus,
  isRunUnread,
  loadLastSeen,
  markSessionSeen,
  parseLastSeen,
  pollRunSnapshot,
  pollSessionList,
  pruneLastSeen,
  runFinishedAtMs,
  runRecordOrder,
  saveLastSeen,
  shouldApplyTerminalProjections,
  shouldRecordRun,
} from '../src/sessionStatus.ts'
import type { LiveRunState } from '../src/sessionStatus.ts'
import type { StorageLike } from '../src/drafts.ts'
import { terminalSteeringDropNotice } from '../src/steering.ts'
import type { SessionQueueView } from '../src/queueState.ts'
import type { RunRecord } from '../src/types.ts'

class MemoryStorage implements StorageLike {
  data = new Map<string, string>()

  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) ?? null) : null
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }

  removeItem(key: string): void {
    this.data.delete(key)
  }
}

class ThrowingStorage implements StorageLike {
  getItem(): string | null {
    throw new Error('storage blocked')
  }

  setItem(): void {
    throw new Error('quota exceeded')
  }

  removeItem(): void {
    throw new Error('storage blocked')
  }
}

/** Epoch-seconds finished stamp with an epoch-ms view of the same instant. */
const FINISHED_SEC = 1_700_000_000
const FINISHED_MS = FINISHED_SEC * 1000

const COMPLETED = { status: 'completed' as const, finished: FINISHED_SEC, error: undefined }
const FAILED = { status: 'failed' as const, finished: FINISHED_SEC, error: 'provider exploded' }

test('bounds: exported key and cap match the storage contract', () => {
  assert.equal(SESSION_SEEN_STORAGE_KEY, 'two-brothers.sessionSeen.v1')
  assert.equal(MAX_LAST_SEEN, 200)
})

test('precedence: waiting beats live, live beats a stale failure', () => {
  const waiting = deriveSessionStatus({
    liveStatus: 'waiting',
    lastRun: FAILED,
    lastSeen: 0,
  })
  assert.equal(waiting.kind, 'waiting')
  assert.equal(waiting.label, 'waiting')
  assert.equal(waiting.tone, 'warning')
  assert.match(waiting.title, /approval/i)
  assert.ok(waiting.ariaLabel.length > 0)

  for (const liveStatus of ['queued', 'running'] as const) {
    const live = deriveSessionStatus({ liveStatus, lastRun: FAILED, lastSeen: 0 })
    assert.equal(live.kind, 'live')
    assert.equal(live.label, 'live')
    assert.equal(live.tone, 'ok')
    assert.match(live.title, /live/i)
  }

  // when the run ends, the recorded failure becomes visible again
  assert.equal(deriveSessionStatus({ lastRun: FAILED, lastSeen: FINISHED_MS }).kind, 'failed')
})

test('failed: last run ended in error; the tooltip carries a bounded message', () => {
  const failed = deriveSessionStatus({ lastRun: FAILED, active: true })
  assert.equal(failed.kind, 'failed')
  assert.equal(failed.label, 'failed')
  assert.equal(failed.tone, 'danger')
  assert.match(failed.title, /provider exploded/)
  assert.match(failed.ariaLabel, /failed/i)

  // in-memory error text alone is enough (the run record may not be refreshed yet)
  assert.equal(deriveSessionStatus({ error: 'boom' }).kind, 'failed')
  assert.match(deriveSessionStatus({ error: 'boom' }).title, /boom/)

  // a whitespace-heavy / oversized message is cleaned and clamped
  const noisy = deriveSessionStatus({ error: `${'x'.repeat(500)}\n\ny` })
  assert.equal(noisy.kind, 'failed')
  assert.ok(noisy.title.length <= 200)
  assert.ok(!noisy.title.includes('\n'))

  // a successful run after the failure clears the state
  assert.equal(deriveSessionStatus({ lastRun: COMPLETED, lastSeen: FINISHED_MS }).kind, 'read')
})

test('unread: a completed run finished after the last open; active suppresses it', () => {
  const unread = deriveSessionStatus({ lastRun: COMPLETED, lastSeen: FINISHED_MS - 5_000 })
  assert.equal(unread.kind, 'unread')
  assert.equal(unread.label, 'new')
  assert.equal(unread.tone, 'accent')
  assert.match(unread.title, /since you last opened/i)

  // never opened (absent lastSeen) counts as unread for a finished result
  assert.equal(deriveSessionStatus({ lastRun: COMPLETED, lastSeen: null }).kind, 'unread')
  assert.equal(deriveSessionStatus({ lastRun: COMPLETED }).kind, 'unread')

  // seen at/after the finish: read
  assert.equal(deriveSessionStatus({ lastRun: COMPLETED, lastSeen: FINISHED_MS }).kind, 'read')
  assert.equal(deriveSessionStatus({ lastRun: COMPLETED, lastSeen: FINISHED_MS + 1 }).kind, 'read')

  // the session on screen is never flagged unread
  assert.equal(deriveSessionStatus({ lastRun: COMPLETED, active: true }).kind, 'read')

  // a cancelled run is the operator's own stop, and an old record without a
  // finished stamp cannot prove anything new
  assert.equal(
    deriveSessionStatus({
      lastRun: { status: 'cancelled', finished: FINISHED_SEC },
      lastSeen: 0,
    }).kind,
    'read',
  )
  assert.equal(
    deriveSessionStatus({ lastRun: { status: 'completed', finished: 0 }, lastSeen: 0 }).kind,
    'read',
  )

  // live status keeps precedence over an older unread completion
  assert.equal(
    deriveSessionStatus({ liveStatus: 'running', lastRun: COMPLETED, lastSeen: 0 }).kind,
    'live',
  )
})

test('read: no runs, or malformed run input, yields the inert state', () => {
  const read = deriveSessionStatus({})
  assert.equal(read.kind, 'read')
  assert.equal(read.label, '')
  assert.equal(deriveSessionStatus({ lastRun: null, lastSeen: 5 }).kind, 'read')
})

test('run ordering: delayed equal-second siblings cannot restore an older notice', () => {
  const older = {
    run_id: 'run-a',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    status: 'completed' as const,
  }
  const newer = {
    run_id: 'run-b',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    status: 'completed' as const,
  }
  const prev = runRecordOrder(newer, 2)
  assert.equal(shouldRecordRun(prev, older, 1), false, 'an older request is ignored')
  assert.equal(shouldRecordRun(prev, older, 2), false, 'the first run in one snapshot wins the tie')
  assert.equal(shouldRecordRun(prev, older, 3), false, 'a later non-authoritative read cannot restore A')
  assert.equal(
    shouldRecordRun(prev, older, 3, true),
    true,
    'a newer authoritative newest-first snapshot may replace the projection',
  )
  assert.equal(
    shouldRecordRun(prev, newer, 2),
    true,
    'the same run may gain its terminal fields without changing identity',
  )
  assert.equal(
    shouldRecordRun(prev, { ...older, finished: FINISHED_SEC + 1 }, 3),
    true,
    'a strictly newer timestamp remains authoritative',
  )
})

test('completed cache: a newer non-authoritative equal-stamp predecessor cannot replace it', () => {
  const predecessor = {
    run_id: 'run-predecessor',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    status: 'completed' as const,
  }
  const newest = {
    run_id: 'run-newest',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    status: 'completed' as const,
  }
  const prev = runRecordOrder(newest, 2)
  assert.equal(
    shouldRecordRun(prev, predecessor, 3),
    false,
    'a later unattended predecessor read cannot steal the completed/Undo target on a tie',
  )
  assert.equal(
    shouldRecordRun(prev, predecessor, 3, true),
    true,
    'a known active run-id read may remain authoritative for completed ordering',
  )
})

test('completed cache: a local terminal read wins an equal-second predecessor tie', () => {
  const predecessor = {
    run_id: 'run-predecessor',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    status: 'completed' as const,
  }
  const localCompletion = {
    run_id: 'run-local',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    status: 'cancelled' as const,
  }
  const prev = runRecordOrder(predecessor, 2)
  assert.equal(
    shouldRecordRun(prev, localCompletion, 3),
    false,
    'an arbitrary global read must not guess completed order on an equal stamp',
  )
  assert.equal(
    shouldRecordRun(prev, localCompletion, 3, true),
    true,
    'the known terminal run-id read is authoritative for the completed/Undo cache',
  )
})

/** Minimal complete `RunRecord` for the lifecycle tests. */
function runRecord(
  over: Partial<RunRecord> & { run_id: string; session: string },
): RunRecord {
  return {
    task: 'task',
    status: 'completed',
    created: FINISHED_SEC - 20,
    started: FINISHED_SEC - 20,
    finished: FINISHED_SEC - 10,
    ...over,
  }
}

test('run-record requests: a deleted session is dropped from the caches, the notice and live runs', async () => {
  let now = FINISHED_MS
  const ledger = new RunRecordLedger({ now: () => now })
  assert.deepEqual(
    (await pollSessionList(ledger, async () => [{ name: 'deleted' }, { name: 'kept' }]))?.map(
      (session) => session.name,
    ),
    ['deleted', 'kept'],
  )

  // The shell first holds a terminal run whose dropped steering produced a notice.
  const before = ledger.beginRunRead('deleted')
  assert.equal(
    ledger.acceptRun(
      runRecord({ run_id: 'run-live', session: 'deleted', steering_dropped: 2 }),
      before,
    ).accepted,
    true,
  )
  ledger.finishRunRead(before)
  assert.match(
    String(terminalSteeringDropNotice({ lastRun: ledger.lastRuns.deleted })),
    /2 steering messages were dropped/,
  )

  // A retained global read and a scoped read are in flight when the deletion lands.
  const retainedGlobal = ledger.beginGlobalRunRead()
  const staleScoped = ledger.beginRunRead('deleted')
  ledger.deleteSession('deleted')

  assert.equal(ledger.lastRuns.deleted, undefined, 'the deleted session cache is gone')
  assert.equal(
    terminalSteeringDropNotice({ lastRun: ledger.lastRuns.deleted }),
    null,
    'a deleted session must not keep showing a drop notice',
  )
  assert.equal(ledger.tombstoneCount, 1, 'the tombstone stays while an older read can still return')

  const late = ledger.acceptRun(runRecord({ run_id: 'run-live', session: 'deleted' }), staleScoped)
  assert.equal(late.accepted, false)
  assert.equal(late.reason, 'stale-incarnation', 'a pre-delete scoped reply cannot reinsert caches')

  const folded = ledger.acceptSnapshot(
    [runRecord({ run_id: 'run-live', session: 'deleted' })],
    retainedGlobal,
  )
  assert.equal(folded?.accepted.length, 0, 'the retained record is filtered out of the projection')
  assert.equal(folded?.rejected[0]?.run_id, 'run-live')
  assert.equal(ledger.lastRuns.deleted, undefined, 'a later global poll does not re-import it')

  ledger.finishRunRead(staleScoped)
  ledger.finishRunRead(retainedGlobal)
  assert.equal(ledger.pendingReadCount, 0)

  // Once the read horizon passes the tombstone is released, but the incarnation
  // cutoff still keeps the dead incarnation's records out of the projection.
  now += RUN_READ_TIMEOUT_MS + 1
  const later = ledger.beginRunRead('deleted')
  const stale = ledger.acceptRun(runRecord({ run_id: 'run-live', session: 'deleted' }), later)
  assert.equal(stale.accepted, false)
  assert.equal(stale.reason, 'stale-record')
  ledger.finishRunRead(later)
})

test('run-record requests: the first global reply cannot create a never-observed session', async () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const firstGlobal = ledger.beginGlobalRunRead()
  await pollSessionList(ledger, async () => [{ name: 'kept' }])

  const folded = ledger.acceptSnapshot(
    [
      runRecord({ run_id: 'run-kept', session: 'kept' }),
      runRecord({ run_id: 'run-ghost', session: 'deleted' }),
    ],
    firstGlobal,
  )
  assert.deepEqual(folded?.accepted.map((run) => run.session), ['kept'])
  assert.deepEqual(folded?.rejected.map((run) => run.session), ['deleted'])
  assert.equal(
    ledger.tombstoneCount,
    0,
    'a never-observed absent name needs no tombstone; the list proof covers it',
  )
  ledger.finishRunRead(firstGlobal)

  // A list that names the session is the existence proof a later read may trust.
  const laterGlobal = ledger.beginGlobalRunRead()
  await pollSessionList(ledger, async () => [{ name: 'kept' }, { name: 'discovered' }])
  const discovered = ledger.acceptSnapshot(
    [runRecord({ run_id: 'run-new', session: 'discovered', created: FINISHED_SEC - 1 })],
    laterGlobal,
  )
  assert.equal(discovered?.accepted.length, 1)
  ledger.finishRunRead(laterGlobal)
})

test('run-record requests: a deletion tombstones the name until a proof starts a new incarnation', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['reused']), true)

  const stale = ledger.beginRunRead('reused')
  ledger.deleteSession('reused')
  assert.equal(ledger.tombstoneCount, 1)
  assert.equal(
    ledger.acceptRun(runRecord({ run_id: 'run-old', session: 'reused' }), stale).reason,
    'stale-incarnation',
  )

  // An existence proof (detail/create/run acceptance) starts the new incarnation.
  ledger.proveSession('reused')
  assert.equal(ledger.tombstoneCount, 0)
  const fresh = ledger.beginRunRead('reused')
  assert.equal(
    ledger.acceptRun(
      runRecord({ run_id: 'run-old', session: 'reused', created: FINISHED_SEC - 5 }),
      fresh,
    ).reason,
    'stale-record',
    'the dead incarnation ids and pre-delete timestamps stay filtered',
  )

  const accepted = ledger.acceptRun(
    runRecord({
      run_id: 'run-new',
      session: 'reused',
      created: FINISHED_SEC + 1,
      finished: FINISHED_SEC + 2,
      steering_dropped: 3,
    }),
    fresh,
  )
  assert.equal(accepted.accepted, true)
  assert.equal(ledger.lastRuns.reused.steering_dropped, 3)
  assert.match(
    String(terminalSteeringDropNotice({ lastRun: ledger.lastRuns.reused })),
    /3 steering messages were dropped/,
    'the new incarnation shows its own terminal notice',
  )
  assert.equal(ledger.incarnationOf('reused'), 1)
  ledger.finishRunRead(stale)
  ledger.finishRunRead(fresh)
  assert.equal(ledger.pendingReadCount, 0)
})

test('run-record requests: a recreated session supersedes pre-delete global responses', async () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['recreated']), true)

  const staleGlobal = ledger.beginGlobalRunRead()
  const live: Record<string, LiveRunState> = {
    recreated: { run_id: 'run-old', session: 'recreated', status: 'running' },
  }
  const liveRead = ledger.beginRunRead('recreated')
  assert.equal(
    ledger.acceptRun(
      runRecord({
        run_id: 'run-old',
        session: 'recreated',
        status: 'running',
        created: FINISHED_SEC - 5,
        finished: 0,
      }),
      liveRead,
    ).accepted,
    true,
  )
  ledger.finishRunRead(liveRead)

  ledger.deleteSession('recreated')
  ledger.proveSession('recreated')
  const newerGlobal = ledger.beginGlobalRunRead()
  assert.equal(newerGlobal > staleGlobal, true)
  assert.equal(
    ledger.acceptSnapshot([runRecord({ run_id: 'run-old', session: 'recreated' })], staleGlobal),
    null,
    'a pre-delete global response is superseded outright',
  )

  const retained = await pollRunSnapshot(
    ledger,
    async () => [
      runRecord({
        run_id: 'run-old',
        session: 'recreated',
        status: 'running',
        created: FINISHED_SEC - 5,
        finished: 0,
      }),
    ],
    live,
  )
  assert.deepEqual(retained?.accepted, [])
  assert.equal(retained?.rejected.length, 1)
  assert.deepEqual(retained?.views, {}, 'the old incarnation projects no queue/live row')

  const fresh = await pollRunSnapshot(
    ledger,
    async () => [
      runRecord({
        run_id: 'run-new',
        session: 'recreated',
        status: 'running',
        created: FINISHED_SEC + 1,
        finished: 0,
      }),
    ],
    retained?.live ?? live,
  )
  assert.equal(fresh?.accepted.length, 1)
  assert.deepEqual(fresh?.adopted, ['recreated'])
  assert.equal(fresh?.live.recreated?.run_id, 'run-new')
  ledger.finishRunRead(staleGlobal)
})

test('run ordering: a late terminal update of the same run survives a newer snapshot', () => {
  const running = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'running',
    created: FINISHED_SEC - 5,
    finished: 0,
  })
  const done = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC - 5,
    finished: FINISHED_SEC - 1,
  })
  assert.equal(
    shouldRecordRun(runRecordOrder(running, 5), done, 3),
    true,
    'the terminal state of the same run is not displaced by an earlier request',
  )
  assert.equal(
    shouldRecordRun(runRecordOrder(done, 5), running, 3),
    false,
    'a late running snapshot never regresses the terminal state of the same run',
  )
  assert.equal(
    shouldRecordRun(runRecordOrder(running, 5), { ...running, run_id: 'run-2' }, 3),
    false,
    'an earlier-issued reply cannot swap in a different run',
  )
})

test('run-record requests: a late terminal record reaches the shell after a newer snapshot', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const terminalRead = ledger.beginRunRead('s')
  // A newest-first snapshot issued later caches the run while it is still running.
  const snapToken = ledger.beginGlobalRunRead()
  const running = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'running',
    created: FINISHED_SEC - 5,
    finished: 0,
  })
  assert.equal(ledger.acceptSnapshot([running], snapToken)?.accepted.length, 1)
  ledger.finishRunRead(snapToken)

  // The earlier-issued terminal read now carries the finished record: the
  // shell's usage/cost/identity projection must still be written from it.
  const done = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC - 5,
    finished: FINISHED_SEC - 1,
    steering_dropped: 1,
  })
  const accepted = ledger.acceptRun(done, terminalRead)
  assert.equal(accepted.accepted, true, 'the terminal update is accepted')
  assert.equal(accepted.recordedLast, true, 'the terminal fields displace the running snapshot')
  assert.equal(ledger.lastRuns.s.steering_dropped, 1)
  assert.equal(ledger.completedRuns.s?.run_id, 'run-1', 'the completed/undo target is recorded')
  assert.equal(terminalSteeringDropNotice({ lastRun: ledger.lastRuns.s }), '1 steering message was dropped and not applied to this run.')
  ledger.finishRunRead(terminalRead)
})

test('run-record requests: an earlier-issued equal-stamp terminal record still lands after a newer snapshot', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  // The terminal read is issued first; a newest-first snapshot issued later
  // caches the same run while it is still running.
  const terminalRead = ledger.beginRunRead('s')
  const snapToken = ledger.beginGlobalRunRead()
  const running = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'running',
    created: FINISHED_SEC,
    finished: 0,
  })
  assert.equal(ledger.acceptSnapshot([running], snapToken)?.accepted.length, 1)
  ledger.finishRunRead(snapToken)

  // Both records share one backend second. The earlier-issued reply carries the
  // finished record with the authoritative usage/cost fields — the gate must let
  // it through so the shell's finalize path (the only source of `rec.cost` and
  // record usage) runs, and the cache must keep the terminal record.
  const done = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
    cost: { currency: 'USD', total: 0.25, model: 'mock' },
  })
  const accepted = ledger.acceptRun(done, terminalRead)
  assert.equal(accepted.accepted, true, 'the equal-stamp terminal tie passes the gate')
  assert.equal(accepted.recordedLast, true, 'the terminal record finalizes the newest-run cache')
  assert.equal(accepted.recordedCompleted, true, 'the completed/undo target is recorded too')
  assert.equal(ledger.lastRuns.s.status, 'completed')
  assert.equal(ledger.lastRuns.s.finished, FINISHED_SEC)
  assert.equal(ledger.completedRuns.s?.run_id, 'run-1')

  // The inverse stays refused on the same earlier-issued path: a running tie may
  // not regress the terminal projection (`shouldRecordRun` refuses the write).
  const regressed = ledger.acceptRun(running, terminalRead)
  assert.equal(regressed.recordedLast, false, 'a running tie never overwrites the terminal projection')
  assert.equal(regressed.recordedCompleted, false)
  assert.equal(ledger.lastRuns.s.status, 'completed')

  // A different run on an equal stamp is a cross-run swap, not a same-run tie.
  const swapped = ledger.acceptRun(
    runRecord({ run_id: 'run-2', session: 's', created: FINISHED_SEC, finished: FINISHED_SEC }),
    terminalRead,
  )
  assert.equal(swapped.accepted, false)
  assert.equal(swapped.reason, 'stale-order', 'an earlier-issued cross-run tie stays refused')

  // Nor can a later-issued running snapshot (equal stamp) regress it.
  const laterSnapshot = ledger.beginRunRead('s')
  const laterRunning = ledger.acceptRun(running, laterSnapshot)
  assert.equal(laterRunning.recordedLast, false)
  assert.equal(ledger.lastRuns.s.status, 'completed')
  ledger.finishRunRead(laterSnapshot)
  ledger.finishRunRead(terminalRead)
})

test('run-record requests: an older-issued reply still cannot displace a newer record', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const staleRead = ledger.beginRunRead('s')
  const snapToken = ledger.beginGlobalRunRead()
  const newer = runRecord({
    run_id: 'run-2',
    session: 's',
    created: FINISHED_SEC - 1,
    finished: FINISHED_SEC,
  })
  assert.equal(ledger.acceptSnapshot([newer], snapToken)?.accepted.length, 1)

  const older = ledger.acceptRun(
    runRecord({ run_id: 'run-1', session: 's', created: FINISHED_SEC - 5, finished: FINISHED_SEC - 4 }),
    staleRead,
  )
  assert.equal(older.accepted, false)
  assert.equal(older.reason, 'stale-order', 'an older run from an earlier read is refused')

  const staleRunning = ledger.acceptRun(
    runRecord({
      run_id: 'run-2',
      session: 's',
      status: 'running',
      created: FINISHED_SEC - 1,
      finished: 0,
    }),
    staleRead,
  )
  assert.equal(staleRunning.accepted, false)
  assert.equal(staleRunning.reason, 'stale-order', 'a running snapshot never regresses the terminal state')
  assert.equal(ledger.lastRuns.s.run_id, 'run-2')
  ledger.finishRunRead(staleRead)
})

test('run ordering: an equal-stamp running snapshot never regresses a terminal record', () => {
  const done = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const runningAgain = runRecord({
    run_id: 'run-1',
    session: 's',
    status: 'running',
    created: FINISHED_SEC,
    finished: 0,
  })
  assert.equal(
    shouldRecordRun(runRecordOrder(done, 5), runningAgain, 9),
    false,
    'a later running snapshot must not regress the terminal state of the same run',
  )
  assert.equal(
    shouldRecordRun(runRecordOrder(done, 5), runningAgain, 3),
    false,
    'an earlier-issued running tie is refused by the same status-aware rule',
  )
  assert.equal(
    shouldRecordRun(runRecordOrder(runningAgain, 5), done, 3),
    true,
    'an earlier-issued running -> terminal tie inside one backend second is accepted',
  )
  assert.equal(
    shouldRecordRun(runRecordOrder(runningAgain, 5), done, 9),
    true,
    'running to terminal within one backend second is the desired transition',
  )
  assert.equal(
    shouldRecordRun(runRecordOrder(done, 5), done, 9),
    true,
    'terminal to terminal on an equal stamp is idempotent',
  )
})

test('run-record requests: supersedeRun locks out pre-submission replies even with an empty cache', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)
  const preSubmit = ledger.beginRunRead('s')
  // a new run was accepted: cached projections drop and older replies lock out
  ledger.supersedeRun('s')
  const rejected = ledger.acceptRun(
    runRecord({ run_id: 'run-old', session: 's', created: FINISHED_SEC - 5, finished: FINISHED_SEC - 4 }),
    preSubmit,
  )
  assert.equal(rejected.accepted, false)
  assert.equal(rejected.reason, 'stale-order', 'an empty cache must not reopen the pre-submission window')
  ledger.finishRunRead(preSubmit)
})

test('workspace capture: terminal non-completed records and the cap release links', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  ledger.captureWorkspace('run-f', 'ws')
  const failedRead = ledger.beginRunRead('s')
  assert.equal(
    ledger.acceptRun(
      runRecord({
        run_id: 'run-f',
        session: 's',
        status: 'failed',
        created: FINISHED_SEC - 5,
        finished: FINISHED_SEC - 1,
      }),
      failedRead,
    ).accepted,
    true,
  )
  ledger.finishRunRead(failedRead)
  assert.equal(ledger.capturedWorkspaceCount, 0, 'a failed record releases its captured link')

  ledger.captureWorkspace('run-f', 'ws-2')
  const doneRead = ledger.beginRunRead('s')
  ledger.acceptRun(
    runRecord({
      run_id: 'run-f',
      session: 's',
      status: 'completed',
      created: FINISHED_SEC - 5,
      finished: FINISHED_SEC,
    }),
    doneRead,
    { completed: true },
  )
  ledger.finishRunRead(doneRead)
  assert.equal(ledger.completedRuns.s.workspace_id, 'ws-2', 'a recaptured link survives to the completed target')

  for (let i = 0; i < MAX_CAPTURED_WORKSPACES + 5; i += 1) {
    ledger.captureWorkspace(`cap-${i}`, `ws-${i}`)
  }
  assert.equal(
    ledger.capturedWorkspaceCount,
    MAX_CAPTURED_WORKSPACES,
    'the captured-link map is hard-capped',
  )
})

test('bounds: incarnations are capped like tombstones', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS, maxTombstones: 2 })
  for (const name of ['a', 'b', 'c', 'd']) ledger.deleteSession(name)
  assert.equal(ledger.tombstoneCount, 2, 'the tombstones keep only the newest names')
  assert.equal(ledger.incarnationOf('d'), 1, 'the newest deleted name keeps its incarnation')
  assert.equal(
    ledger.incarnationOf('a'),
    0,
    'the oldest incarnation entry was evicted with its tombstone layer',
  )
})

test('run-record requests: a re-deleted incarnation stays armed with its cutoff after eviction', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS, maxTombstones: 2 })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['x']), true)

  // Pin the tombstones so they cannot age out before the acceptance below: a
  // tombstone is releasable as soon as no older read is in flight.
  const pinned = ledger.beginGlobalRunRead()

  // delete -> recreate -> delete again. The second tombstone/cutoff layer is
  // re-inserted, so the incarnation entry must move with it; three names past
  // `maxTombstones: 2` then force the oldest layer out.
  ledger.deleteSession('x')
  ledger.proveSession('x') // recreate
  ledger.deleteSession('y')
  ledger.deleteSession('x') // delete again
  ledger.deleteSession('z')
  assert.equal(ledger.tombstoneCount, 2)
  assert.equal(
    ledger.incarnationOf('x'),
    2,
    'the incarnation entry survives while the fresh tombstone/cutoff exist',
  )
  assert.equal(ledger.incarnationOf('y'), 0, 'the oldest layer is released whole')

  const deadRun = runRecord({
    run_id: 'run-dead',
    session: 'x',
    status: 'running',
    created: FINISHED_SEC - 5,
    finished: 0,
  })

  // While the fresh tombstone exists, the dead incarnation's record is refused.
  const whileDeleted = ledger.beginRunRead('x')
  assert.equal(ledger.acceptRun(deadRun, whileDeleted).reason, 'deleted')
  ledger.finishRunRead(whileDeleted)

  // The tombstone ages out once no older read can still deliver pre-delete
  // replies, but the cutoff must keep filtering the dead incarnation's run.
  ledger.finishRunRead(pinned)
  ledger.proveSession('x') // recreate again: the tombstone clears, the cutoff stays
  const armed = ledger.beginRunRead('x')
  const stale = ledger.acceptRun(deadRun, armed)
  assert.equal(stale.accepted, false, 'the stale-record filter stays armed after the tombstone ages out')
  assert.equal(stale.reason, 'stale-record')
  assert.equal(ledger.lastRuns.x, undefined)
  ledger.finishRunRead(armed)

  // Only when the bound releases the name's cutoff+incarnation entries may the
  // filter release; from then on the name reads as a normal session again.
  ledger.deleteSession('w')
  ledger.deleteSession('v')
  assert.equal(ledger.incarnationOf('x'), 0)
  const released = ledger.beginRunRead('x')
  const accepted = ledger.acceptRun(deadRun, released)
  assert.equal(accepted.accepted, true)
  assert.equal(accepted.recordedLast, true)
  assert.equal(ledger.lastRuns.x?.run_id, 'run-dead')
  ledger.finishRunRead(released)
})

test('helpers: finishedAtMs and isRunUnread agree with the derivation', () => {
  assert.equal(runFinishedAtMs(COMPLETED), FINISHED_MS)
  assert.equal(runFinishedAtMs({ finished: 0 }), 0)
  assert.equal(runFinishedAtMs(null), 0)
  assert.equal(isRunUnread(FINISHED_MS, FINISHED_MS - 1), true)
  assert.equal(isRunUnread(FINISHED_MS, FINISHED_MS), false)
  assert.equal(isRunUnread(FINISHED_MS, null), true)
  assert.equal(isRunUnread(0, 0), false)
})

test('markSessionSeen: immutable update, clock stamped, bounded to MAX_LAST_SEEN', () => {
  const base: LastSeenMap = parseLastSeen(JSON.stringify({ a: 10 }))
  const next = markSessionSeen('a', base, 20)
  assert.notEqual(next, base)
  assert.equal(next.a, 20)
  assert.equal(base.a, 10, 'the input map was not mutated')
  assert.equal(markSessionSeen('b', next, 30).b, 30)

  // missing ids are a no-op that returns the same map
  for (const missing of [null, undefined, '', '   ']) {
    assert.equal(markSessionSeen(missing, next, 40), next)
  }

  const map: LastSeenMap = Object.create(null) as LastSeenMap
  for (let i = 0; i < MAX_LAST_SEEN; i += 1) map[`s${i}`] = i + 1
  const full = markSessionSeen('new', map, 10_000)
  assert.equal(Object.keys(full).length, MAX_LAST_SEEN)
  assert.equal(full.new, 10_000)
  assert.ok(full['s0'] === undefined, 'the oldest stamp was evicted')

  const floatNow = markSessionSeen('x', Object.create(null) as LastSeenMap, 123.9)
  assert.equal(floatNow.x, 123)
})

test('parseLastSeen: tolerant shapes, bounded entries and values', () => {
  for (const raw of [null, '', '{bad json', 'null', '[]', '"seen"', '42']) {
    assert.deepEqual({ ...parseLastSeen(raw) }, {}, `payload ${raw}`)
  }

  const parsed = parseLastSeen(
    JSON.stringify({
      ok: 12,
      zero: 0,
      negative: -1,
      text: 'not a number',
      nan: Number.NaN,
      nil: null,
      '': 5,
    }),
  )
  assert.deepEqual({ ...parsed }, { ok: 12 })

  // oversized stored maps are bounded on read too
  const stored: Record<string, number> = {}
  for (let i = 0; i < MAX_LAST_SEEN + 10; i += 1) stored[`s${i}`] = i + 1
  const bounded = parseLastSeen(JSON.stringify(stored))
  assert.equal(Object.keys(bounded).length, MAX_LAST_SEEN)
  assert.ok(bounded['s0'] === undefined, 'the oldest entries are outside the cap')
  assert.ok(bounded[`s${MAX_LAST_SEEN + 9}`] !== undefined)
})

test('pruneLastSeen: drops departed sessions, keeps the same map when unchanged', () => {
  const map = parseLastSeen(JSON.stringify({ a: 1, b: 2 }))
  assert.equal(pruneLastSeen(map, ['a', 'b', 'c']), map, 'no write when nothing is pruned')

  const pruned = pruneLastSeen(map, ['b'])
  assert.deepEqual({ ...pruned }, { b: 2 })
  assert.deepEqual({ ...map }, { a: 1, b: 2 }, 'the input map was not mutated')
})

test('persistence: roundtrip under the versioned key, bounded, fail-soft', () => {
  const storage = new MemoryStorage()
  const map = markSessionSeen('session-a', Object.create(null) as LastSeenMap, 1_000)
  saveLastSeen(map, { storage })
  assert.equal(storage.getItem(SESSION_SEEN_STORAGE_KEY) !== null, true)
  assert.equal(loadLastSeen({ storage })['session-a'], 1_000)

  saveLastSeen(Object.create(null) as LastSeenMap, { storage })
  assert.equal(storage.getItem(SESSION_SEEN_STORAGE_KEY), null, 'an empty map drops the key')

  // blocked storage never throws and yields nothing
  const blocked = new ThrowingStorage()
  assert.doesNotThrow(() => saveLastSeen(map, { storage: blocked }))
  assert.deepEqual({ ...loadLastSeen({ storage: blocked }) }, {})
  assert.deepEqual({ ...loadLastSeen({ storage: null }) }, {})

  // no window under plain node: the default backend is simply absent
  assert.doesNotThrow(() => saveLastSeen(map))
  assert.deepEqual({ ...loadLastSeen() }, {})

  storage.setItem(SESSION_SEEN_STORAGE_KEY, '{"broken":')
  assert.deepEqual({ ...loadLastSeen({ storage }) }, {})
})

test('terminal projections: helper is the truth table for newest-run writes', () => {
  const base = {
    accepted: true,
    recordedLast: false,
    recordedCompleted: false,
    reason: 'ok' as const,
  }
  assert.equal(shouldApplyTerminalProjections({ ...base, accepted: false, reason: 'deleted' }), false)
  assert.equal(shouldApplyTerminalProjections(base), false, 'accepted but superseded writes nothing')
  assert.equal(shouldApplyTerminalProjections({ ...base, recordedLast: true }), true)
  assert.equal(shouldApplyTerminalProjections({ ...base, recordedCompleted: true }), true)
  assert.equal(
    shouldApplyTerminalProjections({ ...base, recordedLast: true, recordedCompleted: true }),
    true,
  )
})

test('terminal projections: an accepted-but-superseded same-second record must not write projections', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  // Newer completed record establishes the newest/completed projections.
  const newerRead = ledger.beginRunRead('s')
  const newer = runRecord({
    run_id: 'run-newer',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const newerAccepted = ledger.acceptRun(newer, newerRead, { newest: true, completed: true })
  assert.equal(newerAccepted.accepted, true)
  assert.equal(newerAccepted.recordedLast, true)
  assert.equal(newerAccepted.recordedCompleted, true)
  ledger.finishRunRead(newerRead)

  // Older same-session terminal record, same created second, arrives on a newer
  // token but is not an authoritative newest/completed read: the gate accepts it,
  // the ordering refuses both projections, so the helper must block writes.
  const olderRead = ledger.beginRunRead('s')
  const older = runRecord({
    run_id: 'run-older',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const olderAccepted = ledger.acceptRun(older, olderRead)
  assert.equal(olderAccepted.accepted, true)
  assert.equal(olderAccepted.recordedLast, false)
  assert.equal(olderAccepted.recordedCompleted, false)
  assert.equal(shouldApplyTerminalProjections(olderAccepted), false)
  ledger.finishRunRead(olderRead)
})

// App.vue has no component harness in web/tests; these cases cover the pure
// ledger/helper contract that refreshUsageForSession and syncRunOutcome gate on.
test('terminal projections: refreshUsageForSession shape records authoritative completed hint', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const firstRead = ledger.beginRunRead('s')
  const first = runRecord({
    run_id: 'run-a',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const firstAccepted = ledger.acceptRun(first, firstRead, { completed: true })
  assert.equal(firstAccepted.accepted, true)
  assert.equal(shouldApplyTerminalProjections(firstAccepted), true)
  ledger.finishRunRead(firstRead)

  // Same-second completed record on a later token with the completed hint is
  // authoritative for the completed/undo projection: the helper stays true so
  // refreshUsageForSession may write newest-run projections.
  const secondRead = ledger.beginRunRead('s')
  const second = runRecord({
    run_id: 'run-b',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const secondAccepted = ledger.acceptRun(second, secondRead, { completed: true })
  assert.equal(secondAccepted.accepted, true)
  assert.equal(secondAccepted.recordedCompleted, true)
  assert.equal(shouldApplyTerminalProjections(secondAccepted), true)
  ledger.finishRunRead(secondRead)
})

test('terminal projections: syncRunOutcome shape records authoritative newest/completed hints', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const firstRead = ledger.beginRunRead('s')
  const first = runRecord({
    run_id: 'run-a',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const firstAccepted = ledger.acceptRun(first, firstRead, { newest: true, completed: true })
  assert.equal(firstAccepted.accepted, true)
  assert.equal(firstAccepted.recordedLast, true)
  assert.equal(firstAccepted.recordedCompleted, true)
  assert.equal(shouldApplyTerminalProjections(firstAccepted), true)
  ledger.finishRunRead(firstRead)

  // A same-second record accepted on a later token with the newest/completed
  // hints is still recorded: syncRunOutcome may write error/retry projections.
  const secondRead = ledger.beginRunRead('s')
  const second = runRecord({
    run_id: 'run-b',
    session: 's',
    status: 'failed',
    error: 'boom',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const secondAccepted = ledger.acceptRun(second, secondRead, { newest: true, completed: false })
  assert.equal(secondAccepted.accepted, true)
  assert.equal(secondAccepted.recordedLast, true)
  assert.equal(secondAccepted.recordedCompleted, false)
  assert.equal(shouldApplyTerminalProjections(secondAccepted), true)
  ledger.finishRunRead(secondRead)
})

test('terminal projections: accepted-but-superseded sync/refresh replies write nothing', () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const newestRead = ledger.beginRunRead('s')
  const newest = runRecord({
    run_id: 'run-newest',
    session: 's',
    status: 'completed',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  assert.equal(
    shouldApplyTerminalProjections(
      ledger.acceptRun(newest, newestRead, { newest: true, completed: true }),
    ),
    true,
  )
  ledger.finishRunRead(newestRead)

  // A later non-authoritative reply is accepted by the ledger but records
  // neither newest nor completed projection; refreshUsageForSession and
  // syncRunOutcome must leave the current display untouched.
  const staleRead = ledger.beginRunRead('s')
  const stale = runRecord({
    run_id: 'run-stale',
    session: 's',
    status: 'failed',
    error: 'stale',
    created: FINISHED_SEC,
    finished: FINISHED_SEC,
  })
  const staleAccepted = ledger.acceptRun(stale, staleRead)
  assert.equal(staleAccepted.accepted, true)
  assert.equal(staleAccepted.recordedLast, false)
  assert.equal(staleAccepted.recordedCompleted, false)
  assert.equal(shouldApplyTerminalProjections(staleAccepted), false)
  ledger.finishRunRead(staleRead)
})

test('run-record requests: an expired pending read is rejected and releases its slot', () => {
  let now = FINISHED_MS
  const ledger = new RunRecordLedger({ now: () => now, maxPendingReads: 2 })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const expired = ledger.beginRunRead('s')
  assert.equal(ledger.pendingReadCount, 1)
  now += RUN_READ_TIMEOUT_MS + 1

  const result = ledger.acceptRun(
    runRecord({ run_id: 'run-1', session: 's', status: 'completed' }),
    expired,
  )
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'expired-read')
  assert.equal(ledger.pendingReadCount, 0, 'the expired slot was released')

  // A read issued after expiry still works normally.
  const fresh = ledger.beginRunRead('s')
  const ok = ledger.acceptRun(
    runRecord({ run_id: 'run-1', session: 's', status: 'completed' }),
    fresh,
  )
  assert.equal(ok.accepted, true)
  ledger.finishRunRead(fresh)
})

test('run-record requests: a cross-tab delete drops caches and rejects late records', async () => {
  const ledger = new RunRecordLedger({ now: () => FINISHED_MS })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s', 'kept']), true)

  const read = ledger.beginRunRead('s')
  assert.equal(
    ledger.acceptRun(
      runRecord({ run_id: 'run-1', session: 's', status: 'completed', steering_dropped: 1 }),
      read,
    ).accepted,
    true,
  )
  ledger.finishRunRead(read)
  assert.equal(ledger.lastRuns.s?.run_id, 'run-1')

  // Another tab deleted the session: the next authoritative list omits it.
  const nextList = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(nextList, ['kept']), true)
  assert.equal(ledger.lastRuns.s, undefined, 'deleted session cache is dropped')
  assert.equal(ledger.completedRuns.s, undefined)
  assert.equal(terminalSteeringDropNotice({ lastRun: ledger.lastRuns.s }), null)

  // A late record arriving after the cross-tab deletion must not resurrect it.
  const late = ledger.beginRunRead('s')
  const rejected = ledger.acceptRun(
    runRecord({ run_id: 'run-1', session: 's', status: 'completed', steering_dropped: 1 }),
    late,
  )
  assert.equal(rejected.accepted, false)
  assert.ok(
    rejected.reason === 'deleted' ||
      rejected.reason === 'stale-incarnation' ||
      rejected.reason === 'stale-record',
    `expected a deletion rejection, got ${rejected.reason}`,
  )
  ledger.finishRunRead(late)
  assert.equal(ledger.lastRuns.s, undefined, 'the late record did not resurrect the session')
})

test('run-record requests: same-second cutoff filters a recreated name with an older or same-second created', () => {
  let now = FINISHED_MS
  const ledger = new RunRecordLedger({ now: () => now })
  const listToken = ledger.beginSessionList()
  assert.equal(ledger.commitSessionList(listToken, ['s']), true)

  const seed = ledger.beginRunRead('s')
  ledger.acceptRun(
    runRecord({ run_id: 'run-old', session: 's', created: FINISHED_SEC - 10, finished: FINISHED_SEC - 5 }),
    seed,
  )
  ledger.finishRunRead(seed)

  ledger.deleteSession('s')
  ledger.proveSession('s')

  const read = ledger.beginRunRead('s')
  // Same-second as deletion: ambiguous, must not resurrect the dead incarnation.
  const sameSecond = ledger.acceptRun(
    runRecord({
      run_id: 'run-unknown-same-second',
      session: 's',
      status: 'completed',
      created: FINISHED_SEC,
      finished: FINISHED_SEC,
    }),
    read,
  )
  assert.equal(sameSecond.accepted, false)
  assert.equal(sameSecond.reason, 'stale-record')

  // Older than deletion: clearly stale.
  const older = ledger.acceptRun(
    runRecord({
      run_id: 'run-unknown-older',
      session: 's',
      status: 'completed',
      created: FINISHED_SEC - 1,
      finished: FINISHED_SEC - 1,
    }),
    read,
  )
  assert.equal(older.accepted, false)
  assert.equal(older.reason, 'stale-record')

  // A genuinely new run created after the deletion second is accepted.
  const fresh = ledger.acceptRun(
    runRecord({
      run_id: 'run-new',
      session: 's',
      status: 'completed',
      created: FINISHED_SEC + 1,
      finished: FINISHED_SEC + 2,
    }),
    read,
  )
  assert.equal(fresh.accepted, true)
  assert.equal(ledger.lastRuns.s?.run_id, 'run-new')
  ledger.finishRunRead(read)
})
