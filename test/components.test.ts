// Unit tables for component input parsing. Agents write many near-miss
// shapes; each must parse to what the agent meant, never throw, and never
// invent folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parseUnifiedDiff } from "../src/runtime/components/_diff-parse.ts";
import type { DiffRow } from "../src/runtime/components/_diff-parse.ts";
import {
  buildTree,
  parseEntries,
  parseEntry,
  summarize,
} from "../src/runtime/components/_filetree-parse.ts";
import type { FileEntry, TreeNode } from "../src/runtime/components/_filetree-parse.ts";
import {
  FLOWCHART,
  STATE_MACHINE,
  buildFlow,
  flowNotes,
  layoutFlow,
} from "../src/runtime/components/_flow-model.ts";
import type { FlowLaidOutNode } from "../src/runtime/components/_flow-model.ts";
import { ORG_CHART, TREE } from "../src/runtime/components/_tree-model.ts";
import { endTextBox, parseCardinality, parseField } from "../src/runtime/components/_data-parse.ts";
import { CLASS_DIAGRAM, ER_DIAGRAM } from "../src/runtime/components/_data-model.ts";
import {
  buildBlueprint,
  buildEventModel,
  buildJourney,
  buildKanban,
  buildStoryMap,
} from "../packs/diagrams/src/_board-model.ts";
import {
  buildHeatmap,
  buildPermissions,
  buildTrace,
  buildUnitGrid,
  parseAccess,
} from "../packs/diagrams/src/_matrix-model.ts";
import { FRAME_PREFIX, parseTheme, resolve } from "../src/theme/theme.ts";
import { color, contrast, luminance } from "./lib/color.ts";
import {
  buildGantt,
  buildGitGraph,
  buildSchedule,
  layoutSchedule,
} from "../packs/diagrams/src/_plan-model.ts";
import {
  QUAD,
  buildPyramid,
  buildQuadrant,
  buildVenn,
  buildWardley,
  layoutFishbone,
  layoutLoop,
} from "../packs/diagrams/src/_shape-model.ts";
import {
  buildPolar,
  buildRadar,
  buildSankey,
  buildTreemap,
  buildWaterfall,
  squarify,
} from "../packs/diagrams/src/_quantity-model.ts";
import { LAYER_SPEC, NESTED_SPEC, buildLevels } from "../packs/diagrams/src/_containment-model.ts";
import {
  DRAWING_SCROLL_WIDTH,
  drawingNotes,
  drawingWords,
  readDrawing,
} from "../src/runtime/components/_drawing-model.ts";
import type { DrawingChild, DrawingElement } from "../src/runtime/components/_drawing-model.ts";

const pick = (e: FileEntry | null): Record<string, unknown> | null =>
  e && {
    path: e.path,
    status: e.status?.key,
    note: e.note,
    from: e.from,
    isDir: e.isDir || undefined,
  };

test("FileTree entries: status codes, notes, renames", () => {
  const cases = [
    ["M src/a.ts", { path: "src/a.ts", status: "modified" }],
    ["A src/new.ts # why", { path: "src/new.ts", status: "added", note: "why" }],
    ["?? src/plan.ts", { path: "src/plan.ts", status: "added" }],
    [" M src/a.ts", { path: "src/a.ts", status: "modified" }],
    ["MM src/a.ts", { path: "src/a.ts", status: "modified" }],
    ["T scripts/deploy.sh", { path: "scripts/deploy.sh", status: "modified" }],
    ["UU src/conflict.ts", { path: "src/conflict.ts", status: "conflict" }],
    ["D old.ts", { path: "old.ts", status: "deleted" }],
    ["R old/a.ts -> new/a.ts", { path: "new/a.ts", status: "renamed", from: "old/a.ts" }],
    ["R100 src/a.ts -> src/b.ts", { path: "src/b.ts", status: "renamed", from: "src/a.ts" }],
    ["src/a.ts -> src/b.ts", { path: "src/b.ts", status: "renamed", from: "src/a.ts" }],
    ["- src/bullet.ts", { path: "src/bullet.ts" }],
    ["* M src/bullet.ts", { path: "src/bullet.ts", status: "modified" }],
    ["m src/lower.ts", { path: "src/lower.ts", status: "modified" }],
    ["modified:   src/long.ts", { path: "src/long.ts", status: "modified" }],
    ["new file:   src/n.ts", { path: "src/n.ts", status: "added" }],
    ["src/x.ts #tight", { path: "src/x.ts", note: "tight" }],
    ["src/x.ts # ", { path: "src/x.ts" }],
    ["C#/Program.cs", { path: "C#/Program.cs" }],
    ["./src/rel.ts", { path: "src/rel.ts" }],
    ["src\\win\\path.ts", { path: "src/win/path.ts" }],
    ["docs/", { path: "docs", isDir: true }],
    ["/etc/nginx/app.conf", { path: "/etc/nginx/app.conf" }],
    ["Makefile", { path: "Makefile" }],
  ];
  for (const [input, want] of cases) {
    const got = pick(parseEntry(input));
    if (got) for (const k of Object.keys(got)) if (got[k] === undefined) delete got[k];
    assert.deepEqual(got, want, JSON.stringify(input));
  }
});

test("FileTree entries: junk is ignored, never thrown", () => {
  for (const junk of ["", "   ", null, undefined, 42, {}, [], "# only a note"]) {
    assert.doesNotThrow(() => parseEntry(junk));
  }
  assert.equal(parseEntry(""), null);
  assert.equal(parseEntry(null), null);
  assert.deepEqual(parseEntries(null), []);
});

test("FileTree tree: parts are the paths as written, folders end in /", () => {
  const tree = buildTree(
    parseEntries(["M /etc/nginx/app.conf", "A src/session/a.ts", "M src/session/b.ts", "src/x.ts"]),
  );
  const parts: [string, string | undefined][] = [];
  const walk = (n: TreeNode) => n.children.forEach((c) => (parts.push([c.name, c.part]), walk(c)));
  walk(tree);
  assert.deepEqual(parts, [
    ["/etc/nginx", "/etc/nginx/"],
    ["app.conf", "/etc/nginx/app.conf"],
    ["src", "src/"],
    ["session", "src/session/"],
    ["a.ts", "src/session/a.ts"],
    ["b.ts", "src/session/b.ts"],
    ["x.ts", "src/x.ts"],
  ]);
});

test("FileTree: duplicates collapse (last wins) and the summary counts files", () => {
  const tree = buildTree(
    parseEntries(["M src/a.ts", "A src/a.ts # second", "D src/b.ts", "src/c/"]),
  );
  const a = tree.children.get("src")?.children.get("a.ts");
  assert.equal(a?.status?.key, "added");
  assert.equal(a?.note, "second");
  assert.deepEqual(summarize(tree), {
    files: 2,
    parts: [
      { key: "added", count: 1 },
      { key: "deleted", count: 1 },
    ],
  });
});

test("FileTree: a rename within one folder shows only the old name", () => {
  const tree = buildTree(
    parseEntries([
      "R src/hooks/useSession.ts -> src/hooks/useSessionStore.ts",
      "R a/x.ts -> b/x.ts",
    ]),
  );
  const hooks = tree.children.get("src"); // compressed: shown as "src/hooks", keyed by its first segment
  assert.equal(hooks?.name, "src/hooks");
  assert.equal(hooks?.children.get("useSessionStore.ts")?.from, "useSession.ts");
  assert.equal(tree.children.get("b")?.children.get("x.ts")?.from, "a/x.ts");
});

test("Diff: hunk headers show counts that match the lines given", () => {
  const files = parseUnifiedDiff(
    "--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,52 @@\n+a\n+b\ndiff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -10,9 +10,15 @@ fn()\n ctx\n-old\n+new\n+new2",
  );
  assert.deepEqual(
    files.map((f) => [f.name, f.rows.filter((r) => r.kind === "hunk").map((r) => r.text)]),
    [
      ["new.ts", ["@@ -0,0 +1,2 @@"]],
      ["x.ts", ["@@ -10,2 +10,3 @@ fn()"]],
    ],
  );
  const x = files[1].rows.filter((r: DiffRow) => r.kind !== "hunk");
  assert.deepEqual(
    x.map((r) => [r.kind, "oldNo" in r ? r.oldNo : undefined, "newNo" in r ? r.newNo : undefined]),
    [
      ["ctx", 10, 10],
      ["del", 11, undefined],
      ["add", undefined, 11],
      ["add", undefined, 12],
    ],
  );
});

// ── Architecture ──
import {
  buildModel,
  layoutModel,
  textWidth,
  wantsWidePage,
  wrapText,
} from "../src/runtime/components/_architecture-model.ts";
import type { Layout, Point } from "../src/runtime/components/_architecture-model.ts";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface El {
  statementId?: string;
  props: Record<string, unknown>;
}

/** layoutModel for a diagram that has nodes, so a layout always comes back. */
function laid(...args: Parameters<typeof layoutModel>): Layout {
  const l: Layout | null = layoutModel(...args);
  if (!l) throw new Error("no layout");
  return l;
}

const N = (
  id: string,
  label?: string,
  kind?: string,
  detail?: string,
  tag?: string | null,
  tone?: string,
  row?: number,
): El => ({ statementId: id, props: { label, kind, detail, tag, tone, row } });
const E = (id: string, from: El, to: El, label?: string, style?: string): El => ({
  statementId: id,
  props: { from, to, label, style },
});
const G = (id: string, label: string, members: El[], kind?: string): El => ({
  statementId: id,
  props: { label, members, kind },
});
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

test("Architecture model: ids are statement names; nodes referenced only by edges or groups are added", () => {
  const api = N("api", "API", "backend");
  const db = N("db", "Postgres", "database");
  const q = N("q", "Queue", "kafka"); // not a kind → backend
  const m = buildModel({
    nodes: [api],
    edges: [
      E("e1", api, db, "SQL"),
      E("e1", api, db),
      { props: { from: api, to: null } },
      { props: { from: api, to: q } },
    ],
    groups: [G("vpc", "VPC", [api, db, q]), G("empty", "Empty", [])],
  });
  assert.deepEqual(
    m.nodes.map((n) => [n.id, n.kind, n.named]),
    [
      ["api", "backend", true],
      ["db", "database", true],
      ["q", "backend", true],
    ],
  );
  assert.deepEqual(
    m.edges.map((e) => [e.from, e.to, e.named]),
    [
      ["api", "db", true],
      ["api", "q", false],
    ],
  );
  assert.deepEqual(
    m.groups.map((g) => g.id),
    ["vpc"],
  );
  assert.deepEqual(m.problems, []);
});

test("Architecture model: subset groups nest; overlapping groups are reported", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => N(id, id));
  const nested = buildModel({
    nodes: [a, b, c],
    edges: [],
    groups: [G("outer", "Outer", [a, b, c]), G("inner", "Inner", [b, c])],
  });
  assert.equal(nested.groups.find((g) => g.id === "inner")?.parent, "outer");
  assert.deepEqual(nested.problems, []);
  const crossed = buildModel({
    nodes: [a, b, c],
    edges: [],
    groups: [G("left", "Left", [a, b]), G("right", "Right", [b, c])],
  });
  assert.equal(crossed.problems.length, 1);
  assert.match(crossed.problems[0], /share b but neither contains the other/);
  // az1 sits inside vpcB; vpcB and vpcC cross. Name those two, not az1.
  const deep = buildModel({
    nodes: [a, b, c],
    edges: [],
    groups: [G("az1", "AZ 1", [a]), G("vpcB", "B", [a, b]), G("vpcC", "C", [a, c])],
  });
  assert.equal(deep.problems.length, 1);
  assert.match(deep.problems[0], /^Groups vpcB and vpcC share a/);
  const inside3 = buildModel({
    nodes: [a, b, c],
    edges: [],
    groups: [G("all", "All", [a, b, c]), G("ab", "AB", [a, b]), G("ac", "AC", [a, c])],
  });
  assert.match(inside3.problems[0], /^Groups ab and ac share a/);
});

test("Architecture layout: nodes never overlap, groups contain their members, self-loops stay by their node", () => {
  const nodes = ["users", "cdn", "lb", "api", "cache", "db", "queue", "worker"].map((id, i) =>
    N(
      id,
      `${id} service with a longer name`,
      ["external", "cloud", "cloud", "backend", "database", "database", "messagebus", "backend"][i],
      "detail :8080",
    ),
  );
  const [users, cdn, lb, api, cache, db, queue, worker] = nodes;
  const edges = [
    E("a", users, cdn, "HTTPS"),
    E("b", cdn, lb),
    E("c", lb, api),
    E("d", api, cache, "read"),
    E("e", api, db, "SQL"),
    E("f", api, queue),
    E("g", queue, worker),
    E("h", api, api, "retry"),
    E("h2", api, api, "backoff"),
  ];
  for (const groups of [
    [G("vpc", "VPC", [lb, api, cache, db]), G("sg", "SG", [lb, api], "security")],
    [],
  ])
    for (const direction of ["right", "down", "auto"]) {
      const l = laid(
        buildModel({
          nodes,
          edges,
          groups,
          direction,
        }),
      );
      for (let i = 0; i < l.nodes.length; i++)
        for (let j = i + 1; j < l.nodes.length; j++) {
          assert.ok(
            !overlaps(l.nodes[i], l.nodes[j]),
            `${direction}: ${l.nodes[i].id} overlaps ${l.nodes[j].id}`,
          );
        }
      for (const g of l.groups)
        for (const m of g.members) {
          assert.ok(
            inside(l.nodes.find((n) => n.id === m) ?? assert.fail(m), g),
            `${direction}: ${m} escapes group ${g.id}`,
          );
        }
      const node = l.nodes.find((n) => n.id === "api") ?? assert.fail("api");
      const chips: Box[] = [];
      for (const loop of l.edges.filter((e) => e.from === e.to)) {
        for (const p of loop.points)
          assert.ok(
            p.x >= node.x && p.y >= node.y - 12,
            `${direction}: self-loop point ${JSON.stringify(p)} strays`,
          );
        if (!loop.labelBox) assert.fail(`${direction}: ${loop.id} has no label box`);
        const chip = {
          x: loop.labelBox.cx - loop.labelBox.width / 2,
          y: loop.labelBox.cy - loop.labelBox.height / 2,
          width: loop.labelBox.width,
          height: loop.labelBox.height,
        };
        assert.ok(
          chip.x + chip.width <= l.width && chip.y + chip.height <= l.height,
          `${direction}: self-loop label is outside the diagram`,
        );
        for (const n of l.nodes)
          assert.ok(!overlaps(chip, n), `${direction}: ${loop.id} label covers ${n.id}`);
        for (const other of chips)
          assert.ok(
            !overlaps(chip, other),
            `${direction}: two self-loop labels on one node overlap`,
          );
        chips.push(chip);
        // Across, edges leave from the right side, so loops hang below the node.
        if (l.rankdir === "LR")
          assert.ok(
            loop.points.every((p) => p.y >= node.y + node.height - 1),
            `${direction}: loop is not under its node`,
          );
        else
          assert.ok(
            loop.points.every((p) => p.x >= node.x + node.width - 1),
            `${direction}: loop is not right of its node`,
          );
      }
      assert.equal(chips.length, 2);
      if (!groups.length) {
        const ax = l.rankdir === "LR" ? "y" : "x";
        const at = (id: string) => (l.nodes.find((n) => n.id === id) ?? assert.fail(id))[ax];
        assert.ok(
          at("cache") < at("db") && at("db") < at("queue"),
          `${direction}: cache, db, queue in list order`,
        );
      }
    }
});

test("Architecture layout: auto runs across with room and down on a phone", () => {
  const chain = ["a", "b", "c", "d", "e", "f"].map((id) => N(id, `${id} service`));
  const edges = chain.slice(1).map((n, i) => E(`e${i}`, chain[i], n));
  const model = buildModel({ nodes: chain, edges });
  assert.equal(laid(model, 2000).rankdir, "LR");
  assert.equal(laid(model, 360).rankdir, "TB");
  assert.equal(laid(buildModel({ nodes: chain, edges, direction: "right" }), 360).rankdir, "LR");
  assert.equal(layoutModel(buildModel({ nodes: [], edges: [] })), null);
});

test("Architecture layout: when neither direction is legible, auto prefers down unless across is clearly larger", () => {
  // The cold-start author's notification-service diagram, verbatim: three zones, long edge labels.
  const app = N("app", "Web and mobile apps", "frontend");
  const monolith = N("monolith", "Monolith", "backend", "orders, accounts");
  const auth = N("auth", "Auth", "security", "sessions, token issuer");
  const kafka = N("kafka", "Kafka", "messagebus", "orders.*, accounts.*");
  const consumer = N("consumer", "Event consumer", "backend", "consumer group", "new");
  const prefsApi = N("prefsApi", "Preferences API", "backend", "REST, user-facing", "new");
  const prefsDb = N("prefsDb", "Preferences DB", "database", "Postgres", "new");
  const ses = N("ses", "Amazon SES", "external", "email");
  const fcm = N("fcm", "Firebase Cloud Messaging", "external", "push");
  const model = buildModel({
    nodes: [app, monolith, auth, kafka, consumer, prefsApi, prefsDb, ses, fcm],
    edges: [
      E("appToPrefs", app, prefsApi, "HTTPS + user token", "security"),
      E("prefsToAuth", prefsApi, auth, "verify token (signing keys)", "security"),
      E("monolithToKafka", monolith, kafka, "publish events", "dashed"),
      E("kafkaToConsumer", kafka, consumer, "consume", "dashed"),
      E("consumerToDb", consumer, prefsDb, "read preferences"),
      E("prefsToDb", prefsApi, prefsDb, "read / write"),
      E("consumerToSes", consumer, ses, "send email", "emphasis"),
      E("consumerToFcm", consumer, fcm, "send push", "emphasis"),
    ],
    groups: [
      G("monolithZone", "Monolith zone (owns auth)", [monolith, auth], "security"),
      G(
        "notifZone",
        "Notifications zone (owns preferences)",
        [consumer, prefsApi, prefsDb],
        "security",
      ),
      G("providers", "Third-party providers", [ses, fcm], "region"),
    ],
  });
  const lr = laid({ ...model, direction: "right" });
  const tb = laid({ ...model, direction: "down" });
  const auto = laid(model, 900);
  // Across does not fit legibly at page width, and it is not clearly bigger than down.
  assert.ok(900 / lr.width < 0.85, `lr=${lr.width}`);
  assert.equal(auto.rankdir, "TB", `lr=${lr.width} tb=${tb.width}`);
});

test("Architecture text: wrapping keeps lines within width and marks a cut", () => {
  const lines = wrapText(
    "SESSIONS_PG_READ_THROUGH_CACHE_TTL_SECONDS_OVERRIDE_FOR_STAGING",
    13,
    160,
    2,
  );
  assert.equal(lines.length, 2);
  assert.ok(
    lines.every((l) => textWidth(l, 13) <= 160),
    JSON.stringify(lines),
  );
  assert.ok(lines[1].endsWith("…"));
  assert.deepEqual(wrapText("API", 13, 160, 2), ["API"]);
  assert.deepEqual(wrapText("", 13, 160, 2), [""]);
  // A pasted 20 kB token is cut quickly, and an emoji is never split in half.
  const t0 = performance.now();
  const huge = wrapText("x".repeat(20000), 13, 160, 2);
  assert.ok(performance.now() - t0 < 200, `took ${performance.now() - t0} ms`);
  assert.equal(huge.length, 2);
  const emoji = wrapText("📦".repeat(40), 13, 100, 2);
  assert.ok(
    emoji.every((l) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(l)),
    JSON.stringify(emoji),
  );
});

// ── Architecture lanes ──

const treasury = (direction = "lanes", pins: Record<string, number> = {}) => {
  const n = (id: string, label: string, kind: string, detail: string, tone?: string) =>
    N(id, label, kind, detail, null, tone, pins[id]);
  const nodes = {
    brokers: n(
      "brokers",
      "~35 brokers / clearers",
      "external",
      "SFTP · email · HTTP\nPDF · CSV · DB",
    ),
    refData: n(
      "refData",
      "Reference data",
      "external",
      "accounts→team→entity\nFX, secmaster, Oracle",
    ),
    scheduler: n("scheduler", "Scheduler (Airflow)", "external", "88 bash entrypoints"),
    cli: n("cli", "MarginPush CLI", "backend", "click"),
    factory: n("factory", "HelperFactory", "backend", "35 ES / 27 PG"),
    adapters: n(
      "adapters",
      "Broker adapters *Helper / *Parser",
      "backend",
      "normalize → enrich → add_aggregates",
    ),
    elasticPush: n("elasticPush", "elastic_push", "backend", "raw frame, full prec\nPROD only"),
    treasuryHelper: n(
      "treasuryHelper",
      "*TreasuryHelper ×27",
      "backend",
      "5 levels, 2dp\nmay overwrite MU",
      "danger",
    ),
    reports: n("reports", "Reports: consolidated, CAF, validation", "backend", "read ES"),
    esMU: n(
      "esMU",
      "ES margin_utilization",
      "database",
      "pt-margin2 · ~2M docs\n35 brokers + ABN_COH",
      "info",
    ),
    pgTreasury: n(
      "pgTreasury",
      "PG treasurydb",
      "database",
      "unencumbered_cash\n27 brokers · 5 levels",
      "success",
    ),
    pgTables: n(
      "pgTables",
      "PG treasury tables",
      "database",
      "abn_coh_summary,\nbroker_level_summary…",
      "success",
    ),
    abnCoh: n("abnCoh", "abn_coh_summary", "backend", "writes ES + PG"),
    collateral: n(
      "collateral",
      "collateral_alert*",
      "backend",
      "trends, gs_us alerts\ntrce_liquidity",
      "danger",
    ),
    fx: n("fx", "FX / financing", "backend", "27 interest procs\nfx_exposure"),
    crypto: n("crypto", "Crypto / India PnL", "backend", "exchange APIs"),
    torstone: n("torstone", "Torstone GL", "backend", "trial balances"),
    slack: n("slack", "Slack / dashboards", "frontend", "operators act", "strong"),
  };
  const x = nodes;
  return buildModel({
    nodes: Object.values(nodes),
    edges: [
      E("e1", x.brokers, x.adapters),
      E("e2", x.refData, x.adapters),
      E("e3", x.scheduler, x.cli),
      E("e4", x.cli, x.factory),
      E("e5", x.factory, x.adapters),
      E("e6", x.adapters, x.elasticPush),
      E("e7", x.adapters, x.treasuryHelper),
      E("bulk", x.elasticPush, x.esMU, "bulk"),
      {
        statementId: "delIns",
        props: { from: x.treasuryHelper, to: x.pgTreasury, label: "del+ins", tone: "danger" },
      },
      {
        statementId: "abn",
        props: { from: x.abnCoh, to: x.esMU, label: "ABN_COH", tone: "danger" },
      },
      E("r1", x.pgTreasury, x.collateral),
      E("r2", x.pgTreasury, x.fx),
      E("w1", x.abnCoh, x.pgTables),
      E("bl", x.fx, x.pgTables, "broker_level"),
      E("al", x.collateral, x.slack),
      E("rep", x.esMU, x.reports, "read", "dashed"),
      E("retry", x.adapters, x.adapters, "retry"),
    ],
    groups: [
      G("external", "EXTERNAL", [x.brokers, x.refData, x.scheduler], "plain"),
      G("margin", "margin-reporting · py3.6", [
        x.cli,
        x.factory,
        x.adapters,
        x.elasticPush,
        x.treasuryHelper,
        x.reports,
      ]),
      G("stores", "STORES", [x.esMU, x.pgTreasury, x.pgTables], "plain"),
      G("pt", "pt-treasury", [x.abnCoh, x.collateral, x.fx, x.crypto, x.torstone, x.slack]),
    ],
    direction,
  });
};

/** Invariants every lanes or stacked layout keeps; returns problems found. */
function laneProblems(l: Layout): string[] {
  const out: string[] = [];
  const box = new Map(l.nodes.map((n) => [n.id, n]));
  const strictlyInside = (p: Point, b: Box) =>
    p.x > b.x + 0.5 && p.x < b.x + b.width - 0.5 && p.y > b.y + 0.5 && p.y < b.y + b.height - 0.5;
  for (let i = 0; i < l.nodes.length; i++) {
    for (let j = i + 1; j < l.nodes.length; j++)
      if (overlaps(l.nodes[i], l.nodes[j])) out.push(`${l.nodes[i].id} overlaps ${l.nodes[j].id}`);
    const n = l.nodes[i];
    if (![n.x, n.y, n.width, n.height].every(Number.isFinite))
      out.push(`${n.id} has a non-finite box`);
  }
  for (const e of l.edges) {
    const pts = e.points;
    if (!pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))
      out.push(`${e.id} has non-finite points`);
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1];
      const b = pts[k];
      if (a.x !== b.x && a.y !== b.y) out.push(`${e.id} has a slanted segment`);
      // Sample the segment: it never runs through a box.
      for (let t = 0.05; t < 1; t += 0.1) {
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        const hit = l.nodes.find((n) => strictlyInside(p, n));
        if (hit) {
          out.push(`${e.id} runs through ${hit.id}`);
          break;
        }
      }
    }
    if (e.from !== e.to) {
      const onBorder = (p: Point | undefined, b: Box | undefined) =>
        !!p &&
        !!b &&
        (p.x === b.x || p.x === b.x + b.width || p.y === b.y || p.y === b.y + b.height) &&
        p.x >= b.x &&
        p.x <= b.x + b.width &&
        p.y >= b.y &&
        p.y <= b.y + b.height;
      if (!onBorder(pts[0], box.get(e.from))) out.push(`${e.id} does not start on ${e.from}`);
      if (!onBorder(pts.at(-1), box.get(e.to))) out.push(`${e.id} does not end on ${e.to}`);
    }
    if (e.labelBox) {
      const r = {
        x: e.labelBox.cx - e.labelBox.width / 2,
        y: e.labelBox.cy - e.labelBox.height / 2,
        width: e.labelBox.width,
        height: e.labelBox.height,
      };
      const hit = l.nodes.find((n) => overlaps(r, n));
      if (hit) out.push(`${e.id} label covers ${hit.id}`);
    }
  }
  // A node sits in a lane frame (its own lane when groups do not cross).
  const lanes = l.groups.filter((x) => x.lane);
  for (const n of l.nodes) {
    const own = lanes.filter((g) => g.members.includes(n.id));
    if (own.length && !own.some((g) => inside(n, g)))
      out.push(`${n.id} is outside lane ${own[0].id}`);
  }
  return out;
}

test("Architecture lanes: groups become columns in order, rows line up, every line is right-angled and clear of boxes", () => {
  const l = laid(treasury(), 1300);
  assert.equal(l.rankdir, "lanes");
  assert.deepEqual(laneProblems(l), []);
  const lanes = l.groups.filter((g) => g.lane);
  assert.deepEqual(
    lanes.map((g) => g.id),
    ["external", "margin", "stores", "pt"],
  );
  for (let i = 1; i < lanes.length; i++)
    assert.ok(
      lanes[i].x >= lanes[i - 1].x + lanes[i - 1].width,
      `${lanes[i].id} starts inside ${lanes[i - 1].id}`,
    );
  const at = (id: string) => l.nodes.find((n) => n.id === id) ?? assert.fail(id);
  // Inside a lane, edges flow down; a fork sits side by side.
  assert.ok(at("cli").y < at("factory").y && at("factory").y < at("adapters").y);
  assert.equal(
    at("elasticPush").y + at("elasticPush").height / 2,
    at("treasuryHelper").y + at("treasuryHelper").height / 2,
  );
  // Across lanes, linked rows line up so the lines run straight.
  const straight = (id: string) => {
    const p = (l.edges.find((e) => e.id === id) ?? assert.fail(id)).points;
    return p.length === 2 && p[0].y === p[1].y;
  };
  assert.ok(straight("abn"), "ABN_COH runs straight");
  // Boxes in a lane share its width.
  assert.equal(at("cli").width, at("adapters").width);
  // Tones and two-line details come through.
  assert.equal(at("treasuryHelper").tone, "danger");
  assert.equal(at("brokers").detailLines.length, 2);
  assert.equal(l.edges.find((e) => e.id === "abn")?.tone, "danger");
});

test("Architecture lanes: a narrow screen gets the lanes stacked as bands that fit the width", () => {
  const l = laid(treasury(), 360);
  assert.equal(l.rankdir, "stacked");
  assert.deepEqual(laneProblems(l), []);
  // It may shrink to the legible scale to fit, but never scroll.
  assert.ok(l.width <= 360 / 0.85 + 1, `stacked width ${l.width}`);
  const lanes = l.groups.filter((g) => g.lane);
  for (let i = 1; i < lanes.length; i++)
    assert.ok(
      lanes[i].y >= lanes[i - 1].y + lanes[i - 1].height,
      `${lanes[i].id} starts inside ${lanes[i - 1].id}`,
    );
});

test("Architecture lanes: a pinned row is exact, and two pins on one row sit side by side", () => {
  const l = laid(treasury("lanes", { cli: 1, factory: 1, slack: 9 }), 1600);
  assert.deepEqual(laneProblems(l), []);
  const at = (id: string) => l.nodes.find((n) => n.id === id) ?? assert.fail(id);
  assert.equal(at("cli").y, at("factory").y);
  assert.ok(at("factory").x > at("cli").x + at("cli").width - 1);
  assert.ok(
    at("slack").y > Math.max(...["crypto", "torstone", "fx"].map((id) => at(id).y)),
    "slack pinned below the rest",
  );
  // On a phone the bands keep the pinned order too.
  const phone = laid(treasury("lanes", { cli: 3, factory: 1, adapters: 2 }), 360);
  const ph = (id: string) => phone.nodes.find((n) => n.id === id) ?? assert.fail(id);
  assert.equal(phone.rankdir, "stacked");
  assert.ok(
    ph("factory").y < ph("adapters").y && ph("adapters").y < ph("cli").y,
    "pinned order on a phone",
  );
  // Without groups there are no lanes: the usual layout is used.
  const plain = buildModel({
    nodes: [N("a", "A"), N("b", "B")],
    edges: [E("ab", N("a", "A"), N("b", "B"))],
    direction: "lanes",
  });
  assert.notEqual(laid(plain).rankdir, "lanes");
});

test("Architecture lanes: random diagrams lay out without throwing, overlapping or slanting", () => {
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
  const t0 = performance.now();
  for (let round = 0; round < 120; round++) {
    const count = 2 + Math.floor(rand() * 22);
    const nodes = Array.from({ length: count }, (_, i) =>
      N(
        `n${i}`,
        pick(["API", "Worker with a longer name", "支払い", "db", "Queue 📦"]),
        pick(["backend", "database", "external"]),
        rand() < 0.5 ? "detail\ntwo" : undefined,
        rand() < 0.2 ? "new" : undefined,
        pick([undefined, "danger", "strong"]),
        rand() < 0.15 ? 1 + Math.floor(rand() * 6) : undefined,
      ),
    );
    const edges = Array.from({ length: Math.floor(rand() * count * 1.6) }, (_, i) =>
      E(
        `e${i}`,
        pick(nodes),
        pick(nodes),
        rand() < 0.4 ? pick(["read", "writes rows nightly", "x"]) : undefined,
      ),
    );
    const groupCount = 1 + Math.floor(rand() * 4);
    const groups = Array.from({ length: groupCount }, (_, g) =>
      G(
        `g${g}`,
        rand() < 0.8 ? `Group ${g}` : "",
        nodes.filter(() => rand() < 0.4),
        pick(["region", "plain", "security"]),
      ),
    );
    const model = buildModel({ nodes, edges, groups, direction: "lanes" });
    for (const width of [1300, 360]) {
      const l = layoutModel(model, width);
      if (!l || !["lanes", "stacked"].includes(l.rankdir)) continue; // no groups: the usual layout
      const problems = laneProblems(l);
      assert.deepEqual(problems, [], `round ${round} at ${width}: ${problems.join("; ")}`);
    }
  }
  assert.ok(performance.now() - t0 < 20000, `took ${Math.round(performance.now() - t0)} ms`);
});

test("Architecture lanes: a fork of three or more stacks in its column; two sit side by side", () => {
  const src = N("src", "Fulfillment");
  const outs = ["a", "b", "c"].map((id) => N(id, `Carrier ${id}`));
  const two = laid(
    buildModel({
      nodes: [src, ...outs.slice(0, 2)],
      edges: outs.slice(0, 2).map((o, i) => E(`e${i}`, src, o)),
      groups: [G("lane", "Lane", [src, ...outs.slice(0, 2)])],
      direction: "lanes",
    }),
    1300,
  );
  const twoAt = (id: string) => two.nodes.find((n) => n.id === id) ?? assert.fail(id);
  assert.equal(twoAt("a").y, twoAt("b").y);
  const three = laid(
    buildModel({
      nodes: [src, ...outs],
      edges: outs.map((o, i) => E(`e${i}`, src, o)),
      groups: [G("lane", "Lane", [src, ...outs])],
      direction: "lanes",
    }),
    1300,
  );
  const xs = new Set(three.nodes.map((n) => n.x));
  assert.equal(xs.size, 1, "one column");
  assert.deepEqual(laneProblems(three), []);
});

test("Architecture lanes: too wide for the page, columns scroll on a desktop and stack on a narrower screen; the page widens only when needed", () => {
  const lanesOf = (count: number) => {
    const nodes = Array.from({ length: count }, (_, i) =>
      N(`n${i}`, `Service number ${i} with a name`, "backend", "detail"),
    );
    const edges = nodes.slice(1).map((n, i) => E(`e${i}`, nodes[i], n, "a label of some length"));
    return buildModel({
      nodes,
      edges,
      groups: nodes.map((n, i) => G(`g${i}`, `TEAM ${i}`, [n])),
      direction: "lanes",
    });
  };
  const seven = lanesOf(7);
  assert.equal(laid(seven, 1180).rankdir, "lanes");
  assert.equal(laid(seven, 900).rankdir, "stacked");
  assert.equal(wantsWidePage(seven), true);
  const three = lanesOf(3);
  assert.equal(laid(three, 900).rankdir, "lanes");
  assert.equal(wantsWidePage(three), false);
});

test("Architecture lanes: a long path-like label wraps at its separators instead of running under boxes", () => {
  const web = N("web", "Web app", "frontend");
  const api = N("api", "Orders API");
  const bucket = N("bucket", "Receipts", "cloud");
  const model = buildModel({
    nodes: [web, api, bucket],
    edges: [
      E("a", web, api, "POST /api/v2/orders/checkout"),
      E("b", api, bucket, "s3://receipts-bucket/2026/"),
    ],
    groups: [
      G("g1", "CLIENTS", [web], "plain"),
      G("g2", "orders", [api]),
      G("g3", "storage", [bucket]),
    ],
    direction: "lanes",
  });
  const l = laid(model, 1180);
  assert.equal(l.rankdir, "lanes");
  assert.deepEqual(laneProblems(l), []);
});

test("Sequence: an Actor missing from the list is added as the last column with a problem; an empty Branch is dropped", async () => {
  const { buildModel, layoutModel } = await import("../packs/diagrams/src/_sequence-model.ts");
  const actor = (label: string, statementId: string) => ({ props: { label }, statementId });
  const a = actor("A", "a");
  const b = actor("B", "b");
  const ghost = actor("Ghost", "ghost");
  const msg = (from: object, to: object, label: string) => ({
    props: { from, to, label },
    statementId: label,
  });
  const model = buildModel({
    actors: [a, b],
    messages: [
      msg(a, b, "one"),
      msg(b, ghost, "two"),
      { props: { op: "alt", guard: "never", messages: [] }, statementId: "empty" },
      {
        props: {
          op: "alt",
          guard: "ok",
          messages: [msg(b, a, "three")],
          elseMessages: [msg(a, a, "four")],
        },
        statementId: "br",
      },
    ],
  });
  assert.deepEqual(
    model.actors.map((x) => x.id),
    ["a", "b", "ghost"],
  );
  assert.equal(model.problems.length, 2);
  assert.match(model.problems[0], /ghost, which is not in the actors list/);
  assert.match(model.problems[1], /Branch empty has no Messages/);
  assert.deepEqual(
    model.items.map((i) => i.type),
    ["message", "message", "branch"],
  );
  const layout = layoutModel(model);
  const ys = layout.messages.map((m) => m.y);
  assert.deepEqual(
    ys,
    [...ys].sort((p, q) => p - q),
    "messages draw top to bottom in list order",
  );
  const [branch] = layout.branches;
  assert.ok(branch.dividerY !== null && branch.dividerY > layout.messages[2].y);
  assert.ok(
    branch.x >= 0 && branch.x + branch.width <= layout.width,
    "the frame stays inside the diagram",
  );
});

test("Flowchart: edges attach to the diamond's own outline, a missing step is added with a problem, check flags a bare or 4th exit", async () => {
  const step = (label: string, statementId: string, kind?: string) => ({
    props: { label, kind },
    statementId,
  });
  const start = step("Start", "start", "start");
  const ask = step("Ready?", "ask", "decision");
  const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => step(x, x));
  const ghost = step("Ghost", "ghost");
  const link = (from: object, to: object, label: string | undefined, id: string) => ({
    props: { from, to, label },
    statementId: id,
  });
  const props = {
    steps: [start, ask, a, b, c, d],
    links: [
      link(start, ask, undefined, "l0"),
      link(ask, a, "yes", "l1"),
      link(ask, b, "no", "l2"),
      link(ask, c, undefined, "l3"),
      link(ask, d, "maybe", "l4"),
      link(d, ghost, undefined, "l5"),
    ],
  };
  const model = buildFlow(props, FLOWCHART);
  assert.equal(model.direction, "down", "a flowchart runs top to bottom unless told otherwise");
  assert.deepEqual(model.nodes.map((n) => [n.id, n.shape]).slice(-1), [["ghost", "step"]]);
  assert.match(model.problems[0], /FlowLink l5 uses ghost, which is not in the Flowchart list/);
  const messages = flowNotes(props, FLOWCHART).map((n) => n.message);
  assert.ok(messages.some((m) => /"Ready\?" has 4 exits, over 3/.test(m)));
  assert.ok(messages.some((m) => /"Ready\?" has an exit with no label/.test(m)));

  const layout = layoutFlow(model);
  assert.ok(layout);
  const diamond = layout.nodes.find((n) => n.id === "ask");
  assert.ok(diamond);
  const cx = diamond.x + diamond.width / 2;
  const cy = diamond.y + diamond.height / 2;
  for (const e of layout.edges.filter((x) => x.from === "ask" || x.to === "ask")) {
    const p = e.from === "ask" ? e.points[0] : e.points[e.points.length - 1];
    const inside: number =
      Math.abs(p.x - cx) / (diamond.width / 2) + Math.abs(p.y - cy) / (diamond.height / 2);
    assert.ok(Math.abs(inside - 1) < 0.01, `${e.id} meets the diamond outline (${inside})`);
  }
  // Every line starts and ends on the box of the shape it joins, not in space or inside it.
  const gap = (n: FlowLaidOutNode, p: { x: number; y: number }): number =>
    Math.max(n.x - p.x, p.x - (n.x + n.width), n.y - p.y, p.y - (n.y + n.height));
  for (const e of layout.edges) {
    const from: FlowLaidOutNode | undefined = layout.nodes.find((n) => n.id === e.from);
    const to: FlowLaidOutNode | undefined = layout.nodes.find((n) => n.id === e.to);
    assert.ok(from && to);
    assert.ok(Math.abs(gap(from, e.points[0])) <= 1 || from.shape === "decision", `${e.id} start`);
    assert.ok(
      Math.abs(gap(to, e.points[e.points.length - 1])) <= 1 || to.shape === "decision",
      `${e.id} end`,
    );
  }
});

test("StateMachine: the label reads event [guard] / action, and check flags a transition with no event except from an initial or into a final state", async () => {
  const state = (label: string, statementId: string, kind?: string) => ({
    props: { label, kind },
    statementId,
  });
  const init = state("Start", "init", "initial");
  const idle = state("Idle", "idle");
  const busy = state("Busy", "busy");
  const tr = (
    from: object,
    to: object,
    id: string,
    event?: string,
    guard?: string,
    action?: string,
  ) => ({
    props: { from, to, event, guard, action },
    statementId: id,
  });
  const props = {
    states: [init, idle, busy],
    transitions: [
      tr(init, idle, "t0"),
      tr(idle, busy, "t1", "job", "queue > 0", "lock"),
      tr(busy, busy, "t2", "tick"),
      tr(busy, idle, "t3"),
    ],
  };
  const model = buildFlow(props, STATE_MACHINE);
  assert.equal(model.edges[1].label, "job [queue > 0] / lock");
  assert.equal(model.edges[0].label, "");
  const notes = flowNotes(props, STATE_MACHINE).map((n) => n.message);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /1 transition with no event \(Busy → Idle\)/);
  const layout = layoutFlow(model);
  assert.ok(layout);
  assert.ok(layout.edges.every((e) => e.points.length >= 2));
  assert.ok(layout.edges.find((e) => e.id === "t2")?.labelBox, "a self-transition keeps its label");
});

test("Flowchart: the id of an unnamed step cannot collide with a named one", () => {
  const named = { props: { label: "Named" }, statementId: "_node0" };
  const inline = { props: { label: "Inline" } };
  const toInline = { props: { from: named, to: inline }, statementId: "link" };
  const model = buildFlow({ steps: [inline, named], links: [toInline] }, FLOWCHART);
  assert.equal(model.nodes.length, 2, "both steps are drawn");
  assert.deepEqual(
    model.nodes.map((n) => [n.label, n.named]),
    [
      ["Inline", false],
      ["Named", true],
    ],
  );
  assert.equal(model.edges.length, 1);
  assert.notEqual(model.edges[0].from, model.edges[0].to);
  // An unnamed link does not drop a named one called _edge0.
  const a = { props: { label: "A" }, statementId: "a" };
  const b = { props: { label: "B" }, statementId: "b" };
  const links = [
    { props: { from: a, to: b } },
    { props: { from: b, to: a }, statementId: "_edge0" },
  ];
  assert.equal(buildFlow({ steps: [a, b], links }, FLOWCHART).edges.length, 2);
});

test("Flowchart: steps that fan into one step keep their list order, down and across; a loop back does not change it", () => {
  const step = (id: string) => ({ props: { label: id }, statementId: id });
  const link = (from: object, to: object, label?: string, style?: string) => ({
    props: { from, to, label, style },
  });
  const [bug, maint, failover, peak, stop, moves, all] = [
    "bug",
    "maint",
    "failover",
    "peak",
    "stop",
    "moves",
    "all",
  ].map(step);
  const fanIn = [bug, maint, failover, peak].map((s) => link(s, stop));
  const loop = link(moves, stop, "more load", "dashed");
  for (const links of [
    [...fanIn, link(stop, moves, undefined, "emphasis"), loop, link(moves, all)],
    [...fanIn, link(stop, moves), link(moves, all)],
  ])
    for (const [direction, axis] of [
      ["down", "x"],
      ["right", "y"],
    ] as const) {
      const steps = [bug, maint, failover, peak, stop, moves, all];
      const layout = layoutFlow(buildFlow({ steps, links, direction }, FLOWCHART));
      assert.ok(layout);
      const at = (id: string) => layout.nodes.find((n) => n.id === id)?.[axis] ?? NaN;
      const row = ["bug", "maint", "failover", "peak"];
      assert.deepEqual(
        [...row].sort((p, q) => at(p) - at(q)),
        row,
        `${direction}, ${links.length} links`,
      );
    }
});

test("Flowchart: a fork that joins again, written in reading order, draws every rank in list order", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < 20; t++) {
    const steps: { props: { label: string }; statementId: string }[] = [];
    const links: { props: Record<string, unknown> }[] = [];
    const add = () => {
      const s = { props: { label: `n${steps.length}` }, statementId: `n${steps.length}` };
      steps.push(s);
      return s;
    };
    const join = (from: object, to: object) =>
      links.push({ props: { from, to, label: rnd() < 0.3 ? "yes" : undefined } });
    const block = (from: object, depth: number): object => {
      if (depth > 2 || rnd() < 0.4) {
        const s = add();
        join(from, s);
        return s;
      }
      const ends = Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => block(from, depth + 1));
      const s = add();
      for (const e of ends) join(e, s);
      return s;
    };
    block(block(add(), 0), 0);
    for (const [direction, along, across] of [
      ["down", "y", "x"],
      ["right", "x", "y"],
    ] as const) {
      const layout = layoutFlow(buildFlow({ steps, links, direction }, FLOWCHART));
      assert.ok(layout);
      const ranks = Map.groupBy(layout.nodes, (n) =>
        Math.round(n[along] + (along === "y" ? n.height : n.width) / 2),
      );
      for (const row of ranks.values()) {
        const drawn = row.sort((p, q) => p[across] - q[across]).map((n) => Number(n.id.slice(1)));
        assert.deepEqual(
          drawn,
          [...drawn].sort((p, q) => p - q),
          `seed run ${t}, ${direction}`,
        );
      }
    }
  }
});

test("Tree: a node names its parent; a missing parent is added, a loop is cut, check flags a second root, depth and breadth", () => {
  const node = (label: string, statementId: string, parent?: object) => ({
    props: { label, parent },
    statementId,
  });
  const root = node("Root", "root");
  const kids = ["a", "b", "c", "d", "e", "f"].map((k) => node(k, k, root));
  const deep = node("deep", "deep", node("mid", "mid", kids[0]));
  const ghost = node("Ghost", "ghost");
  const orphan = node("Orphan", "orphan", ghost);
  const lone = node("Lone", "lone");
  const loopA = node("Loop A", "loopA");
  const loopB = node("Loop B", "loopB", loopA);
  loopA.props.parent = loopB;
  const props = {
    nodes: [root, ...kids, deep, node("deeper", "deeper", deep), orphan, lone, loopA, loopB],
  };
  const model = buildFlow(props, TREE);
  assert.equal(model.direction, "auto");
  assert.ok(
    model.nodes.some((n) => n.id === "ghost"),
    "the parent the list left out is drawn",
  );
  assert.ok(
    model.problems.some((m) => /orphan names ghost as its parent.*not in the Tree list/.test(m)),
  );
  assert.ok(
    model.problems.some((m) => /is its own ancestor/.test(m)),
    "a parent loop is cut",
  );
  assert.ok(
    model.edges.every((e) => !e.named),
    "parent links are not click targets",
  );
  assert.equal(
    model.edges.find((e) => e.to === "a")?.from,
    "root",
    "the edge runs from parent to child",
  );
  const messages = flowNotes(props, TREE).map((n) => n.message);
  assert.ok(messages.some((m) => /nodes have no parent .* A tree has one root/.test(m)));
  assert.ok(messages.some((m) => /Level 2 has 8 nodes, over 5/.test(m)));
  assert.ok(messages.some((m) => /5 levels deep, over 4/.test(m)));
  const layout = layoutFlow(model);
  assert.ok(layout);
  assert.equal(layout.edges.length, model.edges.length);
  // A parent that is not a statement is reported, not drawn.
  const bad = buildFlow(
    { nodes: [{ props: { label: "X", parent: "Root" }, statementId: "x" }] },
    TREE,
  );
  assert.match(bad.problems[0], /parent must be the name of a TreeNode statement, not "Root"/);
  assert.equal(bad.edges.length, 0);
});

test("OrgChart: reportsTo and dotted links, the kind of a person, and the limits check reports", () => {
  const person = (name: string, statementId: string, extra: Record<string, unknown> = {}) => ({
    props: { name, ...extra },
    statementId,
  });
  const boss = person("Boss", "boss", { tone: "strong" });
  const bot = person("Bot", "bot", { reportsTo: boss, kind: "agent", role: "triage" });
  const peer = person("Peer", "peer", { reportsTo: boss, dotted: bot, kind: "robot" });
  const reports = ["r1", "r2", "r3", "r4", "r5", "r6"].map((r) => person(r, r, { reportsTo: bot }));
  const props = { people: [boss, bot, peer, ...reports] };
  const model = buildFlow(props, ORG_CHART);
  assert.equal(model.direction, "down");
  assert.equal(model.nodes.find((n) => n.id === "bot")?.shape, "agent");
  assert.equal(model.nodes.find((n) => n.id === "bot")?.detail, "triage");
  assert.equal(
    model.nodes.find((n) => n.id === "peer")?.shape,
    "person",
    "an unknown kind is a person",
  );
  const dotted = model.edges.find((e) => e.style === "dashed");
  assert.deepEqual(
    [dotted?.from, dotted?.to],
    ["bot", "peer"],
    "a dotted line runs from the second manager down",
  );
  const messages = flowNotes(props, ORG_CHART).map((n) => n.message);
  assert.ok(messages.some((m) => /Bot has 6 direct reports, over 5/.test(m)));
  assert.equal(messages.length, 1, "one strong node, one root, three levels: nothing else to say");
  assert.ok(
    flowNotes({ people: [boss, person("Two", "two", { tone: "strong" })] }, ORG_CHART).some((n) =>
      /2 people report to no one/.test(n.message),
    ),
  );
  assert.ok(layoutFlow(model));
});

test("Nested and LayerStack: levels keep their order, a level listed twice is drawn once, an unnamed one cannot take a statement's id", () => {
  const level = (label: string, statementId?: string, extra: Record<string, unknown> = {}) => ({
    props: { label, ...extra },
    statementId,
  });
  const outer = level("Outer", "_level0");
  const inner = level("Inner", undefined, { note: " aside ", tone: "strong" });
  const nested = buildLevels([outer, inner, outer, "junk"], NESTED_SPEC);
  assert.deepEqual(
    nested.levels.map((l) => [l.label, l.named]),
    [
      ["Outer", true],
      ["Inner", false],
    ],
  );
  assert.equal(nested.levels[1].note, "aside");
  assert.equal(nested.levels[1].tone, "strong");
  assert.notEqual(nested.levels[0].id, nested.levels[1].id);
  assert.match(nested.problems[0], /NestedLevel _level0 is listed twice in Nested/);
  const stack = buildLevels(
    [
      {
        props: { name: "App", tag: "L7", items: ["HTTP", " ", 3], tone: "plaid" },
        statementId: "app",
      },
    ],
    LAYER_SPEC,
  );
  assert.deepEqual(stack.levels[0].items, ["HTTP", "3"]);
  assert.equal(stack.levels[0].note, "L7");
  assert.equal(stack.levels[0].tone, "");
  assert.deepEqual(buildLevels(undefined, LAYER_SPEC).levels, []);
});

test("Tree and OrgChart: siblings draw in list order, left to right going down and top to bottom going across", () => {
  const node = (label: string, parent?: object) => ({
    props: { label, parent },
    statementId: label,
  });
  const root = node("r");
  const props = { nodes: [root, ...["a", "b", "c"].map((k) => node(k, root))] };
  for (const [direction, axis] of [
    ["down", "x"],
    ["right", "y"],
  ] as const) {
    const layout = layoutFlow(buildFlow({ ...props, direction }, TREE));
    assert.ok(layout);
    const at = (id: string) => layout.nodes.find((n) => n.id === id)?.[axis] ?? NaN;
    assert.ok(at("a") < at("b") && at("b") < at("c"), `${direction}: a, b, c in order`);
  }
  const person = (name: string, reportsTo?: object) => ({
    props: { name, reportsTo },
    statementId: name,
  });
  const boss = person("boss");
  const org = layoutFlow(
    buildFlow({ people: [boss, ...["a", "b", "c"].map((k) => person(k, boss))] }, ORG_CHART),
  );
  assert.ok(org);
  const x = (id: string) => org.nodes.find((n) => n.id === id)?.x ?? NaN;
  assert.ok(x("a") < x("b") && x("b") < x("c"));
});

test("Tree and OrgChart: each family keeps list order when the subtrees are listed in another order than their parents", () => {
  // sales comes before eng, but eng's people are listed first.
  const family = [
    ["ceo", ""],
    ["sales", "ceo"],
    ["eng", "ceo"],
    ["e1", "eng"],
    ["e2", "eng"],
    ["s1", "sales"],
    ["s2", "sales"],
  ];
  const listOf = (nameProp: string, parentProp: string) => {
    const made = new Map<string, { props: Record<string, unknown>; statementId: string }>();
    for (const [name, parent] of family)
      made.set(name, {
        props: { [nameProp]: name, [parentProp]: made.get(parent) },
        statementId: name,
      });
    return [...made.values()];
  };
  for (const [kind, props] of [
    [TREE, { nodes: listOf("label", "parent") }],
    [ORG_CHART, { people: listOf("name", "reportsTo") }],
  ] as const)
    for (const [direction, axis] of [
      ["down", "x"],
      ["right", "y"],
    ] as const) {
      const layout = layoutFlow(buildFlow({ ...props, direction }, kind));
      assert.ok(layout);
      const at = (id: string) => layout.nodes.find((n) => n.id === id)?.[axis] ?? NaN;
      for (const [first, second] of [
        ["sales", "eng"],
        ["s1", "s2"],
        ["e1", "e2"],
      ])
        assert.ok(
          at(first) < at(second),
          `${kind.component} ${direction}: ${first} before ${second}`,
        );
    }
});

test("ER fields: the lines agents write parse to name, type and marks", () => {
  const cases: [string, ReturnType<typeof parseField>][] = [
    ["id uuid pk", { name: "id", type: "uuid", marks: ["PK"] }],
    ["email text unique", { name: "email", type: "text", marks: ["UQ"] }],
    ["user_id uuid fk users.id", { name: "user_id", type: "uuid", marks: ["FK users.id"] }],
    ["- bullet text NOT NULL", { name: "bullet", type: "text", marks: ["NN"] }],
    ["id uuid PRIMARY KEY", { name: "id", type: "uuid", marks: ["PK"] }],
    [
      "total numeric(12, 2) nn idx",
      { name: "total", type: "numeric(12, 2)", marks: ["NN", "IDX"] },
    ],
    [
      "created_at timestamp with time zone",
      { name: "created_at", type: "timestamp with time zone", marks: [] },
    ],
    ["order_id uuid pk, fk", { name: "order_id", type: "uuid", marks: ["PK", "FK"] }],
    ["notes", { name: "notes", type: "", marks: [] }],
    ["", { name: "", type: "", marks: [] }],
  ];
  for (const [line, want] of cases) assert.deepEqual(parseField(line), want, line);
});

test("ER cardinality: 1:N reads from the first entity to the second; junk reads as null", () => {
  assert.deepEqual(parseCardinality("1:N"), { from: "one", to: "many" });
  assert.deepEqual(parseCardinality(" n : m "), { from: "many", to: "many" });
  assert.deepEqual(parseCardinality("0..1:1..*"), { from: "zero-one", to: "one-many" });
  assert.deepEqual(parseCardinality("1:0..*"), { from: "one", to: "zero-many" });
  assert.deepEqual(parseCardinality("1-N"), { from: "one", to: "many" });
  assert.deepEqual(parseCardinality("1 to many"), { from: "one", to: "many" });
  for (const junk of ["", "lots", "1:2:3", "1:", "?"])
    assert.equal(parseCardinality(junk), null, junk);
});

test("ERDiagram: relation marks, part names, missing cardinality and unreadable cardinality", () => {
  const entity = (name: string, fields?: unknown[]) => ({
    props: { name, fields },
    statementId: name,
  });
  const a = entity("A", ["id uuid pk", 7, "x text"]);
  const b = entity("B");
  const rel = (cardinality: unknown, label?: string) => ({
    props: { from: a, to: b, cardinality, label },
    statementId: `r${String(cardinality)}`,
  });
  const model = buildFlow(
    { entities: [a, b], relations: [rel("1:N", "has"), rel(undefined), rel("lots")] },
    ER_DIAGRAM,
  );
  assert.deepEqual(model.nodes[0].lines, ["id uuid pk", "x text"]);
  assert.equal(model.nodes[0].shape, "entity");
  assert.deepEqual(
    model.edges.map((e) => [e.ends?.fromMark, e.ends?.toMark, e.ends?.part]),
    [
      ["one", "many", "A → B (has)"],
      ["", "", "A → B"],
      ["", "", "A → B"],
    ],
  );
  assert.match(model.problems.join("\n"), /Relation rlots: cardinality "lots" is not one of/);
  const notes = flowNotes(
    { entities: [a, b], relations: [rel("1:N"), rel(undefined)] },
    ER_DIAGRAM,
  );
  assert.match(notes.map((n) => n.message).join("\n"), /1 relation with no cardinality \(A → B\)/);
  // An unreadable cardinality is reported once, as itself.
  const unreadable = flowNotes({ entities: [a, b], relations: [rel("lots")] }, ER_DIAGRAM).map(
    (n) => n.message,
  );
  assert.equal(unreadable.length, 1);
  assert.match(unreadable[0], /cardinality "lots"/);
  // A long field list and a self relation lay out without throwing.
  const wide = entity(
    "W",
    Array.from({ length: 40 }, (_, i) => `field_${i}_${"x".repeat(i * 3)} text pk`),
  );
  const self = { props: { from: wide, to: wide, cardinality: "1:N" }, statementId: "self" };
  const layout = layoutFlow(buildFlow({ entities: [wide, a], relations: [self] }, ER_DIAGRAM));
  assert.ok(layout);
  const box = layout.nodes.find((n) => n.id === "W");
  assert.ok(box && box.width <= 360 && box.data?.rows.length === 40);
});

test("ClassDiagram: inheritance runs parent-first so the parent sits above; multiplicities follow their ends", () => {
  const box = (name: string, members?: string[], kind?: string) => ({
    props: { name, members, kind },
    statementId: name,
  });
  const shape = box("Shape", ["+area(): float"], "interface");
  const circle = box("Circle", ["-radius: float", "+area(): float"]);
  const link = (
    from: object,
    to: object,
    kind: string,
    label?: string,
    fm?: string,
    tm?: string,
  ) => ({
    props: { from, to, kind, label, fromMultiplicity: fm, toMultiplicity: tm },
    statementId: `${kind}${fm ?? ""}`,
  });
  const props = {
    classes: [shape, circle],
    links: [link(circle, shape, "inheritance", "", "0..*", "1")],
  };
  const model = buildFlow(props, CLASS_DIAGRAM);
  assert.equal(model.nodes[0].shape, "interface");
  const [edge] = model.edges;
  assert.deepEqual([edge.from, edge.to], ["Shape", "Circle"]);
  assert.equal(edge.ends?.fromMark, "triangle");
  assert.deepEqual([edge.ends?.fromText, edge.ends?.toText], ["1", "0..*"]);
  assert.equal(edge.ends?.part, "Circle extends Shape");
  const layout = layoutFlow(buildFlow({ ...props, direction: "down" }, CLASS_DIAGRAM));
  const y = (id: string) => layout?.nodes.find((n) => n.id === id)?.y ?? NaN;
  assert.ok(y("Shape") < y("Circle"), "the parent is above");
  const boxLayout = layout?.nodes.find((n) => n.id === "Circle")?.data;
  assert.deepEqual(
    boxLayout?.rows.map((r) => [r.part, r.divider]),
    [
      ["-radius: float", false],
      ["+area(): float", true],
    ],
  );
  // With nothing in the way, a multiplicity sits 24 along its line and 12 to the side.
  const laid = layout?.edges[0];
  assert.ok(laid?.fromTextAt);
  const [start, next] = laid.points;
  const len = Math.hypot(next.x - start.x, next.y - start.y);
  const [ux, uy] = [(next.x - start.x) / len, (next.y - start.y) / len];
  const { x, y: ty } = laid.fromTextAt;
  assert.deepEqual(
    [(x - start.x) * ux + (ty - start.y) * uy, (ty - start.y) * ux - (x - start.x) * uy].map(
      Math.round,
    ),
    [24, 12],
  );
});

test("ClassDiagram: a multiplicity stays clear of every link label, box and other multiplicity, inside the diagram", () => {
  const box = (name: string, members: string[] = [], kind?: string) => ({
    props: { name, members, kind },
    statementId: name,
  });
  const link = (
    from: object,
    to: object,
    kind?: string,
    label?: string,
    fm?: string,
    tm?: string,
  ) => ({ props: { from, to, kind, label, fromMultiplicity: fm, toMultiplicity: tm } });
  // The gallery's stressClasses: the long label sits right under the base class's "1".
  const base = box(
    "BASE_CLASS_WITH_A_VERY_LONG_UNBROKEN_NAME_THAT_MUST_BE_CUT_AT_THE_BOX_EDGE",
    [
      "-a_very_long_unbroken_attribute_name_that_must_be_cut_at_the_edge_of_the_box: SomeVeryLongTypeName<WithGenerics, AndMore>",
      "+anOperationWithManyParameters(first: int, second: string, third: Map<string, List<int>>, fourth: bool): Result<Receipt, Error>",
      "",
      "+支払い(): void",
      "+getName(): string",
      "+setName(name): void",
    ],
    "abstract",
  );
  const a = box("A", [
    ...Array.from({ length: 7 }, (_, i) => `-a${i + 1}: int`),
    ...Array.from({ length: 6 }, (_, i) => `+m${i + 1}(): void`),
  ]);
  const b = box("Order management with a long human readable name", ["#protectedField: int"]);
  const status = box("Status", ["PENDING", "PAID", "SHIPPED"], "enum");
  const marker = box("Marker", [], "interface");
  const empty = box("Empty");
  const ghost = box("Unlisted", ["+run(): void"]);
  const classes = [base, a, b, status, marker, empty, ghost];
  const links = [
    link(a, base, "inheritance"),
    link(
      b,
      base,
      "inheritance",
      "a label that is very long and keeps going so that it needs more than one line",
      "0..*",
      "1",
    ),
    link(a, status, "association", "status", "1", "1"),
    link(b, b, "composition", "children", "1", "0..*"),
    link(empty, marker, "realization"),
    link(empty, a),
    link(b, ghost, "dependency", "points at a class that is not listed"),
  ];
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  const meet = (p: Rect, q: Rect) => p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;
  for (const direction of ["down", "right", "auto"])
    for (const width of [900, 375]) {
      const layout = layoutFlow(buildFlow({ classes, links, direction }, CLASS_DIAGRAM), width);
      assert.ok(layout);
      const taken: [string, Rect][] = [
        ...layout.nodes.map((n): [string, Rect] => [
          n.id,
          { x0: n.x, y0: n.y, x1: n.x + n.width, y1: n.y + n.height },
        ]),
        ...layout.edges.flatMap(({ id, labelBox: l }): [string, Rect][] =>
          l
            ? [
                [
                  `the label of ${id}`,
                  {
                    x0: l.cx - l.width / 2,
                    y0: l.cy - l.height / 2,
                    x1: l.cx + l.width / 2,
                    y1: l.cy + l.height / 2,
                  },
                ],
              ]
            : [],
        ),
      ];
      let texts = 0;
      for (const e of layout.edges)
        for (const [text, at] of [
          [e.ends?.fromText, e.fromTextAt],
          [e.ends?.toText, e.toTextAt],
        ] as const) {
          if (!text) continue;
          const where = `${direction} at ${width}: "${text}" of ${e.id}`;
          assert.ok(at, `${where} is placed`);
          const r = endTextBox(text, at.x, at.y);
          assert.ok(
            r.x0 >= 0 && r.y0 >= 0 && r.x1 <= layout.width && r.y1 <= layout.height,
            `${where} is inside the diagram`,
          );
          for (const [what, q] of taken) assert.ok(!meet(r, q), `${where} meets ${what}`);
          taken.push([`"${text}" of ${e.id}`, r]);
          texts++;
        }
      assert.equal(texts, 6);
    }
});

test("ClassDiagram notes: members over 5, accessors, bare associations, and a class diagram that is a data model", () => {
  const box = (name: string, members: string[], kind?: string) => ({
    props: { name, members, kind },
    statementId: name,
  });
  const many = box("Many", [
    ...Array.from({ length: 6 }, (_, i) => `-a${i}: int`),
    "+getName(): string",
    "+setName(n): void",
  ]);
  const other = box("Other", ["-id: int"]);
  const assoc = (from: object, to: object, fm?: string) => ({
    props: { from, to, kind: "association", fromMultiplicity: fm },
    statementId: `assoc${fm ?? ""}`,
  });
  const notes = (props: Record<string, unknown>) =>
    flowNotes(props, CLASS_DIAGRAM)
      .map((n) => n.message)
      .join("\n");
  const text = notes({ classes: [many, other], links: [assoc(many, other)] });
  assert.match(text, /Class "Many" has 6 attributes, over 5/);
  assert.match(text, /lists getters or setters \(\+getName\(\): string\)/);
  assert.match(text, /1 association with no multiplicity/);
  assert.match(notes({ classes: [other], links: [] }), /No inheritance and no operations/);
  assert.doesNotMatch(
    notes({ classes: [many, other], links: [assoc(many, other, "1")] }),
    /no multiplicity/,
  );
  assert.doesNotMatch(notes({ classes: [box("A", ["+run(): void"])], links: [] }), /data model/);
});

const part = (props: Record<string, unknown>, statementId?: string) => ({ props, statementId });

test("Kanban: a column over its limit is marked, an unlisted column is added and reported, a card listed twice is drawn once", () => {
  const a = part({ title: "A", column: "doing" }, "a");
  const board = buildKanban({
    columns: ["Todo", "Doing", "Done"],
    limits: [0, 1, 3],
    cards: [
      a,
      part({ title: "B", column: " Doing ", state: "blocked" }),
      a,
      part({ title: "C", column: "Lost" }),
    ],
  });
  assert.deepEqual(
    board.columns.map((c) => [c.label, c.chip, c.over]),
    [
      ["Todo", "0", false],
      ["Doing", "2/1", true],
      ["Done", "0/3", false],
      ["Lost", "1", false],
    ],
    "Lost is added",
  );
  assert.equal(board.cards.length, 3);
  assert.deepEqual(
    board.cards.map((c) => [c.title, c.col, c.state]),
    [
      ["A", 1, ""],
      ["B", 1, "blocked"],
      ["C", 3, ""],
    ],
  );
  assert.ok(
    board.problems.some((p) =>
      /KanbanCard "C" has column "Lost", which Kanban does not list/.test(p),
    ),
  );
  assert.ok(board.problems.some((p) => /KanbanCard a is listed twice in Kanban/.test(p)));
  assert.equal(buildKanban(undefined).columns.length, 0);
});

test("StoryMap: the cut runs under the first slice, a story with no slice goes in it, no slices means no cut", () => {
  const props = {
    activities: ["Find", "Buy"],
    slices: ["MVP", "Later"],
    stories: [
      part({ title: "S", activity: "find", risk: true }),
      part({ title: "T", activity: "Buy", slice: "later" }),
    ],
  };
  const map = buildStoryMap(props);
  assert.deepEqual(map.lines, [{ after: 0, kind: "cut", label: "Release cut" }]);
  assert.deepEqual(
    map.cards.map((c) => [c.row, c.col, c.state]),
    [
      [0, 0, "risk"],
      [1, 1, ""],
    ],
  );
  assert.equal(buildStoryMap({ ...props, cut: 2 }).lines.length, 0, "nothing lies under the cut");
  const bare = buildStoryMap({ activities: ["Find"], stories: [] });
  assert.equal(bare.lines.length, 0);
  assert.ok(bare.problems.some((p) => /no slices/.test(p)));
});

test("UserJourney: the curve meets between stages, the lowest stage is the trough, a stage with no score breaks the curve", () => {
  const step = (stage: string, score?: number) => part({ action: stage, stage, score });
  const journey = buildJourney({
    stages: ["A", "B", "C", "D"],
    steps: [step("A", 5), step("B", 1), step("C", 9), step("D")],
  });
  const [a, b, c, d] = journey.cards;
  assert.equal(a.curve?.y, 0);
  assert.equal(a.curve?.left, null);
  assert.equal(a.curve?.right, 0.5, "halfway between 5 and 1");
  assert.equal(b.curve?.left, 0.5, "the same point from the other side");
  assert.equal(c.curve?.score, 5, "scores clamp to 1..5");
  assert.equal(c.curve?.right, null, "D has no score");
  assert.equal(d.curve, null);
  assert.deepEqual(
    journey.cards.map((k) => k.trough),
    [false, true, false, false],
  );
  assert.ok(journey.problems.some((p) => /Stage "D" has no score/.test(p)));
  const flat = buildJourney({ stages: ["A", "B"], steps: [step("A", 3), step("B", 3)] });
  assert.ok(
    flat.cards.every((k) => !k.trough),
    "a flat curve has no trough",
  );
});

test("ServiceBlueprint and EventModel: fixed rows, the line of visibility between front and back", () => {
  const step = (layer: string, stage = "S") => part({ action: layer, stage, layer });
  const blueprint = buildBlueprint({
    stages: ["S"],
    steps: [step("customer"), step("backstage"), step("plaid")],
  });
  assert.deepEqual(
    blueprint.rows.map((r) => r.key),
    ["customer", "frontstage", "backstage"],
  );
  assert.deepEqual(
    blueprint.lines.map((l) => [l.after, l.kind]),
    [
      [0, "interaction"],
      [1, "visibility"],
    ],
  );
  assert.ok(blueprint.problems.some((p) => /layer "plaid"/.test(p)));
  const withSupport = buildBlueprint({ stages: ["S"], steps: [step("support"), step("evidence")] });
  assert.deepEqual(
    withSupport.rows.map((r) => r.key),
    ["evidence", "customer", "frontstage", "backstage", "support"],
  );
  assert.deepEqual(
    withSupport.lines.map((l) => l.after),
    [1, 2, 3],
  );
  const events = buildEventModel({
    stages: ["One"],
    items: [
      part({ name: "Place", stage: "One", kind: "command" }),
      part({ name: "List", stage: "one", kind: "read-model" }),
    ],
  });
  assert.deepEqual(
    events.rows.map((r) => r.key),
    ["command", "event", "read-model"],
  );
  assert.deepEqual(
    events.cards.map((c) => [c.row, c.col]),
    [
      [0, 0],
      [2, 0],
    ],
  );
  assert.equal(events.problems.length, 0);
});

test("Heatmap: every cell reads at 4.5:1 on its fill in both modes, the focal cell is outside the scale, a missing value takes no fill", () => {
  // diagrams.css draws the ramp from the theme: color-mix(in srgb, high <level>, low), with white ink below a CIE
  // lightness and black above. Evaluate it here with the default theme's resolved values.
  const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const css = read("../packs/diagrams/src/diagrams.css");
  const theme = parseTheme(read("../src/theme/tweakcn.css"), read("../src/theme/derived.css"));
  const decl = (name: string) => {
    const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
    assert.ok(m, `diagrams.css declares ${name}`);
    return m[1].replace(/\s+/g, " ").trim();
  };
  const low = decl("--dg-hm-low");
  const high = decl("--dg-hm-high");
  const focalFill = /\.dg-hm-cell\.is-focal \{[^}]*--dg-hm-fill:\s*([^;]+);/.exec(css)?.[1];
  assert.ok(focalFill, "the focal cell has its own fill");
  const inkRule =
    /\.dg-hm-cell \{[^}]*color: lab\(from var\(--dg-hm-fill\) clamp\(0, \(([\d.]+) - l\) \* \d+, 100\) 0 0\);/.exec(
      css,
    );
  assert.ok(inkRule, "the ink is white below a CIE lightness, black above");
  const threshold = Number(inkRule[1]);
  // CIE L* from relative luminance (the D65 Y; the frame's lab() uses D50, a hair different for these near-greys).
  const lightness = (y: number) => (y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y);
  const white = color("white");
  const black = color("black");
  for (const mode of ["dark", "light"] as const) {
    const vars = resolve(theme, mode);
    const value = (expr: string) =>
      color(
        expr.replace(/var\((--[\w-]+)\)/g, (m, name: string) => {
          const v = name.startsWith(FRAME_PREFIX)
            ? vars.get(`--${name.slice(FRAME_PREFIX.length)}`)
            : undefined;
          assert.ok(v !== undefined, `${m} is a theme variable`);
          return v;
        }),
      );
    const fill = (t: number) => value(`color-mix(in srgb, ${high} ${t * 100}%, ${low})`);
    const reads = (c: ReturnType<typeof color>, what: string) => {
      const ink = lightness(luminance(c)) < threshold ? white : black;
      assert.ok(contrast(c, ink) >= 4.5, `${mode} ${what}: ${contrast(c, ink).toFixed(2)}:1`);
    };
    for (let i = 0; i <= 100; i++) reads(fill(i / 100), `t=${i / 100}`);
    reads(value(focalFill), "focal cell");
    if (mode === "dark")
      assert.ok(luminance(fill(1)) > luminance(fill(0)), "dark: lighter is higher");
    else assert.ok(luminance(fill(1)) < luminance(fill(0)), "light: darker is higher");
  }
  const heat = buildHeatmap({
    columns: ["A", "B", "C"],
    unit: "%",
    rows: [
      part({ label: "r1", values: [1, 3, 1000], focus: " c " }, "r1"),
      part({ label: "r2", values: [2, "n/a", "1,2"] }),
    ],
  });
  assert.deepEqual(
    heat.rows.map((r) => r.cells.map((c) => c.text)),
    [
      ["1%", "3%", "1000%"],
      ["2%", "–", "12%"],
    ],
  );
  assert.deepEqual(
    [heat.low, heat.high],
    ["1%", "12%"],
    "1000 is focal: it does not set the scale",
  );
  assert.equal(heat.rows[0].cells[2].focal, true);
  assert.equal(heat.rows[0].cells[2].level, null, "the focal cell is outside the ramp");
  assert.equal(heat.rows[1].cells[1].level, null, "a missing value has no fill");
  assert.equal(heat.rows[0].cells[0].level, 0, "the lowest value is the ramp's low end");
  assert.equal(heat.rows[1].cells[2].level, 1, "the highest is its high end");
  assert.equal(heat.rows[0].cells[1].level, 2 / 11);
  assert.equal(heat.problems.length, 0);
  const bad = buildHeatmap({
    columns: ["A", "B"],
    rows: [part({ label: "x", values: [1], focus: "Z" })],
  });
  assert.ok(bad.problems.some((p) => /1 values for 2 columns/.test(p)));
  assert.ok(bad.problems.some((p) => /focus "Z", which is not a column/.test(p)));
});

test("PermissionMatrix: near words map to a level, an unknown word is printed as written, a short row is reported", () => {
  assert.deepEqual(["R/W", "SELECT", " Full ", "-", "", "break-glass"].map(parseAccess), [
    "write",
    "read",
    "admin",
    "none",
    "none",
    null,
  ]);
  const matrix = buildPermissions({
    roles: ["Admins", "Analysts"],
    rows: [
      part({ resource: "Raw", grants: ["admin", "break-glass"], focus: "analysts" }),
      part({ resource: "Agg", grants: ["write"] }),
    ],
  });
  assert.deepEqual(
    matrix.rows.map((r) => r.cells.map((c) => [c.text, c.level, c.focal])),
    [
      [
        ["Admin", "admin", false],
        ["break-glass", null, true],
      ],
      [
        ["Write", "write", false],
        ["None", "none", false],
      ],
    ],
  );
  assert.deepEqual(matrix.used, ["none", "write", "admin"]);
  assert.ok(matrix.problems.some((p) => /AccessRow "Agg" has 1 grants for 2 roles/.test(p)));
});

test("UnitGrid: 100 squares in reading order, a fraction is rounded and said so, counts over 100 are cut", () => {
  const grid = buildUnitGrid({
    parts: [part({ name: "A", count: 63.4 }), part({ name: "B", count: 10 })],
    unit: "check",
  });
  assert.equal(grid.cells.length, 100);
  assert.deepEqual([grid.parts[0].count, grid.parts[0].asked], [63, "63.4"]);
  assert.equal(grid.remaining, 27);
  assert.deepEqual(
    [grid.cells[0], grid.cells[62], grid.cells[63], grid.cells[72], grid.cells[73]],
    [0, 0, 1, 1, -1],
  );
  const over = buildUnitGrid({
    parts: [part({ name: "A", count: 80 }), part({ name: "B", count: 40 })],
  });
  assert.deepEqual(
    over.parts.map((p) => p.count),
    [80, 20],
  );
  assert.equal(over.remaining, 0);
  assert.ok(over.problems.some((p) => /B is cut to 20/.test(p)));
  const bad = buildUnitGrid({ parts: [part({ name: "A", count: -4 })] });
  assert.equal(bad.parts[0].count, 0);
  assert.equal(bad.problems.length, 1);
});

test("Traceability: items link to requirements by ID, a requirement with no design or test is a gap, a stray link is reported", () => {
  const trace = buildTrace({
    requirements: [
      part({ id: "REQ-1", text: "One", source: "Policy 3" }, "r1"),
      part({ id: "REQ-2", text: "Two" }, "r2"),
      part({ id: "req-1", text: "Dup" }),
    ],
    items: [
      part(
        { id: "D-1", name: "Design", kind: "design", covers: ["req-1", "REQ-2", "REQ-9"] },
        "d1",
      ),
      part({ id: "T-1", name: "Test", kind: "test", covers: ["REQ-1"] }, "t1"),
      part({ id: "T-2", name: "Orphan", kind: "test", covers: [] }),
      part({ id: "X-1", name: "Odd", kind: "doc", covers: ["REQ-1"] }),
    ],
  });
  assert.deepEqual(
    trace.rows.map((r) => [r.code, r.design.map((l) => l.id), r.tests.map((l) => l.id)]),
    [
      ["REQ-1", ["d1"], ["t1"]],
      ["REQ-2", ["d1"], []],
    ],
  );
  assert.deepEqual([trace.gaps, trace.sourced], [{ noDesign: [], noTest: ["REQ-2"] }, true]);
  for (const re of [
    /"req-1" is used twice|Requirement id "req-1" is used twice/,
    /covers "REQ-9"/,
    /"T-2" covers no requirement/,
    /"X-1" has kind "doc"/,
  ]) {
    assert.ok(
      trace.problems.some((p) => re.test(p)),
      String(re),
    );
  }
});

test("Gantt: dates are inclusive UTC days, no end is a milestone, a bad row keeps its place with its error", () => {
  const plan = buildGantt({
    tasks: [
      part({ name: "A", start: "2026-11-02", end: "2026-11-03", progress: 250 }),
      part({ name: "M", start: "2026-11-04" }),
      part({ name: "Typo", start: "next tuesday" }),
      part({ name: "Back", start: "2026-11-04", end: "2026-11-01" }),
      part({ name: "Feb", start: "2026-02-31" }),
    ],
  });
  assert.deepEqual(
    plan.rows.map((r) => [r.name, r.milestone, r.progress, Boolean(r.error)]),
    [
      ["A", false, 100, false],
      ["M", true, 0, false],
      ["Typo", true, 0, true],
      ["Back", false, 0, true],
      ["Feb", true, 0, true],
    ],
  );
  assert.equal(plan.axis?.span, 3, "Nov 2 to Nov 4");
  assert.equal(plan.rows[0].width, (2 / 3) * 100, "end is inclusive");
  assert.deepEqual(
    plan.problems,
    [],
    "a bad row shows its error in its row, not in the review panel",
  );
  const started = Date.now();
  const wide = buildGantt({
    tasks: [part({ name: "Typo year", start: "0100-01-01", end: "9999-12-31" })],
  });
  assert.ok(wide.axis && wide.axis.ticks.length <= 8, "month ticks, thinned");
  assert.ok(Date.now() - started < 500, "a typo year does not build a day list");
  const none = buildGantt({ tasks: [part({ name: "Typo", start: "x" })] });
  assert.equal(none.axis, null);
  assert.match(none.rows[0].error ?? "", /not YYYY-MM-DD/);
});

test("GitGraph: a commit follows its lane, a lane's first commit is cut from branchFrom, mergeFrom adds the second parent", () => {
  const g = buildGitGraph({
    lanes: ["main", "feat", "main"],
    commits: [
      part({ message: "c0", lane: "main" }, "c0"),
      part({ message: "c1", lane: "feat", branchFrom: "main" }, "c1"),
      part({ message: "c2", lane: "feat" }, "c2"),
      part({ message: "m", lane: "main", mergeFrom: "feat", tag: "v1", focus: true }, "m"),
      part({ message: "x", lane: "hot", branchFrom: "ghost" }),
      part({ message: "self", lane: "main", mergeFrom: "main" }),
    ],
  });
  assert.deepEqual(g.lanes, ["main", "feat", "hot"]);
  const [c0, c1, c2, m, x, self] = g.commits;
  assert.equal(c0.parent, null);
  assert.deepEqual(c1.parent, { column: 0, lane: 0 });
  assert.deepEqual(c2.parent, { column: 1, lane: 1 });
  assert.deepEqual(
    [m.parent, m.merged],
    [
      { column: 0, lane: 0 },
      { column: 2, lane: 1 },
    ],
  );
  assert.deepEqual([m.tag, m.focal], ["v1", true]);
  assert.deepEqual([x.parent, self.merged], [null, null]);
  for (const re of [
    /listed twice/,
    /lane "hot", which GitGraph does not list/,
    /"ghost", which has no commit yet/,
    /merges its own lane/,
  ]) {
    assert.ok(
      g.problems.some((p) => re.test(p)),
      String(re),
    );
  }
});

test("ScheduleNetwork: ES/EF/LS/LF/float, ties keep every critical path, a shortcut between critical tasks is not a critical link", () => {
  const net = buildSchedule({
    tasks: [
      part({ id: "a", name: "Scope", duration: 2 }),
      part({ id: "B", name: "Build", duration: 5, after: ["A"] }),
      part({ id: "C", name: "Docs", duration: 3, after: ["A"] }),
      part({ id: "D", name: "Ship", duration: 2, after: ["B", "C"] }),
    ],
  });
  const by = Object.fromEntries(net.tasks.map((t) => [t.key, t]));
  assert.equal(net.finish, 9);
  assert.deepEqual(
    [by.C.es, by.C.ef, by.C.ls, by.C.lf, by.C.tf, by.C.critical],
    [2, 5, 4, 7, 2, false],
  );
  assert.deepEqual(net.path, ["A", "B", "D"]);
  assert.deepEqual(
    net.links.map((l) => `${l.from}${l.to}${l.critical ? "!" : ""}`),
    ["AB!", "AC", "BD!", "CD"],
  );
  const tie = buildSchedule({
    tasks: [
      part({ id: "A", name: "a", duration: 1 }),
      part({ id: "B", name: "b", duration: 2, after: ["A"] }),
      part({ id: "C", name: "c", duration: 2, after: ["A"] }),
      part({ id: "D", name: "d", duration: 1, after: ["B", "C"] }),
      part({ id: "E", name: "e", duration: 0.1, after: ["A", "D"] }),
    ],
  });
  assert.deepEqual(tie.path, ["A", "B", "C", "D", "E"], "both tied branches are critical");
  assert.equal(tie.finish, 4.1);
  assert.equal(tie.links.find((l) => l.from === "A" && l.to === "E")?.critical, false);
  const L = layoutSchedule(tie);
  assert.equal(L.boxes.length, 5);
  assert.ok(
    L.links.every((l) => /^M[\d.,H V-]+$/.test(l.d)),
    "orthogonal routes only",
  );
});

test("ScheduleNetwork: unknown ids, self links, cycles, duplicates and zero durations are dropped and reported, never thrown", () => {
  const net = buildSchedule({
    tasks: [
      part({ id: "A", name: "a", duration: 1, after: ["A", "GHOST"] }),
      part({ id: "B", name: "b", duration: 1, after: ["C"] }),
      part({ id: "C", name: "c", duration: 1, after: ["B"] }),
      part({ id: "A", name: "again", duration: 1 }),
      part({ id: "Z", name: "zero", duration: 0 }),
      part({ id: "", name: "none", duration: 1 }),
    ],
  });
  assert.deepEqual(
    net.tasks.map((t) => t.key),
    ["A", "B", "C"],
  );
  assert.equal(net.links.length, 1, "of B after C and C after B, one remains");
  for (const re of [
    /comes after itself/,
    /"GHOST", which is not a task id|GHOST, which is not a task id/,
    /closes a cycle/,
    /used twice/,
    /duration must be a number above 0/,
    /has no id/,
  ]) {
    assert.ok(
      net.problems.some((p) => re.test(p)),
      String(re),
    );
  }
  assert.doesNotThrow(() => layoutSchedule(buildSchedule(undefined)));
});

test("Quadrant: no label overlaps another or crosses an axis; an item on an axis, out of range or missing x is reported", () => {
  const q = buildQuadrant({
    xAxis: "Effort",
    yAxis: "Impact",
    items: [
      part({ label: "Alpha item", x: 20, y: 80 }, "a"),
      part({ label: "Beta item", x: 22, y: 79 }, "b"),
      part({ label: "Gamma item", x: 24, y: 78 }, "c"),
      part({ label: "On the axis", x: 50, y: 10 }, "d"),
      part({ label: "Outside", x: 140, y: 5 }, "e"),
      part({ label: "No y", x: 5 }, "f"),
    ],
  });
  assert.equal(q.items.length, 5, "the item with no y is dropped");
  assert.equal(q.items[4].x, 100, "out of range is clamped");
  for (const re of [/on an axis line/, /outside 0 to 100/, /needs x and y/]) {
    assert.ok(
      q.problems.some((p) => re.test(p)),
      String(re),
    );
  }
  const box = (i: (typeof q.items)[number]) => {
    const w = i.shown.length * 6.96;
    const x0 = i.anchor === "start" ? i.lx : i.anchor === "end" ? i.lx - w : i.lx - w / 2;
    return { x0, x1: x0 + w, y0: i.ly - 11, y1: i.ly + 4 };
  };
  const boxes = q.items.slice(0, 3).map(box);
  for (let a = 0; a < boxes.length; a++) {
    for (let b = a + 1; b < boxes.length; b++) {
      const A = boxes[a];
      const B = boxes[b];
      assert.ok(
        A.x1 <= B.x0 || B.x1 <= A.x0 || A.y1 <= B.y0 || B.y1 <= A.y0,
        `labels ${a} and ${b} do not overlap`,
      );
    }
    const cx = (QUAD.x0 + QUAD.x1) / 2;
    assert.ok(boxes[a].x1 <= cx || boxes[a].x0 >= cx, "a label does not cross the vertical axis");
  }
});

test("Venn: a pair names the sets it joins, an unknown or repeated overlap is dropped and reported, a fourth set is not drawn", () => {
  const sets = [
    part({ name: "A" }, "sa"),
    part({ name: "B" }, "sb"),
    part({ name: "C" }, "sc"),
    part({ name: "D" }, "sd"),
  ];
  const v = buildVenn({
    sets,
    overlaps: [
      part({ label: "AB", of: ["a", "B"] }, "o1"),
      part({ label: "ABC", of: ["A", "B", "C"], focus: true }, "o2"),
      part({ label: "Again", of: ["B", "A"] }, "o3"),
      part({ label: "Ghost", of: ["A", "Z"] }, "o4"),
    ],
  });
  assert.equal(v.sets.length, 3);
  assert.deepEqual(
    v.overlaps.map((o) => [o.label, o.of]),
    [
      ["AB", [0, 1]],
      ["ABC", [0, 1, 2]],
    ],
  );
  assert.ok(
    v.overlaps.every((o) => o.text),
    "every overlap has room for its label",
  );
  for (const re of [/not drawn/, /same sets/, /"Z", which is not a set/]) {
    assert.ok(
      v.problems.some((p) => re.test(p)),
      String(re),
    );
  }
  const sized = buildVenn({
    sets: [part({ name: "Big", size: 400 }), part({ name: "Small", size: 100 })],
  });
  assert.ok(
    Math.abs(sized.sets[1].r / sized.sets[0].r - 0.5) < 1e-9,
    "area follows size: radius goes with its square root",
  );
  assert.equal(buildVenn({ sets: [part({ name: "Only" })] }).sets.length, 0);
});

test("Pyramid: a funnel is as wide as its values and prints the drop; without values it says it is not to scale", () => {
  const f = buildPyramid({
    shape: "funnel",
    layers: [
      part({ name: "Visit", value: 1000 }),
      part({ name: "Join", value: 250 }),
      part({ name: "Pay", value: 50 }),
    ],
  });
  assert.ok(f.toScale);
  const width = (i: number) => f.layers[i].points[1][0] - f.layers[i].points[0][0];
  assert.ok(Math.abs(width(1) / width(0) - 0.25) < 1e-9);
  assert.ok(Math.abs(width(2) / width(0) - 0.05) < 1e-9);
  assert.deepEqual(
    f.layers.map((l) => l.drop),
    ["", "−75%", "−80%"],
  );
  const loose = buildPyramid({
    shape: "funnel",
    layers: [part({ name: "A", value: 5 }), part({ name: "B" })],
  });
  assert.equal(loose.toScale, false);
  assert.ok(loose.problems.some((p) => /not to scale/.test(p)));
  const p = buildPyramid({
    layers: [part({ name: "Top" }), part({ name: "Mid" }), part({ name: "Base" })],
  });
  assert.equal(p.layers[0].points[0][0], p.layers[0].points[1][0], "the apex is a point");
  assert.ok(p.layers[2].points[1][0] > p.layers[1].points[1][0]);
});

test("Loop: the last step leads back to the first, every arc is on one circle, a spoke leaves each step when there is a hub", () => {
  const steps = ["a", "b", "c", "d", "e"].map((n) => part({ name: n, writes: n }, n));
  const lay = layoutLoop({ steps, hub: part({ name: "Hub" }, "h") });
  assert.equal(lay.arcs.length, 5);
  assert.equal(lay.spokes.length, 5);
  const radii = new Set(lay.arcs.map((a) => a.d.match(/A([\d.]+) /)?.[1]));
  assert.equal(radii.size, 1, "one radius");
  assert.equal(layoutLoop({ steps }).spokes.length, 0);
  const many = layoutLoop({ steps: Array.from({ length: 10 }, (_, i) => part({ name: `s${i}` })) });
  assert.equal(many.steps.length, 8);
  assert.ok(many.problems.some((p) => /8 steps at most/.test(p)));
});

test("Fishbone: bones alternate above and below in order of first use, one root only, a cause with no category is filed under Other", () => {
  const fb = layoutFishbone({
    effect: "Slow",
    causes: [
      part({ text: "one", category: "Data", root: true }, "c1"),
      part({ text: "two", category: "Deploy" }, "c2"),
      part({ text: "three", category: "data" }, "c3"),
      part({ text: "four", category: "", root: true }, "c4"),
    ],
  });
  assert.deepEqual(
    fb.bones.map((b) => [b.category, b.above, b.causes.length, b.root]),
    [
      ["Data", true, 2, true],
      ["Deploy", false, 1, false],
      ["Other", true, 1, false],
    ],
  );
  assert.ok(fb.problems.some((p) => /no category/.test(p)));
  assert.ok(fb.problems.some((p) => /root cause/.test(p)));
  assert.ok(
    fb.bones.every((b) => b.causes.every((c) => c.box.x0 >= fb.x)),
    "every label is inside the view",
  );
});

test("WardleyMap: the stage is a band, links go by name, a part in the same band is nudged aside, a commodity cannot move, a third arrow is not drawn", () => {
  const m = buildWardley({
    parts: [
      part(
        { name: "User need", stage: "Custom-built", visibility: 90, needs: ["Core", "Ghost"] },
        "p1",
      ),
      part(
        { name: "Core", stage: "product", visibility: 50, needs: ["Core"], evolving: true },
        "p2",
      ),
      part({ name: "Core 2", stage: "Product", visibility: 50, evolving: true }, "p3"),
      part({ name: "Utility", stage: "commodity", visibility: 5, evolving: true }, "p4"),
      part({ name: "Third", stage: "genesis", visibility: 40, evolving: true }, "p5"),
      part({ name: "Lost", stage: "someday", visibility: 40 }, "p6"),
    ],
  });
  assert.equal(m.parts.length, 5, "an unknown stage is dropped");
  assert.deepEqual(
    m.parts.map((p) => p.stage),
    [1, 2, 2, 3, 0],
  );
  assert.deepEqual(m.links, [{ from: 0, to: 1 }]);
  assert.notEqual(m.parts[1].px, m.parts[2].px, "same band and height: apart");
  assert.deepEqual(
    m.parts.map((p) => p.arrowTo !== null),
    [false, true, true, false, false],
  );
  for (const re of [
    /"Ghost", which is not a part/,
    /needs itself/,
    /commodity/,
    /2 movement arrows at most/,
    /needs a stage/,
  ]) {
    assert.ok(
      m.problems.some((p) => re.test(p)),
      String(re),
    );
  }
});

test("Venn: with honest sizes every label lies inside its own region and no two label boxes overlap", () => {
  const cases = [
    {
      sets: [
        part({ name: "Customers", size: 100 }),
        part({ name: "Partners", size: 40 }),
        part({ name: "Staff", size: 15 }),
      ],
      overlaps: [
        part({ label: "Resellers", of: ["Customers", "Partners"] }),
        part({ label: "Contractors", of: ["Partners", "Staff"] }),
        part({ label: "Champions", of: ["Customers", "Staff"] }),
        part({ label: "Core", of: ["Customers", "Partners", "Staff"] }),
      ],
    },
    {
      sets: [part({ name: "Backend", size: 90 }), part({ name: "Frontend", size: 20 })],
      overlaps: [part({ label: "Full stack", of: ["Backend", "Frontend"] })],
    },
    {
      sets: [
        part({ name: "A", size: 1000 }),
        part({ name: "B", size: 400 }),
        part({ name: "C", size: 120 }),
      ],
      overlaps: [
        part({ label: "AB", of: ["A", "B"] }),
        part({ label: "ABC", of: ["A", "B", "C"] }),
      ],
    },
  ];
  for (const c of cases) {
    const v = buildVenn(c);
    const boxes = [...v.setLabels, ...v.overlaps.map((o) => o.text)].flatMap((l) =>
      l ? [l.box] : [],
    );
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a];
        const B = boxes[b];
        assert.ok(
          A.x1 <= B.x0 || B.x1 <= A.x0 || A.y1 <= B.y0 || B.y1 <= A.y0,
          `boxes ${a} and ${b} overlap`,
        );
      }
    }
    const unplaced =
      v.setLabels.filter((l) => !l).length + v.overlaps.filter((o) => !o.text).length;
    assert.equal(
      unplaced === 0,
      !v.problems.some((p) => /no room/.test(p)),
      "a label with no room is reported",
    );
  }
});

test("Venn: a label that does not fit is wrapped at spaces and cut with …, never inside a word", () => {
  const long = "Resellers and distributors";
  const v = buildVenn({
    sets: [part({ name: "Backend teams", size: 100 }, "a"), part({ name: "Small", size: 30 }, "b")],
    overlaps: [part({ label: long, of: ["Backend teams", "Small"] }, "o")],
  });
  const text = v.overlaps[0].text?.lines.map((l) => l.text) ?? [];
  assert.ok(text.length > 0, "the label is placed");
  for (const line of text) {
    for (const word of line.replace(/…$/, "").split(" ")) {
      assert.ok(long.includes(word), `"${word}" is a whole word of the label or a cut one`);
    }
  }
  const cjk = buildVenn({
    sets: [part({ name: "A", size: 100 }, "a"), part({ name: "B", size: 40 }, "b")],
    overlaps: [part({ label: "支払いの確認", of: ["A", "B"] }, "o")],
  });
  const shown = cjk.overlaps[0].text?.lines.map((l) => l.text).join("") ?? "";
  assert.ok(shown.startsWith("支払") || shown === "支払いの確認", `cut at the end: ${shown}`);
});

test("Waterfall: steps carry the running total; a total that does not add up is reported and drawn where it was given", () => {
  const ok = buildWaterfall({
    labels: ["Start", "Up", "Down", "End"],
    values: [240, 64, -38, 266],
  });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(
    ok.bars.map((b) => [b.kind, b.from, b.to]),
    [
      ["total", 0, 240],
      ["up", 240, 304],
      ["down", 304, 266],
      ["total", 0, 266],
    ],
  );
  const bad = buildWaterfall({
    labels: ["Start", "Up", "Zero", "End"],
    values: [100, 20, 0, 500],
  });
  for (const re of [/is 0. A zero step is not drawn/, /does not add up/]) {
    assert.ok(
      bad.problems.some((p) => re.test(p)),
      String(re),
    );
  }
  assert.equal(bad.bars.length, 3, "the zero step is dropped");
  assert.equal(bad.bars[2].to, 500, "the end total is drawn at the value given");
  assert.equal(buildWaterfall({ labels: ["Only"], values: [1] }).bars.length, 0);
  const pennies = buildWaterfall({ labels: ["S", "a", "b", "E"], values: [0.1, 0.2, 0.3, 0.6] });
  assert.deepEqual(pennies.problems, [], "decimal sums do not trip on float error");
});

test("Treemap: areas follow the values and tile the plot; a part with no value above 0 is reported", () => {
  const values = [412, 268, 96, 74, 31];
  const rects = squarify(values, { x: 0, y: 0, w: 640, h: 400 });
  const total = values.reduce((a, b) => a + b, 0);
  rects.forEach((r, i) => {
    assert.ok(Math.abs((r.w * r.h) / (640 * 400) - values[i] / total) < 1e-9);
  });
  const t = buildTreemap({
    labels: ["a", "b", "zero", "gap"],
    values: [5, 3, 0, null],
    unit: "KB",
  });
  assert.equal(t.cells.length, 2);
  assert.equal(t.problems.length, 2);
  assert.ok(t.cells.every((c) => c.part.includes("KB")));
  const two = buildTreemap({
    labels: ["a", "b", "c"],
    values: [4, 3, 3],
    groups: ["X", "X", "Y"],
  });
  assert.deepEqual(
    two.groups.map((g) => [g.name, g.value]),
    [
      ["X", 7],
      ["Y", 3],
    ],
  );
});

test("Sankey: stages follow the flows, a loop is dropped and reported, an unbalanced node is reported", () => {
  const s = buildSankey({
    sources: ["In", "In", "Mid"],
    targets: ["Mid", "Out B", "Out A"],
    values: [60, 40, 50],
  });
  assert.equal(s.layers, 3);
  assert.deepEqual(s.nodes.map((n) => [n.name, n.layer]).sort(), [
    ["In", 0],
    ["Mid", 1],
    ["Out A", 2],
    ["Out B", 1],
  ]);
  assert.ok(s.problems.some((p) => /Mid: 60 flows in and 50 flows out/.test(p)));
  const bar = (name: string) => (s.nodes.find((n) => n.name === name) as { h: number }).h;
  assert.ok(Math.abs(bar("In") - (bar("Mid") + bar("Out B"))) < 1e-9, "one scale for every bar");
  const loop = buildSankey({
    sources: ["A", "B", "Src"],
    targets: ["B", "A", "Out"],
    values: [1, 1, 8],
  });
  assert.ok(loop.problems.some((p) => /B → A flows back/.test(p)));
  assert.equal(loop.flows.length, 2, "only the flow back is dropped");
  const retry = buildSankey({
    sources: ["Start", "Run", "Run", "Retry"],
    targets: ["Run", "Pass", "Retry", "Run"],
    values: [10, 8, 2, 2],
  });
  assert.deepEqual(retry.flows.map((f) => f.part).sort(), [
    "Run → Pass: 8",
    "Run → Retry: 2",
    "Start → Run: 10",
  ]);
  assert.ok(retry.problems.some((p) => /Retry → Run flows back/.test(p)));
  assert.equal(buildSankey({ sources: ["A"], targets: ["A"], values: [1] }).flows.length, 0);
});

test("PolarChart: a missing value is reported and not drawn as 0, a negative is dropped, max follows the data", () => {
  const p = buildPolar({
    labels: ["a", "b", "c", "d"],
    values: [3, null, -2, 12],
    focus: "d",
  });
  assert.equal(p.max, 20);
  assert.equal(p.problems.length, 2);
  assert.deepEqual(
    p.categories.map((c) => c.valueText),
    ["3", "–", "–", "12"],
  );
  assert.ok(p.categories[3].focus);
  const raised = buildPolar({ labels: ["a", "b", "c"], values: [5, 9, 1], max: 4 });
  assert.ok(raised.problems.some((m) => /max is raised/.test(m)));
});

test("Radar: a score is scaled to the largest on one ring, a short or bad list is padded with 0 and reported, one focus only", () => {
  const r = buildRadar({
    labels: ["Speed", "Cost", "Ops"],
    series: [
      part({ name: "A", values: [10, 5, 0], focus: true }, "a"),
      part({ name: "B", values: [4, "n/a"], focus: true }, "b"),
    ],
  });
  assert.equal(r.max, 10);
  assert.deepEqual(r.series[1].values, [4, 0, 0]);
  for (const re of [
    /has 2 values for 3 labels/,
    /no number for Cost/,
    /More than one RadarSeries has focus/,
  ]) {
    assert.ok(
      r.problems.some((p) => re.test(p)),
      String(re),
    );
  }
  assert.ok(r.series[0].focus && !r.series[1].focus);
  const [x, y] = r.series[0].points[0];
  assert.ok(
    Math.abs(x - 320) < 1e-9 && y < 244,
    "the first axis points up, full score on the outer ring",
  );
  assert.equal(buildRadar({ labels: ["a", "b"], series: [] }).axes.length, 2);
});

/** Every element of a Drawing tree, depth first. */
function drawingElements(children: DrawingChild[]): DrawingElement[] {
  return children.flatMap((c) =>
    typeof c === "string" ? [] : [c, ...drawingElements(c.children)],
  );
}
const svgOf = (body: string, attrs = 'viewBox="0 0 680 200"') => `<svg ${attrs}>${body}</svg>`;
const noteCodes = (svg: string) => readDrawing(svg).notes.map((n) => n.code);

test("Drawing: shapes, groups and text are kept; script, style, links and foreign content are dropped with what was in them", () => {
  const d = readDrawing(
    svgOf(
      `<style>* { display: none }</style><script>alert(1)</script>
      <g><rect x="1" y="2" width="30" height="20"/><text x="5" y="15">kept</text></g>
      <foreignObject><div>html</div></foreignObject><image href="https://x.test/a.png"/>
      <use href="#a"/><animate attributeName="x"/><linearGradient id="g"><stop/></linearGradient>
      <a href="javascript:alert(1)"><text x="5" y="40">linked</text></a>`,
    ),
  );
  const tags = drawingElements(d.children).map((e) => e.tag);
  assert.deepEqual(tags, ["g", "rect", "text", "text"]);
  assert.ok(d.ok);
  const dropped = d.notes.find((n) => n.code === "drawing-dropped")?.message ?? "";
  for (const t of [
    "<style>",
    "<script>",
    "<foreignObject>",
    "<image>",
    "<use>",
    "<animate>",
    "<linearGradient>",
  ])
    assert.ok(dropped.includes(t), t);
  assert.ok(!JSON.stringify(d.children).includes("alert"), "nothing of a script or link survives");
  assert.ok(noteCodes(svgOf('<a href="x"><text>t</text></a>')).includes("drawing-attribute"));
});

test("Drawing: attributes are allowlisted; looks become inline style, colours are dropped, fill none is kept", () => {
  const d = readDrawing(
    svgOf(
      `<rect x="javascript:1" y="5" width="10%" height="20" fill="#f00" stroke="red" style="fill:red" onclick="x()" class="c-teal"/>
      <rect x="1" y="1" width="9" height="9" rx="0" fill="none" opacity="2" stroke-width="40" stroke-dasharray="4 2"/>
      <text x="1" y="2" font-size="200" text-anchor="middle" dominant-baseline="nonsense" font-weight="500">t</text>
      <path d="M0 0 L10 10 url(#x)"/><g transform="translate(10 20) rotate(5)"/>`,
    ),
  );
  const [r1, r2, t, p, g] = drawingElements(d.children);
  assert.deepEqual(
    r1.attrs,
    { y: "5", height: "20", rx: "4" },
    "bad geometry dropped; a rect with no rx gets 4",
  );
  assert.deepEqual(r1.style, {});
  assert.deepEqual(r1.classes, ["c-teal"]);
  assert.equal(r2.attrs.rx, "0");
  assert.deepEqual(r2.style, {
    fill: "none",
    opacity: "1",
    strokeWidth: "24",
    strokeDasharray: "4 2",
  });
  assert.deepEqual(t.style, { fontSize: "48px", textAnchor: "middle", fontWeight: "500" });
  assert.equal(p.attrs.d, undefined, "path data with anything but path commands is dropped");
  assert.equal(g.attrs.transform, "translate(10 20) rotate(5)");
  const codes = d.notes.map((n) => n.code);
  assert.ok(codes.includes("drawing-colour") && codes.includes("drawing-attribute"));
  assert.match(d.notes.find((n) => n.code === "drawing-colour")?.message ?? "", /fill="#f00"/);
});

test("Drawing: geometry the browser would reject never reaches it", () => {
  const cases: [string, string, string, boolean][] = [
    ["path", "d", "M0 0 L10 10 Z", true],
    ["path", "d", "m5,5 h10 v-4.5e1 c1 2 3 4 5 6 a5 5 0 0 1 10 10z", true],
    ["path", "d", "M0 0 L10", false],
    ["path", "d", "L0 0", false],
    ["path", "d", "M0 0 X1 1", false],
    ["path", "d", "M0 0 L10 10 url(#x)", false],
    ["path", "d", "M10-5L20,30l.5.5", true],
    ["path", "d", "M0 0 A5 5 0 0110 10", true],
    ["path", "d", "M0 0 A5 5 0 2 2 10 10", false],
    ["path", "d", "M0 0 L 10 e 10", false],
    ["path", "d", "M0 0 L10 10 +", false],
    ["path", "d", "M0 0 L 10 - 10", false],
    ["path", "d", "M0,,0 L10 10", false],
    ["path", "d", "M0 0 L10 10,", false],
    ["path", "d", "M0 0 LE 10 10", false],
    ["path", "d", "M0&#160;0 L10 10", false],
    ["polyline", "points", "0,0 10,10 20 5", true],
    ["polyline", "points", "0,0 10", false],
    ["polygon", "points", "0 0", false],
    ["polygon", "points", "0 0 1e999 0 5 5", false],
    ["polygon", "points", "0 0&#160;10 0 5 5", false],
    ["polygon", "points", "0 0\u300010 0 5 5", false],
    ["rect", "width", "-5", false],
    ["rect", "width", "10px", true],
    ["rect", "x", "1 2", false],
    ["rect", "x", "5.", false],
    ["text", "x", "1 2 3", true],
    ["text", "x", "1&#160;2", false],
    ["text", "x", "1-2", false],
    ["text", "x", "1.2.3", false],
    ["text", "dy", "1.2em", true],
    ["tspan", "dx", "4px -2", true],
    ["g", "transform", "translate(10 20) rotate(-5, 3, 4)", true],
    ["g", "transform", "translate(10) scale(2)", true],
    ["g", "transform", "translate(10 20), scale(2)", true],
    ["g", "transform", "matrix(1 0 0 1 5 5)", true],
    ["g", "transform", "translate(10 20),", false],
    ["g", "transform", "url(#x)", false],
    ["g", "transform", "foo(1)", false],
    ["g", "transform", "translate(e)", false],
    ["g", "transform", "rotate(1,2,3,4,5)", false],
    ["g", "transform", "matrix(1)", false],
    ["g", "transform", "scale(..)", false],
    ["g", "transform", "translate(+-1)", false],
    ["g", "transform", "translate(1&#160;2)", false],
    ["g", "transform", "translate(1&#xFEFF;2)", false],
    ["circle", "r", "abc", false],
    // Past what a drawing needs, or what Chrome's 32-bit reader takes (it stalls near the float limit).
    ["rect", "x", "-999999", true],
    ["rect", "x", "1e5", true],
    ["rect", "x", "1e7", false],
    ["rect", "x", "3.4e38", false],
    ["rect", "x", "0e39", false],
    ["rect", "x", `${"0".repeat(50)}1`, false],
    ["text", "x", "1e-39", false],
    ["path", "d", "M0 0 L1e39 5", false],
    ["path", "d", "M0 0 C3.4e38 0 5 5 9 9", false],
    ["polygon", "points", "0 0 1e39 0 5 5", false],
    ["g", "transform", "translate(1e39)", false],
  ];
  for (const [tag, attr, value, kept] of cases) {
    const wrap = tag === "tspan" ? (s: string) => `<text>${s}</text>` : (s: string) => s;
    const el = drawingElements(
      readDrawing(svgOf(wrap(`<${tag} ${attr}="${value}"/>`))).children,
    ).filter((e) => e.tag === tag)[0];
    const decoded = value.replace(/&#160;/g, "\u00a0").replace(/&#xFEFF;/g, "\ufeff");
    assert.equal(el.attrs[attr] === decoded, kept, `${tag} ${attr}="${value}"`);
  }
});

test("Drawing: hostile values are read in linear time", () => {
  const timed = (label: string, svg: string) => {
    const t0 = performance.now();
    readDrawing(svg);
    drawingNotes({ svg });
    const ms = performance.now() - t0;
    assert.ok(ms < 1500, `${label} took ${Math.round(ms)} ms`);
  };
  timed(
    "a transform that backtracks",
    svgOf(`<rect width="10" height="10" transform="translate(${"1".repeat(40)}x)"/>`),
  );
  timed(
    "a long number",
    svgOf(`<rect width="10" height="10" x="${"1".repeat(199_000)}x"/>`, 'viewBox="0 0 680 100"'),
  );
  timed("a long path", svgOf(`<path d="M0 0 ${"L1 1 ".repeat(9_000)}x"/>`));
  timed(
    "deep groups and stray close tags",
    svgOf(`<rect width="1" height="1"/>${"<g>".repeat(28_000)}${"</q>".repeat(28_000)}`),
  );
  timed(
    "stray close tags with no '>'",
    svgOf(`<rect width="1" height="1"/>${"</a".repeat(66_666)}`),
  );
  timed(
    "stray close tags before one '>'",
    svgOf(`<rect width="1" height="1"/>${"</a".repeat(66_666)}>`),
  );
  timed("stray '<!' with no '>'", svgOf(`<rect width="1" height="1"/>${"<!".repeat(66_666)}`));
  timed(
    "a dropped element holding its own name",
    svgOf(`<rect width="1" height="1"/>${"<image>".repeat(30_000)}${"</image>".repeat(30_000)}`),
  );
});

test("Drawing: runs of text stay one string, however many stray '<' split them", () => {
  const d = readDrawing(svgOf(`<text x="5" y="20">a${"<".repeat(130_000)} b</text>`));
  const [t] = drawingElements(d.children);
  assert.equal(t.children.length, 1);
  assert.equal((t.children[0] as string).length, 130_003);
});

test("Drawing: the root's title names the drawing and is never drawn; a title anywhere else is dropped", () => {
  const d = readDrawing(
    svgOf(
      `<title>Checkout states</title><g id="db"><title>Primary database, 3 replicas</title><rect width="5" height="5"/><text>Postgres</text></g>
      <text x="1" y="2">Label<title>tooltip</title></text>`,
    ),
  );
  assert.equal(d.label, "Checkout states");
  assert.ok(!drawingElements(d.children).some((e) => e.tag === "title"));
  assert.ok(!JSON.stringify(d.children).includes("replicas"));
  assert.deepEqual(d.parts, ["db", "Label"]);
  assert.deepEqual(drawingWords(d), ["Postgres", "Label"]);
});

test("Drawing: a tspan on a line of its own is a word apart; one inside a line is not", () => {
  const d = readDrawing(
    svgOf(
      `<text x="20" y="40">First line<tspan x="20" dy="1.2em">Second line</tspan></text>
      <text x="20" y="90">Bold<tspan class="th">face</tspan></text>
      <text x="20" y="130">H<tspan dy="4">2</tspan><tspan dy="-4">O</tspan> k<tspan dx="-1">erned</tspan></text>`,
    ),
  );
  assert.deepEqual(d.parts, ["First line Second line", "Boldface", "H2O kerned"]);
  assert.deepEqual(drawingWords(d), ["First line Second line", "Boldface", "H2O kerned"]);
  const [first] = drawingElements(d.children);
  assert.equal(first.children.length, 2, "no space is laid out: it would move a centred line");
});

test("Drawing: ids that become the same part are reported as used twice", () => {
  const long = "x".repeat(90);
  const d = readDrawing(
    svgOf(
      `<g id="a\\b"><rect width="1" height="1"/></g><g id="a b"><rect width="1" height="1"/></g>
      <g id="${long}1"><rect width="1" height="1"/></g><g id="${long}2"><rect width="1" height="1"/></g>`,
    ),
  );
  const message = d.notes.find((n) => n.code === "drawing-id")?.message ?? "";
  assert.match(message, /a b/);
  assert.match(message, /xxx…/);
});

test("Drawing: text that runs past the viewBox is reported; text that fits, or is moved, is not", () => {
  const over = (body: string) => noteCodes(svgOf(body)).includes("drawing-overflow");
  assert.ok(over(`<text x="600" y="20">A label much too long to fit here</text>`));
  assert.ok(over(`<text x="10" y="20" text-anchor="middle">Centred on the left edge</text>`));
  assert.ok(over(`<g><text class="ts" x="560" y="20">twenty-six characters long</text></g>`));
  assert.ok(!over(`<text x="20" y="20">A short label</text>`));
  assert.ok(!over(`<text x="660" y="20" text-anchor="end">Ends at the edge</text>`));
  assert.ok(
    !over(
      `<g transform="translate(-600 0)"><text x="640" y="20">Moved back in by its group</text></g>`,
    ),
  );
  assert.ok(!over(`<text x="600" y="20">One<tspan x="600" dy="1.2em">two</tspan></text>`));
  // Inter's own widths: narrow letters that a flat half an em per character would call cut.
  assert.ok(!over(`<text x="500" y="20">illuminati little lilies fill</text>`));
  // What a group sets reaches its text, as on the page.
  assert.ok(!over(`<g text-anchor="end"><text x="670" y="20">Right aligned label</text></g>`));
  assert.ok(!over(`<g class="ts"><text x="540" y="20">twelve pixels wide</text></g>`));
  // Each placed line is judged on its own, however deep its tspan.
  assert.ok(
    !over(
      `<text x="500" y="20"><tspan><tspan>Heading words</tspan><tspan x="500" dy="1.2em">second line</tspan></tspan></text>`,
    ),
  );
  assert.ok(
    over(
      `<text x="20" y="20">Short<tspan x="600" dy="1.2em">A long line that runs past the edge</tspan></text>`,
    ),
  );
  // The top and bottom edges, wide scripts, and a group's translate.
  assert.ok(over(`<text x="20" y="4">Above the top</text>`));
  assert.ok(over(`<text x="20" y="215">Below the bottom</text>`));
  assert.ok(!over(`<text x="20" y="190">Above the bottom</text>`));
  assert.ok(
    over(
      `<text x="560" y="20">\u652f\u6255\u3044\u306e\u78ba\u8a8d\u753b\u9762\u3067\u3059</text>`,
    ),
  );
  assert.ok(
    over(`<g transform="translate(600 0)"><text x="0" y="20">A label that runs off</text></g>`),
  );
  assert.ok(
    !over(
      `<g transform="rotate(10)"><text x="600" y="20">A label much too long to fit here</text></g>`,
    ),
    "a turned text is not judged",
  );
  // Whitespace as the browser lays it out: pretty-printed lines and an indented body fit.
  assert.ok(
    !over(`<text class="ts" x="496" y="40">
      <tspan x="496" dy="0">Retries back off exponentially</tspan>
      <tspan x="496" dy="1.4em">and stop after five attempts</tspan>
    </text>`),
  );
  assert.ok(
    !over(`<text class="ts" x="540" y="34">
          p95 latency, 120 ms
        </text>`),
  );
  // Emoji are drawn about twice as wide as a letter.
  assert.ok(over(`<text x="566" y="34">\u2705 Paid \u274c Refused</text>`));
  // A group's font-size reaches its texts, as the page draws them.
  assert.ok(
    !over(
      `<g class="ts" font-size="10"><text x="545" y="34">small caption set to 10 px</text></g>`,
    ),
  );
  assert.ok(
    over(
      `<g class="ts" font-size="16"><text x="470" y="34">caption the guide lets me size</text></g>`,
    ),
  );
  // A tspan on its own y is judged where it is drawn.
  assert.ok(over(`<text x="20" y="30">Top<tspan y="215">and far below</tspan></text>`));
  // Widths as Chrome draws them through the page's font stack: arrows, dashes and the ellipsis are
  // wide, curly quotes narrow; an emoji is wide and a symbol drawn as text is not; U+FE0F and a keycap
  // make the character before them an emoji; a joined sequence is one emoji, a flag two halves.
  assert.ok(over(`<text x="495" y="100">Cache → DB → API — 3 hops…</text>`));
  assert.ok(!over(`<text x="571" y="100">‘It’s’ “quoted” ’’’’</text>`));
  assert.ok(over(`<text x="608" y="100">Steps 1️⃣ 2️⃣ 3️⃣</text>`));
  assert.ok(over(`<text x="600" y="100">Note ℹ️ ‼️ ↗️</text>`));
  assert.ok(!over(`<text x="565" y="100">♥ ★ ✔ Favourites</text>`));
  assert.ok(!over(`<text x="640" y="100">\u{1f468}\u200d\u{1f469}\u200d\u{1f467} ok</text>`));
  assert.ok(!over(`<text x="650" y="100">\u{1f1fa}\u{1f1f8} x</text>`));
  assert.ok(over(`<text x="549" y="100">שלום עולם ברוכים הבאים</text>`));
  // Ink below the baseline past Latin, and above a capital with an accent.
  const low = (body: string) => noteCodes(svgOf(body, 'viewBox="0 0 680 98"'));
  assert.ok(low(`<text x="20" y="98">Группа руды</text>`).includes("drawing-overflow"));
  assert.ok(low(`<text x="20" y="10">Über État Ångström</text>`).includes("drawing-overflow"));
  assert.ok(!low(`<text x="20" y="10">Uber Etat Angstrom</text>`).includes("drawing-overflow"));
});

test("Drawing: a very long label is read in linear time", () => {
  const svg = svgOf(`<text x="1" y="20">${"a ".repeat(99_000)}</text>`);
  const t = performance.now();
  readDrawing(svg);
  assert.ok(performance.now() - t < 500, "a 198k-character label took too long");
});

test("Drawing: dominant-baseline keeps the values Chrome draws; text-top and text-bottom become the edges", () => {
  const d = readDrawing(
    svgOf(
      `<text x="20" y="4" class="th" dominant-baseline="text-top">Checkout flow, today</text>
      <text x="20" y="40" dominant-baseline="text-after-edge">Bottom edge</text>`,
    ),
  );
  const [top, bottom] = drawingElements(d.children);
  assert.equal(top.style.dominantBaseline, "text-before-edge");
  assert.equal(bottom.style.dominantBaseline, "text-after-edge");
  assert.ok(!d.notes.some((n) => n.code === "drawing-overflow" || n.code === "drawing-attribute"));
});

test("Drawing: a close tag inside a dropped element stays inside it; a nested <svg> never ends the drawing", () => {
  const top = (d: ReturnType<typeof readDrawing>) =>
    d.children.flatMap((c) => (typeof c === "string" ? [] : [c.part ?? c.tag]));
  const d = readDrawing(
    svgOf(
      `<g id="a"><mask><g><rect width="1" height="1"/></g></mask><defs><g id="icon"><path d="M0 0 L1 1"/></g></defs><rect id="b" width="1" height="1"/></g>
      <g id="screen"><svg x="5"><g><rect width="1" height="1"/></g></svg><rect id="inside" width="2" height="2"/></g>
      <rect id="last" width="2" height="2"/>`,
    ),
  );
  assert.deepEqual(d.parts, ["a", "b", "screen", "inside", "last"]);
  assert.deepEqual(top(d), ["a", "screen", "last"]);
  // A dropped element never closed: the close tag of what holds it closes both.
  const open = readDrawing(
    svgOf(
      `<g id="a"><clipPath><rect width="1" height="1"/></g><rect id="b" width="1" height="1"/>`,
    ),
  );
  assert.deepEqual(top(open), ["a", "b"]);
  // As Chrome parses it: a close tag closes back to its nearest match, and what opened after it.
  const implicit = readDrawing(
    svgOf(
      `<g id="a"><defs><marker id="m"><g></marker><rect id="hidden" width="6" height="4"/></g><rect id="c" width="6" height="4"/>
      <g id="d"><mask><g><mask></g></mask><rect id="e" width="6" height="4"/></g>`,
    ),
  );
  assert.deepEqual(implicit.parts, ["a", "c", "d", "e"]);
  assert.deepEqual(top(implicit), ["a", "c", "d"]);
});

test("Drawing: an id takes its name from loose words that read the same; the words move to their next place", () => {
  const d = readDrawing(
    svgOf(
      `<text x="20" y="30">API</text><g id="API"><rect width="2" height="2"/></g>
      <text x="20" y="60">blank</text><text x="20" y="90">blank</text><g id="blank #2"><rect width="2" height="2"/></g>
      <text x="20" y="120">a&#xD800;b</text>`,
    ),
  );
  assert.deepEqual(d.parts, ["API #2", "API", "blank", "blank #3", "blank #2", "a\ufffdb"]);
  const named = drawingElements(d.children)
    .filter((e) => e.part)
    .map((e) => `${e.tag}:${e.part}`);
  assert.deepEqual(named, [
    "text:API #2",
    "g:API",
    "text:blank",
    "text:blank #3",
    "g:blank #2",
    "text:a\ufffdb",
  ]);
  assert.ok(!d.notes.some((n) => n.code === "drawing-id"));
});

test("Drawing: a title holds words only; what is inside it is neither drawn nor counted", () => {
  const d = readDrawing(svgOf(`<title>Name<rect id="ghost" width="50" height="50"/></title>`));
  assert.equal(d.label, "Name");
  assert.deepEqual(d.parts, []);
  assert.equal(d.ok, false);
});

test("Drawing: repeated loose words are told apart by their place; a clipped name never splits a character", () => {
  const d = readDrawing(
    svgOf(
      `<text x="1" y="10">blank</text><text x="1" y="30">blank</text><text x="1" y="50">blank</text>
      <g id="Box"><rect width="1" height="1"/></g><text x="1" y="70">Box</text>
      <text x="1" y="90">${"x".repeat(78)}\u{1F4E6} tail</text>`,
    ),
  );
  assert.deepEqual(d.parts.slice(0, 5), ["blank", "blank #2", "blank #3", "Box", "Box #2"]);
  const clipped = d.parts[5];
  assert.equal(clipped, `${"x".repeat(78)}…`);
  assert.ok(
    !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(clipped),
  );
});

test("Drawing: names that are object keys, odd entities and odd ids neither throw nor leak", () => {
  const d = readDrawing(
    svgOf(
      `<text constructor="1" __proto__="2" toString="x" x="1" y="2">&constructor; &bogus; &#0; &#x110000;</text>
      <g id="a\\b
c"><rect width="1" height="1"/></g><g id="   "><rect width="1" height="1"/></g>`,
    ),
  );
  const [t] = drawingElements(d.children);
  assert.deepEqual(t.attrs, { x: "1", y: "2" });
  assert.deepEqual(t.children, ["&constructor; &bogus; &#0; &#x110000;"]);
  assert.ok(d.parts.includes("a b c"), d.parts.join("|"));
  for (const p of d.parts) assert.ok(!/[\\\n]/.test(p) && p.length > 0, p);
});

test("Drawing: only kit classes are kept; arrows come from class arr or a marker, coloured by the nearest c-* class", () => {
  const d = readDrawing(
    svgOf(
      `<defs><marker id="arrow"><path d="M0 0"/></marker></defs>
      <g class="c-teal node"><line class="arr" x1="0" y1="0" x2="9" y2="9"/>
        <g class="c-coral"><path d="M0 0 L5 5" marker-end="url(#arrow)" marker-start="url(#arrow)"/></g></g>
      <polyline points="0,0 5,5" class="arr leader"/><line x1="0" y1="0" x2="1" y2="1"/>`,
    ),
  );
  const [, l1, , p, pl, plain] = drawingElements(d.children);
  assert.deepEqual(l1.arrow, { start: false, end: true, ramp: "teal" });
  assert.deepEqual(p.arrow, { start: true, end: true, ramp: "coral" });
  assert.deepEqual(p.classes, ["arr"], "a marker-end line gets the arr look");
  assert.deepEqual(pl.arrow, { start: false, end: true, ramp: "" });
  assert.equal(plain.arrow, undefined);
  assert.deepEqual(new Set(d.arrowRamps), new Set(["teal", "coral", ""]));
  assert.match(d.notes.find((n) => n.code === "drawing-class")?.message ?? "", /node/);
  assert.ok(!d.notes.some((n) => n.code === "drawing-dropped"), "defs and markers go quietly");
});

test("Drawing: an id makes a part; loose text is a part by its words; text inside a part is not its own", () => {
  const long = "x".repeat(120);
  const d = readDrawing(
    svgOf(
      `<text class="th" x="0" y="10">Row   title</text>
      <g id="pageA"><rect width="5" height="5"/><text>Page A</text><g id="sidebar"><rect width="1" height="1"/></g></g>
      <g id="pageA"><circle r="2"/></g><rect id="${long}" width="1" height="1"/>
      <text><tspan>two</tspan> <tspan>spans</tspan></text><text>   </text>`,
    ),
  );
  assert.deepEqual(d.parts, ["Row title", "pageA", "sidebar", `${"x".repeat(79)}…`, "two spans"]);
  const parts = drawingElements(d.children)
    .filter((e) => e.part)
    .map((e) => `${e.tag}:${e.part}`);
  assert.deepEqual(parts, [
    "text:Row title",
    "g:pageA",
    "g:sidebar",
    "g:pageA",
    `rect:${"x".repeat(79)}…`,
    "text:two spans",
  ]);
  assert.match(d.notes.find((n) => n.code === "drawing-id")?.message ?? "", /pageA/);
});

test("Drawing: the viewBox decides the size; width and height stand in; none, or too wide, is reported", () => {
  const box = '<rect width="1" height="1"/>';
  assert.deepEqual(readDrawing(svgOf(box, 'viewBox="10 20 300 100"')).viewBox, {
    x: 10,
    y: 20,
    w: 300,
    h: 100,
  });
  assert.deepEqual(readDrawing(svgOf(box, 'width="400px" height="90"')).viewBox, {
    x: 0,
    y: 0,
    w: 400,
    h: 90,
  });
  assert.deepEqual(readDrawing(svgOf(box, 'viewBox="0 0 1e39 100"')).viewBox.w, 680);
  const bare = readDrawing(svgOf(box, ""));
  assert.deepEqual(bare.viewBox, { x: 0, y: 0, w: 680, h: 400 });
  assert.ok(bare.notes.some((n) => n.code === "drawing-viewbox"));
  const wide = (w: number) => noteCodes(svgOf(box, `viewBox="0 0 ${w} 10"`));
  // The page's 734px column at the legible 0.8 scale.
  assert.equal(DRAWING_SCROLL_WIDTH, 918);
  assert.ok(wide(919).includes("drawing-wide"));
  assert.ok(!wide(918).includes("drawing-wide"));
  const noRoot = readDrawing('<rect width="5" height="5"/><text>no root</text>');
  assert.ok(noRoot.ok && noRoot.notes.some((n) => n.code === "drawing-markup"));
});

test("Drawing: text is decoded, never markup; whitespace between elements is dropped", () => {
  const d = readDrawing(
    svgOf(
      "<g>\n  <text>Tom &amp; Jerry&#39;s &lt;b&gt; &#x41;<![CDATA[<raw>]]></text>\n</g><!-- <rect/> -->",
    ),
  );
  const [g, t] = drawingElements(d.children);
  assert.equal(g.children.length, 1);
  assert.deepEqual(t.children, ["Tom & Jerry's <b> A<raw>"]);
  assert.deepEqual(d.parts, ["Tom & Jerry's <b> A<raw>"]);
});

test("Drawing: HTML's named entities are decoded; one it does not know stays as written and is named", () => {
  const d = readDrawing(
    svgOf(
      `<text x="20" y="30">Cache &rarr; DB &mdash; 3 hops&hellip; &times;2 &copy; &frac12;&nbsp;&eacute; &bogus;</text><g id="a&rarr;b"><rect width="1" height="1"/></g>`,
    ),
  );
  const [t] = drawingElements(d.children);
  assert.deepEqual(t.children, ["Cache → DB — 3 hops… ×2 © ½\u00a0é &bogus;"]);
  assert.ok(d.parts.includes("a→b"), d.parts.join("|"));
  const markup = d.notes.filter((n) => n.code === "drawing-markup");
  assert.equal(markup.length, 1);
  assert.match(markup[0].message, /&bogus;/);
});

test("Drawing: a shape or a text left open is closed before what follows, so it still draws, and check says so", () => {
  const shape = readDrawing(
    svgOf(
      '<rect class="box" x="10" y="10" width="200" height="60"><text x="20" y="40">Label</text><g id="pageB"><rect x="300" y="10" width="100" height="60"/></g>',
    ),
  );
  assert.deepEqual(
    drawingElements(shape.children)
      .filter((e) => shape.children.includes(e))
      .map((e) => e.tag),
    ["rect", "text", "g"],
  );
  assert.deepEqual(shape.parts, ["Label", "pageB"]);
  assert.ok(
    shape.notes.some(
      (n) => n.code === "drawing-markup" && /<rect> before a <text>/.test(n.message),
    ),
  );
  const text = readDrawing(
    svgOf(
      '<text x="20" y="20">Title<g id="pageB"><rect width="9" height="9"/></g><rect id="c" width="9" height="9"/>',
    ),
  );
  assert.deepEqual(text.parts, ["Title", "pageB", "c"]);
  assert.ok(text.notes.some((n) => /<text> before a <g>/.test(n.message)));
  // A title in a shape is its tooltip, and a tspan belongs in text: neither closes anything.
  const fine = readDrawing(
    svgOf(
      '<rect id="r" width="9" height="9"><title>tip</title></rect><text x="1" y="9">a<tspan>b</tspan></text>',
    ),
  );
  assert.deepEqual(fine.notes, []);
});

test("Drawing: the root's looks and classes reach what it holds, as a group's do", () => {
  const d = readDrawing(
    svgOf(
      '<line class="arr" x1="0" y1="0" x2="9" y2="9"/><text x="480" y="50">Twelve chars long</text>',
      'viewBox="0 0 680 100" font-size="24" font-weight="600" text-anchor="middle" class="ts c-teal" xmlns="http://www.w3.org/2000/svg" id="x"',
    ),
  );
  const [g] = d.children as DrawingElement[];
  assert.equal(g.tag, "g");
  assert.deepEqual(g.classes, ["ts", "c-teal"]);
  assert.deepEqual(g.style, { fontSize: "24px", fontWeight: "600", textAnchor: "middle" });
  assert.equal(g.children.length, 2);
  assert.deepEqual(d.arrowRamps, ["teal"]);
  // check judges text at the size the page draws it.
  const over = (root: string) =>
    noteCodes(svgOf('<text x="480" y="50">Twelve chars long</text>', root)).includes(
      "drawing-overflow",
    );
  assert.ok(over('viewBox="0 0 680 100" font-size="24"'));
  assert.ok(!over('viewBox="0 0 680 100"'));
  // Nothing to carry: no wrapper.
  assert.equal(
    (readDrawing(svgOf('<rect width="1" height="1"/>')).children[0] as DrawingElement).tag,
    "rect",
  );
});

test("Drawing: the heading is the first loose text's words, even when an id took its name", () => {
  const d = readDrawing(
    svgOf('<text x="1" y="10">Checkout</text><g id="Checkout"><rect width="1" height="1"/></g>'),
  );
  assert.equal(d.heading, "Checkout");
  assert.deepEqual(d.parts, ["Checkout #2", "Checkout"]);
});

test("Drawing: a wrapper opened in a shape or text left open stays a wrapper, so its close tag ends it and no outer one", () => {
  const nested = readDrawing(
    svgOf(
      '<a href="#top"><g id="card"><rect x="10" y="10" width="300" height="80"><a href="#more"><text x="20" y="30">More</text></a><text x="20" y="70">Card label</text></g></a>',
    ),
  );
  assert.deepEqual(nested.parts, ["card"]);
  const [card] = drawingElements(nested.children);
  assert.deepEqual(
    card.children.map((c) => (typeof c === "string" ? c : c.tag)),
    ["rect", "text", "text"],
  );
  const switches = readDrawing(
    svgOf(
      '<switch><g id="card"><text x="1" y="10">A<switch><rect width="5" height="5"/></switch><text x="1" y="40">B</text></g></switch><text x="1" y="80">C</text>',
    ),
  );
  assert.deepEqual(switches.parts, ["card", "C"]);
  assert.deepEqual(drawingWords(switches), ["A", "B", "C"]);
});

test("Drawing: a title left open ends at the next shape, and check says so; one closed keeps what is in it out", () => {
  const open = readDrawing(
    svgOf(
      '<g id="cache"><title>The cache<rect width="90" height="40"/><text x="10" y="25">Cache</text></g><g id="db"><rect x="200" width="90" height="40"/></g>',
    ),
  );
  assert.deepEqual(drawingWords(open), ["Cache"]);
  assert.ok(open.notes.some((n) => /<title> before a <rect>/.test(n.message)));
  const root = readDrawing(svgOf('<title>My drawing<g id="A"><rect width="9" height="9"/></g>'));
  assert.equal(root.label, "My drawing");
  assert.deepEqual(root.parts, ["A"]);
  assert.ok(root.ok);
  const closed = readDrawing(
    svgOf('<g id="a"><title>tip<rect width="9" height="9"/></title><circle r="3"/></g>'),
  );
  assert.deepEqual(
    drawingElements(closed.children).map((e) => e.tag),
    ["g", "circle"],
  );
});

test("Drawing: a dropped element of words left open ends at the next shape; one that may hold shapes, never closed, is named", () => {
  const desc = readDrawing(svgOf('<desc>About this<g id="A"><rect width="9" height="9"/></g>'));
  assert.deepEqual(desc.parts, ["A"]);
  assert.ok(desc.notes.some((n) => /<desc> before a <g>/.test(n.message)));
  // "x<y" in a label: the stray tag ends at the label's own close tag, and the rest still draws.
  const lt = readDrawing(
    svgOf(
      '<g id="g1"><text x="10" y="20">when x<y</text><rect id="yes" width="9" height="9"/><text x="1" y="60">take the left branch</text></g>',
    ),
  );
  assert.deepEqual(lt.parts, ["g1", "yes"]);
  assert.deepEqual(drawingWords(lt), ["when x", "take the left branch"]);
  const defs = readDrawing(
    svgOf(
      '<g id="A"><rect width="9" height="9"/></g><defs><marker id="m"><path d="M0 0L1 1"/></marker><g id="B"><rect width="9" height="9"/></g>',
    ),
  );
  assert.deepEqual(defs.parts, ["A"]);
  assert.ok(defs.notes.some((n) => /Never closed: <defs>/.test(n.message)));
  // Closed, it says nothing.
  assert.deepEqual(
    readDrawing(svgOf('<defs><path d="M0 0L1 1"/></defs><rect width="9" height="9"/>')).notes,
    [],
  );
  // Thousands of made-up tags left open, each before a shape, read in linear time.
  const many = svgOf(Array.from({ length: 14_000 }, (_, i) => `<q${i}><rect/>`).join(""));
  const t = performance.now();
  readDrawing(many);
  assert.ok(performance.now() - t < 500, "made-up tags left open took too long");
});

test("Drawing: a tag missing its '>' ends at the next tag, and check says so", () => {
  const two = readDrawing(
    svgOf(
      '<rect id="a" x="1" width="50" height="20"\n<rect id="b" x="100" width="50" height="20"/>',
    ),
  );
  assert.deepEqual(two.parts, ["a", "b"]);
  assert.ok(two.notes.some((n) => /Missing its ">": <rect>/.test(n.message)));
  // A close tag too: the next tag is read as a tag.
  const shut = readDrawing(
    svgOf(
      '<g id="a"><rect width="9" height="9"/></g\n<g id="b"><rect x="20" width="9" height="9"/></g>',
    ),
  );
  assert.deepEqual(shut.parts, ["a", "b"]);
  assert.ok(shut.notes.some((n) => /Missing its ">": <\/g>/.test(n.message)));
});

test("Drawing: looks on a group or the svg reach the shapes inside that set none of their own", () => {
  const d = readDrawing(
    svgOf(
      '<rect width="100" height="40"/><rect x="200" width="100" height="40" rx="2" stroke-width="1"/><path d="M200 10L300 50"/><text x="1" y="50">Hi</text>',
      'viewBox="0 0 680 60" fill="none" stroke-width="3" rx="12" transform="translate(10 0)"',
    ),
  );
  const [g] = d.children as DrawingElement[];
  assert.equal(g.tag, "g");
  // A browser moves the box on the page by a transform on the <svg>: dropped, and said.
  assert.equal(g.attrs.transform, undefined);
  assert.ok(d.notes.some((n) => /transform on the <svg> is dropped/.test(n.message)));
  const [plain, own, path, text] = g.children as DrawingElement[];
  assert.deepEqual(
    [plain.style.fill, plain.style.strokeWidth, plain.attrs.rx],
    ["none", "3", "12"],
  );
  assert.deepEqual([own.style.fill, own.style.strokeWidth, own.attrs.rx], ["none", "1", "2"]);
  assert.equal(path.style.strokeWidth, "3");
  assert.deepEqual(text.style, {});
  const group = readDrawing(
    svgOf('<g stroke="none" ry="6"><rect width="10" height="10"/><line x2="5" y2="5"/></g>'),
  );
  const [rect, line] = (group.children[0] as DrawingElement).children as DrawingElement[];
  assert.deepEqual([rect.style.stroke, rect.attrs.ry, rect.attrs.rx], ["none", "6", undefined]);
  assert.equal(line.style.fill, undefined, "a line is never filled");
  // A shape's own look wins: its colour (dropped, so the kit's), its class, its own width.
  const own2 = readDrawing(
    svgOf(
      '<g fill="none" stroke-width="3"><rect fill="#f00" width="9" height="9"/><rect class="c-teal" width="9" height="9"/><line class="arr" x2="9"/><rect width="9" height="9"/></g>',
    ),
  );
  const [red, teal, arr, bare] = (own2.children[0] as DrawingElement).children as DrawingElement[];
  assert.deepEqual(
    [red.style.fill, teal.style.fill, arr.style.strokeWidth, bare.style.fill],
    [undefined, undefined, undefined, "none"],
  );
  // A shape left open at the depth limit is closed before the depth is counted.
  const deep = readDrawing(
    svgOf(
      `${Array.from({ length: 30 }, (_, i) => `<g id="g${i}">`).join("")}<rect width="9" height="9"><rect id="B" width="9" height="9"/><text id="T" y="40">Hi</text>${"</g>".repeat(30)}`,
    ),
  );
  assert.ok(deep.parts.includes("B") && deep.parts.includes("T"));
  assert.ok(!deep.notes.some((n) => /nest deeper/.test(n.message)));
});

test("Drawing: &#X is decoded; a known name without its ';' is named; a shape in a closed text is not drawn, the words after it are", () => {
  const ref = readDrawing(svgOf('<text x="10" y="30">A &#X2192; B &copy 2026 AT&T</text>'));
  assert.deepEqual(drawingWords(ref), ["A → B &copy 2026 AT&T"]);
  const named = ref.notes.find((n) => /drawn as written/.test(n.message));
  assert.ok(named && /&copy/.test(named.message) && !/AT&T|&T/.test(named.message));
  const inText = readDrawing(
    svgOf(
      '<text x="1" y="10">A<a href="#">B<rect width="3" height="3"/></a>C</text><text x="1" y="40">One<tspan>two<rect/></tspan> three</text>',
    ),
  );
  assert.deepEqual(drawingWords(inText), ["ABC", "Onetwo three"]);
  assert.ok(inText.notes.some((n) => /A <rect> inside a <text>/.test(n.message)));
  // A shape written open in a closed text holds nothing: the words after it stay.
  const open = readDrawing(
    svgOf('<text x="1" y="50">A<rect width="3" height="3">B<tspan>C</tspan></text>'),
  );
  assert.deepEqual(drawingWords(open), ["ABC"]);
  // Glued to what follows, a known name is named too.
  const glued = readDrawing(svgOf('<text x="1" y="30">25&degC &copy2026 R&D</text>'));
  assert.ok(glued.notes.some((n) => /&deg, &copy drawn as written/.test(n.message)));
  // Only the few names HTML reads without ";": ordinary words are left alone, and so is the time.
  assert.deepEqual(readDrawing(svgOf('<text x="1" y="30">old&new test&learn</text>')).notes, []);
  assert.ok(
    readDrawing(svgOf('<text x="1" y="30">see &notes</text>')).notes.some((n) =>
      /&not drawn as written/.test(n.message),
    ),
  );
  assert.ok(
    readDrawing(svgOf('<text x="1" y="30">A &#8594 B</text>')).notes.some((n) =>
      /&#8594 drawn as written/.test(n.message),
    ),
  );
  const digits = readDrawing(svgOf(`<text x="1" y="30">&#${"1".repeat(50_000)} x</text>`));
  assert.ok(
    digits.notes.every((n) => n.message.length < 400),
    "a long number is named short",
  );
  const long = svgOf(`<text x="1" y="20">${`&${"q".repeat(16_000)} `.repeat(12)}</text>`);
  const t1 = performance.now();
  readDrawing(long);
  assert.ok(performance.now() - t1 < 500, "a long run of letters after & took too long");
  const donut = readDrawing(svgOf('<path fill-rule="evenodd" d="M1 1L50 1L50 50Z"/>'));
  assert.equal((donut.children[0] as DrawingElement).style.fillRule, "evenodd");
});

test("Drawing: the heading is loose text in a plain group too, a th one first", () => {
  const d = readDrawing(
    svgOf(
      '<text x="1" y="50">note</text><g class="c-teal"><text class="th" x="10" y="20">Checkout flow</text></g><g id="cart"><text x="1" y="9">Cart</text></g>',
    ),
  );
  assert.equal(d.heading, "Checkout flow");
});

test("Drawing: a text left open ends at the next text; a title left open keeps its wrappers and lets a tspan go on", () => {
  const texts = readDrawing(
    svgOf(
      '<g id="labels"><text x="10" y="20">Alpha<text x="10" y="50">Beta</text><text id="gamma" x="10" y="80">Gamma</text></g>',
    ),
  );
  assert.deepEqual(drawingWords(texts), ["Alpha", "Beta", "Gamma"]);
  assert.ok(texts.parts.includes("gamma"));
  assert.ok(texts.notes.some((n) => /<text> before a <text>/.test(n.message)));
  const wrapped = readDrawing(
    svgOf(
      '<a href="#o"><g id="card"><title>Card tip<a href="#x"><rect id="cta" width="80" height="30"/></a><text x="10" y="70">Card label</text></g></a><text id="after" x="1" y="90">after</text>',
    ),
  );
  assert.deepEqual(wrapped.parts, ["card", "cta", "after"]);
  const tspan = readDrawing(
    svgOf(
      '<text x="10" y="20">Total<title>tip<tspan id="amount" x="10" dy="1.2em">42 USD</tspan></text>',
    ),
  );
  assert.ok(tspan.parts.includes("amount"));
  // A tooltip in a shape closes nothing.
  assert.deepEqual(
    readDrawing(svgOf('<rect id="r" width="9" height="9"><title>tip</title></rect><circle r="3"/>'))
      .notes,
    [],
  );
});

test("Drawing: a words drop left open keeps the wrappers in it and never ends inside a holder; a closed one is named for what it hides", () => {
  const kept = readDrawing(
    svgOf(
      '<a href="#o"><g id="g1"><desc>about<a href="#i"><rect id="r" width="9" height="9"/></a><text x="1" y="40">after</text></g></a><text id="end" x="1" y="80">end</text>',
    ),
  );
  assert.deepEqual(kept.parts, ["g1", "r", "end"]);
  const held = readDrawing(
    svgOf('<desc>about<defs><path id="p" d="M0 0L9 9"/></defs><rect id="r" width="9" height="9"/>'),
  );
  assert.deepEqual(held.parts, ["r"]);
  const closed = readDrawing(
    svgOf(
      '<g id="a"><span>x<rect width="9" height="9"/></span><title>t<circle r="3"/></title></g>',
    ),
  );
  assert.ok(
    closed.notes.some((n) =>
      /A <rect> inside a <span>, A <circle> inside a <title>/.test(n.message),
    ),
  );
  assert.ok(!closed.notes.some((n) => /Never closed/.test(n.message)));
});

test("Drawing: text no one sees passes the pointer on; the heading is loose text", () => {
  const d = readDrawing(
    svgOf(
      '<g id="toast" fill-opacity="0"><text x="1" y="10">Saved</text><text fill-opacity="1" x="1" y="30">Seen</text></g><text id="ghost" fill="none" x="1" y="50">Ghost</text><text id="t1" class="th" x="1" y="70">Has an id</text><text x="1" y="90">Loose words</text>',
    ),
  );
  const [toast, ghost] = d.children as DrawingElement[];
  assert.equal(toast.style.pointerEvents, "none");
  assert.equal((toast.children[1] as DrawingElement).style.pointerEvents, "visiblePainted");
  assert.equal(ghost.style.pointerEvents, "none");
  assert.equal(d.heading, "Loose words");
});

test("Drawing: ink and widths character by character: descenders, marks above, symbols, Devanagari joins", () => {
  const over = (svg: string) => noteCodes(svg).includes("drawing-overflow");
  const low = (text: string) =>
    over(`<svg viewBox="0 0 300 98"><text x="10" y="97">${text}</text></svg>`);
  for (const t of ["„low“", "↕", "✗", "✅", "a/b", "ŋ"]) assert.ok(low(t), `${t} reaches below`);
  for (const t of ["a → b", "★ ✓", "a – b", "€ ™"]) assert.ok(!low(t), `${t} sits on the line`);
  const top = (text: string) =>
    over(`<svg viewBox="0 0 300 98"><text x="10" y="10">${text}</text></svg>`);
  assert.ok(!top("Άλφα"), "a Greek tonos sits beside its capital");
  assert.ok(!top("Ίων") && !top("Ύδρα"), "beside Ι and Υ too, though they are tall");
  assert.ok(!top("ďaľšie"), "a caron on d, l and t is an apostrophe");
  assert.ok(top("ấn"), "two marks above a lowercase letter");
  assert.ok(top("❶ step"), "a circled number reaches high");
  assert.ok(!low("Vớ ả"), "a Latin letter with a horn sits on the line");
  assert.ok(low("¿qué?") && low("ʒ") && low("ɳ") && low("Ʒ"), "more descenders");
  assert.ok(top("Ǽ") && top("Ϊ"), "Æ and Greek capitals with a mark above reach high");
  // Linear in a run of marks.
  const t0 = performance.now();
  readDrawing(svgOf(`<text x="1" y="20">A${"\u0301\u0316".repeat(50_000)}</text>`));
  assert.ok(performance.now() - t0 < 500, "a run of marks took too long");
  // Widths, against one another.
  const room = (text: string) => {
    let lo = 0;
    let hi = 680;
    while (hi - lo > 0.05) {
      const mid = (lo + hi) / 2;
      if (over(`<svg viewBox="0 0 680 200"><text x="${mid}" y="100">${text}</text></svg>`))
        hi = mid;
      else lo = mid;
    }
    return hi;
  };
  assert.ok(room("⊕⊕⊕⊕") < room("∀∀∀∀") - 5, "circled operators are an em");
  assert.ok(room("●●●●") > room("■■■■") + 5, "a dot is narrower than a square");
  assert.ok(room("❶❷❸") < room("✓✓✓") - 10, "circled numbers are wide");
  // Light box drawing as the page draws it, 0.71em a character.
  assert.ok(Math.abs(682 - room("┌──┐") - 4 * 0.71 * 14) < 1, "light box drawing is 0.71em");
  assert.ok(room("━━━━") < room("────") - 10, "heavy box drawing is an em");
  // A sparkline keeps ▁'s narrow font; keys as measured.
  assert.ok(Math.abs(682 - room("▁▂▃▄▅▆▇█") - 5.4 * 14) < 2, "a sparkline from ▁ is narrow");
  assert.ok(
    Math.abs(room("▁▄") - room("▁█")) < 0.1 && room("▁▄") < room("▁▂") - 0.5,
    "the plain blocks keep their own width in a sparkline",
  );
  assert.ok(Math.abs(682 - room("⌃⇧⏎") - 1.92 * 14) < 1, "control, shift and return keys");
  assert.ok(room("र्क") > room("रक") + 4, "a repha is drawn over the letter after it");
  assert.ok(Math.abs(room("क्रु") - room("क्र")) < 0.1, "u under a ra mark adds nothing beside it");
  assert.ok(room("क्\u200dष") < room("क्ष") - 4, "a joiner keeps the half form");
  assert.ok(Math.abs(room("क् ष") - room("क ष")) < 0.1, "a virama before a space joins nothing");
  assert.ok(room("रू") < room("र") - 4, "ra takes uu beside it");
});

test("Drawing: display none and visibility, an arrow with no line, kit classes on a group, a text in a hidden group", () => {
  const d = readDrawing(
    svgOf(
      '<g id="a" display="none"><rect width="9" height="9"/></g><rect id="b" visibility="hidden" width="9" height="9"/><line id="c" class="arr" stroke="none" x2="9"/><g class="arr frame"><line x2="9"/></g><g opacity="0"><text fill-opacity="1" x="1" y="40">Hidden</text></g>',
    ),
  );
  assert.ok(!d.parts.includes("a"), "display none draws nothing");
  // A shape written open with display none takes only itself.
  assert.ok(
    readDrawing(
      svgOf('<rect display="none" width="9" height="9"><rect id="after" width="9" height="9"/>'),
    ).parts.includes("after"),
  );
  // A tooltip inside it stays inside it: it never names the drawing.
  const tooltip = readDrawing(
    svgOf(
      '<rect display="none" width="9" height="9"><title>Hidden tooltip</title></rect><title>Real drawing</title><circle r="3"/>',
    ),
  );
  assert.equal(tooltip.label, "Real drawing");
  assert.ok(!tooltip.notes.some((n) => n.code === "drawing-markup"), "a closed shape is no note");
  // Markup after the root's end changes nothing inside it.
  assert.ok(readDrawing('<svg><text>Title<rect id="r"/></svg></text></svg>').parts.includes("r"));
  // A nested <svg> earlier on does not end the drawing for a desc closed later.
  const nested = readDrawing(
    svgOf('<svg><rect/></svg><desc>x<g><rect width="9" height="9"/></g></desc><circle r="3"/>'),
  );
  assert.ok(!nested.notes.some((n) => /Never closed: a <desc>/.test(n.message)));
  const [b, c, , g] = d.children as DrawingElement[];
  assert.equal(b.style.visibility, "hidden");
  assert.equal(c.arrow, undefined, "no head on a line that is not drawn");
  assert.ok(d.notes.some((n) => /arr, frame on a <g> does little/.test(n.message)));
  assert.equal((g.children[0] as DrawingElement).style.pointerEvents, "none");
  // A heading: a ts label inside a th group is not one.
  assert.equal(
    readDrawing(
      svgOf(
        '<g class="th"><text class="ts" x="1" y="9">small</text></g><text class="th" x="1" y="30">Real</text>',
      ),
    ).heading,
    "Real",
  );
  // A closed desc holding a group: what is in it stays out, and it is not "never closed".
  const desc = readDrawing(
    svgOf('<desc>x<g><rect width="9" height="9"/></g></desc><circle r="3"/>'),
  );
  assert.deepEqual(
    drawingElements(desc.children).map((e) => e.tag),
    ["circle"],
  );
  assert.ok(!desc.notes.some((n) => /Never closed/.test(n.message)));
});

test("Drawing: colours, style and handlers on the root get the usual notes", () => {
  const codes = noteCodes(
    svgOf('<rect width="1" height="1"/>', 'viewBox="0 0 680 100" fill="red" style="x" onload="y"'),
  );
  assert.ok(codes.includes("drawing-colour"));
  assert.ok(codes.includes("drawing-attribute"));
});

test("Drawing: widths and ink for symbols, scripts, weights and baselines are as Chrome draws them", () => {
  const over = (svg: string) => noteCodes(svg).includes("drawing-overflow");
  const at = (w: number, text: string, more = "") =>
    over(`<svg viewBox="0 0 ${w} 40"><text x="10" y="26"${more}>${text}</text></svg>`);
  // [text, a viewBox width Chrome cuts it in, one it fits]
  for (const [text, cut, fits] of [
    ["★★★★★", 58, 72],
    ["▲ 12% ▼ 3%", 90, 110],
    ["Client ⟶ Server", 108, 125],
    ["Next ➜ Step ➔ Go", 123, 145],
    ["∀ ∃ ∈ ∉ ⊂ ⊆ ∪ ∩", 105, 125],
    ["काकी कीको", 60, 90],
    ["कि की कु कू के कै को कौ", 140, 160],
    ["هذا نص عربي طويل للاختبار", 160, 185],
    ["سسسس صصصص", 120, 140],
  ] as const) {
    assert.ok(at(cut, text), `${text} is cut at ${cut}`);
    assert.ok(!at(fits, text), `${text} fits at ${fits}`);
  }
  // A subdivision flag's tag characters take no room; a conjunct is narrower than its letters.
  assert.ok(!at(160, "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} Scotland"));
  assert.ok(!at(80, "क्षत्रज्ञ श्री"));
  // Inter's Latin-1 widths: accented letters as wide as their base, not a flat 0.6em.
  const latin = (x: number) =>
    over(`<svg viewBox="0 0 680 200"><text x="${x}" y="100">ÀÉÎÕÜàéîõü</text></svg>`);
  assert.ok(!latin(601) && latin(605));
  // Heavier is wider, 100 to 900.
  const room = (weight: number) => {
    let lo = 0;
    let hi = 680;
    while (hi - lo > 0.05) {
      const mid = (lo + hi) / 2;
      if (
        over(
          `<svg viewBox="0 0 680 200"><text x="${mid}" y="100" font-weight="${weight}">Settings Profile</text></svg>`,
        )
      )
        hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const rooms = [100, 300, 400, 500, 700, 800, 900].map(room);
  rooms.reduce((a, b) => (assert.ok(b < a, `${rooms}`), b));
  assert.ok(rooms[2] - rooms[6] > 6, "900 is about 7% wider than 400");
  // Ink below: a cedilla, an ogonek, ý; above: a bar, a capital with a mark, CJK.
  assert.ok(
    over(`<svg viewBox="0 0 200 62"><text x="10" y="60" font-size="48">Ça Ýý</text></svg>`),
  );
  assert.ok(over(`<svg viewBox="0 0 200 35"><text x="10" y="35.6">Şirket ağı ţară</text></svg>`));
  assert.ok(!over(`<svg viewBox="0 0 200 35"><text x="10" y="28">Şirket ağı ţară</text></svg>`));
  for (const [text, y] of [
    ["a | b", 10],
    ["Ёлка Йод", 12],
    ["支払いの確認", 15.4],
  ] as const) {
    assert.ok(
      over(`<svg viewBox="0 ${y} 400 60"><text x="10" y="50" font-size="48">${text}</text></svg>`),
      text,
    );
    assert.ok(
      !over(`<svg viewBox="0 0 400 60"><text x="10" y="50" font-size="48">${text}</text></svg>`),
      text,
    );
  }
  // Each dominant-baseline puts the line where Chrome does.
  const top = (y: number, baseline: string) =>
    over(
      `<svg viewBox="0 0 200 40"><text x="10" y="${y}" dominant-baseline="${baseline}">Mid</text></svg>`,
    );
  assert.ok(top(6, "auto") && !top(6, "middle"));
  assert.ok(top(4, "middle") && !top(4, "central"));
  assert.ok(top(2, "central") && !top(2, "mathematical"));
});

test("Drawing: nothing to draw, or no markup at all, is not ok and says so", () => {
  for (const input of [
    undefined,
    42,
    "",
    "   ",
    svgOf("<script>1</script>"),
    svgOf("<g><g/></g>"),
  ]) {
    const d = readDrawing(input);
    assert.equal(d.ok, false, String(input));
    assert.ok(d.notes.length > 0, String(input));
  }
  assert.deepEqual(drawingNotes({ svg: svgOf('<rect width="1" height="1"/>') }), []);
  assert.equal(drawingNotes(null).length, 1);
});

test("Drawing: broken, deep and huge markup never throws and stays bounded", () => {
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const bits = [
    "<g>",
    "</g>",
    "<rect x='1' width='2' height='3'",
    "/>",
    ">",
    "<text>",
    "</text>",
    "&amp",
    "<",
    '"',
    "'",
    "=",
    "<svg",
    "</svg>",
    "<!--",
    "]]>",
    "<![CDATA[",
    "x",
    " ",
    "id=a ",
    "class=c-teal ",
  ];
  for (let i = 0; i < 300; i++) {
    const s = Array.from({ length: 1 + rand(60) }, () => bits[rand(bits.length)]).join("");
    const d = readDrawing(s);
    assert.ok(Array.isArray(d.children) && Array.isArray(d.notes), s);
  }
  const deep = readDrawing(
    svgOf(`${"<g>".repeat(60)}<rect width="1" height="1"/>${"</g>".repeat(60)}`),
  );
  assert.ok(deep.notes.some((n) => n.code === "drawing-size"));
  const many = readDrawing(svgOf('<circle r="1"/>'.repeat(3500)));
  assert.equal(drawingElements(many.children).length, 3000);
  assert.ok(many.notes.some((n) => /More than 3000/.test(n.message)));
  const unclosed = readDrawing(svgOf('<g id="a"><rect width="1" height="1"><text>t'));
  assert.ok(unclosed.ok);
  assert.deepEqual(unclosed.parts, ["a"]);
});
