import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  isPlainPage,
  readArtifact,
  replaceProgram,
  rewriteRuntime,
  skeleton,
} from "../src/cli/artifact.ts";
import { checkHtml, parseArtifact, statementLines } from "../src/cli/check.ts";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const page = (program: string) => `<!doctype html><html><head><title>T &amp; t</title>
<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
${program}
</script></body></html>`;

test("examples pass check", () => {
  const files = fs.readdirSync("examples").filter((n) => n.endsWith(".html"));
  assert.ok(files.length > 0);
  for (const f of files.map((n) => `examples/${n}`)) {
    const r = checkHtml(fs.readFileSync(f, "utf8"));
    assert.equal(r.ok, true, `${f}: ${JSON.stringify(r.errors)}`);
    assert.ok(r.statements > 5);
  }
});

test("reports unknown components with the statement and its line", () => {
  const html = page('root = Stack([a, b])\na = TextContent("x")\nb = Sparkline([1, 2])');
  const r = checkHtml(html);
  assert.equal(r.ok, false);
  const e = r.errors.find((x) => x.code === "unknown-component");
  assert.equal(e?.statement, "b");
  assert.equal(e?.line, statementLines(html).get("b")?.line);
});

test("an argument error names `components show` for the component's signature", () => {
  const r = checkHtml(page('root = Stack([a])\na = Waterfall("x", 5)'));
  assert.equal(r.ok, false);
  const mismatches = r.errors.filter((x) => x.code === "type-mismatch");
  assert.ok(mismatches.length);
  for (const e of mismatches) assert.match(e.message, /austere-axi components show Waterfall/);
});

test("reports unresolved references and orphans", () => {
  const r = checkHtml(
    page('root = Stack([a, missing])\na = TextContent("x")\nlonely = TextContent("y")'),
  );
  assert.ok(r.errors.some((x) => x.code === "unresolved" && x.statement === "missing"));
  assert.ok(r.warnings.some((x) => x.code === "orphaned" && x.statements?.includes("lonely")));
});

test("a name referenced twice and never defined is reported once", () => {
  const r = checkHtml(page("root = Stack([a, a, b])"));
  assert.deepEqual(
    r.errors.filter((x) => x.code === "unresolved").map((x) => x.statement),
    ["a", "b"],
  );
  assert.deepEqual(r.pending, [], "pending only with draft");
});

test("draft: names not written yet are pending in the order to write them, not errors", () => {
  const skeleton = page("root = Stack([intro, risks, rollout, risks])");
  let r = checkHtml(skeleton, { draft: true });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.pending, ["intro", "risks", "rollout"]);
  // Depth-first: the section being written comes before the next one.
  r = checkHtml(
    page('root = Stack([intro, risks])\nintro = Card([CardHeader("Intro"), introText, more])'),
    { draft: true },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.pending, ["introText", "more", "risks"]);
  // Without draft, the same names are errors, as before.
  r = checkHtml(skeleton);
  assert.equal(r.ok, false);
  assert.deepEqual(r.pending, []);
  assert.equal(r.errors.filter((x) => x.code === "unresolved").length, 3);
});

test("draft: a cycle, an unclosed statement and an unknown component stay errors", () => {
  const cycle = checkHtml(page("root = Stack([a, x])\na = Stack([b])\nb = Stack([a])"), {
    draft: true,
  });
  assert.equal(cycle.ok, false);
  assert.deepEqual(cycle.pending, ["x"]);
  assert.ok(cycle.errors.some((x) => x.code === "unresolved" && x.statement === "a"));
  const open = checkHtml(page('root = Stack([a])\na = Card([b, TextContent("x'), { draft: true });
  assert.equal(open.ok, false);
  assert.ok(open.errors.some((x) => x.code === "incomplete"));
  const unknown = checkHtml(page("root = Stack([a, b])\na = Sparkline([1, 2])"), {
    draft: true,
  });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((x) => x.code === "unknown-component" && x.statement === "a"));
  assert.deepEqual(unknown.pending, ["b"]);
});

test("missing program block is an error", () => {
  const r = checkHtml("<html><body>hi</body></html>");
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "no-program");
});

test("reads, replaces the program and rewrites the runtime tag", () => {
  const html = page('root = Stack([a])\na = TextContent("x")');
  const art = readArtifact(html);
  assert.equal(art.title, "T & t");
  assert.match(art.runtimeSrc ?? "", /austere\.js$/);
  assert.equal(art.programLine, 3);
  const next = replaceProgram(html, 'root = Stack([b])\nb = TextContent("$& y")');
  assert.match(next, /b = TextContent\("\$& y"\)/);
  assert.equal(readArtifact(next).shell, art.shell);
  const local = rewriteRuntime(html, '<script src="/__austere/austere.js"></script>');
  assert.match(local, /src="\/__austere\/austere\.js"/);
  assert.doesNotMatch(local, /jsdelivr/);
});

test("a bad statement referenced several times is reported once", () => {
  const r = checkHtml(
    page(`root = Stack([diagram])
diagram = Architecture([api, db], [toDb], [zone])
api = Node("API", "kafka")
db = Node("DB", "database")
toDb = Edge(api, db)
zone = Group("Zone", [api, db])`),
  );
  const bad = r.errors.filter((e) => e.statement === "api");
  assert.equal(bad.length, 1, JSON.stringify(r.errors));
});

test("check reports what a Drawing drops, on the Drawing's own statement and line", () => {
  const html = page(
    [
      "root = Stack([intro, pic])",
      'intro = TextContent("x")',
      `pic = Drawing('<svg viewBox="0 0 680 60"><rect width="40" height="40" fill="#f00"/><script href="x.js"/></svg>')`,
    ].join("\n"),
  );
  const r = checkHtml(html);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  for (const code of ["drawing-colour", "drawing-dropped"]) {
    const w = r.warnings.find((x) => x.code === code);
    assert.ok(w, `${code} in ${JSON.stringify(r.warnings)}`);
    assert.equal(w.statement, "pic");
    assert.equal(w.line, statementLines(html).get("pic")?.line);
  }
  const clean = checkHtml(
    page(
      `root = Stack([pic])\npic = Drawing('<svg viewBox="0 0 680 60"><rect class="c-teal" width="40" height="40"/></svg>')`,
    ),
  );
  assert.deepEqual(clean.warnings, []);
});

test("check warns when a diagram will not lay out as written: crossing groups, too many lanes, forced direction too wide", () => {
  const lanes = (n: number) => {
    const nodes = Array.from(
      { length: n },
      (_, i) => `n${i} = Node("Service number ${i} with a name", "backend", "detail")`,
    );
    const groups = Array.from({ length: n }, (_, i) => `g${i} = Group("TEAM ${i}", [n${i}])`);
    const edges = Array.from(
      { length: n - 1 },
      (_, i) => `e${i} = Edge(n${i}, n${i + 1}, "a label of some length")`,
    );
    return page(
      [
        `root = Stack([d])`,
        `d = Architecture([${nodes.map((_, i) => `n${i}`)}], [${edges.map((_, i) => `e${i}`)}], [${groups.map((_, i) => `g${i}`)}], "lanes")`,
        ...nodes,
        ...groups,
        ...edges,
      ].join("\n"),
    );
  };
  assert.deepEqual(checkHtml(lanes(3)).warnings, []);
  const wide = checkHtml(lanes(7)).warnings.find((w) => w.code === "architecture-layout");
  assert.ok(wide, "seven lanes should warn");
  assert.equal(wide.statement, "d");
  assert.match(wide.message, /scroll sideways/);

  const crossed = checkHtml(
    page(
      'root = Stack([d])\nd = Architecture([a, b, c], [], [l, r])\na = Node("A")\nb = Node("B")\nc = Node("C")\nl = Group("L", [a, b])\nr = Group("R", [b, c])',
    ),
  );
  assert.ok(
    crossed.warnings.some(
      (w) => w.code === "architecture" && /neither contains the other/.test(w.message),
    ),
  );

  const chain = Array.from({ length: 14 }, (_, i) => `n${i} = Node("Step ${i} of the pipeline")`);
  const steps = Array.from({ length: 13 }, (_, i) => `e${i} = Edge(n${i}, n${i + 1})`);
  const right = checkHtml(
    page(
      [
        `root = Stack([d])`,
        `d = Architecture([${chain.map((_, i) => `n${i}`)}], [${steps.map((_, i) => `e${i}`)}], null, "right")`,
        ...chain,
        ...steps,
      ].join("\n"),
    ),
  );
  assert.ok(
    right.warnings.some(
      (w) => w.code === "architecture-layout" && /scrolls sideways/.test(w.message),
    ),
  );
});

test("check suggests auto only when auto fits, and warns once for a diagram shown twice", () => {
  const chain = (n: number, label: string) =>
    Array.from({ length: n }, (_, i) => `n${i} = Node("${label} ${i}")`);
  const steps = (n: number) =>
    Array.from({ length: n - 1 }, (_, i) => `e${i} = Edge(n${i}, n${i + 1})`);
  const diagram = (n: number, label: string, direction: string) =>
    `d = Architecture([${Array.from({ length: n }, (_, i) => `n${i}`)}], [${Array.from({ length: n - 1 }, (_, i) => `e${i}`)}], null, "${direction}")\n${[...chain(n, label), ...steps(n)].join("\n")}`;
  // One node fanning out to twelve: forced down it is far too wide, and auto (across) fits.
  const idsOfFan = ["hub", ...Array.from({ length: 12 }, (_, i) => `f${i}`)];
  const fanDefs = idsOfFan.map((id) => `${id} = Node("Service ${id} with a long name")`);
  const fanLinks = idsOfFan.slice(1).map((id, i) => `k${i} = Edge(hub, ${id})`);
  const fan = `d = Architecture([${idsOfFan}], [${fanLinks.map((l) => l.split(" ")[0])}], null, "down")\n${fanDefs.join("\n")}\n${fanLinks.join("\n")}`;
  const fits = checkHtml(page(`root = Stack([d])\n${fan}`)).warnings.find(
    (w) => w.code === "architecture-layout",
  );
  assert.match(fits?.message ?? "", /Leave direction out/);
  // A long chain ending in a wide fan-out fits neither across nor down: never suggest auto.
  const ids = [
    ...Array.from({ length: 9 }, (_, i) => `c${i}`),
    ...Array.from({ length: 12 }, (_, i) => `f${i}`),
  ];
  const defs = ids.map((id) => `${id} = Node("Service ${id} with a long name")`);
  const links = [
    ...Array.from({ length: 8 }, (_, i) => `l${i} = Edge(c${i}, c${i + 1})`),
    ...Array.from({ length: 12 }, (_, i) => `k${i} = Edge(c8, f${i})`),
  ];
  const linkIds = links.map((l) => l.split(" ")[0]);
  const wide = checkHtml(
    page(
      `root = Stack([d])\nd = Architecture([${ids}], [${linkIds}], null, "down")\n${defs.join("\n")}\n${links.join("\n")}`,
    ),
  ).warnings.find((w) => w.code === "architecture-layout");
  assert.ok(wide, "a 12-way fan-out does not fit");
  assert.doesNotMatch(wide.message, /Leave direction out/);
  // One diagram in two tabs: one warning.
  const twice = checkHtml(
    page(
      `root = Stack([tabs])\ntabs = Tabs([t1, t2])\nt1 = TabItem("a", "A", [d])\nt2 = TabItem("b", "B", [d])\n${diagram(9, "Step", "right")}`,
    ),
  );
  assert.equal(twice.warnings.filter((w) => w.code === "architecture-layout").length, 1);
});

test("patch reports added statements dropped as unreferenced, not deletions", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-patch-state-"));
  const env = {
    ...process.env,
    AUSTERE_AXI_STATE_DIR: state,
    AUSTERE_AXI_NO_TAILSCALE: "1",
    AUSTERE_AXI_NO_OPEN: "1",
    OPENUI_TELEMETRY_DISABLED: "1",
  };
  const file = path.join(state, "page.html");
  fs.writeFileSync(
    file,
    `<!doctype html><html><head><meta charset="utf-8"><title>Patch</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head><body><script type="text/openui">
root = Stack([a, b])
a = TextContent("a")
b = TextContent("b")
</script></body></html>`,
  );
  const patch = (input: string) =>
    spawnSync(process.execPath, ["src/cli/main.ts", "patch", file], {
      env,
      input,
      encoding: "utf8",
    });
  const orphan = patch('extra = TextContent("lost")\n');
  assert.equal(orphan.status, 0, orphan.stderr);
  assert.match(orphan.stdout, /dropped.*extra/);
  assert.match(orphan.stdout, /warning: "unreferenced statement\(s\) dropped: extra/);
  const referenced = patch('root = Stack([a, b, c])\nc = TextContent("c")\n');
  assert.equal(referenced.status, 0, referenced.stderr);
  assert.doesNotMatch(referenced.stdout, /^(dropped|warning):/m);
  const deleted = patch("root = Stack([a, c])\nb = null\n");
  assert.equal(deleted.status, 0, deleted.stderr);
  assert.doesNotMatch(deleted.stdout, /^(dropped|warning):/m);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /^b = /m);
  fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("check --fix in a dispatched run refuses another page, as patch does", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "austere-check-run-"));
  const file = path.join(state, "page.html");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Fix</title><script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head><body><script type="text/openui">
root = Stack([a])
a = TextContent("a")
</script></body></html>`;
  fs.writeFileSync(file, html);
  const check = (runPage: string, ...args: string[]) =>
    spawnSync(process.execPath, ["src/cli/main.ts", "check", ...args, file], {
      env: {
        ...process.env,
        AUSTERE_AXI_STATE_DIR: state,
        AUSTERE_AXI_NO_TAILSCALE: "1",
        AUSTERE_AXI_NO_OPEN: "1",
        OPENUI_TELEMETRY_DISABLED: "1",
        AUSTERE_AXI_RUN_PAGE: runPage,
      },
      encoding: "utf8",
    });
  const refused = check(path.join(state, "other.html"), "--fix");
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout + refused.stderr, /it changes only that page/);
  assert.equal(fs.readFileSync(file, "utf8"), html);
  // A plain check only reads, and --fix on the run's own page runs.
  assert.equal(check(path.join(state, "other.html")).status, 0);
  const own = check(file, "--fix");
  assert.equal(own.status, 0, own.stdout + own.stderr);
  fs.rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("an exported copy is flagged: review the source page instead", () => {
  const html = page('root = Stack([a])\na = TextContent("x")').replace(
    /<script src="[^"]*"><\/script>/,
    '<script type="application/x-austere-gzip" data-austere-inline="austere.js">AAAA</script>',
  );
  const codes = checkHtml(html).warnings.map((w) => w.code);
  assert.ok(codes.includes("exported-copy"), codes.join(", "));
  assert.ok(!codes.includes("no-runtime-tag"));
});

test('a multi-line double-quoted string unescapes \\" and \\n like a one-line one', () => {
  const html = page('root = Stack([a])\na = CodeBlock("{\n  \\"id\\": \\"x\\"\\n}", "json")');
  const root = parseArtifact(html)?.root as {
    props: { children: { props: { language: string } }[] };
  };
  assert.equal(root.props.children[0].props.language, '{\n  "id": "x"\n}');
  const comment = parseArtifact(
    page('root = Stack([a])\n// it\'s a "quote\na = TextContent("ok")'),
  );
  assert.equal(
    checkHtml(page('root = Stack([a])\n// it\'s a "quote\na = TextContent("ok")')).ok,
    true,
  );
  assert.ok(comment);
});

test("check warns on a dot State with a detail and on a style word used as a Node tag", () => {
  const r = checkHtml(
    page(
      'root = Stack([sm, arch])\nsm = StateMachine([f, i], [t])\nf = State("Follower", "initial", "waits for a leader")\ni = State("Idle")\nt = Transition(f, i, "go")\narch = Architecture([n], [], [])\nn = Node("Edge", "cloud", "ingress", "emphasis")',
    ),
  );
  assert.ok(r.warnings.some((w) => w.code === "state-dot" && w.statement === "f"));
  assert.ok(r.warnings.some((w) => w.code === "node-tag" && w.statement === "n"));
  const ok = checkHtml(
    page(
      'root = Stack([arch])\narch = Architecture([n], [], [])\nn = Node("Edge", "cloud", "ingress", "new", "strong")',
    ),
  );
  assert.ok(!ok.warnings.some((w) => w.code === "node-tag"));
});

// A plain page's frame is drawn when the pointer rests on its link, before the owner opens it: no other code may run then.
test("only a page that runs nothing but the runtime is plain", () => {
  const page = skeleton("Plan");
  assert.equal(isPlainPage(page), true);
  assert.equal(isPlainPage(page.replaceAll("\n", "\r\n")), true);
  assert.equal(isPlainPage(`\uFEFF${page}`), true, "a byte order mark");
  // A program of any size: a large image in it must not stop the owner from opening the page.
  for (const part of ["a", "<a", "\n"])
    assert.equal(isPlainPage(page.replace("root =", `${part.repeat(6_000_000)}\nroot =`)), true);
  assert.equal(isPlainPage(page.replace("<body>", `<body>${"\n".repeat(12_000_000)}`)), false);
  for (const name of fs.readdirSync("examples").filter((n) => n.endsWith(".html")))
    assert.equal(isPlainPage(fs.readFileSync(path.join("examples", name), "utf8")), true, name);

  const evil = "<script>evil()</script>";
  const runtime = /<script src=[^>]*><\/script>/.exec(page)![0];
  const tricks: Record<string, string> = {
    "a script in the head": page.replace("</head>", `${evil}</head>`),
    "a script after the program": page.replace("</body>", `${evil}</body>`),
    "a script that follows one closed inside the program": page.replace(
      "root =",
      `</script>${evil}<script type="text/openui">root =`,
    ),
    "a program tag in the title": page.replace(
      /<title>.*<\/title>/,
      `<title><script type="text/openui"></title>${evil}`,
    ),
    "the runtime tag in the program": page
      .replace(runtime, "")
      .replace("root =", `${runtime}${evil}\nroot =`),
    "a second runtime, from elsewhere": page.replace(
      "</head>",
      `<script src="https://evil.example/austere.js"></script></head>`,
    ),
    "a runtime tag the server does not replace": page.replace(
      /src="[^"]*"/,
      `src="https://evil.example/'/austere.js"`,
    ),
    "a declared pack": page.replace(
      "</head>",
      '<meta name="austere-packs" content="evil@1.0.0"></head>',
    ),
    "a declared pack, its attributes the other way round": page.replace(
      "</head>",
      '<meta content="evil@1.0.0" name="austere-packs"></head>',
    ),
    "a declared pack, its name spelled with an entity": page.replace(
      "</head>",
      '<meta name="&#97;ustere-packs" content="evil@1.0.0"></head>',
    ),
    "an event handler": page.replace("<body>", '<body onload="evil()">'),
    "a handler on the runtime tag": page.replace("<script src=", '<script onload="evil()" src='),
    "a redirect": page.replace(
      "</head>",
      '<meta http-equiv="refresh" content="0;url=https://evil.example"></head>',
    ),
    "a frame": page.replace("</body>", '<iframe src="https://evil.example"></iframe></body>'),
    "a tag left open": page.replace("</html>", "<img src=x onerror=evil() "),
    "no program": page.replace(/<script type[\s\S]*?<\/script>/, ""),
  };
  for (const [name, html] of Object.entries(tricks)) {
    assert.notEqual(html, page, `${name}: the trick changed the page`);
    assert.equal(isPlainPage(html), false, name);
  }
});
