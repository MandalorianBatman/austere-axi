import React, { useMemo } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";
import { reportRuntimeError } from "../env.ts";
import { parseRisks, riskStep, worstRisk } from "./_card-parse.ts";
import type { RiskRating } from "./_card-parse.ts";

const riskProps = z.object({ risks: z.array(z.string()) });

/** The radar: one spoke per dimension, a dot per rated one at its level, the shape filled in the worst level's tone. */
function Radar({
  ratings,
  size,
  labels,
}: {
  ratings: RiskRating[];
  size: number;
  labels?: boolean;
}) {
  const pad = labels ? 62 : 3;
  const c = size / 2;
  const r = c - pad;
  const n = ratings.length;
  const at = (i: number, d: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [c + d * Math.cos(a), c + d * Math.sin(a)];
  };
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
        if (!x.level) return null;
        const [dx, dy] = at(i, (r * riskStep(x.level)) / 3);
        return (
          <circle
            key={x.axis.key}
            cx={dx}
            cy={dy}
            r={labels ? 3.5 : 2}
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

function RiskRadarView({ props, statementId }: RendererArgs<z.infer<typeof riskProps>>) {
  const { ratings, problems } = useMemo(() => parseRisks(props.risks), [props.risks]);
  const worst = worstRisk(ratings);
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
  return (
    <div className={`austere-risk is-${worst}`}>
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
    'A merge\'s risk on seven dimensions, drawn small at the top right; hover or focus shows the legend. One line each: "<dimension>: low|medium|high - why", dimensions Blast radius, Behavior, Undo, Evidence, Sensitivity, Novelty, Dependencies. Notes name the dimension.',
  renderer: RiskRadarView,
  keywords: ["risk", "merge", "radar", "blast radius", "pull request", "review"],
  example: `mergeRisk = RiskRadar(["Blast radius: low - one new button on one page", "Behavior: low - nothing that worked before changes", "Undo: low - reverting removes the button; no saved data moves", "Evidence: low - the export ran on real November data", "Sensitivity: medium - the file holds your spending", "Novelty: low - uses the download helper the app has", "Dependencies: low - no new libraries"])`,
  stress: `stressRisk = RiskRadar(["- **Blast radius**: HIGH — shared_session_store_used_by_every_service_in_the_monorepo_including_billing", "behaviour med: opt-in", "undo: high", "Evidence - medium: tests only", "Vibes: low", "deps", "Novelty: low", "Novelty: high - rated twice", ""])`,
});
