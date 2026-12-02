// Delayed executable-acceptance fixture (hermetic E2E support).
//
// Same contract as `acceptance-pass.mjs` — read the acceptance input from
// stdin and report every criterion as passed — but holds the acceptance gate
// open for an explicit, bounded delay first. The `queue-run-next` scenario uses
// it to keep a mock-provider work run `running` long enough to queue tasks
// behind it deterministically: the built-in mock provider finishes a whole run
// between two animation frames, so there would otherwise be no window in which
// two same-session runs wait behind an active one.
//
// argv: <delay-ms> (clamped to 0..60000; default 0 = same as acceptance-pass)
let input = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) input += chunk

const requested = Number.parseInt(process.argv[2] ?? '', 10)
const delayMs = Number.isFinite(requested) ? Math.min(Math.max(requested, 0), 60_000) : 0
if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))

const { criteria } = JSON.parse(input)
process.stdout.write(
  JSON.stringify({
    status: 'passed',
    checks: criteria.map((_, criterionIndex) => ({
      criterionIndex,
      status: 'passed',
      evidence: `acceptance fixture passed criterion ${criterionIndex}`,
    })),
  }) + '\n',
)
