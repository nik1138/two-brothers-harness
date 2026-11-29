let input = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) input += chunk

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
