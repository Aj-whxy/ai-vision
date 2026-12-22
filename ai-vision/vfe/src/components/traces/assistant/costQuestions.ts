import {
  formatDecimalAmount,
  multiplyDecimalStrings,
} from "../../../features/model-pricing/currency.ts"
import { pricingFailureReasons } from "../../../features/model-pricing/presentation.ts"
import {
  byModel,
  callWords,
  modelWords,
  outOfRange,
  relativeRank,
  resolveModel,
  superlative,
  unsupportedDimension,
  type AggregateReply,
  type CostComparisonChartSpec,
  type CostRankMode,
  type Translate,
} from "./aggregateTypes.ts"
import { asksCost, costIntent } from "./costIntent.ts"
import {
  costDelta,
  formatGrowthPercent,
  inspectCostEvidence,
  rankModelSpend,
  scaledCosts,
  type CostAnalysis,
  type GrowthDirection,
  type ModelSpendRow,
} from "./costAnalysis.ts"
import type { Datum } from "./plot.ts"

type Period = CostAnalysis["periods"][number]
type Model = Period["models"][number]
type Format = (amount: string) => { amount: string | null; currency: string }
type ScenarioKind = "reduceBy" | "reduceTo" | "increaseBy"
type ScenarioPlan = {
  kind: ScenarioKind
  bps: number
  percentText: string
}
type RankRequest = {
  mode: CostRankMode
  growthDirection?: GrowthDirection
}

const prior =
  /上(?:一|个|一个)?(?:期|时段|周期|时间段)|前一时段|前期|前の期間|前回|直前|\b(previous|last|prior|before)\b/i
const current =
  /本期|当前|这(?:个|一)?时段|今期|今回|現在|\b(current|now|this)\b/i
const change =
  /增长|增[量加幅]|[环相对]比|变[化动]|涨|降[低幅]|比较|对比|比上|比前|相差|多了|差[额异]|変化|増|前期比|比較|差額|変わ|変動|chang|increas|grew|growth|rise|rose|more than|compar|differe|versus|\bvs\b/i
const increaseWords =
  /增[长加量幅]|涨|上升|提高|多了|増加|増え|伸び|引き上げ|\b(?:increas\w*|grew|growth|ris(?:e|en|ing)|rose|more|higher|fastest)\b/i
const down =
  /降|减少|节约了|少了|削減|減少|下が|decreas|drop|declin|fell|less than|\b(?:cut|reduced)\b/i
const movementWords =
  /绝对变[动化]|变[动化](?:最|幅|量|大)|差[额异](?:最|大)|絶対変動|変動(?:が最も|額|幅)|変化(?:が最も|額|幅)|差額が最も|\b(?:absolute\s+(?:movement|change)|(?:largest|biggest|most|greatest|top)\s+(?:cost\s+|spend\s+)?(?:change|movement|swing|shift|difference)|movement|swing|shift)\b/i
const fastestGrowth =
  /\b(?:fastest[- ]growing|grew\s+fastest|fastest\s+(?:cost|spend)?\s*growth)\b|增长最快|增速最快|涨得最快|伸び率が最も高い|最も伸びた/i
const rankCue =
  /\b(?:rank(?:ed|ing)?|sort(?:ed|ing)?|order(?:ed|ing)?|switch|view)\s+by\b|\b(?:what|how)\s+about\s+by\b|^(?:by|now\s+by)\s+|按.{0,10}(?:排序|排名|排行|看|呢|比较)|换按|改为按|(?:増加率|変化率|増減率|絶対変動|増加額|減少額|現在の費用)(?:順|では|で比較|で並べ替)/i
const currentSpendWords =
  /当前(?:费用|花[费销]|支出|成本)|本期(?:费用|花[费销]|支出|成本)|現在の費用|今期の費用|\b(?:current\s+(?:spend|cost)|spend\s+level)\b/i
const refers =
  /它|该模型|这个模型|那个模型|其中|该项|これ|それ|そのモデル|\b(it|its|that model|this model|that one)\b/i
const why =
  /为什么|为何|原因|なぜ|理由|why|drove|driver|contribut|贡献|拉动|推动/i
const coverage = /覆盖|已知|计价率|判明|カバー|coverage|known costs/i
const gaps =
  /[缺漏]|未知|[没未][^。！？?]{0,16}[价費]|定价|配置|不明|未設定|未計上|unpriced|unknown|un[- ]?priced|missing|no pric|not priced/i
const scenario =
  /如果|假[设如]|能省|可[以能]?节省|すると|したら|すれば|場合|もし|節約でき|\b(?:if|could save|would save|(?:could|would|can) we save)\b|^(?:cut|reduce|increase|scale)\b|(?:用量|利用量|使用量)[^。！？?]{0,12}(?:减少|降低|下降|削减|缩减|降[到至]|上涨|增加|增长|提高|削減|減ら|減少|増加|増や|増え|引き上げ)[^。！？?]{0,12}\d|(?:利用|使用)量(?:を|が)?\s*\d+(?:\.\d+)?\s*%\s*(?:に|まで|削減|減ら|減少|増加|増や)/i

function parsePercentBps(raw: string): number | null {
  const match = raw.match(/^(\d{1,4})(?:\.(\d{1,2}))?$/)
  if (!match) return null
  const whole = Number(match[1])
  const frac = Number((match[2] ?? "").padEnd(2, "0"))
  return whole * 100 + frac
}

function bpsToDecimal(bps: number): string {
  const whole = Math.floor(bps / 10000)
  const rem = String(bps % 10000)
    .padStart(4, "0")
    .replace(/0+$/, "")
  return rem ? `${whole}.${rem}` : String(whole)
}

// Parse explicit usage-scaling scenarios only:
// - reduceBy: 0-100% reduction *by* P% of baseline
// - reduceTo: 0-100% reduction *to* P% of baseline
// - increaseBy: 0-1000% increase *by* P% of baseline (allows > 100%)
// Reject ambiguous statements, negative percentages, ranges, negations,
// price changes, and contradictory asks (such as "save with more usage").
function usageScenario(
  q: string,
  allowBareFollowUp: boolean
): ScenarioPlan | null {
  if (/(?:^|[^\p{L}\p{N}])[-−]\s*\d/u.test(q)) return null
  const rateMatch = q.match(/^[^\d%]*(\d+(?:\.\d{1,2})?)\s*%[^\d%]*$/)
  if (!rateMatch) return null
  const rateText = rateMatch[1]
  const bps = parsePercentBps(rateText)
  if (bps === null) return null
  const phrase = q.replace(/\d+(?:\.\d{1,2})?\s*%/, "%")
  if (
    /\b(?:not|never|without|double|triple|prices?|pricing|rates?|fees?)\b|n['’]t\b|不减少|不降|不增|价格|单价|翻倍|しない|せず|さず|単価|価格/i.test(
      phrase
    )
  )
    return null

  const percentText = rateText + "%"
  const asksSavings = /\b(?:save|savings)\b|省多少|节省|节约|節約/i.test(phrase)

  const reduceToEn =
    /\b(?:cut|reduce|decrease|lower|scale(?:\s+down)?|bring(?:\s+down)?)\s+(?:(?:its|our|current|overall|total|that|this|model|(?:model)?['’]s)\s+){0,3}usage\s+(?:down\s+)?to\s+%(?:\s+of\s+(?:its\s+|our\s+|the\s+)?(?:baseline|current(?:\s+usage)?))?|\busage\s+(?:drops?|decreases?|falls?|is\s+reduced|is\s+cut|goes\s+down)\s+to\s+%/i
  const reduceToZh =
    /(?:(?:把|将)?(?:它的?|当前|整体|总)?用量|用量)\s*(?:减少|降低|下降|削减|缩减|降|减)(?:到|至)(?:原(?:来|有)?的?|基线的?)?\s*%/
  const reduceToJa =
    /(?:利用|使用)量(?:を|が)?\s*(?:ベースラインの\s*)?%\s*(?:に|まで)\s*(?:削減|減ら|減少|下げ|落と|抑え)/
  const reduceToFollowUp =
    /^(?:what\s+about\s+|how\s+about\s+|and\s+)?(?:reduc(?:e|ing)|cut(?:ting)?|down)\s+to\s+%|^(?:那|如果|换成)?(?:减少|降低|降|减)(?:到|至)\s*%|^(?:では|じゃあ|もし)?\s*%\s*(?:に|まで)\s*(?:削減|減ら|下げ)/i
  if (
    reduceToEn.test(phrase) ||
    reduceToZh.test(phrase) ||
    reduceToJa.test(phrase) ||
    (allowBareFollowUp && reduceToFollowUp.test(phrase.trim()))
  ) {
    return bps <= 10000 ? { kind: "reduceTo", bps, percentText } : null
  }

  const increaseEn =
    /\bwith\s+%\s+more\s+usage[?.!？]?\s*$|\b(?:increase|raise|grow|scale\s+up|add)\s+(?:(?:its|our|current|overall|total|that|this|model|(?:model)?['’]s)\s+){0,3}usage\s+(?:by\s+)?%|\busage\s+(?:increases?|rises?|grows?|goes\s+up|is\s+increased)\s+(?:by\s+)?%|\buse\s+%\s+more\b/i
  const increaseZh =
    /用量\s*(?:上涨|增加|增长|提高|上升|多用)了?\s*%|(?:增加|提高|多用)它?\s*%\s*的?用量/
  const increaseJa =
    /(?:利用|使用)量(?:を|が)?\s*%\s*(?:増加|増や|増え|引き上げ|上昇)/
  const increaseFollowUp =
    /^(?:what\s+about\s+|how\s+about\s+|and\s+)?(?:increas(?:e|ing)|up)\s+by\s+%|^(?:那|如果|换成)?(?:上涨|增加|增长|提高)\s*%|^(?:では|じゃあ|もし)?\s*%\s*(?:増加|増や|増え)/i
  if (
    increaseEn.test(phrase) ||
    increaseZh.test(phrase) ||
    increaseJa.test(phrase) ||
    (allowBareFollowUp && increaseFollowUp.test(phrase.trim()))
  ) {
    if (asksSavings) return null
    return bps <= 100000 ? { kind: "increaseBy", bps, percentText } : null
  }

  if (
    /\b(?:increas\w*|more|ris(?:e|es|en|ing)|rose|grow\w*|grew)\b|上涨|增加|增长|提高|増加|増や|増え/i.test(
      phrase
    )
  )
    return null

  // End at "less usage" so "less usage fees" cannot imply a volume cut.
  const reduceByEn =
    /\bwith\s+%\s+less\s+usage[?.!？]?\s*$|\b(?:cut|reduce|decrease|lower)\s+(?:(?:its|our|current|overall|total|that|this|model|(?:model)?['’]s)\s+){0,3}usage\s+(?:by\s+)?%|\busage\s+(?:drops?|decreases?|falls?|is\s+reduced|is\s+cut)\s+(?:by\s+)?%|\buse\s+%\s+less\b/i
  const reduceByZh =
    /用量\s*(?:减少|降低|下降|削减|缩减)了?\s*%|(?:减少|降低|削减|缩减)它?\s*%\s*的?用量/
  const reduceByJa = /(?:利用|使用)量(?:を|が)?\s*%\s*(?:削減|減ら|減少)/
  const reduceByFollowUp =
    /^(?:what\s+about\s+|how\s+about\s+|and\s+)?(?:reduc(?:e|ing)|cut(?:ting)?|down)\s+by\s+%|^(?:那|如果|换成)?(?:减少|降低|削减|缩减)\s*%|^(?:では|じゃあ|もし)?\s*%\s*(?:削減|減ら|減少)/i
  if (
    reduceByEn.test(phrase) ||
    reduceByZh.test(phrase) ||
    reduceByJa.test(phrase) ||
    (allowBareFollowUp && reduceByFollowUp.test(phrase.trim()))
  ) {
    return bps <= 10000 ? { kind: "reduceBy", bps, percentText } : null
  }

  return null
}

function explicitModeSwitch(q: string): RankRequest | null {
  if (!rankCue.test(q)) return null
  if (relativeRank.test(q) || fastestGrowth.test(q)) {
    if (
      down.test(q) &&
      !increaseWords.test(q) &&
      !/变[化动]率|変化率|増減率|percent(?:age)?\s+change|rate\s+of\s+change/i.test(
        q
      )
    )
      return { mode: "growth", growthDirection: "decrease" }
    if (
      /变[化动]率|変化率|増減率|\b(?:percent(?:age)?|relative)\s+change\b|\brate\s+of\s+change\b/i.test(
        q
      )
    )
      return { mode: "growth", growthDirection: "absolute" }
    return { mode: "growth", growthDirection: "signed" }
  }
  if (
    movementWords.test(q) ||
    /绝对|絶対|变[化动]|変化|変動|差[额异]|差額|\b(?:change|movement)\b/i.test(
      q
    )
  )
    return { mode: "movement" }
  if (down.test(q) && !increaseWords.test(q)) return { mode: "decrease" }
  if (increaseWords.test(q) || /增量|増加額/i.test(q))
    return { mode: "increase" }
  if (currentSpendWords.test(q)) return { mode: "current" }
  return null
}

function rankingFromQuestion(
  q: string,
  result: CostAnalysis,
  modeSwitch: RankRequest | null
): RankRequest {
  if (modeSwitch) return modeSwitch
  if (relativeRank.test(q) || fastestGrowth.test(q)) {
    if (
      down.test(q) &&
      !increaseWords.test(q) &&
      !/变[化动]率|変化率|増減率|\b(?:percent(?:age)?|relative)\s+change\b|\brate\s+of\s+change\b/i.test(
        q
      )
    )
      return { mode: "growth", growthDirection: "decrease" }
    if (
      /变[化动]率|変化率|増減率|\b(?:percent(?:age)?|relative)\s+change\b|\brate\s+of\s+change\b/i.test(
        q
      )
    )
      return { mode: "growth", growthDirection: "absolute" }
    if (
      /\b(?:rank\w*|sort\w*|compare|order\w*)\b|排序|排名|排行|比較|並べ替/i.test(
        q
      ) &&
      !superlative.test(q) &&
      !fastestGrowth.test(q)
    )
      return { mode: "growth", growthDirection: "signed" }
    return { mode: "growth", growthDirection: "increase" }
  }
  if (movementWords.test(q)) return { mode: "movement" }
  if (down.test(q) && !increaseWords.test(q)) return { mode: "decrease" }
  if (!increaseWords.test(q) && !change.test(q) && result.delta?.sign === "−")
    return { mode: "decrease" }
  return { mode: "increase" }
}

function intent(
  q: string,
  cost: ReturnType<typeof costIntent>,
  ranked: boolean,
  modeSwitch: RankRequest | null,
  previous?: AggregateReply
) {
  if (
    scenario.test(q) ||
    (previous?.topic === "savings" && usageScenario(q, true))
  )
    return "savings"
  if (/(?:降|减[少低]?)(?:至|到)\s*\d+(?:\.\d+)?\s*%/.test(q))
    return "unsupported"
  if (gaps.test(q)) return "gaps"
  if (coverage.test(q)) return "coverage"
  if (modeSwitch) return modeSwitch.mode === "current" ? "rank" : "drivers"
  const spend = cost === "cost" || /how much/i.test(q)
  const allCalls =
    /(?:模型|所有|全部)调用|モデル呼び出し|\b(?:all|model) calls\b/i.test(q)
  if (
    (callWords.test(q) && (!allCalls || ranked || !spend)) ||
    /用量|利用量|使用量|\b(?:usage|tokens?)\b/i.test(q) ||
    (ranked &&
      !spend &&
      !why.test(q) &&
      !change.test(q) &&
      !fastestGrowth.test(q))
  )
    return "unsupported"
  // A percentage in a historical question is a premise to check against
  // the measured totals, never a requested reduction.
  if (q.includes("%") && !ranked && (change.test(q) || down.test(q)))
    return "change"
  if (why.test(q) && !change.test(q) && previous?.topic === "gaps")
    return "gaps"
  if (why.test(q)) return "drivers"
  if (
    change.test(q) ||
    down.test(q) ||
    movementWords.test(q) ||
    fastestGrowth.test(q) ||
    relativeRank.test(q)
  )
    return ranked ? "drivers" : "change"
  if (ranked) return "rank"
  if (spend) return "total"
  if (prior.test(q) || current.test(q) || refers.test(q)) {
    if (
      !refers.test(q) &&
      previous &&
      ["coverage", "gaps", "rank"].includes(previous.topic)
    )
      return previous.topic
    return "total"
  }
}

function chart(
  title: string,
  rows: Datum[],
  initial = 0
): AggregateReply["chart"] {
  if (rows.length >= 2 && rows.every((r) => Number.isFinite(r.value)))
    return { kind: "column", title, rows, initial }
}

export function answerCost(
  result: CostAnalysis,
  question: string,
  previous: AggregateReply | undefined,
  t: Translate,
  locale: string,
  format: Format = (amount) => ({
    amount: formatDecimalAmount(amount, "USD", locale),
    currency: "USD",
  })
): AggregateReply {
  const tr = (key: string, options?: Record<string, unknown>) =>
    t("traceAssistant.costQA." + key, options)
  const money = (amount: string, currency = "USD") => {
    if (currency !== "USD") return currency + " " + amount
    const shown = format(amount)
    return shown.amount === null
      ? "USD " + amount
      : shown.currency + " " + shown.amount
  }
  const displayCurrency = (currency: string) =>
    currency === "USD" ? format("1").currency : currency
  const amountRow = (
    label: string,
    amount: string,
    i: number,
    currency = "USD"
  ): Datum => ({
    label,
    value: Number(amount),
    display: money(amount, currency),
    tick: String(i + 1),
  })
  const { periods } = result
  const window = result.kind === "window"
  const modeSwitchEarly = explicitModeSwitch(question)
  const comparePeriods =
    change.test(question) ||
    why.test(question) ||
    down.test(question) ||
    movementWords.test(question) ||
    fastestGrowth.test(question) ||
    relativeRank.test(question) ||
    (modeSwitchEarly !== null && modeSwitchEarly.mode !== "current")
  const usePrevious =
    prior.test(question) ||
    (!current.test(question) &&
      refers.test(question) &&
      previous?.period === "previous")
  const targets = comparePeriods
    ? periods
    : [periods[usePrevious ? 0 : periods.length - 1]]
  const {
    model: mentioned,
    masked,
    clarification,
  } = resolveModel(
    question,
    targets.flatMap((p) => p.models.map((m) => m.label)),
    t
  )
  const q = masked.replaceAll("％", "%")
  const refuse = (key: string): AggregateReply => ({
    topic: "unsupported",
    supported: false,
    text: tr(key),
    followUps: [tr("askTotal"), tr("askCoverage")],
  })
  // Trace costs do not establish a payment, even when a total is available.
  const cost = costIntent(q)
  if (cost === "payment") {
    return {
      ...refuse("unsupported"),
      text: tr("payment") + " " + tr("unsupported"),
    }
  }
  const modeSwitch = explicitModeSwitch(q)
  const ranked =
    byModel(q) ||
    (modelWords.test(q) && fastestGrowth.test(q)) ||
    modeSwitch !== null
  if (outOfRange(q))
    return window
      ? { ...refuse("unsupported"), text: t("traceAssistant.rangeQA.scope") }
      : refuse("unsupported")
  if (
    unsupportedDimension(q) ||
    (result.kind !== "trace" && /轨迹|トレース|\btraces?\b/i.test(q)) ||
    (result.kind !== "session" && /会话|セッション|\bsessions?\b/i.test(q)) ||
    (superlative.test(q) && !ranked) ||
    /当前页|本页|每[次日小时]|按[小时用户]|本ページ|this page|budget|share of|输入|输出|平均|单价|预测|耗时|失败|错误|趋势|エラー|推移|単価|平均|時間別|trend|average|hours?|per (token|user)|by user|latency|error|failed|forecast|input|output/i.test(
      q
    )
  )
    return refuse("unsupported")
  if (clarification) return clarification
  // Only a bare identifier (possibly a follow-up) implies its cost.
  // An unrecognized unit or explicitly different measure must never become money.
  if (
    /花(?:了|费)\s*(?:多少|几)\s*(?!钱|元|块)[^\s？?。.！!，,]/.test(
      q.trim()
    ) &&
    !asksCost(q.replace(/花(?:了|费)\s*(?:多少|几)/, ""))
  )
    return refuse("unsupported")
  const bare =
    /^(?:那|那么|では|じゃあ|what about|how about)?[\s的は呢？?。]*$/i.test(
      q.trim()
    )
  const topic =
    intent(q, cost, ranked, modeSwitch, previous) ??
    (mentioned && bare ? "total" : "unsupported")
  if (topic === "unsupported" || (topic !== "coverage" && /占比|割合/.test(q)))
    return refuse("unsupported")
  if (
    mentioned === null ||
    (window && refers.test(q) && !previous?.model && !mentioned)
  )
    return refuse("target")

  const plan =
    topic === "savings" ? usageScenario(q, previous?.topic === "savings") : null
  if (topic === "savings" && !plan) return refuse("reduction")
  const compare = topic === "drivers" || topic === "change"
  const overall =
    /全[部体]|合计|总费用|总成本|合計|総費用|overall|total|all models/i.test(q)
  const inherit =
    refers.test(q) ||
    (!overall &&
      !ranked &&
      (compare || topic === "savings" || prior.test(q) || current.test(q)))
  let model = mentioned ?? (inherit ? previous?.model : undefined)
  if (!window && (compare || prior.test(q) || ranked || model))
    return refuse("scope")
  const period =
    !compare &&
    (prior.test(q) ||
      (!current.test(q) && inherit && previous?.period === "previous"))
      ? "previous"
      : "current"
  const index = period === "previous" ? 0 : periods.length - 1
  const selected = periods[index]
  const scope = window
    ? t("traceAssistant.period." + period)
    : t("traceAssistant.cost." + result.kind)
  const label = (m: Pick<Model, "label">) =>
    m.label ?? t("traceAssistant.window.unknownModel")
  const periodsNames = [
    t("traceAssistant.period.previous"),
    t("traceAssistant.period.current"),
  ]
  const percentText = (value: number) =>
    value.toLocaleString(locale, { maximumFractionDigits: 2 }) + "%"

  const buildCoverageReply = (
    targetPeriod: Period,
    targetIndex: number,
    targetModel: string | undefined,
    targetScope: string,
    targetMeasurement: { coverage: Period["coverage"]; total: string | null },
    markUnsupported: boolean
  ): AggregateReply => {
    const { coverage: mc, total: mt } = targetMeasurement
    const sentences = [
      tr("coverage", {
        scope: targetScope,
        name: targetModel ?? tr("all"),
        known: mc.knownCostCalls,
        total: mc.billableCalls,
        percent: percentText((100 * mc.knownCostCalls) / mc.billableCalls),
      }),
    ]
    if (markUnsupported) sentences.push(tr("incomplete"))
    if (mt === null) {
      sentences.push(
        mc.knownCostCalls && mc.knownSubtotal
          ? tr("subtotal", { amount: money(mc.knownSubtotal, mc.currency) })
          : tr("unknown")
      )
      const reasons = pricingFailureReasons(mc.unknownReasons)
      const details = reasons
        .filter(({ code }) =>
          [
            "price_not_configured",
            "price_not_effective",
            "price_bucket_missing",
            "usage_missing",
            "subscription_billing",
          ].includes(code)
        )
        .slice(0, 2)
        .map(
          ({ code, count }) =>
            t("modelPricing.reasons." + code) +
            " (" +
            t("traceAssistant.insights.calls", { n: count }) +
            ")"
        )
      if (details.length) sentences.push("\n" + details.join(" · ") + "\n")
    }
    const out: AggregateReply = {
      topic,
      model: targetModel,
      period: targetIndex === 0 && window ? "previous" : "current",
      supported: !markUnsupported,
      text: "",
    }
    const missing = targetModel
      ? []
      : targetPeriod.models.slice(0, 5).filter((m) => m.missing)
    if (missing.length) {
      const first = missing[0]
      sentences.push(
        tr("missing", { model: label(first), calls: first.missing })
      )
      // An example of missing coverage is not the subject of a total.
      if (topic === "gaps" && missing.length === 1)
        out.model = first.label ?? undefined
      out.chart = chart(
        tr("gaps"),
        missing.map((m, i) => ({
          label: label(m),
          tick: String(i + 1),
          value: m.missing,
          display: t("traceAssistant.insights.calls", { n: m.missing }),
        }))
      )
    }
    if (
      !out.chart &&
      window &&
      !targetModel &&
      periods.every((p) => p.percent !== null && p.coverage.additive)
    ) {
      out.chart = chart(
        t("traceAssistant.cost.coverage"),
        periods.map((p, i) => ({
          label: periodsNames[i],
          tick: String(i + 1),
          value: p.percent!,
          display: percentText(p.percent!),
        })),
        targetIndex
      )
    }
    out.text = sentences.join(" ")
    out.followUps =
      !mc.unknownCalls && mt !== null
        ? [tr("askTotal")]
        : window && !targetModel && topic !== "gaps"
          ? [tr("askGaps")]
          : []
    return out
  }

  const handleRankingGuardrail = (
    check: Exclude<ReturnType<typeof rankModelSpend>, { status: "ready" }>
  ): AggregateReply => {
    if (check.status === "empty")
      return { ...refuse("unsupported"), text: t("traceAssistant.cost.empty") }
    if (check.status === "overlap")
      return { ...refuse("incomplete"), text: t("traceAssistant.cost.overlap") }
    if (check.status === "currency_mismatch")
      return {
        ...refuse("incomplete"),
        text: tr("currencyMismatch", {
          currencies: check.currencies.join(", "),
        }),
      }
    const bad = check.incompletePeriods[0]
    const badIndex = periods.indexOf(bad)
    const badScope = window
      ? t("traceAssistant.period." + (badIndex === 0 ? "previous" : "current"))
      : scope
    return buildCoverageReply(
      bad,
      badIndex >= 0 ? badIndex : index,
      undefined,
      badScope,
      bad,
      true
    )
  }

  if (topic === "savings" && ranked && !model && !overall) {
    const ranking = rankModelSpend(result, "current", { periodIndex: index })
    if (ranking.status !== "ready") return handleRankingGuardrail(ranking)
    const first = ranking.rows[0]
    if (
      !first?.label ||
      !/最贵|最高|花费最多|最も高|most expensive|highest spend/i.test(q)
    )
      return refuse("target")
    model = first.label
  }

  const name = model ?? tr("amounts")
  const reply: AggregateReply = {
    topic,
    model,
    period,
    supported: true,
    text: "",
  }
  const price = (p: Period) =>
    model ? p.models.find((m) => m.label === model)?.price : p

  // Two-period rankings evaluate both periods together so overlap, currency
  // mismatches, and incomplete pricing in *either* period are caught cleanly,
  // and models present only in the previous period still appear in decreases.
  if (topic === "drivers" && !model) {
    const request = rankingFromQuestion(q, result, modeSwitch)
    const ranking = rankModelSpend(result, request.mode, {
      growthDirection: request.growthDirection,
    })
    if (ranking.status !== "ready") return handleRankingGuardrail(ranking)
    reply.rankMode = request.mode
    const top = ranking.rows.slice(0, 5)
    const zeroNames = ranking.zeroBaselineModels
      .slice(0, 3)
      .map(
        (m) =>
          `${label(m)} (${m.deltaSign}${money(m.deltaAmount, ranking.currency)})`
      )
      .join(", ")
    if (!top.length) {
      if (request.mode === "growth" && ranking.zeroBaselineModels.length > 0) {
        return {
          ...reply,
          text: tr("noGrowthBaseline", { models: zeroNames }),
          followUps: [tr("askDrivers"), tr("askByMovement")],
        }
      }
      const emptyKey =
        request.mode === "decrease" ||
        (request.mode === "growth" && request.growthDirection === "decrease")
          ? "noFall"
          : request.mode === "movement" ||
              (request.mode === "growth" &&
                request.growthDirection === "absolute")
            ? "noMovement"
            : "noRise"
      return {
        ...reply,
        text: tr(emptyKey),
        followUps: [tr("askRank"), tr("askChange")],
      }
    }
    const first = top[0]
    reply.model = first.label ?? undefined
    const deltaText =
      first.deltaSign + money(first.deltaAmount, ranking.currency)
    const beforeText = money(first.beforeAmount, ranking.currency)
    const afterText = money(first.afterAmount, ranking.currency)
    const callSummary = tr("calls", {
      before: first.beforeCalls,
      after: first.afterCalls,
    })
    if (request.mode === "increase") {
      reply.text =
        tr("rise", {
          model: label(first),
          amount: money(first.deltaAmount, ranking.currency),
        }) +
        " " +
        (first.growthPercent
          ? tr("changePct", { percent: first.growthPercent })
          : tr("zeroBaselineShort")) +
        " " +
        callSummary
    } else if (request.mode === "decrease") {
      reply.text =
        tr("fall", {
          model: label(first),
          amount: money(first.deltaAmount, ranking.currency),
        }) +
        (first.growthPercent
          ? " " + tr("changePct", { percent: first.growthPercent })
          : "") +
        " " +
        callSummary
    } else if (request.mode === "movement") {
      reply.text =
        tr("movement", {
          model: label(first),
          before: beforeText,
          after: afterText,
          delta: deltaText,
        }) +
        " " +
        (first.growthPercent
          ? tr("changePct", { percent: first.growthPercent })
          : tr("zeroBaselineShort")) +
        " " +
        callSummary
    } else {
      const growthKey =
        request.growthDirection === "decrease"
          ? "growthFall"
          : request.growthDirection === "absolute"
            ? "growthChange"
            : "growth"
      reply.text =
        tr(growthKey, {
          model: label(first),
          percent: first.growthPercent!,
          before: beforeText,
          after: afterText,
          delta: deltaText,
        }) +
        " " +
        callSummary
      if (ranking.zeroBaselineModels.length > 0) {
        reply.text += " " + tr("zeroBaselineExcluded", { models: zeroNames })
      }
    }
    const comparison: CostComparisonChartSpec = {
      title: tr("comparisonTitle." + request.mode),
      baselineLabel: periodsNames[0],
      currentLabel: periodsNames[1],
      unit: displayCurrency(ranking.currency),
      rows: top.map((row: ModelSpendRow) => ({
        label: label(row),
        baselineValue: Number(row.beforeAmount),
        currentValue: Number(row.afterAmount),
        baselineDisplay: money(row.beforeAmount, ranking.currency),
        currentDisplay: money(row.afterAmount, ranking.currency),
        deltaSign: row.deltaSign,
        deltaDisplay: row.deltaSign + money(row.deltaAmount, ranking.currency),
        growthDisplay: row.growthPercent,
        zeroBaseline: row.zeroBaseline,
      })),
      note:
        request.mode === "growth" && ranking.zeroBaselineModels.length > 0
          ? tr("zeroBaselineExcluded", { models: zeroNames })
          : undefined,
    }
    reply.comparison = comparison
    reply.followUps = [
      tr("askPrevious"),
      tr("askSavings"),
      request.mode === "growth" ? tr("askByMovement") : tr("askByGrowth"),
    ]
    return reply
  }

  if (topic === "rank" && !model) {
    const ranking = rankModelSpend(result, "current", { periodIndex: index })
    if (ranking.status !== "ready") return handleRankingGuardrail(ranking)
    const top = ranking.rows.slice(0, 5)
    if (!top.length)
      return { ...refuse("unsupported"), text: t("traceAssistant.cost.empty") }
    const first = top[0]
    reply.rankMode = "current"
    reply.text = tr("rank", {
      scope,
      model: label(first),
      amount: money(first.afterAmount, ranking.currency),
    })
    reply.model = first.label ?? undefined
    reply.chart = chart(
      tr("models", { scope }),
      top.map((m, i) => amountRow(label(m), m.afterAmount, i, ranking.currency))
    )
    reply.followUps = [tr("askPrevious"), tr("askSavings"), tr("askByGrowth")]
    return reply
  }

  // Two-period single-model or total comparison: check overlap, currency, and
  // zero-baseline semantics across both periods before inspecting one period.
  if (compare) {
    const bothCheck = inspectCostEvidence(periods, Boolean(model))
    if (bothCheck.status === "empty")
      return { ...refuse("unsupported"), text: t("traceAssistant.cost.empty") }
    if (bothCheck.status === "overlap")
      return { ...refuse("incomplete"), text: t("traceAssistant.cost.overlap") }
    if (bothCheck.status === "currency_mismatch")
      return {
        ...refuse("incomplete"),
        text: tr("currencyMismatch", {
          currencies: bothCheck.currencies.join(", "),
        }),
      }
    const [beforeRaw, afterRaw] = periods.map(price)
    if (model && !beforeRaw && !afterRaw)
      return { ...refuse("target"), text: tr("absent", { scope }) }
    const resolveSide = (
      side: ReturnType<typeof price>,
      sidePeriod: Period
    ) => {
      if (side) return side
      if (!sidePeriod.coverage.additive) return null
      if (
        sidePeriod.coverage.billableCalls > 0 &&
        (sidePeriod.total === null || sidePeriod.coverage.unknownCalls > 0)
      )
        return null
      return {
        coverage: {
          ...sidePeriod.coverage,
          billableCalls: 0,
          knownCostCalls: 0,
          unknownCalls: 0,
          currency:
            bothCheck.status === "ready"
              ? bothCheck.currency
              : sidePeriod.coverage.currency,
        },
        total: "0",
      }
    }
    const before = resolveSide(beforeRaw, periods[0])
    const after = resolveSide(afterRaw, periods[1])
    if (!before || !after || before.total === null || after.total === null) {
      const badIndex = !after || after.total === null ? periods.length - 1 : 0
      const badPeriod = periods[badIndex]
      const badMeasurement =
        badIndex === 0 ? (beforeRaw ?? badPeriod) : (afterRaw ?? badPeriod)
      if (!badMeasurement.coverage.billableCalls) return refuse("incomplete")
      return buildCoverageReply(
        badPeriod,
        badIndex,
        model,
        t("traceAssistant.period." + (badIndex === 0 ? "previous" : "current")),
        badMeasurement,
        true
      )
    }
    if (before.coverage.currency !== after.coverage.currency) {
      return {
        ...refuse("incomplete"),
        text: tr("currencyMismatch", {
          currencies: [before.coverage.currency, after.coverage.currency]
            .sort()
            .join(", "),
        }),
      }
    }
    const currency = after.coverage.currency
    const delta = costDelta(before, after)
    if (!delta) return refuse("incomplete")
    const growthPercent = formatGrowthPercent(before.total, after.total)
    reply.chart = chart(
      tr("chart", { name }),
      [
        amountRow(periodsNames[0], before.total, 0, currency),
        amountRow(periodsNames[1], after.total, 1, currency),
      ],
      index
    )
    reply.text =
      tr("change", {
        name,
        before: money(before.total, currency),
        after: money(after.total, currency),
        delta: delta.sign + money(delta.amount, currency),
      }) +
      " " +
      (growthPercent
        ? tr("changePct", { percent: growthPercent })
        : tr("noBase"))
    if (topic === "change" && why.test(q))
      reply.text += " " + t("traceAssistant.rangeQA.noCause")
    if (topic === "drivers")
      reply.text +=
        " " +
        tr("calls", {
          before: before.coverage.billableCalls,
          after: after.coverage.billableCalls,
        })
    if (reply.model) reply.followUps = [tr("askPrevious"), tr("askSavings")]
    else reply.followUps = [tr("askDrivers"), tr("askRank"), tr("askByGrowth")]
    return reply
  }

  const measurement = price(selected)
  if (!measurement)
    return { ...refuse("target"), text: tr("absent", { scope }) }
  const { coverage: c, total } = measurement
  if (!c.billableCalls)
    return { ...refuse("unsupported"), text: t("traceAssistant.cost.empty") }
  if (!selected.coverage.additive || !c.additive)
    return { ...refuse("incomplete"), text: t("traceAssistant.cost.overlap") }

  if (topic === "coverage" || topic === "gaps" || total === null) {
    return buildCoverageReply(
      selected,
      index,
      model,
      scope,
      measurement,
      topic !== "coverage" && topic !== "gaps"
    )
  }

  if (topic === "savings" && plan) {
    const baseline = money(total, c.currency)
    // Explicitly distinguish a complete zero baseline from missing pricing.
    if (scaledCosts(total, "0").left === 0n) {
      reply.text = tr("zeroBaselineScenario", {
        scope,
        name,
        amount: baseline,
      })
      return reply
    }
    const scale = (bps: number) =>
      multiplyDecimalStrings(total, bpsToDecimal(bps))!
    if (plan.kind === "reduceBy") {
      const saved = scale(plan.bps)
      const after = scale(10000 - plan.bps)
      const key =
        plan.bps === 0
          ? "scenarioNoChange"
          : plan.bps === 10000
            ? "scenarioZeroUsage"
            : "savings"
      reply.text = tr(key, {
        name,
        scope,
        amount: baseline,
        saved: money(saved, c.currency),
        after: money(after, c.currency),
        percent: plan.percentText,
      })
      reply.chart = chart(
        tr("estimate", { percent: plan.percentText }),
        [
          amountRow(tr("before"), total, 0, c.currency),
          amountRow(tr("after"), after, 1, c.currency),
        ],
        1
      )
      return reply
    }
    if (plan.kind === "reduceTo") {
      const after = scale(plan.bps)
      const saved = scale(10000 - plan.bps)
      const key =
        plan.bps === 10000
          ? "scenarioNoChange"
          : plan.bps === 0
            ? "scenarioZeroUsage"
            : "scenarioReduceTo"
      reply.text = tr(key, {
        name,
        scope,
        amount: baseline,
        saved: money(saved, c.currency),
        after: money(after, c.currency),
        percent: plan.percentText,
      })
      reply.chart = chart(
        tr("estimateReduceTo", { percent: plan.percentText }),
        [
          amountRow(tr("before"), total, 0, c.currency),
          amountRow(tr("after"), after, 1, c.currency),
        ],
        1
      )
      return reply
    }
    const added = scale(plan.bps)
    const after = scale(10000 + plan.bps)
    const key = plan.bps === 0 ? "scenarioNoChange" : "scenarioIncrease"
    reply.text = tr(key, {
      name,
      scope,
      amount: baseline,
      added: money(added, c.currency),
      after: money(after, c.currency),
      percent: plan.percentText,
    })
    reply.chart = chart(
      tr("estimateIncrease", { percent: plan.percentText }),
      [
        amountRow(tr("before"), total, 0, c.currency),
        amountRow(tr("after"), after, 1, c.currency),
      ],
      1
    )
    return reply
  }

  reply.text = tr("total", { scope, name, amount: money(total, c.currency) })
  const [before, after] = periods.map(price)
  const delta =
    before && after && periods.every((p) => p.coverage.additive)
      ? costDelta(before, after)
      : null
  if (before?.total && after?.total && delta) {
    reply.chart = chart(
      tr("chart", { name }),
      [
        amountRow(periodsNames[0], before.total, 0, c.currency),
        amountRow(periodsNames[1], after.total, 1, c.currency),
      ],
      index
    )
  }
  if (reply.model)
    reply.followUps = [
      period === "current" ? tr("askPrevious") : tr("askTotal"),
      tr("askSavings"),
    ]
  else
    reply.followUps = window
      ? [tr("askDrivers"), tr("askRank")]
      : [tr("askCoverage"), tr("askOverallSavings")]
  return reply
}
