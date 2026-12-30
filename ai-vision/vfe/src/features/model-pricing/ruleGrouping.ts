import { parseTimestampNs } from "../../components/traces-otel/format.ts"
import type {
  PricingExplainVersionStatus,
  PricingRule,
  PricingRuleKind,
} from "./types.ts"

export function versionStatusBadgeClass(
  status: PricingExplainVersionStatus
): string {
  switch (status) {
    case "current":
      return "border-emerald-500/30 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300"
    case "scheduled":
      return "border-blue-500/30 bg-blue-500/15 text-blue-800 dark:text-blue-300"
    case "shadowed":
      return "border-amber-500/30 bg-amber-500/15 text-amber-900 dark:text-amber-300"
    case "fallback":
      return "border-border bg-muted/40 text-muted-foreground"
    case "past":
    default:
      return "border-transparent bg-secondary text-secondary-foreground"
  }
}

const RULE_PRIORITY: Record<PricingRuleKind, number> = {
  subscription: 500,
  manual: 400,
  alias: 300,
  reference: 100,
}

export type GroupedRuleStatus = "current" | "past" | "scheduled" | "shadowed"

export type GroupedRuleOverrideReason =
  | "higher_priority_tier"
  | "newer_effective_from"
  | "subscription_marker_active"

export interface GroupedPricingRuleVersion {
  rule: PricingRule
  status: GroupedRuleStatus
  effectiveInterval: { start: string; end: string | null } | null
  overrideReason: GroupedRuleOverrideReason | null
}

export interface PricingRuleGroup {
  key: string
  provider: string
  model: string
  rules: PricingRule[]
  versions: GroupedPricingRuleVersion[]
}

function compareRuleVersionsDesc(
  left: PricingRule,
  right: PricingRule
): number {
  const leftPriority = RULE_PRIORITY[left.kind]
  const rightPriority = RULE_PRIORITY[right.kind]
  if (leftPriority !== rightPriority) return rightPriority - leftPriority
  const leftNs = parseTimestampNs(left.effectiveFrom)
  const rightNs = parseTimestampNs(right.effectiveFrom)
  if (leftNs !== rightNs) {
    if (leftNs === null) return 1
    if (rightNs === null) return -1
    return leftNs > rightNs ? -1 : 1
  }
  const leftCreated = parseTimestampNs(left.createdAt)
  const rightCreated = parseTimestampNs(right.createdAt)
  if (leftCreated !== rightCreated) {
    if (leftCreated === null) return 1
    if (rightCreated === null) return -1
    return leftCreated > rightCreated ? -1 : 1
  }
  return left.uuid.localeCompare(right.uuid)
}

function annotateGroupVersions(
  rules: readonly PricingRule[],
  now: Date
): GroupedPricingRuleVersion[] {
  const nowNs = BigInt(now.getTime()) * 1_000_000n
  const parsed = rules.map((rule) => ({
    rule,
    priority: RULE_PRIORITY[rule.kind],
    effNs: parseTimestampNs(rule.effectiveFrom),
  }))

  let winner: (typeof parsed)[number] | null = null
  for (const item of parsed) {
    if (item.effNs === null || item.effNs > nowNs) continue
    if (
      !winner ||
      item.priority > winner.priority ||
      (item.priority === winner.priority && item.effNs > winner.effNs!)
    ) {
      winner = item
    }
  }

  return parsed.map((item) => {
    let effectiveInterval: { start: string; end: string | null } | null = null
    if (item.effNs !== null) {
      const blockedAtStart = parsed.some(
        (other) =>
          other.rule.uuid !== item.rule.uuid &&
          other.effNs !== null &&
          other.priority > item.priority &&
          other.effNs <= item.effNs!
      )
      if (!blockedAtStart) {
        let nextEndNs: bigint | null = null
        let nextEndIso: string | null = null
        for (const other of parsed) {
          if (
            other.rule.uuid === item.rule.uuid ||
            other.effNs === null ||
            other.priority < item.priority ||
            other.effNs <= item.effNs!
          ) {
            continue
          }
          if (nextEndNs === null || other.effNs < nextEndNs) {
            nextEndNs = other.effNs
            nextEndIso = other.rule.effectiveFrom
          }
        }
        effectiveInterval = {
          start: item.rule.effectiveFrom,
          end: nextEndIso,
        }
      }
    }

    let status: GroupedRuleStatus
    let overrideReason: GroupedRuleOverrideReason | null = null
    if (item.effNs !== null && item.effNs > nowNs) {
      status = "scheduled"
    } else if (
      winner &&
      item.priority === winner.priority &&
      item.effNs === winner.effNs
    ) {
      status = "current"
    } else if (winner && item.priority < winner.priority) {
      status = "shadowed"
      overrideReason =
        winner.rule.kind === "subscription"
          ? "subscription_marker_active"
          : "higher_priority_tier"
    } else {
      status = "past"
      overrideReason = "newer_effective_from"
    }

    return {
      rule: item.rule,
      status,
      effectiveInterval,
      overrideReason,
    }
  })
}

/** Group active Space pricing rules by canonical exact (provider, model). */
export function groupPricingRules(
  rules: readonly PricingRule[],
  now: Date = new Date()
): PricingRuleGroup[] {
  const groups = new Map<
    string,
    { key: string; provider: string; model: string; rules: PricingRule[] }
  >()
  for (const rule of rules) {
    const key = JSON.stringify([rule.provider, rule.model])
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        provider: rule.provider,
        model: rule.model,
        rules: [],
      }
      groups.set(key, group)
    }
    group.rules.push(rule)
  }
  return [...groups.values()].map((group) => {
    group.rules.sort(compareRuleVersionsDesc)
    return {
      ...group,
      versions: annotateGroupVersions(group.rules, now),
    }
  })
}
