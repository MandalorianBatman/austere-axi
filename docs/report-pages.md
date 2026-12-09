# Report pages

How an agent turns a backtest result into a page, what it costs in tokens, and where the format stops being enough. The worked example is [`examples/backtest-report.html`](../examples/backtest-report.html): a futures calendar-spread roll backtest on **synthetic data** (the page says so). Nothing in it is a market result.

## What the page holds

| Part | Components |
|---|---|
| Title and a synthetic-data warning | `MarkDownRenderer`, `Callout` |
| Results (net P&L, max drawdown, rolls won, days in the market), P&L and drawdown against holding all month | `Card`, `CardHeader`, `OverviewCardBlock`, `OverviewCardItem`, `Text`, `MetricIndicatorInline` |
| Equity curve, the strategy against holding all month | `LineChart`, `Series` |
| Roll window against cost: a sweep, the current setting ringed | `Heatmap`, `HeatRow`, `MarkDownRenderer` |
| The six trades | `Table`, `Col` |
| Method | `MarkDownRenderer` |
| Parameters: roll window, cost per day | `Form`, `FormControl`, `Slider`, `Input`, `Buttons`, `Button` |

Only components that ship today. `Heatmap` comes from the bundled `diagrams` pack, which needs no tag ([Components and packs](components-and-packs.md#bundled-packs)). There is no report-specific component.

## Layout

The page is one reading column, 830 px wide. Each `Card` is a section, with a thin line between sections.

- Open each card with a titled `CardHeader`, its subtitle saying what the numbers are (window, costs, units). The reader can fold a card to its title.
- Say that the data is synthetic in a `Callout` near the top.
- KPIs: one `OverviewCardBlock`. The column puts two figures to a row, so an even count fills it.
- Charts and tables full width: one per card, or one per tab in `Tabs`. Two charts side by side get under 400 px each, too little for a long series.
- A sweep of two parameters fits a `Heatmap`: one `HeatRow` per value of one, a column per value of the other, the current setting ringed. Say under it what to read from it.
- Tables sit on a faint fill. At 480 px and under a table shows each row as label/value lines, so keep column labels short. The reader can sort by any column; over 30 rows a table scrolls in its own frame, about two thirds of the window tall, with a filter box above, so write the rows that matter first.
- The parameter `Form` after the results it changes, its deciding button `"primary"`.

## From a backtest result to a page

1. Run the backtest in your own code. The page does not compute anything.
2. Write one statement per result the reader may want to question: each KPI is its own `OverviewCardItem`, each sweep row its own `HeatRow`, each chart and each table its own statement. Name them by meaning (`equityChart`, `tradesTable`, `kpiPnl`, `sweep7`), because feedback comes back addressed by name.
3. Put the numbers in as arrays: `LineChart(labels, [Series("7-day window", values), Series("Hold all month", values)], ...)`, `Heatmap(columns, [HeatRow("7 days", values)])` and `Table([Col("Net", values, "number")])`. Round before you write; every digit costs tokens. The example plots every 5th trading day, not every day.
4. Put the parameters in a `Form` whose button sends `@ToAssistant("...")`, and give the form and each field a name you can read in the payload (`backtestParams`, `windowDays`, `costPerDay`).
5. Say on the page that the data is synthetic (or what it is). The example does it in a `Callout` and again in the method text.

## The patch-only flow

The reviewer moves the roll window slider from 7 to 10 and presses **Run backtest**, then **Send**. The agent's `poll` returns this item (real output):

```yaml
items:
  - action: Re-run the backtest with these parameters
    form:
      backtestParams:
        windowDays: [10]
```

`form` holds every field with a value, including one the page pre-set and the reviewer left alone: a reviewer who types a cost and leaves the slider sends `windowDays: [7]` and `costPerDay: "1.8"`. A slider value comes as an array, an `Input` value as a string even with `numeric: true`. Here the cost was left empty, so `costPerDay` is absent; treat a missing field as unchanged (the field says "Leave empty to keep 1.2").

The agent re-runs the backtest with a 10-day window and the cost unchanged at 1.2, then sends the statements that changed, and only those:

```sh
austere-axi patch examples/backtest-report.html <<'PATCH'
title = MarkDownRenderer("# Backtest: calendar-spread roll\n\nStrategy research · 180 trading days, 6 contract rolls · 10-day window, cost 1.2 pts a day")
kpiCard = Card([CardHeader("Results", "10-day window, after costs"), kpiBlock])
kpiDrawdown = OverviewCardItem("drawdown", Text("text", "Max drawdown"), MetricIndicatorInline("4.1 pts", "holding all month: 24.3"))
kpiWon = OverviewCardItem("won", Text("text", "Rolls won"), MetricIndicatorInline("6 of 6", "smallest +25.4"))
kpiExposure = OverviewCardItem("exposure", Text("text", "Days in the market"), MetricIndicatorInline("60 of 180", "10 per roll"))
equityChart = LineChart(["5", "10", ... "180"], [Series("10-day window", [0, 0, ... 158]), Series("Hold all month", [-7, -13, ... 37])], "linear", "Trading day", "P&L (pts)", 260)
sweep7 = HeatRow("7 days", [183, 158, 133, 108])
sweep10 = HeatRow("10 days", [194, 158, 122, 86], "1.2/day")
tradesCard = Card([CardHeader("Trades", "Enter at the close 10 days before expiry, exit at the close on expiry day. Cost is 12.0 pts a roll."), tradesTable])
tradesTable = Table([Col("Roll", ["1", ... "6"]), Col("Days", ["20 → 30", ... "170 → 180"]), Col("Premium", ["139.8 → 101.9", ... "134.2 → 96.1"]), Col("Net", ["+25.9", "+28.5", "+25.8", "+25.4", "+26.3", "+26.1"], "number")])
windowField = FormControl("Roll window (days before expiry)", Slider("windowDays", "discrete", 1, 15, 1, [10], " "), "Hold the spread this many trading days before the near contract expires.")
paramButtons = Buttons([Button("Run backtest", @ToAssistant("Re-run the backtest with these parameters"), "primary"), Button("Keep 10 days", @ToAssistant("Keep the 10-day roll window"), "secondary")])
PATCH
```

`...` marks long arrays shortened here; the agent sends them in full. The command printed `status: patched` and `check: ok (28 statements)`. The page changed in place and the review chrome's Changes button appeared, reading `v1 → v2`. The Net column sums to the P&L (25.9 + 28.5 + 25.8 + 25.4 + 26.3 + 26.1 = 158.0), and the ringed sweep cell reads 158 too.

- **A value the page repeats is patched everywhere it appears.** The window is in the title, two card subtitles, the series name, the slider and a button, so each of those statements is sent.
- **Moving the ring takes two rows:** `sweep7` loses it, `sweep10` gets it. The other rows and the `Heatmap` are not sent.
- **What reads the same is left out.** `kpiPnl` says +158 for both windows, so it was not sent; nor were the sweep text, the method or the cost field.

For a roll window of 10 instead of 7 the patch is ~598 tokens, the equity chart 172 of them. The whole page is ~1,187.

## Token cost

Counts use the repo's estimate (characters ÷ 3.8), not a model tokenizer. Treat them as rough.

| What | Tokens |
|---|---|
| The example page, 28 statements | ~1,187 |
| The patch above (12 statements) | ~598 |
| The page's equity chart: two series, 36 points each (every 5th day) | ~172 |
| The same chart with all 180 days | ~722 |
| One `LineChart` with 500 points and its labels | ~1,480 |
| The same 500 values without labels | ~560 |
| One chart with two 500-point series | ~1,990 |

The 500-point rows use labels `"1"` to `"500"` and a random walk of whole numbers from -9 to 129, mostly two digits.

Rules of thumb:

- A point costs about 3 tokens with its label. The label is over half of that, so short labels (`"1"`, `"2"`) matter more than rounding.
- A chart is one statement. Moving one point re-sends every series in it. A parameter change that moves every point costs the same as one that moves one.
- Resample long series before they get expensive. Every 5th day keeps the example's chart at ~172 tokens; every day would be ~722, to write and again to patch.

## Where the format stops

- **Run does not recompute.** The button sends the parameters to the agent. Nothing on the page re-runs a backtest by itself; if no agent is listening, the page stays as it was. Recomputing in the page is out of scope for this format.
- **Every parameter change costs an agent turn** and the tokens of the changed statements. There is no live slider that drags a chart.
- **A chart is one statement.** A reviewer can comment on the chart, not on a single point or a date range. A `Heatmap` is finer: each `HeatRow` is its own statement, and a note can point at a row or a column.
- **Series come as literal arrays.** The agent writes every number; there is no data file or query to point at.
- **A slider sends its value only when the form is sent.** There is no preview of the result while the reviewer drags.

When a report needs more than this, give it fewer points, split it into several pages, or link out to a notebook.
