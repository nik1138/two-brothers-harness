/**
 * Pure run-cost projection helpers extracted from `server.ts` (BE-R3). These
 * map the shared cost-estimation rules onto the server's run-record shapes and
 * have no dependency on server state.
 */

import { estimateRoleCostsFromSplit, estimateRunCostFromUsage } from "./cost.ts";
import { roleProviderKind, type UsageTotals } from "./provider.ts";
import type { Config } from "./config.ts";
import type { UsageByRole } from "./runevents.ts";
import type { RoleEndpoints, RunCost, RunCostByRole } from "./runtime.ts";

/**
 * Estimate one run's USD cost from its merged usage, or `null` when the run
 * cannot be attributed honestly. The same-model/same-family policy lives in
 * `cost.ts::estimateRunCostFromUsage`, shared with the CLI and TUI so the three
 * surfaces can never disagree about a cached run; the returned `model` is the
 * price-table row the id resolved to (e.g. `gpt-4o-2024-08-06` → `gpt-4o`).
 */
export function estimateRecordCost(
  cfg: Config,
  endpoints: RoleEndpoints | undefined,
  usage: UsageTotals | undefined,
): RunCost | null {
  if (usage === undefined) return null;
  const estimate = estimateRunCostFromUsage({
    seniorModel: endpoints?.senior.model || cfg.seniorModel || "",
    juniorModel: endpoints?.junior.model || cfg.juniorModel || "",
    seniorFamily: roleProviderKind(cfg, endpoints?.senior, "senior"),
    juniorFamily: roleProviderKind(cfg, endpoints?.junior, "junior"),
    usage,
  });
  if (estimate === null) return null;
  return { currency: "USD", total: estimate.totalCost, model: estimate.model };
}

/**
 * Project the shared per-role estimate (`cost.ts::estimateRoleCostsFromSplit`)
 * onto the run record's additive `cost_by_role` shape, or null when no half is
 * priced. The rule lives in `cost.ts` so the TUI's status panel and this
 * record can never disagree; the web reads this projection because it has no
 * price table. A half stays null (unknown) for a role that measured no call,
 * carries no model identity, or resolves to no price row.
 */
export function estimateRecordCostByRole(split: UsageByRole | null | undefined): RunCostByRole | null {
  const costs = estimateRoleCostsFromSplit(split);
  if (costs === null) return null;
  return {
    senior:
      costs.senior === null
        ? null
        : { currency: "USD", total: costs.senior.totalCost, model: costs.senior.model },
    junior:
      costs.junior === null
        ? null
        : { currency: "USD", total: costs.junior.totalCost, model: costs.junior.model },
  };
}
