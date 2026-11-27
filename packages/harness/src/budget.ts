import { estimateTokens } from "./compaction.ts";
import type { ChatMessage } from "./context.ts";
import {
  costUsageForFamily,
  estimateCostWithPrice,
  type CostPromptFamily,
  type ModelPrice,
} from "./cost.ts";
import { USAGE_KEYS, type Tool, type UsageTotals } from "./provider.ts";

export interface RunBudget {
  /** Maximum family-aware prompt + completion tokens across both roles. */
  maxTokens?: number;
  /** Maximum estimated spend across both roles, in nano-USD. */
  maxCostNanoUsd?: number;
  /** Explicit per-role prices; otherwise the model id is looked up in MODEL_PRICES. */
  prices?: Partial<Record<"senior" | "junior", ModelPrice>>;
}

export interface BudgetReservation {
  tokens: number;
  costNanoUsd: number;
}

interface BudgetRoleConfig {
  family: CostPromptFamily;
  maxOutputTokens: number;
  price?: ModelPrice;
}

/**
 * Call-specific accounting overrides. Helper calls may select a different
 * endpoint/model from their acting role; the override must be supplied to both
 * reserve and settle so admission and actual pricing use the same wire family,
 * output cap and price.
 */
export interface BudgetCallConfig {
  family?: CostPromptFamily;
  maxOutputTokens?: number;
  price?: ModelPrice;
}

export class RunBudgetExceededError extends Error {
  readonly role: "senior" | "junior";
  readonly kind: string;
  readonly unit: "tokens" | "nanoUsd";
  readonly phase: "before" | "after";
  readonly required: number;
  readonly limit: number;
  readonly remaining: number;

  constructor(input: {
    role: "senior" | "junior";
    kind: string;
    unit: "tokens" | "nanoUsd";
    phase: "before" | "after";
    required: number;
    limit: number;
    remaining: number;
  }) {
    const label = input.unit === "tokens" ? "token" : "nano-USD cost";
    const remaining = Math.max(0, input.remaining);
    const detail =
      input.phase === "before"
        ? `need ${input.required}, ${remaining} remaining`
        : `used ${input.required}, limit ${input.limit}`;
    super(`whole-run ${label} budget exceeded ${input.phase} ${input.role}/${input.kind}: ${detail}`);
    this.name = "RunBudgetExceededError";
    this.role = input.role;
    this.kind = input.kind;
    this.unit = input.unit;
    this.phase = input.phase;
    this.required = input.required;
    this.limit = input.limit;
    this.remaining = remaining;
  }
}

/** A budgeted run cannot account for provider usage; never degrade to zeros. */
export class RunBudgetUsageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RunBudgetUsageError";
  }
}

/** Validate the cumulative counters every usage-tracking provider must report. */
export function assertValidUsage(
  usage: unknown,
  context = "run usage",
): asserts usage is UsageTotals {
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
    throw new RunBudgetUsageError(`invalid ${context}: expected a usage object`);
  }
  const counters = usage as Record<string, unknown>;
  for (const key of USAGE_KEYS) {
    if (!isUsageCounter(counters[key])) {
      throw new RunBudgetUsageError(
        `invalid ${context}: ${key} must be a non-negative safe integer`,
      );
    }
  }
  if (counters.prompt_tokens !== undefined && !isUsageCounter(counters.prompt_tokens)) {
    throw new RunBudgetUsageError(
      `invalid ${context}: prompt_tokens must be a non-negative safe integer`,
    );
  }
}

function isUsageCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export class RunBudgetLedger {
  private spentTokens = 0;
  private reservedTokens = 0;
  private spentCostNanoUsd = 0;
  private reservedCostNanoUsd = 0;
  private readonly budget: RunBudget;
  private readonly roles: Record<"senior" | "junior", BudgetRoleConfig>;

  constructor(
    budget: RunBudget,
    roles: Record<"senior" | "junior", BudgetRoleConfig>,
  ) {
    this.budget = budget;
    this.roles = roles;
  }

  reserve(
    role: "senior" | "junior",
    kind: string,
    messages: ChatMessage[],
    tools: Tool[],
    reservations?: BudgetReservation[],
    overrides?: BudgetCallConfig,
  ): BudgetReservation {
    const config = { ...this.roles[role], ...overrides };
    const promptTokens =
      estimateTokens(JSON.stringify(messages)) + estimateTokens(JSON.stringify(tools));
    const requiredTokens = promptTokens + config.maxOutputTokens;
    if (
      this.budget.maxTokens !== undefined &&
      this.spentTokens + this.reservedTokens + requiredTokens > this.budget.maxTokens
    ) {
      throw new RunBudgetExceededError({
        role,
        kind,
        unit: "tokens",
        phase: "before",
        required: requiredTokens,
        limit: this.budget.maxTokens,
        remaining: this.budget.maxTokens - this.spentTokens - this.reservedTokens,
      });
    }

    const requiredCostNanoUsd =
      this.budget.maxCostNanoUsd === undefined || config.price === undefined
        ? 0
        : nanoUsd(
            estimateCostWithPrice(worstCasePromptPrice(config.price), {
              promptTokens,
              completionTokens: config.maxOutputTokens,
            }).totalCost,
          );
    if (
      this.budget.maxCostNanoUsd !== undefined &&
      this.spentCostNanoUsd + this.reservedCostNanoUsd + requiredCostNanoUsd >
        this.budget.maxCostNanoUsd
    ) {
      throw new RunBudgetExceededError({
        role,
        kind,
        unit: "nanoUsd",
        phase: "before",
        required: requiredCostNanoUsd,
        limit: this.budget.maxCostNanoUsd,
        remaining: this.budget.maxCostNanoUsd - this.spentCostNanoUsd - this.reservedCostNanoUsd,
      });
    }

    const reservation = { tokens: requiredTokens, costNanoUsd: requiredCostNanoUsd };
    this.reservedTokens += reservation.tokens;
    this.reservedCostNanoUsd += reservation.costNanoUsd;
    reservations?.push(reservation);
    return reservation;
  }

  /** Give back admissions that could not be settled against readable usage. */
  release(reservations: readonly BudgetReservation[]): void {
    for (const reservation of reservations) {
      this.reservedTokens -= reservation.tokens;
      this.reservedCostNanoUsd -= reservation.costNanoUsd;
    }
  }

  settle(
    reservations: readonly BudgetReservation[],
    usage: UsageTotals,
    role: "senior" | "junior",
    kind: string,
    overrides?: BudgetCallConfig,
  ): void {
    try {
      assertValidUsage(usage, `${role}/${kind} usage delta`);
    } catch (error) {
      // No honest charge can be computed, but the admission must not remain
      // reserved after the fail-closed error escapes.
      this.release(reservations);
      throw error;
    }
    this.release(reservations);
    const config = { ...this.roles[role], ...overrides };
    const costUsage = costUsageForFamily(config.family, usage);
    const actualTokens = costUsage.promptTokens + costUsage.completionTokens;
    const actualCostNanoUsd =
      this.budget.maxCostNanoUsd === undefined || config.price === undefined
        ? 0
        : nanoUsd(estimateCostWithPrice(config.price, costUsage).totalCost);
    this.spentTokens += actualTokens;
    this.spentCostNanoUsd += actualCostNanoUsd;

    if (this.budget.maxTokens !== undefined && this.spentTokens > this.budget.maxTokens) {
      throw new RunBudgetExceededError({
        role,
        kind,
        unit: "tokens",
        phase: "after",
        required: this.spentTokens,
        limit: this.budget.maxTokens,
        remaining: this.budget.maxTokens - this.spentTokens,
      });
    }
    if (
      this.budget.maxCostNanoUsd !== undefined &&
      this.spentCostNanoUsd > this.budget.maxCostNanoUsd
    ) {
      throw new RunBudgetExceededError({
        role,
        kind,
        unit: "nanoUsd",
        phase: "after",
        required: this.spentCostNanoUsd,
        limit: this.budget.maxCostNanoUsd,
        remaining: this.budget.maxCostNanoUsd - this.spentCostNanoUsd,
      });
    }
  }
}

function worstCasePromptPrice(price: ModelPrice): ModelPrice {
  const promptRate = Math.max(
    price.inputPer1M,
    price.cachedInputPer1M ?? price.inputPer1M,
    price.cacheWritePer1M ?? price.inputPer1M,
  );
  return {
    ...price,
    inputPer1M: promptRate,
    cachedInputPer1M: promptRate,
    cacheWritePer1M: promptRate,
  };
}

function nanoUsd(usd: number): number {
  const value = Math.ceil(usd * 1_000_000_000);
  if (!Number.isFinite(value) || !Number.isSafeInteger(value) || value < 0) {
    throw new RunBudgetUsageError("run budget cost must be a non-negative safe integer in nano-USD");
  }
  return value;
}
