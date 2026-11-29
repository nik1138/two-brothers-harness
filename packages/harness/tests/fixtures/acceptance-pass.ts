import { fileURLToPath } from "node:url";

import type { AcceptanceReport, AcceptanceVerifierInput } from "../../src/acceptance.ts";

export const PASS_ACCEPTANCE_COMMAND = [
  process.execPath,
  fileURLToPath(new URL("./acceptance-verifier.mjs", import.meta.url)),
  "pass",
];

export function passingAcceptance(input: AcceptanceVerifierInput): AcceptanceReport {
  return {
    status: "passed",
    checks: input.criteria.map((_, criterionIndex) => ({
      criterionIndex,
      status: "passed",
      evidence: `fixture observed criterion ${criterionIndex}`,
    })),
  };
}
