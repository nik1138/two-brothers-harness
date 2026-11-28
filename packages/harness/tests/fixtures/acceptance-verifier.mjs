import process from "node:process";

const mode = process.argv[2];
if (mode !== "pass" && mode !== "fail") {
  process.stderr.write("usage: acceptance-verifier.mjs <pass|fail>\n");
  process.exit(2);
}

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
if (
  input === null ||
  typeof input !== "object" ||
  typeof input.task !== "string" ||
  !Array.isArray(input.criteria) ||
  input.criteria.length === 0 ||
  input.criteria.some((criterion) => typeof criterion !== "string" || criterion.trim() === "") ||
  input.delegation === null ||
  typeof input.delegation !== "object" ||
  input.deliverable === null ||
  typeof input.deliverable !== "object"
) {
  throw new Error("invalid verifier input");
}

const status = mode === "pass" ? "passed" : "failed";
process.stdout.write(
  JSON.stringify({
    status,
    checks: input.criteria.map((_, criterionIndex) => ({
      criterionIndex,
      status,
      evidence:
        mode === "pass"
          ? `fixture observed criterion ${criterionIndex}`
          : `missing artifact for criterion ${criterionIndex}`,
    })),
    ...(mode === "fail" ? { reason: "missing artifact" } : {}),
  }),
);
