import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import {
  formatHalfOpenInterval,
  formatIsoWithLocalOffset,
  formatTimestampWithOffset,
  formatUtcOffsetAt,
  isInstantInHalfOpenInterval,
  resolveLocalDateTimeInput,
  toExactUtcIso,
  toLocalDateTimeInputValue,
} from "../src/features/model-pricing/timeFormat.ts"
import {
  classifySpanCost,
  extractSpanBillingIdentity,
} from "../src/features/model-pricing/spanBilling.ts"
import { groupPricingRules } from "../src/features/model-pricing/ruleGrouping.ts"
import type {
  CostCoverage,
  PricingRule,
} from "../src/features/model-pricing/types.ts"
import type { OTelSpan } from "../src/components/traces-otel/types.ts"
import { nativeUiHarness, uiElements } from "./nativeUiHarness.ts"

const require = createRequire(import.meta.url)
const { QueryClient } =
  require("@tanstack/react-query") as typeof import("@tanstack/react-query")

function withTimezone<T>(tz: string, callback: () => T): T {
  const previous = process.env.TZ
  process.env.TZ = tz
  try {
    return callback()
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

test("UTC+8 local timestamp resolution preserves exact Nov/Dec boundaries and offset label", () => {
  withTimezone("Asia/Shanghai", () => {
    const oct = resolveLocalDateTimeInput("2026-10-31T23:59")
    const nov = resolveLocalDateTimeInput("2026-11-30T23:59")
    const dec = resolveLocalDateTimeInput("2026-12-01T00:00")

    assert.ok(oct && nov && dec)
    assert.equal(oct.offset, "UTC+8")
    assert.equal(oct.iso, "2026-10-31T23:59:00+08:00")
    assert.equal(oct.utcIso, "2026-10-31T15:59:00.000Z")

    assert.equal(nov.offset, "UTC+8")
    assert.equal(nov.iso, "2026-11-30T23:59:00+08:00")
    assert.equal(nov.utcIso, "2026-11-30T15:59:00.000Z")

    assert.equal(dec.offset, "UTC+8")
    assert.equal(dec.iso, "2026-12-01T00:00:00+08:00")
    assert.equal(dec.utcIso, "2026-11-30T16:00:00.000Z")

    assert.match(
      formatTimestampWithOffset("2026-11-30T16:00:00Z", "en-US"),
      /UTC\+8$/
    )
    assert.equal(
      toLocalDateTimeInputValue("2026-11-30T16:00:00Z"),
      "2026-12-01T00:00"
    )
  })
})

test("offset formatting tracks DST shifts at the selected instant and rejects skipped spring-forward times", () => {
  withTimezone("America/New_York", () => {
    const summer = resolveLocalDateTimeInput("2026-07-15T12:00")
    const winter = resolveLocalDateTimeInput("2026-12-15T12:00")
    assert.ok(summer && winter)
    assert.equal(summer.offset, "UTC-4")
    assert.equal(summer.iso, "2026-07-15T12:00:00-04:00")
    assert.equal(winter.offset, "UTC-5")
    assert.equal(winter.iso, "2026-12-15T12:00:00-05:00")

    // 2026-03-08 02:30 does not exist in America/New_York (spring forward).
    assert.equal(resolveLocalDateTimeInput("2026-03-08T02:30"), null)
  })

  withTimezone("Asia/Kolkata", () => {
    const instant = new Date("2026-11-30T16:00:00Z")
    assert.equal(formatUtcOffsetAt(instant), "UTC+5:30")
    assert.equal(formatIsoWithLocalOffset(instant), "2026-11-30T21:30:00+05:30")
  })

  withTimezone("UTC", () => {
    const instant = new Date("2026-11-30T16:00:00Z")
    assert.equal(formatUtcOffsetAt(instant), "UTC")
    assert.equal(formatIsoWithLocalOffset(instant), "2026-11-30T16:00:00Z")
  })
})

test("half-open interval formatting and membership preserve [start, end) semantics without nanosecond rounding", () => {
  assert.equal(
    toExactUtcIso("2026-11-30T15:59:59.999999999Z"),
    "2026-11-30T15:59:59.999999999Z"
  )
  const novStart = "2026-10-31T16:00:00Z"
  const decStart = "2026-11-30T16:00:00Z"
  assert.equal(
    isInstantInHalfOpenInterval(
      "2026-10-31T15:59:59.999999999Z",
      novStart,
      decStart
    ),
    false
  )
  assert.equal(isInstantInHalfOpenInterval(novStart, novStart, decStart), true)
  assert.equal(
    isInstantInHalfOpenInterval(
      "2026-11-30T15:59:59.999999999Z",
      novStart,
      decStart
    ),
    true
  )
  assert.equal(isInstantInHalfOpenInterval(decStart, novStart, decStart), false)
  assert.equal(isInstantInHalfOpenInterval(decStart, decStart, null), true)
  assert.equal(
    isInstantInHalfOpenInterval("2026-10-31T15:59:00Z", null, novStart),
    true
  )

  withTimezone("Asia/Shanghai", () => {
    const bounds = { openStart: "−∞", openEnd: "+∞" }
    const before = formatHalfOpenInterval(null, novStart, "en-US", bounds)
    const middle = formatHalfOpenInterval(novStart, decStart, "en-US", bounds)
    const after = formatHalfOpenInterval(decStart, null, "en-US", bounds)
    assert.match(before, /^\(−∞, .*UTC\+8\)$/)
    assert.match(middle, /^\[.*UTC\+8, .*UTC\+8\)$/)
    assert.match(after, /^\[.*UTC\+8, \+∞\)$/)
  })
})

test("canonical span billing identity matches observations.py request-ahead-of-response precedence", () => {
  const standard = extractSpanBillingIdentity({
    start_time_unix_nano: "2026-11-30T15:59:59.999999999Z",
    attributes: {
      "gen_ai.provider.name": "supplier-a",
      "gen_ai.system": "fallback-provider",
      "gen_ai.request.model": "atlas-v1",
      "gen_ai.response.model": "atlas-v1-2026-11",
      "aivision.billing.mode": "pay_as_you_go",
    },
  })
  assert.deepEqual(standard, {
    provider: "supplier-a",
    model: "atlas-v1",
    responseModel: "atlas-v1-2026-11",
    rawProvider: "supplier-a",
    rawModel: "atlas-v1",
    observedAt: "2026-11-30T15:59:59.999999999Z",
    billingMode: "pay_as_you_go",
  })

  // Placeholder "unknown" on request model must not silently substitute response model.
  const unknownRequest = extractSpanBillingIdentity({
    start_time_unix_nano: "1796054400000000000",
    attributes: {
      "gen_ai.system": "openai",
      "gen_ai.request.model": "unknown",
      "gen_ai.response.model": "gpt-4.1",
    },
  })
  assert.equal(unknownRequest.provider, "openai")
  assert.equal(unknownRequest.model, null)
  assert.equal(unknownRequest.rawModel, "unknown")
  assert.equal(unknownRequest.responseModel, "gpt-4.1")
  assert.equal(unknownRequest.observedAt, "2026-11-30T16:00:00Z")

  // Native decision fallback applies only when standard model fields are absent/blank.
  const decision = extractSpanBillingIdentity({
    start_time_unix_nano: "2026-12-01T00:00:00Z",
    attributes: {
      "agentic.decision.type": "model_routing",
      "agentic.decision.model": "router-v2",
      "gen_ai.provider.name": "internal",
    },
  })
  assert.equal(decision.model, "router-v2")
})

const baseCoverage: CostCoverage = {
  billableCalls: 1,
  knownCostCalls: 1,
  reportedCalls: 0,
  manualCalls: 0,
  aliasCalls: 0,
  catalogCalls: 0,
  referenceCalls: 0,
  unknownCalls: 0,
  knownSubtotal: null,
  referenceSubtotal: null,
  currency: "USD",
  unknownReasons: {},
  additive: true,
}

test("span cost classification keeps reported 0, subscription equivalents, partial subtotals, and non-additive coverage distinct", () => {
  const reportedZero = classifySpanCost({
    usage: {
      cost: { total: "0", source: "reported", pricingSource: "reported" },
    },
    costCoverage: { ...baseCoverage, reportedCalls: 1, knownSubtotal: "0" },
  })
  assert.equal(reportedZero?.kind, "reported")
  assert.equal(reportedZero?.isExplicitZeroReported, true)
  assert.equal(reportedZero?.total, "0")

  const subscription = classifySpanCost({
    usage: {
      cost: {
        total: null,
        billingMode: "subscription",
        pricingSource: "subscription",
        valuationBasis: "subscription",
        reason: "subscription_billing",
        reportedCost: { total: "0.02", currency: "USD" },
        listPriceEquivalent: {
          total: "0.0045",
          currency: "USD",
          pricingSource: "official_catalog",
        },
      },
    },
    costCoverage: {
      ...baseCoverage,
      knownCostCalls: 0,
      unknownCalls: 1,
      subscriptionCalls: 1,
      listPriceEquivalentCalls: 1,
      listPriceEquivalentSubtotal: "0.0045",
      unknownReasons: { subscription_billing: 1 },
    },
  })
  assert.equal(subscription?.kind, "subscription")
  assert.equal(subscription?.total, null)
  assert.equal(subscription?.listPriceEquivalent?.total, "0.0045")
  assert.equal(subscription?.reportedCost?.total, "0.02")

  const partial = classifySpanCost({
    usage: {
      cost: {
        total: null,
        knownSubtotal: "0.0012",
        source: "estimated",
        pricingSource: "manual",
        valuationBasis: "effective_price",
        reason: "price_bucket_missing",
      },
    },
    costCoverage: {
      ...baseCoverage,
      knownCostCalls: 0,
      unknownCalls: 1,
      knownSubtotal: "0.0012",
      unknownReasons: { price_bucket_missing: 1 },
    },
  })
  assert.equal(partial?.kind, "partial")
  assert.equal(partial?.total, null)
  assert.equal(partial?.knownSubtotal, "0.0012")
  assert.equal(partial?.reason, "price_bucket_missing")

  const nonAdditive = classifySpanCost({
    usage: {
      cost: { total: "0.50", source: "estimated", pricingSource: "manual" },
    },
    costCoverage: {
      ...baseCoverage,
      additive: false,
      knownSubtotal: "0.50",
      ownershipReason: "outline_pricing_evidence_clipped",
    },
  })
  assert.equal(nonAdditive?.kind, "non_additive")
  assert.equal(nonAdditive?.total, null)
  assert.equal(nonAdditive?.knownSubtotal, null)
  assert.equal(nonAdditive?.ownershipReason, "outline_pricing_evidence_clipped")
})

test("groupPricingRules groups by exact (provider, model) and computes version statuses and half-open intervals", () => {
  const mk = (
    uuid: string,
    provider: string,
    model: string,
    effectiveFrom: string,
    kind: PricingRule["kind"] = "manual"
  ): PricingRule => ({
    uuid,
    version: uuid,
    provider,
    model,
    kind,
    effectiveFrom,
    rates: { input: "1", output: "2" },
    active: true,
    createdAt: "2026-10-01T00:00:00Z",
  })
  const rules = [
    mk("r-nov", "supplier-a", "atlas-v1", "2026-11-01T00:00:00+08:00"),
    mk(
      "r-ref",
      "supplier-a",
      "atlas-v1",
      "2026-11-01T00:00:00+08:00",
      "reference"
    ),
    mk("r-other", "supplier-b", "atlas-v1", "2026-10-01T00:00:00Z"),
    mk("r-dec", "supplier-a", "atlas-v1", "2026-12-01T00:00:00+08:00"),
  ]
  const novMid = groupPricingRules(rules, new Date("2026-11-15T00:00:00Z"))
  assert.equal(novMid.length, 2)
  assert.equal(novMid[0].provider, "supplier-a")
  assert.deepEqual(
    novMid[0].rules.map((r) => r.uuid),
    ["r-dec", "r-nov", "r-ref"]
  )
  assert.deepEqual(
    novMid[0].versions.map((v) => ({
      uuid: v.rule.uuid,
      status: v.status,
      interval: v.effectiveInterval,
      overrideReason: v.overrideReason,
    })),
    [
      {
        uuid: "r-dec",
        status: "scheduled",
        interval: { start: "2026-12-01T00:00:00+08:00", end: null },
        overrideReason: null,
      },
      {
        uuid: "r-nov",
        status: "current",
        interval: {
          start: "2026-11-01T00:00:00+08:00",
          end: "2026-12-01T00:00:00+08:00",
        },
        overrideReason: null,
      },
      {
        uuid: "r-ref",
        status: "shadowed",
        interval: null,
        overrideReason: "higher_priority_tier",
      },
    ]
  )

  const decMid = groupPricingRules(rules, new Date("2026-12-15T00:00:00Z"))
  assert.deepEqual(
    decMid[0].versions.map((v) => [v.rule.uuid, v.status, v.overrideReason]),
    [
      ["r-dec", "current", null],
      ["r-nov", "past", "newer_effective_from"],
      ["r-ref", "shadowed", "higher_priority_tier"],
    ]
  )
})

test("explainModelPricing encodes query params and pricingQueryInvalidation clears explain cache per Space", async () => {
  const requests: string[] = []
  const api = nativeUiHarness({
    "@/lib/api": {
      api: {
        get: async (path: string) => {
          requests.push(path)
          return {
            code: 0,
            data: { valuationContext: "current_configuration" },
          }
        },
      },
      throwOnApiError: (response: unknown) => response,
    },
  }).load<{
    explainModelPricing: (
      spaceId: string,
      params: {
        provider: string
        model: string
        at?: string
        billingMode?: "pay_as_you_go" | "subscription"
        responseModel?: string
      }
    ) => Promise<unknown>
  }>("features/model-pricing/api.ts")

  await api.explainModelPricing("space A", {
    provider: "supplier-a",
    model: "atlas-v1",
    at: "2026-11-30T23:59:00+08:00",
    billingMode: "pay_as_you_go",
    responseModel: "atlas-v1-2026-11",
  })
  const url = new URL(requests[0], "https://example.invalid")
  assert.equal(url.pathname, "/spaces/space%20A/model-pricing/explain")
  assert.equal(url.searchParams.get("provider"), "supplier-a")
  assert.equal(url.searchParams.get("model"), "atlas-v1")
  assert.equal(url.searchParams.get("at"), "2026-11-30T23:59:00+08:00")
  assert.equal(url.searchParams.get("billingMode"), "pay_as_you_go")
  assert.equal(url.searchParams.get("responseModel"), "atlas-v1-2026-11")

  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000, retry: false } },
  })
  const { invalidateModelPricingQueries } = nativeUiHarness().load<{
    invalidateModelPricingQueries: (
      client: InstanceType<typeof QueryClient>,
      spaceId: string
    ) => Promise<void>
  }>("features/model-pricing/pricingQueryInvalidation.ts")
  try {
    const keyA = [
      "model-pricing-explain",
      "space-a",
      { provider: "supplier-a" },
    ]
    const keyB = [
      "model-pricing-explain",
      "space-b",
      { provider: "supplier-a" },
    ]
    client.setQueryData(keyA, { at: "2026-11-30T15:59:00Z" })
    client.setQueryData(keyB, { at: "2026-11-30T15:59:00Z" })
    await invalidateModelPricingQueries(client, "space-a")
    assert.equal(client.getQueryState(keyA)?.isInvalidated, true)
    assert.equal(client.getQueryState(keyB)?.isInvalidated, false)
  } finally {
    client.clear()
  }
})

test("SpanDetailPanel hides SpanPricingExplanation when lacking model_pricing.read or on signed share links", () => {
  const span: OTelSpan = {
    trace_id: "trace-1",
    span_id: "span-1",
    name: "chat atlas-v1",
    start_time_unix_nano: "2026-11-30T16:00:00Z",
    end_time_unix_nano: "2026-11-30T16:00:01Z",
    attributes: {
      "gen_ai.provider.name": "supplier-a",
      "gen_ai.request.model": "atlas-v1",
    },
    usage: {
      cost: {
        total: "0.001234",
        source: "estimated",
        pricingSource: "manual",
        valuationBasis: "effective_price",
      },
    },
    costCoverage: {
      ...baseCoverage,
      manualCalls: 1,
      knownSubtotal: "0.001234",
    },
  }

  const renderPanel = (options: {
    labsApi: boolean
    readableSpaceId?: string
  }) => {
    const { SpanDetailPanel } = nativeUiHarness({
      "./PricingCurrency": {
        usePricingCurrency: () => ({
          currency: "USD",
          setting: "auto",
          status: "empty",
          canManage: false,
          readableSpaceId: options.readableSpaceId,
          pending: false,
          error: false,
          setCurrency: () => {},
          sync: async () => {},
          format: (amount: string | null | undefined) => ({
            amount: amount ?? null,
            currency: "USD",
            converted: false,
          }),
        }),
      },
      "@/features/model-pricing/SpanPricingExplanation": {
        SpanPricingExplanation: "SpanPricingExplanation",
      },
      "@/components/labs/decision/DecisionSpanCard": {
        DecisionSpanCard: () => null,
      },
      "@/labs/mcp/McpSpanCard": { McpSpanCard: () => null },
    }).load<{
      SpanDetailPanel: (props: Record<string, unknown>) => unknown
    }>("components/traces-otel/SpanDetailPanel.tsx")

    return SpanDetailPanel({
      spaceId: "space-a",
      traceId: "trace-1",
      spanId: "span-1",
      spanData: span,
      labsApi: options.labsApi,
      sourceSystem: "signoz",
    })
  }

  // Signed/public share link (labsApi=false): zero additional rule details.
  const shareTree = renderPanel({
    labsApi: false,
    readableSpaceId: "space-a",
  })
  assert.equal(uiElements(shareTree, "SpanPricingExplanation").length, 0)

  // Missing model_pricing.read (readableSpaceId undefined): zero additional rule details.
  const restrictedTree = renderPanel({
    labsApi: true,
    readableSpaceId: undefined,
  })
  assert.equal(uiElements(restrictedTree, "SpanPricingExplanation").length, 0)

  // Different Space permission: zero additional rule details.
  const otherSpaceTree = renderPanel({
    labsApi: true,
    readableSpaceId: "space-b",
  })
  assert.equal(uiElements(otherSpaceTree, "SpanPricingExplanation").length, 0)

  // Authorized viewer with labsApi=true and matching spaceId: renders explanation.
  const allowedTree = renderPanel({
    labsApi: true,
    readableSpaceId: "space-a",
  })
  assert.equal(uiElements(allowedTree, "SpanPricingExplanation").length, 1)
})

test("SpanPricingExplanation prefixes converted non-USD currency amounts with ≈ while keeping USD exact", () => {
  const { renderToStaticMarkup } = require("react-dom/server") as {
    renderToStaticMarkup: (element: unknown) => string
  }
  const { createElement } = require("react") as typeof import("react")
  const span: OTelSpan = {
    trace_id: "trace-1",
    span_id: "span-1",
    name: "chat atlas-v1",
    start_time_unix_nano: "2026-11-30T16:00:00Z",
    end_time_unix_nano: "2026-11-30T16:00:01Z",
    attributes: {
      "gen_ai.provider.name": "supplier-a",
      "gen_ai.request.model": "atlas-v1",
    },
    usage: {
      cost: {
        total: "0.01",
        source: "estimated",
        currency: "USD",
        pricingSource: "manual",
        valuationBasis: "effective_price",
      },
    },
    costCoverage: { ...baseCoverage, manualCalls: 1, knownSubtotal: "0.01" },
  }

  const renderFor = (converted: boolean) => {
    const { SpanPricingExplanation } = nativeUiHarness({
      "react-i18next": {
        useTranslation: () => ({
          t: (key: string, values: Record<string, unknown> = {}) =>
            `${key} ${Object.values(values).join(" ")}`.trim(),
          i18n: { language: "en-US" },
        }),
      },
      "./PricingCurrency": {
        usePricingCurrency: () => ({
          currency: converted ? "CNY" : "USD",
          setting: "auto",
          status: "ready",
          canManage: false,
          readableSpaceId: "space-a",
          pending: false,
          error: false,
          setCurrency: () => {},
          sync: async () => {},
          format: () =>
            converted
              ? { amount: "0.07", currency: "CNY", converted: true }
              : { amount: "0.01", currency: "USD", converted: false },
        }),
      },
      "./PricingExplainView": { PricingExplainDialog: () => null },
    }).load<{
      SpanPricingExplanation: (props: {
        spaceId: string
        span: OTelSpan
      }) => unknown
    }>("features/model-pricing/SpanPricingExplanation.tsx")
    return renderToStaticMarkup(
      createElement(SpanPricingExplanation, { spaceId: "space-a", span })
    )
  }

  assert.match(renderFor(true), /≈ CNY 0\.07/)
  const usdHtml = renderFor(false)
  assert.match(usdHtml, /USD 0\.01/)
  assert.doesNotMatch(usdHtml, /≈ USD/)
})
