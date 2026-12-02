// Focused projection tests for src/chat.ts — run with:
//   node --test tests/chat.test.ts        (from web/, Node >= 22.6 type stripping)
// The module is dependency-free at runtime (type-only imports), so plain
// node:test works without the Vite toolchain.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AUTO_ROUTE_PREFIX,
  COMPACTION_SUMMARY_PREFIX,
  COMPACTION_SUMMARY_SUFFIX,
  SPEAKER_LABELS,
  appendEnvelope,
  compactionSummaryBody,
  currentChatItems,
  isAutoRouteText,
  isCompactionSummaryText,
  isRepairRequestText,
  parseAutoRouteText,
  STEERING_PREFIX,
  resetChatProjection,
  speakerActivityLabel,
  speakerInitial,
  speakerLabel,
  speakerOf,
  taskOf,
  type ChatGroup,
  type ChatItem,
} from '../src/chat.ts'
import type { Envelope } from '../src/types.ts'

const REPAIR_TEXT = [
  '[[REPAIR_REQUEST]]',
  'Your previous reply did not match the required consult payload schema.',
  'Issues: path/ask: Required',
  'Reply again with the complete consult payload as a single fenced ```json block and nothing else.',
  '[[/REPAIR_REQUEST]]',
].join('\n')

/** The envelope `compaction.ts` rewrites a compacted session with. */
const COMPACTION_TEXT = `${COMPACTION_SUMMARY_PREFIX}Goal: migrate Redis to Valkey.\nDecisions: keep the API stable; add tests first.${COMPACTION_SUMMARY_SUFFIX}`

function env(seq: number, text: string): Envelope {
  return {
    v: 1,
    id: `e${seq}`,
    seq,
    ts: '2026-11-04T00:00:00Z',
    from: 'user',
    to: 'senior',
    kind: 'message',
    payload: { text },
  } as unknown as Envelope
}

test('projection: operator steering strips the marker and marks the bubble', () => {
  resetChatProjection()
  appendEnvelope(env(1, `${STEERING_PREFIX}apply this at the next step`))
  const items = currentChatItems()
  const groups = items.filter((item): item is Extract<ChatItem, { type: 'group' }> => item.type === 'group')
  assert.equal(groups.length, 1)
  const message = groups[0]?.group.messages[0]
  assert.equal(message?.body, 'apply this at the next step')
  assert.equal(message?.steered, true, 'steering envelope is marked as a steer')
  assert.ok(
    !JSON.stringify(items).includes('[[OPERATOR STEER]]'),
    'raw steering marker never reaches the projection',
  )

  // A marker merely mentioned inside operator speech is not a steer envelope.
  resetChatProjection()
  appendEnvelope(env(2, `note: ${STEERING_PREFIX} is a marker`))
  const plain = currentChatItems().filter(
    (item): item is Extract<ChatItem, { type: 'group' }> => item.type === 'group',
  )[0]?.group.messages[0]
  assert.equal(plain?.steered, undefined)
  assert.equal(plain?.body, `note: ${STEERING_PREFIX} is a marker`)
})

test('isRepairRequestText: anchored on the generated envelope structure', () => {
  assert.equal(isRepairRequestText(REPAIR_TEXT), true)
  assert.equal(isRepairRequestText(`  ${REPAIR_TEXT}\n`), true, 'surrounding whitespace tolerated')
  // operator speech merely mentioning the marker is NOT a repair envelope
  assert.equal(
    isRepairRequestText('please wrap it in [[REPAIR_REQUEST]] markers'),
    false,
  )
  assert.equal(
    isRepairRequestText('the log said [[REPAIR_REQUEST]] then failed'),
    false,
  )
  // half-anchored text is not an envelope either
  assert.equal(
    isRepairRequestText(`[[REPAIR_REQUEST]]\nno closing marker`),
    false,
  )
  assert.equal(isRepairRequestText(null), false)
  assert.equal(isRepairRequestText(42), false)
  assert.equal(isRepairRequestText(undefined), false)
})

test('projection: a generated repair envelope becomes a neutral system activity', () => {
  resetChatProjection([])
  appendEnvelope(env(1, 'do the thing'))
  appendEnvelope(env(2, REPAIR_TEXT))
  const items: ChatItem[] = currentChatItems()
  const repair = items.find((item) => item.type === 'system')
  assert.ok(repair, 'repair envelope projected as system activity')
  if (repair?.type === 'system') {
    assert.equal(repair.activity.label, 'Reply format repair')
    assert.match(repair.activity.body ?? '', /sent again/)
    assert.ok(!(repair.activity.body ?? '').includes('[[REPAIR_REQUEST]]'))
  }
  // an operator message containing the marker text stays operator speech
  resetChatProjection([])
  appendEnvelope(env(1, 'operator note about [[REPAIR_REQUEST]] markers'))
  const kept = currentChatItems()
  assert.ok(
    kept.some((item) => item.type === 'group' && item.group.author === 'operator'),
    'operator message with marker mention stays a chat group',
  )
  assert.ok(!kept.some((item) => item.type === 'system'), 'no system activity fabricated')
})

test('taskOf: skips repair envelopes but keeps the first real operator task', () => {
  assert.equal(taskOf([env(1, REPAIR_TEXT), env(2, 'real task here')]), 'real task here')
  assert.equal(taskOf([env(1, 'first task'), env(2, REPAIR_TEXT)]), 'first task')
})

test('speaker labels: the operator reads as "You"; live announcements stay grammatical', () => {
  assert.equal(speakerOf('user'), 'operator')
  assert.equal(SPEAKER_LABELS.operator, 'You')
  assert.equal(speakerLabel('operator'), 'You')
  assert.equal(speakerLabel('senior'), 'Senior')
  assert.equal(speakerLabel('junior'), 'Junior')
  assert.equal(speakerInitial('operator'), 'Y', 'avatar mark follows the visible label')
  assert.equal(speakerInitial('senior'), 'S')
  assert.equal(speakerInitial('junior'), 'J')
  // operator cannot stream today, but the phrase must still be grammatical
  assert.equal(speakerActivityLabel('operator', 'thinking'), 'You are thinking')
  assert.equal(speakerActivityLabel('operator', 'responding'), 'You are responding')
  assert.equal(speakerActivityLabel('senior', 'thinking'), 'Senior is thinking')
  assert.equal(speakerActivityLabel('junior', 'responding'), 'Junior is responding')
})

// -- compaction summary projection -------------------------------------------

test('compaction markers mirror the harness and are anchored, not operator speech', () => {
  // The constants are mirrored byte-for-byte from
  // packages/harness/src/compaction.ts (web cannot import package sources).
  assert.equal(
    COMPACTION_SUMMARY_PREFIX,
    'The conversation history before this point was compacted into the following summary:\n\n<summary>\n',
  )
  assert.equal(COMPACTION_SUMMARY_SUFFIX, '\n</summary>')

  assert.equal(isCompactionSummaryText(COMPACTION_TEXT), true)
  // operator speech merely mentioning the markers stays operator speech
  assert.equal(isCompactionSummaryText('please write a <summary> of it'), false)
  assert.equal(isCompactionSummaryText(`note: ${COMPACTION_SUMMARY_PREFIX}`), false)
  assert.equal(isCompactionSummaryText(null), false)
  assert.equal(isCompactionSummaryText(42), false)

  // body extraction strips the markers and trims
  assert.equal(
    compactionSummaryBody(COMPACTION_TEXT),
    'Goal: migrate Redis to Valkey.\nDecisions: keep the API stable; add tests first.',
  )
  assert.equal(compactionSummaryBody('not a summary'), '')
})

test('projection: a compaction summary becomes a neutral "Context compacted" activity', () => {
  resetChatProjection([])
  appendEnvelope(env(1, 'do the thing'))
  appendEnvelope(env(2, COMPACTION_TEXT))
  const items: ChatItem[] = currentChatItems()
  const system = items.find((item) => item.type === 'system')
  assert.ok(system, 'compaction envelope projected as a system activity')
  if (system?.type === 'system') {
    assert.equal(system.activity.label, 'Context compacted')
    assert.equal(system.activity.quiet, true, 'internal context row (excluded from find)')
    assert.match(system.activity.body ?? '', /migrate Redis to Valkey/)
    assert.ok(
      !(system.activity.body ?? '').includes('<summary>'),
      'raw markers never reach the transcript',
    )
  }
  // the summary is not operator speech: the earlier task is the only operator group
  const operatorGroups = items.filter(
    (item) => item.type === 'group' && item.group.author === 'operator',
  )
  assert.equal(operatorGroups.length, 1)
  if (operatorGroups[0]?.type === 'group') {
    assert.notEqual(operatorGroups[0].group.messages[0]?.body, COMPACTION_TEXT)
  }
  // the task line skips internal context envelopes
  assert.equal(taskOf([env(1, COMPACTION_TEXT), env(2, 'real task')]), 'real task')
  assert.equal(taskOf([env(1, 'real task'), env(2, COMPACTION_TEXT)]), 'real task')
})

test('projection: long compaction summaries are clipped, not rendered unbounded', () => {
  const long = 'x'.repeat(12_000)
  const text = `${COMPACTION_SUMMARY_PREFIX}${long}${COMPACTION_SUMMARY_SUFFIX}`
  const body = compactionSummaryBody(text)
  assert.ok(body.length < long.length)
  assert.match(body, /… \[summary clipped\]$/)
  assert.ok(body.startsWith('x'))
})

// -- auto-mode routing marker projection --------------------------------------

const AUTO_ROUTE_TEXT = '[[AUTO ROUTE]] solo — I can answer this from knowledge'
const AUTO_ROUTE_DOWNGRADE_TEXT =
  '[[AUTO ROUTE]] consult — downgraded from work (no workspace bound): files must change'

test('auto-route marker mirrors the harness and is anchored, not operator speech', () => {
  // Mirrored byte-for-byte from packages/harness/src/harness.ts AUTO_ROUTE_PREFIX.
  assert.equal(AUTO_ROUTE_PREFIX, '[[AUTO ROUTE]] ')
  assert.equal(isAutoRouteText(AUTO_ROUTE_TEXT), true)
  assert.equal(isAutoRouteText('please use the [[AUTO ROUTE]] marker'), false)
  assert.equal(isAutoRouteText('note: [[AUTO ROUTE]] solo — x'), false)
  assert.equal(isAutoRouteText(null), false)
  assert.equal(isAutoRouteText(42), false)
})

test('parseAutoRouteText: route, reason and the G1 downgrade prefix', () => {
  assert.deepEqual(parseAutoRouteText(AUTO_ROUTE_TEXT), {
    route: 'solo',
    reason: 'I can answer this from knowledge',
    downgraded: false,
  })
  assert.deepEqual(parseAutoRouteText(AUTO_ROUTE_DOWNGRADE_TEXT), {
    route: 'consult',
    reason: 'files must change',
    downgraded: true,
  })
  assert.equal(parseAutoRouteText('[[AUTO ROUTE]] bogus — x'), null, 'unknown route is not faked')
  assert.equal(parseAutoRouteText('[[AUTO ROUTE]] no separator'), null)
  assert.equal(parseAutoRouteText('not a marker'), null)
})

test('projection: the route marker becomes a neutral "Auto · Senior chose …" activity', () => {
  resetChatProjection([])
  appendEnvelope(env(1, 'do the thing'))
  appendEnvelope(env(2, AUTO_ROUTE_TEXT))
  const items: ChatItem[] = currentChatItems()
  const system = items.find((item) => item.type === 'system')
  assert.ok(system, 'route marker projected as a system activity')
  if (system?.type === 'system') {
    assert.equal(system.activity.label, 'Auto · Senior chose solo')
    assert.equal(system.activity.body, 'I can answer this from knowledge')
    assert.equal(system.activity.quiet, true)
    assert.ok(!(system.activity.body ?? '').includes('[[AUTO ROUTE]]'))
  }
  // the marker is not operator speech: the task is the only operator group
  const operatorGroups = items.filter(
    (item) => item.type === 'group' && item.group.author === 'operator',
  )
  assert.equal(operatorGroups.length, 1)
  // the title derivation skips the marker
  assert.equal(taskOf([env(1, AUTO_ROUTE_TEXT), env(2, 'real task')]), 'real task')
  assert.equal(taskOf([env(1, 'real task'), env(2, AUTO_ROUTE_TEXT)]), 'real task')
})

test('projection: a G1 downgrade renders the honest work-unavailable wording', () => {
  resetChatProjection([])
  appendEnvelope(env(1, 'change the files'))
  appendEnvelope(env(2, AUTO_ROUTE_DOWNGRADE_TEXT))
  const items: ChatItem[] = currentChatItems()
  const system = items.find((item) => item.type === 'system')
  assert.ok(system)
  if (system?.type === 'system') {
    assert.equal(
      system.activity.label,
      'Auto · Senior chose consult (work unavailable: no workspace bound)',
    )
    assert.equal(system.activity.body, 'files must change')
  }
})

test('projection: the solo decision envelope keeps the highlighted decision row', () => {
  resetChatProjection([])
  appendEnvelope(env(1, 'do the thing'))
  appendEnvelope(env(2, AUTO_ROUTE_TEXT))
  appendEnvelope({
    v: 1,
    id: 'e3',
    seq: 3,
    ts: '2026-11-04T00:00:01Z',
    from: 'senior',
    to: 'user',
    kind: 'decision',
    payload: { decision: 'Use dual-write.', rationale: 'r', confidence: 0.8, dissent: null, accepted_proposals: [] },
  } as unknown as Envelope)
  const items: ChatItem[] = currentChatItems()
  const decisionGroup = items.find(
    (item) => item.type === 'group' && item.group.messages.some((message) => message.highlight),
  )
  assert.ok(decisionGroup, 'the solo decision renders through the existing decision case')
  // no junior rows exist on a solo transcript
  assert.ok(
    !items.some((item) => item.type === 'group' && item.group.author === 'junior'),
    'no junior rows on a solo run',
  )
})

// -- grouping + the header chips it feeds -------------------------------------

/** One envelope between two roles at an explicit time (grouping reads `ts`). */
function msg(
  seq: number,
  from: Envelope['from'],
  to: Envelope['to'],
  kind: Envelope['kind'],
  ts: string,
  payload: Record<string, unknown>,
): Envelope {
  return { v: 1, id: `m${seq}`, seq, ts, from, to, kind, payload } as unknown as Envelope
}

function groupsOf(items: ChatItem[]): ChatGroup[] {
  const out: ChatGroup[] = []
  for (const item of items) if (item.type === 'group') out.push(item.group)
  return out
}

const T0 = '2026-11-04T00:00:00Z'
const T_PLUS_1_MIN = '2026-11-04T00:01:00Z'
const T_PLUS_11_MIN = '2026-11-04T00:11:00Z'

test('projection: a decision always starts its own group', () => {
  resetChatProjection([])
  // a review and a decision from the same speaker one minute apart: without
  // the rule the decision would extend the review group and lose its header.
  appendEnvelope(
    msg(1, 'senior', 'user', 'review', T0, { verdict: 'accept', notes: 'Looks fine.', points: [] }),
  )
  appendEnvelope(
    msg(2, 'senior', 'user', 'decision', T_PLUS_1_MIN, {
      decision: 'Ship it.',
      rationale: 'r',
      confidence: 0.9,
      dissent: null,
      accepted_proposals: [],
    }),
  )
  const groups = groupsOf(currentChatItems())
  assert.equal(groups.length, 2, 'the decision must not extend the review group')
  assert.equal(groups[0]?.messages.length, 1, 'the review keeps its own group')
  const decisionGroup = groups[1]
  assert.ok(decisionGroup, 'the decision group exists')
  assert.equal(decisionGroup.messages.length, 1, 'the decision group carries exactly the decision')
  assert.equal(decisionGroup.messages[0]?.kind, 'decision')
  assert.equal(decisionGroup.messages[0]?.highlight, true)
  assert.equal(decisionGroup.messages[0]?.body, 'Ship it.')
  assert.equal(decisionGroup.startTs, T_PLUS_1_MIN, 'the split header carries the decision time')
})

test('projection: the first message drives the group header chips', () => {
  resetChatProjection([])
  appendEnvelope(
    msg(1, 'senior', 'user', 'review', T0, { verdict: 'accept', notes: 'First pass.', points: [] }),
  )
  appendEnvelope(
    msg(2, 'senior', 'user', 'review', T_PLUS_1_MIN, { verdict: 'accept', notes: 'Second pass.', points: [] }),
  )
  const [reviewGroup] = groupsOf(currentChatItems())
  assert.ok(reviewGroup, 'the two reviews group together')
  assert.equal(reviewGroup.messages.length, 2, 'reviews without a decision keep grouping')
  // ChatView renders these header chips from messages[0]; continuation rows
  // keep their own meta row.
  assert.equal(reviewGroup.messages[0]?.kind, 'review', 'kind chip text')
  assert.equal(reviewGroup.messages[0]?.verdict, 'accept', 'verdict chip text')

  resetChatProjection([])
  appendEnvelope(
    msg(1, 'senior', 'user', 'decision', T0, {
      decision: 'Proceed.',
      rationale: 'r',
      accepted_proposals: [],
    }),
  )
  const [decisionGroup] = groupsOf(currentChatItems())
  assert.ok(decisionGroup)
  assert.equal(decisionGroup.messages[0]?.kind, 'decision', 'decision header chip text')
  assert.equal(decisionGroup.messages[0]?.verdict, null, 'decisions carry no verdict chip')
})

test('projection: non-decision grouping keeps the gap and order rules', () => {
  resetChatProjection([])
  appendEnvelope(msg(1, 'junior', 'senior', 'deliverable', T0, { result: 'done' }))
  appendEnvelope(msg(2, 'junior', 'senior', 'deliverable', T_PLUS_1_MIN, { result: 'more' }))
  let groups = groupsOf(currentChatItems())
  assert.equal(groups.length, 1, 'same speaker, recipient and gap still group')
  assert.equal(groups[0]?.messages.length, 2)

  // beyond GROUP_GAP_MS (10 min) a same-speaker message opens a new group
  appendEnvelope(msg(3, 'junior', 'senior', 'deliverable', T_PLUS_11_MIN, { result: 'later' }))
  groups = groupsOf(currentChatItems())
  assert.equal(groups.length, 2, 'the 10-minute gap still splits groups')
  assert.equal(groups[1]?.messages.length, 1)

  // a different recipient never joins the open group
  appendEnvelope(msg(4, 'junior', 'user', 'deliverable', T_PLUS_11_MIN, { result: 'to operator' }))
  groups = groupsOf(currentChatItems())
  assert.equal(groups.length, 3, 'a recipient change still splits groups')
})
