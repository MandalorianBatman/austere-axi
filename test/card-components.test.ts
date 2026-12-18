// The card components' parsing (src/runtime/components/_card-parse.ts) against the shapes agents write, and the
// warnings `check` gives for them.
import assert from "node:assert/strict";
import test from "node:test";
import {
  afterOf,
  commandText,
  kindOf,
  onlyIfOf,
  onlyIfRow,
  onlyIfState,
  planAnswer,
  ownerSteps,
  parseRisks,
  planNotes,
  planSlots,
  startsLine,
  levelsOf,
  qualityNames,
  tradeoffNotes,
  wordsOf,
  wordDiff,
  worstRisk,
} from "../src/runtime/components/_card-parse.ts";
import { checkHtml } from "../src/cli/check.ts";

process.env.OPENUI_TELEMETRY_DISABLED = "1";

const page = (program: string) => `<!doctype html><html><head><title>T</title>
<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
${program}
</script></body></html>`;

test("RiskRadar reads each dimension's level and why from the ways agents write it", () => {
  const { ratings, problems } = parseRisks([
    "Blast radius: low - one page",
    "- **Behaviour**: MEDIUM — opt-in only",
    "undo high: data is rewritten",
    "Evidence - med: tests only",
    "sensitivity: low",
    "Novelty: low, edits old code",
    "deps: high (adds zod)",
  ]);
  assert.deepEqual(problems, []);
  assert.deepEqual(
    ratings.map((r) => [r.axis.label, r.level, r.why]),
    [
      ["Blast radius", "low", "one page"],
      ["Behavior", "medium", "opt-in only"],
      ["Undo", "high", "data is rewritten"],
      ["Evidence", "medium", "tests only"],
      ["Sensitivity", "low", ""],
      ["Novelty", "low", "edits old code"],
      ["Dependencies", "high", "adds zod"],
    ],
  );
  assert.equal(worstRisk(ratings), "high");
});

test("RiskRadar names what it could not read: an unknown dimension, no level, a repeat, a gap", () => {
  const { ratings, problems } = parseRisks([
    "Vibes: low",
    "deps",
    "Novelty: low",
    "Novelty: high - again",
    "",
    42,
  ]);
  assert.equal(ratings.find((r) => r.axis.key === "novelty")?.level, "high");
  assert.ok(problems.some((p) => p.startsWith('"Vibes: low" names no dimension')));
  assert.ok(problems.some((p) => p.startsWith('"deps" has no level')));
  assert.ok(problems.some((p) => p === "Novelty is rated twice; the last one is shown."));
  assert.ok(
    problems.some((p) => p.startsWith("Not rated: Blast radius, Behavior, Undo, Evidence")),
  );
  assert.deepEqual(parseRisks([]).problems, ["No dimension is rated."]);
  assert.equal(worstRisk(parseRisks([]).ratings), null);
});

test("WordingChange marks the removed and added words, removed first, and gives each side back whole", () => {
  const before = "Add a book you have finished. Use --done to mark it read.";
  const after = "Add a book you are reading or have read. Use --done to mark it read.";
  const pieces = wordDiff(before, after);
  assert.deepEqual(pieces, [
    { kind: "same", text: "Add a book you " },
    { kind: "ins", text: "are reading or " },
    { kind: "same", text: "have " },
    { kind: "del", text: "finished. " },
    { kind: "ins", text: "read. " },
    { kind: "same", text: "Use --done to mark it read." },
  ]);
  const side = (k: string) =>
    pieces
      .filter((p) => p.kind === "same" || p.kind === k)
      .map((p) => p.text)
      .join("");
  assert.equal(side("del"), before);
  assert.equal(side("ins"), after);
  assert.deepEqual(wordDiff("", "new"), [{ kind: "ins", text: "new" }]);
  assert.deepEqual(wordDiff("same", "same"), [{ kind: "same", text: "same" }]);
});

test("PlanStrip starts a part where the parts it waits on end, and says so", () => {
  const part = (after?: unknown, size?: unknown) => ({ props: { after, size } });
  const parts = [part([]), part([1], 2), part([1, 2]), part([9, 4, "x", 1])];
  assert.deepEqual(
    planSlots(parts).slots.map((s) => [s.start, s.end]),
    [
      [0, 1],
      [1, 3],
      [3, 4],
      [1, 2],
    ],
  );
  assert.equal(planSlots(parts).total, 4);
  assert.deepEqual(afterOf(parts[3], 3), [1]);
  assert.equal(startsLine([]), "Starts when you approve");
  assert.equal(startsLine([1]), "Starts after part 1 merges");
  assert.equal(startsLine([1, 2]), "Starts after all of these: part 1 merges, part 2 merges");
  // A part waiting on itself, a later part or a word is named; earlier parts are fine.
  assert.deepEqual(
    planNotes({ parts: [part([1]), part([1]), part([3, "x"])] }).map((n) => n.message.slice(0, 22)),
    ["Part 1 waits on 1: the", "Part 3 waits on 3: nam", 'Part 3 waits on "x": n'],
  );
  // A size past reason is capped; none or a negative one is 1.
  assert.deepEqual(
    planSlots([part([], 1000), part([], -3)]).slots.map((s) => s.end),
    [100, 1],
  );
});

// Source: the plan card's part 3 (kind, only-if, waits-for, goal; the approval answer lists the parts).
test("PlanStrip words each part for the Mothership: kind, goal, needs, only-if outcome and careful tick", () => {
  assert.equal(kindOf("answer"), "answer");
  assert.equal(kindOf(" Answer "), "answer");
  assert.equal(kindOf("fix"), "change");
  assert.equal(kindOf(undefined), "change");
  assert.deepEqual(onlyIfOf("terminal=run"), { name: "terminal", value: "run" });
  assert.deepEqual(onlyIfOf("terminal: run"), { name: "terminal", value: "run" });
  assert.deepEqual(onlyIfOf("terminal is run"), { name: "terminal", value: "run" });
  assert.equal(onlyIfOf("run"), null);
  assert.equal(onlyIfOf("terminal="), null);
  const cond = { name: "terminal", value: "run" };
  // Source: the captain chose the option's own words for the only-if row; review pages, with no question drawn, keep name and value.
  assert.equal(onlyIfRow(cond, "Run in Terminal"), 'Only if you choose "Run in Terminal"');
  assert.equal(onlyIfRow(cond, undefined), "Only if: terminal is run");
  assert.equal(onlyIfState(cond, "run"), "filed");
  assert.equal(onlyIfState(cond, ["copy", "run"]), "filed");
  assert.equal(onlyIfState(cond, "copy"), "not filed");
  assert.equal(onlyIfState(cond, undefined), "waiting for the answer");
  assert.equal(onlyIfState(cond, []), "waiting for the answer");
  // A checkbox or switch group stores an object of ticked names; "Something else" is no name.
  assert.equal(onlyIfState(cond, { run: true, copy: false }), "filed");
  assert.equal(onlyIfState(cond, { copy: true, run: false }), "not filed");
  assert.equal(onlyIfState(cond, { run: false, copy: false }), "not filed");
  assert.equal(onlyIfState(cond, { "Something else": true }), "not filed");
  assert.equal(onlyIfState({ name: "tell", value: "true" }, true), "filed");
  const lines = planAnswer([
    {
      title: "Answering",
      kind: "change",
      goal: "Picks arrive unpicked.",
      needs: [],
      waitsFor: "",
      onlyIf: "",
      outcome: null,
      careful: true,
    },
    {
      title: "Find out",
      kind: "answer",
      goal: "",
      needs: [1],
      waitsFor: "",
      onlyIf: "",
      outcome: null,
      careful: false,
    },
    {
      title: "Terminal",
      kind: "change",
      goal: "Run in Terminal.",
      needs: [1, 2],
      waitsFor: "the 1.8 release",
      onlyIf: "terminal is run",
      outcome: "not filed",
      careful: false,
    },
  ]).split("\n");
  assert.equal(lines.length, 4);
  assert.equal(
    lines[1],
    '- part 1: "Answering", kind: change; goal: Picks arrive unpicked.; needs: nothing; careful review: yes',
  );
  assert.equal(
    lines[2],
    '- part 2: "Find out", kind: answer; goal: none given; needs: part 1; careful review: not offered',
  );
  assert.equal(
    lines[3],
    '- part 3: "Terminal", kind: change; goal: Run in Terminal.; needs: part 1, part 2; waits for: the 1.8 release; only if terminal is run: not filed; careful review: no',
  );
  assert.deepEqual(
    planNotes({ parts: [{ props: { kind: "fix", onlyIf: "oops" } }] }).map((n) => n.code),
    ["plan-kind", "plan-only-if"],
  );
  // An answer is refused past 8,000 characters with its other values: a long goal or a long plan is a warning.
  assert.deepEqual(planNotes({ parts: [{ props: { kind: "Answer" } }] }), []);
  assert.deepEqual(
    planNotes({ parts: [{ props: { goal: "x".repeat(201) } }] }).map((n) => n.code),
    ["plan-goal"],
  );
  const long = Array.from({ length: 30 }, () => ({ props: { title: "T", goal: "g".repeat(200) } }));
  assert.ok(planNotes({ parts: long }).some((n) => n.code === "plan-size"));
});

test("TradeoffChart warns about two options in a cell, places off the grid and a default that is no option", () => {
  const option = (label: string, x: unknown, y: unknown) => ({ props: { label, x, y } });
  assert.deepEqual(
    tradeoffNotes({
      options: [option("A", 2, 3), option("B", 1, 2), option("C", "high", "low")],
      defaultValue: "A",
    }),
    [],
  );
  const codes = tradeoffNotes({
    options: [option("A", 1, 1), option("B", 1, 1), option("C", 7, 2)],
    defaultValue: "Z",
  }).map((n) => n.code);
  assert.deepEqual(codes, ["tradeoff-overlap", "tradeoff-position", "tradeoff-default"]);
  assert.deepEqual(
    tradeoffNotes({ options: [option("A", "nowhere", 1)] }).map((n) => n.code),
    ["tradeoff-position", "tradeoff-options"],
  );
});

// Intent: a card's tradeoff compares options on three or more named qualities.
test("TradeoffChart with three or more qualities reads levels and words in the order of the qualities", () => {
  assert.deepEqual(qualityNames({ x: "Easy to run", y: "Reports", more: ["Cost", " ", 7] }), [
    "Easy to run",
    "Reports",
    "Cost",
  ]);
  assert.deepEqual(levelsOf({ x: 1, y: "high", more: [3, "low"] }, 4), [1, 3, 3, 1]);
  assert.deepEqual(levelsOf({ x: 1, y: 2 }, 3), [1, 2, 2], "a missing level reads as medium");
  assert.deepEqual(wordsOf(["one file", 4, "free"], 4), ["one file", "", "free", ""]);
  const option = (label: string, x: unknown, y: unknown, more?: unknown, words?: unknown) => ({
    props: { label, x, y, more, words },
  });
  const chart = { x: "A", y: "B", more: ["C"] };
  // Two options may share x and y once there is a third quality: no grid cell is taken.
  assert.deepEqual(
    tradeoffNotes({
      ...chart,
      options: [option("P", 1, 1, [3]), option("Q", 1, 1, [1])],
      defaultValue: "P",
    }),
    [],
  );
  assert.deepEqual(
    tradeoffNotes({
      ...chart,
      options: [option("P", 1, 1), option("Q", 1, 1, [9], ["a", "b", "c", "d"])],
    }).map((n) => n.code),
    ["tradeoff-position", "tradeoff-position", "tradeoff-words"],
  );
});

// The owner pastes a step's command after reading it: the text shown and copied must be one.
test("YourSteps copies a command as it reads: no quoting, prompt, trailing newline or unseen characters", () => {
  assert.equal(commandText("`sudo apt install ffmpeg`"), "sudo apt install ffmpeg");
  assert.equal(
    commandText("```sh\nsudo apt update\nsudo apt install ffmpeg\n```\n"),
    "sudo apt update\nsudo apt install ffmpeg",
  );
  assert.equal(commandText("$ cd ~/trail\r\n$ git push\n"), "cd ~/trail\ngit push");
  // A "$" that is part of the command stays.
  assert.equal(commandText('echo "$HOME"\n'), 'echo "$HOME"');
  assert.equal(commandText("rm -r ./build\u202e\u001b\r"), "rm -r ./build");
  assert.equal(commandText("rm\u00a0-r ./bu\u00adild\u061c\u{e0041}"), "rm -r ./build");
  // A lone carriage return (a "\r" that was a backslash in a path) must not end a line, which runs it.
  assert.equal(commandText("C:\\tools\run.exe"), "C:\\toolsun.exe");
  assert.equal(commandText("$ docker run \\\n  --rm trail"), "docker run \\\n  --rm trail");
});

// The page's strings are JSON: an unescaped backslash changes the command without an error.
test("check warns when a step's command lost its backslashes to string escapes", () => {
  const codes = (command: string) =>
    checkHtml(
      page(`root = Stack([steps])
steps = YourSteps([run])
run = YourStep("Run it", ${command})`),
    ).warnings.map((w) => w.code);
  // As the page's source spells them: escaped, then not.
  assert.deepEqual(codes(String.raw`"C:\\tools\\run.exe"`), []);
  assert.deepEqual(codes(String.raw`"git commit -m \"fix\"\ngit push"`), []);
  assert.deepEqual(codes(String.raw`"curl -d \"{\\\"name\\\":\\\"x\\\"}\" localhost"`), []);
  assert.deepEqual(codes(String.raw`"C:\tools\run.exe"`), ["step-command"]);
  assert.deepEqual(codes(String.raw`"grep \"a\.b\" notes"`), ["step-command"]);
});

test("YourSteps takes plain and detailed steps in one list and drops empty ones", () => {
  const install = {
    statementId: "install",
    props: { step: "2. Install ffmpeg", why: "Password." },
  };
  assert.deepEqual(
    ownerSteps(["- Sign in", "", install, null, { statementId: "none", props: { step: " " } }]).map(
      (s) => [s.id, s.text, s.why],
    ),
    [
      [undefined, "Sign in", ""],
      ["install", "Install ffmpeg", "Password."],
    ],
  );
});

test("check passes the card components' examples and warns on their near misses", () => {
  const ok = checkHtml(
    page(`root = Stack([risk, sharing, plan, steps, wording, facts])
risk = RiskRadar(["Blast radius: low - one page", "Behavior: low", "Undo: low", "Evidence: medium", "Sensitivity: low", "Novelty: low", "Dependencies: low"])
sharing = TradeoffChart("sharing", "Easy to set up", "Privacy", [a, b], "Budgets only")
a = TradeoffOption("Budgets only", 2, 3)
b = TradeoffOption("Everything", 3, 1)
plan = PlanStrip([p1, p2])
p1 = PlanPart("Table", [], false)
p2 = PlanPart("Invite", [1], true, "Touches sign-in.")
steps = YourSteps(["Run \`git rebase --continue\`."])
wording = WordingChange("old words", "new words", "AGENTS.md")
facts = CheckedFacts(["Opens in Excel."], "Opened it.", ["No date range."])`),
  );
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.warnings, []);
  const bad = checkHtml(
    page(`root = Stack([risk, sharing, plan])
risk = RiskRadar(["Blast: low", "Vibes: high"])
sharing = TradeoffChart("s", "X", "Y", [a, b], "nope")
a = TradeoffOption("A", 1, 1)
b = TradeoffOption("B", 1, 1)
plan = PlanStrip([p1])
p1 = PlanPart("Table", [2])`),
  );
  assert.deepEqual(
    bad.warnings.map((w) => [w.statement, w.code]),
    [
      ["risk", "risk"],
      ["risk", "risk"],
      ["sharing", "tradeoff-overlap"],
      ["sharing", "tradeoff-default"],
      ["plan", "plan-after"],
    ],
  );
});
