import { plotData } from "../src/components/traces/assistant/plot.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { vizInputSchema } from "@antv/ava/browser"
import { JSDOM } from "jsdom"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { nativeUiHarness } from "./nativeUiHarness.ts"

const { WindowChart } = nativeUiHarness({
  "@antv/ava/browser": { vizInputSchema },
}).load<typeof import("../src/components/traces/assistant/WindowChart.tsx")>(
  "components/traces/assistant/WindowChart.tsx"
)
const { CostComparisonChart } = nativeUiHarness({
  "@antv/ava/browser": { vizInputSchema },
}).load<
  typeof import("../src/components/traces/assistant/CostComparisonChart.tsx")
>("components/traces/assistant/CostComparisonChart.tsx")

function render(props: ComponentProps<typeof WindowChart>) {
  return JSDOM.fragment(renderToStaticMarkup(createElement(WindowChart, props)))
}

function renderComparison(props: ComponentProps<typeof CostComparisonChart>) {
  return JSDOM.fragment(
    renderToStaticMarkup(createElement(CostComparisonChart, props))
  )
}

test("grouped AVA bars keep a shared scale and a stable series order across missing values", () => {
  const chart = render({
    title: "P95",
    rows: [
      { label: "A", group: "Previous", value: null },
      { label: "A", group: "Current", value: 0 },
      { label: "B", group: "Current", value: 16 },
      { label: "B", group: "Previous", value: 8 },
    ],
    formatValue: (value) => `${value} ms`,
  })
  assert.equal(chart.querySelector("figcaption")?.textContent, "P95")
  assert.deepEqual(
    Array.from(chart.querySelectorAll("dl"), (d) => d.textContent),
    ["Previouscommon.noData", "Current0 ms", "Previous8 ms", "Current16 ms"]
  )
  assert.deepEqual(
    Array.from(chart.querySelectorAll("rect"), (bar) =>
      bar.getAttribute("width")
    ),
    ["0%", "50%", "100%"]
  )
})

test("untrusted model labels stay plain text and all-zero data stays measurable", () => {
  const label = '<script src="https://invalid.example"></script>'
  const chart = render({
    title: "Calls",
    rows: [
      { label, value: 0 },
      { label: "__proto__", value: 0 },
    ],
  })
  assert.equal(chart.querySelector("dt")?.textContent, label)
  assert.equal(chart.querySelector("script, iframe, img"), null)
  assert.equal(chart.querySelectorAll('rect[width="0%"]').length, 2)
  const missing = render({
    title: "Calls",
    rows: [
      { label, value: null },
      { label: "B", value: NaN },
    ],
  })
  assert.equal(missing.querySelector("figure"), null)
})

test("a waterfall reconciles signed contributions against the independent end count", () => {
  const steps = plotData("waterfall", [100, -30, 20, 10, 100])
  assert.deepEqual(
    steps.map(({ base, end }) => [base, end]),
    [
      [0, 100],
      [100, 70],
      [70, 90],
      [90, 100],
      [0, 100],
    ]
  )
  assert.deepEqual(plotData("waterfall", [100, -10, 99]), [])
  assert.deepEqual(plotData("column", [1, NaN]), [])
})

test("CostComparisonChart renders paired non-negative bars on a shared scale with signed deltas and safe labels", () => {
  const xss = '<script src="https://invalid.example"></script>'
  const chart = renderComparison({
    title: "Model spend · Absolute movement",
    baselineLabel: "Previous",
    currentLabel: "Current",
    unit: "USD",
    rows: [
      {
        label: "Model C",
        baselineValue: 100,
        currentValue: 40,
        baselineDisplay: "USD 100.00",
        currentDisplay: "USD 40.00",
        deltaSign: "−",
        deltaDisplay: "−USD 60.00",
        growthDisplay: "−60.00%",
      },
      {
        label: xss,
        baselineValue: 0,
        currentValue: 50,
        baselineDisplay: "USD 0.00",
        currentDisplay: "USD 50.00",
        deltaSign: "+",
        deltaDisplay: "+USD 50.00",
        growthDisplay: null,
        zeroBaseline: true,
      },
    ],
    note: "Excluded from growth rate (zero previous baseline): Model D.",
  })
  assert.equal(
    chart.querySelector("figcaption")?.textContent,
    "Model spend · Absolute movement"
  )
  assert.equal(chart.querySelector("script, iframe, img"), null)
  assert.deepEqual(
    Array.from(
      chart.querySelectorAll('[data-testid="cost-comparison-delta"]'),
      (el) => el.textContent
    ),
    ["−USD 60.00", "+USD 50.00"]
  )
  assert.equal(
    chart.querySelector('[data-testid="cost-comparison-growth"]')?.textContent,
    "(−60.00%)"
  )
  assert.ok(
    chart.querySelector('[data-testid="cost-comparison-zero-baseline"]')
  )
  assert.deepEqual(
    Array.from(chart.querySelectorAll("rect"), (bar) =>
      bar.getAttribute("width")
    ),
    ["100%", "40%", "0%", "50%"]
  )
  assert.equal(
    chart.querySelector('[data-testid="cost-comparison-note"]')?.textContent,
    "Excluded from growth rate (zero previous baseline): Model D."
  )
  assert.ok(chart.textContent?.includes(xss))

  const invalid = renderComparison({
    title: "Invalid",
    baselineLabel: "Previous",
    currentLabel: "Current",
    unit: "USD",
    rows: [
      {
        label: "Neg",
        baselineValue: -1,
        currentValue: 10,
        baselineDisplay: "−USD 1.00",
        currentDisplay: "USD 10.00",
        deltaSign: "+",
        deltaDisplay: "+USD 11.00",
        growthDisplay: null,
      },
    ],
  })
  assert.equal(invalid.querySelector("figure"), null)
})
