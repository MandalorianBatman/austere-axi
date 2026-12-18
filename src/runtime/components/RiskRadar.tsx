import React, { useId, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";
import { reportRuntimeError } from "../env.ts";
import { parseRisks, riskStep, worstRisk } from "./_card-parse.ts";
import type { RiskRating } from "./_card-parse.ts";

const riskProps = z.object({ risks: z.array(z.string()) });

/** A point `d` out from the centre `c` along spoke `i` of `n`, the first pointing up. */
function spoke(c: number, d: number, i: number, n: number): [number, number] {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
  return [c + d * Math.cos(a), c + d * Math.sin(a)];
}

/** The radar: one spoke per dimension, a dot per rated one at its level, the shape filled in the worst level's tone. */
function Radar({
  ratings,
  size,
  labels,
  large,
}: {
  ratings: RiskRating[];
  size: number;
  labels?: boolean;
  large?: boolean;
}) {
  const pad = labels ? 62 : large ? 8 : 3;
  const c = size / 2;
  const r = c - pad;
  const n = ratings.length;
  const at = (i: number, d: number) => spoke(c, d, i, n);
  const ring = (f: number) => ratings.map((_, i) => at(i, r * f).join(",")).join(" ");
  const rated = ratings.filter((x) => x.level);
  const shape = ratings.map((x, i) => at(i, (r * riskStep(x.level)) / 3).join(",")).join(" ");
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {[1 / 3, 2 / 3, 1].map((f) => (
        <polygon key={f} points={ring(f)} className="austere-risk-ring" />
      ))}
      {ratings.map((x, i) => {
        const [ex, ey] = at(i, r);
        return (
          <line key={x.axis.key} x1={c} y1={c} x2={ex} y2={ey} className="austere-risk-spoke" />
        );
      })}
      {rated.length > 1 ? <polygon points={shape} className="austere-risk-shape" /> : null}
      {ratings.map((x, i) => {
        if (!x.level) {
          if (!large) return null;
          const [ux, uy] = at(i, r);
          return (
            <circle key={x.axis.key} cx={ux} cy={uy} r={3.5} className="austere-risk-unrated" />
          );
        }
        const [dx, dy] = at(i, (r * riskStep(x.level)) / 3);
        return (
          <circle
            key={x.axis.key}
            cx={dx}
            cy={dy}
            r={large ? 4.5 : labels ? 3.5 : 2}
            className={`austere-risk-dot is-${x.level}`}
          />
        );
      })}
      {labels
        ? ratings.map((x, i) => {
            const [lx, ly] = at(i, r + 12);
            const anchor = Math.abs(lx - c) < 4 ? "middle" : lx > c ? "start" : "end";
            return (
              <text
                key={x.axis.key}
                x={lx}
                y={ly + 4}
                textAnchor={anchor}
                className="austere-risk-label"
              >
                {x.axis.label}
              </text>
            );
          })
        : null}
    </svg>
  );
}

const LARGE = 128;
/** Half a dot's hover and focus target. */
const TARGET = 9;
/** The narrowest page with room for the large radar and a note beside it. */
const WIDE = "(min-width: 520px)";

/** Room for the large radar: a wide page that is not drawn inside a small card (card density). */
function useRoom(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const q = window.matchMedia(WIDE);
      q.addEventListener("change", changed);
      return () => q.removeEventListener("change", changed);
    },
    () =>
      window.matchMedia(WIDE).matches && document.documentElement.dataset.austereDensity !== "card",
  );
}

/** A note's width, and the gap between it and the chart (austere.css). */
const NOTE = 236;
const GAP = 8;

/** Open the notes on the side with room: a radar in a row or a narrow column is not at the right edge. */
function placeNotes(chart: HTMLElement): void {
  const r = chart.getBoundingClientRect();
  const right = document.documentElement.clientWidth - r.right;
  const flip = r.left < NOTE + GAP && right > r.left;
  chart.classList.toggle("is-flipped", flip);
  chart.style.setProperty("--note-room", `${(flip ? right : r.left) - GAP}px`);
}

/** The legend's widest, its gap under the mark, and its least distance from the page's sides (austere.css). */
const LEGEND = 380;
const DROP = 4;
const EDGE = 12;

/**
 * Each open legend's radar and, on a page sized to its frame (a card), that page and the height the legend needs it
 * to be. Two can be open at once, one by hover and one by focus: the page holds the taller, and closing one keeps
 * the other's.
 */
const open = new Map<HTMLElement, { main: HTMLElement | null; height: number }>();

/** A card's page as tall as its tallest open legend needs, or its own height when none is open. */
function fit(main: HTMLElement): void {
  let most = 0;
  for (const o of open.values()) if (o.main === main) most = Math.max(most, o.height);
  main.style.minHeight = most ? `${most}px` : "";
}

/** The page narrowed or widened (a phone turned, a window resized) while a legend is open. */
function placeOpen(): void {
  for (const risk of [...open.keys()]) placeLegend(risk);
}

/**
 * Open the legend on screen. It ends under the radar's right edge where there is room; a radar first in a row is
 * only as wide as its mark, at the page's left, so its legend moves right until it fits. A page sized to its frame
 * (a card) grows to hold the legend while it is open, or the frame would cut it off.
 */
function placeLegend(risk: HTMLElement): void {
  const legend = risk.querySelector<HTMLElement>(".austere-risk-legend");
  if (!legend) return;
  const r = risk.getBoundingClientRect();
  const page = document.documentElement.clientWidth;
  const width = Math.min(LEGEND, page - 2 * EDGE);
  const end = Math.min(Math.max(r.right, EDGE + width), page - EDGE);
  risk.style.setProperty("--legend-width", `${width}px`);
  risk.style.setProperty("--legend-right", `${r.right - end}px`);
  if (!open.size) window.addEventListener("resize", placeOpen);
  const main = risk.closest<HTMLElement>(".austere-page");
  if (!main || !("austereFitted" in document.documentElement.dataset)) {
    open.set(risk, { main: null, height: 0 });
    return;
  }
  // Shown for the reading: the hover rule may not apply until after this event.
  legend.style.display = "block";
  const bottom = r.bottom + DROP + legend.offsetHeight + EDGE;
  legend.style.display = "";
  open.set(risk, { main, height: Math.ceil(bottom - main.getBoundingClientRect().top) });
  fit(main);
}

/** The legend has closed, or its radar has gone (a redrawn card, a page now wide enough for the large radar). */
function releaseLegend(risk: HTMLElement): void {
  const was = open.get(risk);
  if (!was) return;
  open.delete(risk);
  if (!open.size) window.removeEventListener("resize", placeOpen);
  if (was.main) fit(was.main);
}

/** The large radar: each dot is its own target, with its note beside the chart on hover or focus. */
function Chart({ ratings, summary }: { ratings: RiskRating[]; summary: string }) {
  const id = useId();
  const c = LARGE / 2;
  return (
    <div
      className="austere-risk-chart"
      role="group"
      aria-label={summary}
      onPointerEnter={(e) => placeNotes(e.currentTarget)}
      onFocus={(e) => placeNotes(e.currentTarget)}
    >
      <Radar ratings={ratings} size={LARGE} large />
      {ratings.map((x, i) => {
        const [dx, dy] = spoke(
          c,
          ((c - 8) * (x.level ? riskStep(x.level) : 3)) / 3,
          i,
          ratings.length,
        );
        const level = x.level ?? "not rated";
        const why = x.why || (x.level ? x.axis.levels[x.level] : "");
        return (
          <React.Fragment key={x.axis.key}>
            {/* Not a button: a click on a control is the control's own, and this one is a part to annotate. */}
            <span
              role="img"
              tabIndex={0}
              className="austere-risk-hit"
              style={{ left: dx - TARGET, top: dy - TARGET }}
              aria-label={`${x.axis.label}: ${level}`}
              aria-describedby={`${id}-${x.axis.key}`}
              data-austere-part={x.axis.label}
              onKeyDown={(e) => {
                // Esc lets the note go and nothing under it, such as the focused card around the frame.
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.blur();
              }}
            />
            <div
              id={`${id}-${x.axis.key}`}
              role="tooltip"
              className="austere-risk-note"
              style={{ top: Math.min(Math.max(dy - 24, 0), 48) }}
            >
              <b>{x.axis.label}</b>
              <span className={`austere-risk-level is-${x.level ?? "none"}`}>{level}</span>
              {why ? <span className="austere-risk-why">{why}</span> : null}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

function RiskRadarView({ props, statementId }: RendererArgs<z.infer<typeof riskProps>>) {
  const { ratings, problems } = useMemo(() => parseRisks(props.risks), [props.risks]);
  const worst = worstRisk(ratings);
  const room = useRoom();
  // React runs no blur or pointer-leave for an element it removes, so the small radar lets go when it is detached.
  const smallRisk = React.useRef<HTMLElement | null>(null);
  const smallRef = React.useCallback((el: HTMLDivElement | null) => {
    if (!el && smallRisk.current) releaseLegend(smallRisk.current);
    smallRisk.current = el;
  }, []);
  React.useEffect(() => {
    if (!worst && problems.length)
      reportRuntimeError({
        source: "risk-radar",
        statementId,
        component: "RiskRadar",
        message: problems.join(" "),
      });
  }, [worst, problems, statementId]);
  if (!worst) return <div className="austere-render-error">RiskRadar: {problems.join(" ")}</div>;
  const summary = `Risk: worst is ${worst}`;
  if (room)
    return (
      <div className={`austere-risk is-large is-${worst}`} data-austere-part="risk">
        <Chart ratings={ratings} summary={summary} />
      </div>
    );
  return (
    <div
      ref={smallRef}
      className={`austere-risk is-${worst}`}
      onPointerEnter={(e) => placeLegend(e.currentTarget)}
      onFocus={(e) => placeLegend(e.currentTarget)}
      // Open while hovered or focused, as the legend's rule shows it: the one that ends asks whether the other holds.
      onPointerLeave={(e) => {
        if (!e.currentTarget.matches(":focus-within")) releaseLegend(e.currentTarget);
      }}
      onBlur={(e) => {
        const risk = e.currentTarget;
        if (!risk.contains(e.relatedTarget) && !risk.matches(":hover")) releaseLegend(risk);
      }}
    >
      {/* Focus shows the legend as hover does; the radar itself is a picture of the rows under it. */}
      <div
        className="austere-risk-mark"
        tabIndex={0}
        role="img"
        aria-label={`${summary}. Focus for each dimension.`}
        data-austere-part="risk"
      >
        <Radar ratings={ratings} size={44} />
      </div>
      <div className="austere-risk-legend">
        <div className="austere-risk-head">{summary}</div>
        <Radar ratings={ratings} size={236} labels />
        <dl>
          {ratings.map((x) => (
            <div key={x.axis.key} className="austere-risk-row" data-austere-part={x.axis.label}>
              <dt>{x.axis.label}</dt>
              <dd className={`austere-risk-level is-${x.level ?? "none"}`}>
                {x.level ?? "not rated"}
              </dd>
              <dd className="austere-risk-why">
                {x.why || (x.level ? x.axis.levels[x.level] : "")}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

export default austereComponent({
  name: "RiskRadar",
  group: "Content",
  tier: "extended",
  props: riskProps,
  description:
    'A merge\'s risk on seven dimensions, drawn at the top right (small where narrow); hover or focus for notes. One line each: "<dimension>: low|medium|high - why", dimensions Blast radius, Behavior, Undo, Evidence, Sensitivity, Novelty, Dependencies. Notes name the dimension.',
  renderer: RiskRadarView,
  keywords: ["risk", "merge", "radar", "blast radius", "pull request", "review"],
  example: `mergeRisk = RiskRadar(["Blast radius: low - one new button on one page", "Behavior: low - nothing that worked before changes", "Undo: low - reverting removes the button; no saved data moves", "Evidence: low - the export ran on real November data", "Sensitivity: medium - the file holds your spending", "Novelty: low - uses the download helper the app has", "Dependencies: low - no new libraries"])`,
  stress: `stressRisk = RiskRadar(["- **Blast radius**: HIGH — shared_session_store_used_by_every_service_in_the_monorepo_including_billing", "behaviour med: opt-in", "undo: high", "Evidence - medium: tests only", "Vibes: low", "deps", "Novelty: low", "Novelty: high - rated twice", ""])`,
});
