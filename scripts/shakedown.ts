// `npm run shakedown` (Node 24, after `npm run build`): the First mate takes a request, its crew
// commits in a scratch project, and the work lands on main, all against the stand-in model, with
// nothing reaching the core's maker.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ASK_TITLE, NOTE_FILE, startWorld } from "./lib/first-mate-world.ts";

interface Card {
  id: string;
  actions?: { id: string; effect?: { kind: string } }[];
}

interface Board {
  tasks: { id: string; key: string; title: string; status: string; activity: string | null }[];
}

// The guard refuses and records, shown on a lookup of its own before the run relies on it.
const proof = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "austere-guard-")), "net.log");
spawnSync(
  process.execPath,
  [
    `--import=${pathToFileURL(path.resolve("scripts/lib/no-vendor-net.mjs")).href}`,
    "-e",
    "fetch('https://api.getinfinitary.com/').catch(() => {})",
  ],
  { env: { ...process.env, AUSTERE_AXI_NET_LOG: proof } },
);
assert.match(fs.readFileSync(proof, "utf8"), /api\.getinfinitary\.com/, "the guard sees a lookup");

const say = (line: string) => console.log(`shakedown  ${line}`);
const world = await startWorld();
try {
  say("First mate running, signed in to the stand-in, project added");
  await world.core("inf:converse", `${world.spawnMarker} ${ASK_TITLE}`);
  const task = async () =>
    (await world.core<Board>("inf:tasks:board")).tasks.find((t) => t.title.startsWith("add the"));
  const filed = await world.until("the task on the board", task);
  say(`${filed.key} filed`);
  // With autonomy off the merge is the owner's: the crew's card asks, and its button lands.
  const card = await world.until("the crew's merge card", async () =>
    (await world.core<Card[]>("inf:cards:list")).find((c) =>
      c.actions?.some((a) => a.effect?.kind === "merge"),
    ),
  );
  assert.ok(!fs.existsSync(path.join(world.project, NOTE_FILE)), "nothing lands before the click");
  say("the crew committed and asks to merge");
  const merge = card.actions?.find((a) => a.effect?.kind === "merge");
  const acted = await world.core<{ refusal?: string }>(
    "inf:cards:act",
    card.id,
    merge?.id,
    "chrome",
  );
  assert.equal(acted.refusal, undefined);
  await world.until("the work on main", () =>
    fs.existsSync(path.join(world.project, NOTE_FILE)) ? true : undefined,
  );
  say("landed on main");
  await world.until("the task closed", async () =>
    (await task())?.status === "done" ? true : undefined,
  );
  say("task done");
  assert.deepEqual(world.reached(), [], "nothing reached for the core's maker");
  say(`passed: ${world.modelRequests()} model requests, none to getinfinitary.com`);
} catch (error) {
  console.error(world.serverOutput());
  console.error(await world.core("inf:tasks:board").catch(String));
  console.error(JSON.stringify(await world.core("inf:conversation:thread").catch(String)));
  console.error(JSON.stringify(await world.core("inf:cards:list").catch(String)));
  console.error(JSON.stringify(await world.core("inf:tasks:detail", "METE-2").catch(String)));
  throw error;
} finally {
  await world.close();
}
