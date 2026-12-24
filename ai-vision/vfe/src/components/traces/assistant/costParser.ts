import {
  byModel,
  modelWords,
  relativeRank,
  superlative,
  type CostRankMode,
  type GrowthDirection,
} from "./aggregateTypes.ts"

export type ScenarioKind = "reduceBy" | "reduceTo" | "increaseBy"

export type ScenarioPlan = {
  kind: ScenarioKind
  bps: number
  percentText: string
}

export type RankRequest = {
  mode: CostRankMode
  growthDirection?: GrowthDirection
}

export type ChangeDirection = "increase" | "decrease" | "undirected" | "none"

export type UsageClauseKind = "hypothetical" | "historical_premise" | "none"

export type ParsedUsageClause = {
  kind: UsageClauseKind
  plan: ScenarioPlan | null
  /** True when the question explicitly frames a hypothetical usage/savings simulation, even if bounds or phrasing are invalid. */
  hasHypotheticalFrame: boolean
  /** True when a hypothetical frame asks about savings, billing pay, or usage scaling that must stay on the local Cost path. */
  routesToCost: boolean
  /** True when a historical/observed question mentions usage as an unverified premise. */
  hasUsagePremise: boolean
}

export type ParsedCostIntent = {
  coverage: boolean
  gaps: boolean
  asksWhy: boolean
  asksBillingPay: boolean
  priorPeriod: boolean
  currentPeriod: boolean
  refersPrevious: boolean
  overallScope: boolean
  mentionsUsage: boolean
  asksChange: boolean
  hasRelative: boolean
  hasFastestGrowth: boolean
  hasCurrentSpend: boolean
  direction: ChangeDirection
  modeSwitch: RankRequest | null
  ranking: RankRequest | null
  ambiguousRanking: boolean
  rankedTarget: boolean
  usageClause: ParsedUsageClause
  /** Question text with any matched usage-scenario clause masked out so target/ranking cues do not collide with the scenario verb or percentage. */
  targetText: string
}

const priorPattern =
  /上(?:一|个|一个)?(?:期|时段|周期|时间段)|前一时段|前期|前の期間|前回|直前|\b(?:previous|last|prior|before)\b/i
const currentPattern =
  /本期|当前|这(?:个|一)?时段|今期|今回|現在|\b(?:current|now|this)\b/i
const refersPattern =
  /它|该模型|这个模型|那个模型|其中|该项|これ|それ|そのモデル|\b(?:it|its|that model|this model|that one)\b/i
const overallPattern =
  /全[部体]|合计|总费用|总成本|合計|総費用|overall|total|all models/i
const whyPattern =
  /为什么|为何|原因|なぜ|理由|why|drove|driver|contribut|贡献|拉动|推动/i
const coveragePattern = /覆盖|已知|计价率|判明|カバー|coverage|known costs/i
const gapsPattern =
  /[缺漏]|未知|[没未][^。！？?]{0,16}[价費]|定价|配置|不明|未設定|未計上|unpriced|unknown|un[- ]?priced|missing|no pric|not priced/i

const usageWord = /用量|利用量|使用量|\busage\b/i
const enBillingPayPattern =
  /\bhow\s+much\b[^?.!]*\b(?:pay|paid|paying)\b|\b(?:what\b[^?.!]*|will|would|did|do|can|could)\s+(?:we|i)\s+pay\b/i
const fastestGrowthPattern =
  /\b(?:fastest[- ]growing|grew\s+(?:the\s+)?fastest|fastest\s+(?:cost\s+|spend(?:ing)?\s+)?growth)\b|增长最快|增速最快|涨得最快|伸び率が最も高い|最も伸びた/i
const rankCuePattern =
  /\b(?:rank(?:ed|ing)?|sort(?:ed|ing)?|order(?:ed|ing)?|switch|view)\s+by\b|\b(?:what|how)\s+about\s+by\b|^(?:by|now\s+by)\s+|按.{0,12}(?:排序|排名|排行|看|呢|比较)|换按|改为按|(?:増加率|減少率|変化率|増減率|絶対変動|増加額|減少額|現在の費用)(?:順|では|で比較|で並べ替)/i

// Single source of truth for English change/rate stems so level-based
// currentSpendPattern stays structurally disjoint from every change noun.
const enIncreaseStem =
  "increas\\w*|grew|growth|grow(?:s|ing)?|ris(?:e|es|en|ing)|rose|jump\\w*|surg\\w*|spik\\w*|gain\\w*"
const enDecreaseStem =
  "decreas\\w*|drop\\w*|declin\\w*|fell|fall\\w*|reduc\\w*|cut\\w*|lower\\w*|shrink\\w*|shrank"
const enUndirectedStem =
  "chang\\w*|movement|swing\\w*|shift\\w*|differenc\\w*|delta|varianc\\w*|fluctuat\\w*"
const enRateStem = "rate|percent\\w*|relative"
const enNotLevelFollow = `(?!\\s+(?:${enIncreaseStem}|${enDecreaseStem}|${enUndirectedStem}|${enRateStem}))`

const absoluteModifierPattern = /\babsolute\b|绝对|絶対/i
const increaseDirectionPattern = new RegExp(
  `增[长加量幅速]|涨|上升|提高|变高|变多|多了|多花|更多|上扬|増加|増え|増額|伸び|上昇|引き上げ|上がっ|\\b(?:${enIncreaseStem}|more\\s+(?:cost|spend\\w*)|cost\\s+more|spent\\s+more|higher\\s+(?:than|growth)|fastest)\\b`,
  "i"
)
const decreaseDirectionPattern = new RegExp(
  `降[低幅落]|减少|减幅|下降|下滑|回落|缩减|削减|少了|少花|变少|节约了|跌|減少|減額|減っ|削減|低下|下落|下がっ|下がり|縮小|\\b(?:${enDecreaseStem}|cost\\s+less|spent\\s+less|less\\s+than)\\b`,
  "i"
)
const undirectedChangePattern = new RegExp(
  `变[化动]|差[额异]|波动|浮动|起伏|変化|変動|差額|差分|変わ|\\b(?:${enUndirectedStem})\\b`,
  "i"
)
const compareOnlyPattern =
  /比上|比前|环比|同比|相比|比较|对比|相差|前期比|比較|\b(?:compar\w*|versus|vs)\b/i
const absoluteRatePattern =
  /变[化动]率|変化率|増減率|\b(?:percent(?:age)?|relative)\s+change\b|\brate\s+of\s+change\b/i
const sortVerbPattern =
  /\b(?:rank\w*|sort\w*|compare|order\w*)\b|排序|排名|排行|比較|並べ替/i
const currentSpendPattern = new RegExp(
  `当前(?:费用|花[费销]|支出|成本)|本期(?:费用|花[费销]|支出|成本)|最贵|花费最多|费用最高|支出最高|成本最高|花得最多|現在の費用|今期の費用|(?:費用|コスト|料金)(?:が|の)?(?:最も|一番)高い|\\b(?:current\\s+(?:spend(?:ing)?|cost)${enNotLevelFollow}|spend\\s+level|most\\s+expensive|(?:highest|largest|biggest)[- ]+(?:spend(?:ing)?|cost)${enNotLevelFollow}|cost\\s+the\\s+most|spent\\s+the\\s+most)\\b`,
  "i"
)

const verificationIfPattern =
  /\b(?:check|verify|confirm|see|find\s+out|determine|investigate|validate|know|tell\s+(?:me|us))\s+(?:if|whether)\b|\bwhether\b|(?:检查|核查|核实|确认|验证|排查|核对|判断)[^。！？?]{0,24}(?:是否|有没有|是不是|有没)|(?:是否|有没有|是不是)[^。！？?]{0,24}(?:增加|增长|上涨|提高|涨|减少|降低|下降|降|变[化动])|(?:増加|減少|変化|変動|増え|減っ|上がっ|下がっ)(?:した|た)(?:かどうか|か(?:確認|検証|チェック|教えて|？|\?))|かどうか/i

// Match genuine past/observed change questions rather than bare adjectives like
// "actual" or "observed" that also appear in hypothetical forecasts ("what would
// the actual cost be?", "from observed spend", "实际费用会是多少").
const pastObservedQuestionPattern =
  /\b(?:what|how\s+much)\s+(?:was|were|did)\b|\b(?:why|how)\s+did\b|\bdid\s+(?:[\w./:@-]+\s+){0,4}(?:cost|spend|spending|usage)\s+(?:change|increase|decrease|drop|rise|grow|fall|go\s+up|go\s+down)\b|(?:为什么|为何)[^。！？?]{0,24}(?:下降|降低|减少|上涨|增长|增加|涨|降|变[化动])|(?:なぜ|どうして)[^。！？?]{0,24}(?:減少|増加|変化|変動|下がっ|上がっ|増え|減っ)|(?:変化|変動|増加|減少|増え|減っ|上がっ|下がっ)(?:した|た)(?:か[？?]|のか|のですか|ましたか)/i

const observedChangeMeasurePattern =
  /\b(?:actual|measured|observed|historical)\s+(?:cost\s+|spend(?:ing)?\s+)?(?:change|delta|difference|increase|decrease|drop|rise|movement)\b|(?:实际|实测|真实)(?:上)?(?:费用|花费|成本|支出)?(?:变化|变动|差额|增[长加幅]|降[低幅]|减少|变了)|実際(?:の|に)(?:費用|コスト|料金)?(?:の)?(?:変化|変動|差額|増加|減少|どう変わ)/i

// A bare declarative past-tense cost statement ("Total spend decreased 10%?")
// is a historical premise only when the prompt is NOT an explicit hypothetical
// scenario (which can legitimately contain a past-tense relative clause such as
// "for the model whose spend grew fastest").
const declarativePastCostChangePattern =
  /\b(?:cost|spend|spending)\s+(?:dropped|decreased|fell|increased|rose|grew|changed)\b/i

const futureConditionalModalPattern =
  /\b(?:would|will|could)\b|会(?:花|付|变成|达到|省|是多少)|すると|したら|すれば|になりますか/i

const enVerificationIfMask =
  /\b(?:check|verify|confirm|see|find\s+out|determine|investigate|validate|know|tell\s+(?:me|us))\s+if\b/gi

const explicitSavingsAskPattern =
  /\b(?:could|would|can)\s+(?:we\s+)?save\b|\b(?:could|would)\s+save\b|能省|可[以能]?节省|节约多少|節約でき/i

const explicitHypotheticalCuePattern =
  /\b(?:what\s+if|suppose|assuming|assume|hypothetical)\b|\b(?:would|will|could|can)\s+(?:we\s+)?(?:save|pay|cost|spend)\b|\b(?:could|would)\s+save\b|\bwith\s+\d+(?:\.\d{1,2})?\s*%\s+(?:more|less)\s+usage\b|^\s*(?:cut|reduce|decrease|lower|increase|raise|scale)\b|如果|假[设如]|要是|倘若|能省|可[以能]?节省|预计|估算|会(?:花|付|变成|达到|省|是多少)|(?:把|将)[^。！？?]{0,24}(?:用量|利用量|使用量)[^。！？?]{0,12}(?:减少|降低|削减|缩减|降[到至为]|减[到至为]|增加|提高|上涨|涨)|もし|仮に|すると|したら|すれば|場合|節約でき|見込み|推定/i

const hypotheticalFramePattern =
  /\b(?:what\s+if|suppose|assuming|assume|hypothetical|(?:could|would|can)\s+(?:we\s+)?save|(?:could|would)\s+save)\b|\bif\s+(?:we|you|it|usage|our\s+usage|its\s+usage|the\s+usage|prices?|pricing)\b|^\s*(?:cut|reduce|decrease|lower|increase|raise|scale)\b|如果|假[设如]|要是|倘若|能省|可[以能]?节省|(?:用量|利用量|使用量)[^。！？?]{0,12}(?:减少|降低|下降|削减|缩减|降[到至为]?|减[到至为]?|上涨|增加|增长|提高|涨|增|削減|減ら|減少|増加|増や|増え|引き上げ)[^。！？?]{0,12}\d|(?:利用|使用)量(?:を|が)?\s*(?:(?:ベースライン|現在|元|今)の\s*)?\d+(?:\.\d+)?\s*%\s*(?:に(?:する|した|すれ)?|まで|削減|減ら|減少|増加|増や)|もし|仮に|すると|したら|すれば|場合|節約でき/i

const enPreUsageVerbConflict =
  /(?:^|\b(?:and|or|then)\s+)(?:increase|raise|grow|boost|cut|reduce|decrease|lower|drop)\b/i

function parsePercentBps(raw: string): number | null {
  const match = raw.match(/^(\d{1,4})(?:\.(\d{1,2}))?$/)
  if (!match) return null
  const whole = Number(match[1])
  const frac = Number((match[2] ?? "").padEnd(2, "0"))
  return whole * 100 + frac
}

export function bpsToDecimal(bps: number): string {
  const whole = Math.floor(bps / 10000)
  const rem = String(bps % 10000)
    .padStart(4, "0")
    .replace(/0+$/, "")
  return rem ? `${whole}.${rem}` : String(whole)
}

type ScenarioMatch = {
  plan: ScenarioPlan
  residual: string
}

function maskRange(text: string, start: number, length: number, keep = " ") {
  return text.slice(0, start) + keep + text.slice(start + length)
}

// Parse explicit usage-scaling scenarios once for both routing and answering:
// - reduceBy: 0-100% reduction *by* P% of baseline
// - reduceTo: 0-100% reduction *to* P% of baseline
// - increaseBy: 0-1000% increase *by* P% of baseline (allows > 100%)
// Reject negative percentages, ranges, negations, price changes, and
// contradictory asks (such as "save with more usage").
function matchUsageScenario(
  normalized: string,
  options: { allowBareFollowUp?: boolean; allowModelTokens?: boolean }
): ScenarioMatch | null {
  if (/(?:^|[^a-z0-9_/@:.])[-−]\s*\d/i.test(normalized)) return null
  // When invoked at the routing boundary before resolveModel() has masked model
  // IDs, strip alphanumeric model tokens (e.g. gpt-4o, o3, classic-1) before
  // checking that only a single percentage number is present.
  const numberCheck = options.allowModelTokens
    ? normalized.replace(/[a-z][a-z0-9_/@:.+-]*\d[a-z0-9_/@:.+-]*/gi, " ")
    : normalized
  const rateMatch = numberCheck.match(/^[^\d%]*(\d+(?:\.\d{1,2})?)\s*%[^\d%]*$/)
  if (!rateMatch) return null
  const rateText = rateMatch[1]
  const bps = parsePercentBps(rateText)
  if (bps === null) return null

  const phrase = normalized.replace(/\d+(?:\.\d{1,2})?\s*%/, "%")
  // Preserve "growth rate" / "rate of change" in combined ranking+scenario asks
  // while continuing to reject pricing-rate modifications ("if rates drop 20%").
  const withoutAnalyticalRates = phrase.replace(
    /\b(?:(?:growth|change|increase|decrease)\s+rates?|rates?\s+of\s+(?:growth|change|increase|decrease))\b/gi,
    " "
  )
  if (
    /\b(?:not|never|without|double|triple|prices?|pricing|rates?|fees?)\b|n['’]t\b|不减少|不降|不增|不提高|价格|单价|翻倍|しない|せず|さず|単価|価格/i.test(
      withoutAnalyticalRates
    )
  )
    return null

  const percentText = rateText + "%"
  const asksSavings = /\b(?:save|savings)\b|省多少|节省|节约|節約/i.test(phrase)
  const enSubj = "([^,.;:?!%]{0,80}?)"

  type PatternRule = {
    re: RegExp
    keepGroup?: number
    /** Only check compound verb conflicts (e.g. "reduce and increase usage") on pre-usage slots. */
    checkPreUsageConflict?: boolean
  }

  const tryPatterns = (
    patterns: PatternRule[],
    kind: ScenarioKind,
    maxBps: number
  ): ScenarioMatch | null => {
    for (const { re, keepGroup, checkPreUsageConflict } of patterns) {
      const m = re.exec(phrase)
      if (!m) continue
      const kept = keepGroup !== undefined ? (m[keepGroup] ?? "") : ""
      if (
        checkPreUsageConflict &&
        !modelWords.test(kept) &&
        enPreUsageVerbConflict.test(kept)
      ) {
        return null
      }
      if (kind === "increaseBy" && asksSavings) return null
      if (bps > maxBps) return null
      const residual = maskRange(
        phrase,
        m.index,
        m[0].length,
        kept ? ` ${kept} ` : " "
      )
      return {
        plan: { kind, bps, percentText },
        residual,
      }
    }
    return null
  }

  // 1. reduceTo (must precede reduceBy so "reduce usage to 120%" fails closed
  //    rather than falling through)
  const reduceToPatterns: PatternRule[] = [
    {
      re: new RegExp(
        `\\b(?:cut|reduce|decrease|lower|scale(?:\\s+down)?|bring(?:\\s+down)?|drop)\\s+usage\\s+(?:of|for|on)\\s+${enSubj}\\s+(?:down\\s+)?to\\s+%(?:\\s+of\\s+(?:its\\s+|our\\s+|the\\s+)?(?:baseline|current(?:\\s+usage)?))?`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: new RegExp(
        `\\b(?:cut|reduce|decrease|lower|scale(?:\\s+down)?|bring(?:\\s+down)?|drop)\\s+(?:${enSubj}\\s+)?usage\\s+(?:down\\s+)?to\\s+%(?:\\s+of\\s+(?:its\\s+|our\\s+|the\\s+)?(?:baseline|current(?:\\s+usage)?))?`,
        "i"
      ),
      keepGroup: 1,
      checkPreUsageConflict: true,
    },
    {
      re: new RegExp(
        `\\busage\\s+(?:of|for|on)\\s+${enSubj}\\s+(?:drops?|decreases?|falls?|is\\s+reduced|is\\s+cut|is\\s+lowered|goes\\s+down)\\s+(?:down\\s+)?to\\s+%(?:\\s+of\\s+(?:its\\s+|our\\s+|the\\s+)?(?:baseline|current(?:\\s+usage)?))?`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: /\busage\s+(?:drops?|decreases?|falls?|is\s+reduced|is\s+cut|is\s+lowered|goes\s+down)\s+(?:down\s+)?to\s+%(?:\s+of\s+(?:its\s+|our\s+|the\s+)?(?:baseline|current(?:\s+usage)?))?/i,
    },
    {
      re: /(?:用量|利用量|使用量)\s*(?:减少|降低|下降|削减|缩减|调降|降|减)(?:到|至|为)(?:(?:原(?:来|有|本)?|当前|目前)?(?:基线)?的?)?\s*%(?:\s*的?基线)?/,
    },
    {
      re: /(?:利用|使用)量(?:を|が)?\s*(?:(?:ベースライン|現在|元|今)の\s*)?%\s*(?:に|まで)\s*(?:削減|減ら|減少|下げ|下が|落と|抑え)|(?:利用|使用)量を\s*(?:(?:ベースライン|現在|元|今)の\s*)?%\s*に(?:する|した|すれ)/,
    },
  ]
  if (options.allowBareFollowUp) {
    reduceToPatterns.push({
      re: /^(?:what\s+about\s+|how\s+about\s+|and\s+)?(?:reduc(?:e|ing)|cut(?:ting)?|down)\s+to\s+%|^(?:那|如果|换成)?(?:减少|降低|削减|降|减)(?:到|至|为)(?:基线的?)?\s*%|^(?:では|じゃあ|もし)?\s*(?:(?:ベースライン|今)の\s*)?%\s*(?:に|まで)\s*(?:削減|減ら|下げ|する|した)/i,
    })
  }
  for (const { re } of reduceToPatterns) {
    if (re.test(phrase)) {
      return tryPatterns(reduceToPatterns, "reduceTo", 10000)
    }
  }

  // 2. increaseBy
  const increasePatterns: PatternRule[] = [
    { re: /\bwith\s+%\s+more\s+usage[?.!？]?\s*$/i },
    {
      re: new RegExp(
        `\\b(?:increase|raise|grow|scale\\s+up|boost)\\s+usage\\s+(?:of|for|on)\\s+${enSubj}\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: new RegExp(
        `\\bscale\\s+usage\\s+(?:of|for|on)\\s+${enSubj}\\s+up\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: new RegExp(
        `\\bscale\\s+(?:${enSubj}\\s+)?usage\\s+up\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
      checkPreUsageConflict: true,
    },
    {
      re: new RegExp(
        `\\b(?:increase|raise|grow|scale\\s+up|add|boost)\\s+(?:${enSubj}\\s+)?usage\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
      checkPreUsageConflict: true,
    },
    {
      re: new RegExp(
        `\\busage\\s+(?:of|for|on)\\s+${enSubj}\\s+(?:increases?|rises?|grows?|goes\\s+up|is\\s+increased|is\\s+raised|scales?\\s+up)\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: /\busage\s+(?:increases?|rises?|grows?|goes\s+up|is\s+increased|is\s+raised|scales?\s+up)\s+(?:by\s+)?%/i,
    },
    { re: /\buse\s+%\s+more\b/i },
    {
      re: /(?:用量|利用量|使用量)\s*(?:上涨|增加|增长|提高|上升|多用|上调|提升|涨|增)了?\s*%/,
    },
    {
      re: /(?:增加|提高|多用|上调)\s*([^，。！？?,.;:%]{0,30}?)\s*%\s*的?(?:用量|利用量|使用量)/,
      keepGroup: 1,
    },
    {
      re: /(?:利用|使用)量(?:を|が)?\s*%\s*(?:増加|増や|増え|引き上げ|上昇|上が|上乗せ)/,
    },
  ]
  if (options.allowBareFollowUp) {
    increasePatterns.push({
      re: /^(?:what\s+about\s+|how\s+about\s+|and\s+)?(?:increas(?:e|ing)|up)\s+by\s+%|^(?:那|如果|换成)?(?:上涨|增加|增长|提高|涨)\s*%|^(?:では|じゃあ|もし)?\s*%\s*(?:増加|増や|増え)/i,
    })
  }
  for (const { re } of increasePatterns) {
    if (re.test(phrase)) {
      return tryPatterns(increasePatterns, "increaseBy", 100000)
    }
  }

  // 3. reduceBy
  // End at "less usage" so "less usage fees" cannot imply a volume cut.
  const reduceByPatterns: PatternRule[] = [
    { re: /\bwith\s+%\s+less\s+usage[?.!？]?\s*$/i },
    {
      re: new RegExp(
        `\\b(?:cut|reduce|decrease|lower|scale\\s+down)\\s+usage\\s+(?:of|for|on)\\s+${enSubj}\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: new RegExp(
        `\\b(?:scale|bring)\\s+usage\\s+(?:of|for|on)\\s+${enSubj}\\s+down\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: new RegExp(
        `\\b(?:scale|bring)\\s+(?:${enSubj}\\s+)?usage\\s+down\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
      checkPreUsageConflict: true,
    },
    {
      re: new RegExp(
        `\\b(?:cut|reduce|decrease|lower|scale\\s+down)\\s+(?:${enSubj}\\s+)?usage\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
      checkPreUsageConflict: true,
    },
    {
      re: new RegExp(
        `\\busage\\s+(?:of|for|on)\\s+${enSubj}\\s+(?:drops?|decreases?|falls?|goes\\s+down|is\\s+reduced|is\\s+cut|is\\s+lowered)\\s+(?:by\\s+)?%`,
        "i"
      ),
      keepGroup: 1,
    },
    {
      re: /\busage\s+(?:drops?|decreases?|falls?|goes\s+down|is\s+reduced|is\s+cut|is\s+lowered)\s+(?:by\s+)?%/i,
    },
    { re: /\buse\s+%\s+less\b/i },
    {
      re: /(?:用量|利用量|使用量)\s*(?:减少|降低|下降|削减|缩减|调降|减|降)了?\s*%/,
    },
    {
      re: /(?:减少|降低|削减|缩减)\s*([^，。！？?,.;:%]{0,30}?)\s*%\s*的?(?:用量|利用量|使用量)/,
      keepGroup: 1,
    },
    {
      re: /(?:利用|使用)量(?:を|が)?\s*%\s*(?:削減|減ら|減っ|減少|下げ|下が|落と|抑え)/,
    },
  ]
  if (options.allowBareFollowUp) {
    reduceByPatterns.push({
      re: /^(?:what\s+about\s+|how\s+about\s+|and\s+)?(?:reduc(?:e|ing)|cut(?:ting)?|down)\s+by\s+%|^(?:那|如果|换成)?(?:减少|降低|削减|缩减|减|降)\s*%|^(?:では|じゃあ|もし)?\s*%\s*(?:削減|減ら|減少|下げ)/i,
    })
  }
  for (const { re } of reduceByPatterns) {
    if (re.test(phrase)) {
      return tryPatterns(reduceByPatterns, "reduceBy", 10000)
    }
  }

  return null
}

function classifyRanking(
  text: string,
  isModeSwitch: boolean
): {
  direction: ChangeDirection
  hasRelative: boolean
  hasFastestGrowth: boolean
  hasCurrentSpend: boolean
  asksChange: boolean
  ranking: RankRequest | null
  ambiguousRanking: boolean
} {
  const hasFastestGrowth = fastestGrowthPattern.test(text)
  const hasRelative = relativeRank.test(text) || hasFastestGrowth
  const hasAbsoluteModifier = absoluteModifierPattern.test(text)
  const hasIncrease = increaseDirectionPattern.test(text)
  const hasDecrease = decreaseDirectionPattern.test(text)
  const hasUndirectedChange = undirectedChangePattern.test(text)
  const hasCompareOnly = compareOnlyPattern.test(text)
  const hasCurrentSpend = currentSpendPattern.test(text)
  const asksAbsoluteRate = absoluteRatePattern.test(text)

  let direction: ChangeDirection = "none"
  if (hasAbsoluteModifier) {
    direction = "undirected"
  } else if (hasIncrease && !hasDecrease) {
    direction = "increase"
  } else if (hasDecrease && !hasIncrease) {
    direction = "decrease"
  } else if (hasIncrease && hasDecrease) {
    direction = "undirected"
  } else if (hasUndirectedChange || hasCompareOnly) {
    direction = "undirected"
  }

  const asksChange =
    hasIncrease ||
    hasDecrease ||
    hasUndirectedChange ||
    hasCompareOnly ||
    hasRelative ||
    hasAbsoluteModifier

  const conflictingDirections =
    hasIncrease &&
    hasDecrease &&
    /\bor\b|还是|或者|或|または|もしくは/i.test(text) &&
    !asksAbsoluteRate
  const ambiguousRanking =
    conflictingDirections ||
    (hasCurrentSpend &&
      (hasRelative || hasIncrease || hasDecrease || hasUndirectedChange))

  if (ambiguousRanking) {
    return {
      direction,
      hasRelative,
      hasFastestGrowth,
      hasCurrentSpend,
      asksChange,
      ranking: null,
      ambiguousRanking: true,
    }
  }

  let ranking: RankRequest | null = null
  if (hasRelative) {
    if (direction === "decrease" && !asksAbsoluteRate) {
      ranking = { mode: "growth", growthDirection: "decrease" }
    } else if (asksAbsoluteRate || direction === "undirected") {
      ranking = { mode: "growth", growthDirection: "absolute" }
    } else if (
      isModeSwitch ||
      (sortVerbPattern.test(text) &&
        !superlative.test(text) &&
        !hasFastestGrowth)
    ) {
      ranking = { mode: "growth", growthDirection: "signed" }
    } else {
      ranking = { mode: "growth", growthDirection: "increase" }
    }
  } else if (
    hasAbsoluteModifier ||
    (direction === "undirected" && (hasUndirectedChange || isModeSwitch))
  ) {
    ranking = { mode: "movement" }
  } else if (direction === "decrease") {
    ranking = { mode: "decrease" }
  } else if (direction === "increase") {
    ranking = { mode: "increase" }
  } else if (hasCurrentSpend) {
    ranking = { mode: "current" }
  }

  return {
    direction,
    hasRelative,
    hasFastestGrowth,
    hasCurrentSpend,
    asksChange,
    ranking,
    ambiguousRanking: false,
  }
}

export function parseCostIntent(
  question: string,
  options: {
    allowBareScenarioFollowUp?: boolean
    allowModelTokens?: boolean
  } = {}
): ParsedCostIntent {
  const normalized = question.replaceAll("％", "%")
  const mentionsUsage = usageWord.test(normalized)
  const asksBillingPay = enBillingPayPattern.test(normalized)

  // Distinguish observed/historical premise checks ("check if X increased by
  // 20%. What was the actual cost change?") from hypothetical/future scenarios
  // (including forecasts mentioning "actual cost be" or "from observed spend").
  const withoutVerificationIf = normalized.replace(enVerificationIfMask, " ")
  const hasVerificationIf = verificationIfPattern.test(normalized)
  const hasFutureConditionalModal =
    futureConditionalModalPattern.test(normalized)
  const asksObservedChange =
    pastObservedQuestionPattern.test(normalized) ||
    (observedChangeMeasurePattern.test(normalized) &&
      !hasFutureConditionalModal)
  const hasDeclarativePastCostChange =
    declarativePastCostChangePattern.test(normalized)
  const hasExplicitHypothetical =
    explicitHypotheticalCuePattern.test(withoutVerificationIf) ||
    /\bif\b/i.test(withoutVerificationIf)
  const isHistoricalPremise =
    asksObservedChange ||
    ((hasVerificationIf || hasDeclarativePastCostChange) &&
      !hasExplicitHypothetical)

  const scenarioMatch = isHistoricalPremise
    ? null
    : matchUsageScenario(normalized, {
        allowBareFollowUp: options.allowBareScenarioFollowUp,
        allowModelTokens: options.allowModelTokens,
      })

  const hasHypotheticalFrame =
    !isHistoricalPremise &&
    (scenarioMatch !== null ||
      hypotheticalFramePattern.test(withoutVerificationIf))

  let usageClause: ParsedUsageClause
  if (isHistoricalPremise) {
    usageClause = {
      kind: "historical_premise",
      plan: null,
      hasHypotheticalFrame: false,
      routesToCost: false,
      hasUsagePremise: mentionsUsage,
    }
  } else if (scenarioMatch) {
    usageClause = {
      kind: "hypothetical",
      plan: scenarioMatch.plan,
      hasHypotheticalFrame: true,
      routesToCost: true,
      hasUsagePremise: false,
    }
  } else if (hasHypotheticalFrame) {
    const routesToCost =
      (mentionsUsage &&
        (explicitSavingsAskPattern.test(normalized) ||
          asksBillingPay ||
          normalized.includes("%") ||
          /\b(?:double|triple|half|halve)\b|翻倍|减半/i.test(normalized))) ||
      /\bhow\s+much\s+(?:could|would|can)\s+we\s+save\b.*\busage\b/i.test(
        normalized
      )
    usageClause = {
      kind: "hypothetical",
      plan: null,
      hasHypotheticalFrame: true,
      routesToCost,
      hasUsagePremise: false,
    }
  } else {
    usageClause = {
      kind: "none",
      plan: null,
      hasHypotheticalFrame: false,
      routesToCost: false,
      hasUsagePremise: false,
    }
  }

  const targetText = scenarioMatch ? scenarioMatch.residual : normalized
  const isModeSwitch = rankCuePattern.test(targetText)
  const ranked = classifyRanking(targetText, isModeSwitch)
  const modeSwitch = isModeSwitch ? ranked.ranking : null
  const rankedTarget =
    byModel(targetText) ||
    (modelWords.test(targetText) && ranked.hasFastestGrowth) ||
    modeSwitch !== null

  return {
    coverage: coveragePattern.test(targetText),
    gaps: gapsPattern.test(targetText),
    asksWhy: whyPattern.test(targetText),
    asksBillingPay,
    priorPeriod: priorPattern.test(targetText),
    currentPeriod: currentPattern.test(targetText),
    refersPrevious: refersPattern.test(targetText),
    overallScope: overallPattern.test(targetText),
    mentionsUsage,
    asksChange: ranked.asksChange,
    hasRelative: ranked.hasRelative,
    hasFastestGrowth: ranked.hasFastestGrowth,
    hasCurrentSpend: ranked.hasCurrentSpend,
    direction: ranked.direction,
    modeSwitch,
    ranking: ranked.ranking,
    ambiguousRanking: ranked.ambiguousRanking,
    rankedTarget,
    usageClause,
    targetText,
  }
}
