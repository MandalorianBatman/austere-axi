// The home page's one list (hub-api.ts): why a page is where it is, when it last changed, which project it is in, and what
// an upgrade from 0.46.0 puts at the top.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { registerSession } from "../src/cli/agent-sessions.ts";
import { addRoot, fileByChat, mergeProjects, newProject } from "../src/cli/projects.ts";
import { Hub, SCHEMA_VERSION, openDatabase } from "../src/cli/hub.ts";
import { recordRevision } from "../src/cli/history.ts";
import { shellPages, shellSearch } from "../src/cli/hub-api.ts";
import { SessionStore } from "../src/cli/sessions.ts";
import type { Session } from "../src/cli/sessions.ts";
import { moveItem, type PageIO } from "../src/chrome/page-actions.ts";
import { asksReader } from "../src/shared/statements.ts";
import type { ShellPage } from "../src/shared/hub-api.ts";
import { workDir } from "./work.ts";

const WORK = workDir("austere-list-");
/** Where the pages are: in no repository, as ~/austere-pages is. */
const PAGES = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-list-pages-")));
after(() => {
  for (const dir of [WORK, PAGES])
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const html = (body: string, title = "Plan"): string =>
  `<!doctype html><html><head><title>${title}</title></head>\n<body><script type="text/openui">\n${body}\n</script></body></html>`;
const PLAIN = `root = Stack([intro])\nintro = TextContent("hello")`;
const FORM = `root = Stack([ask])\nask = Form("choice", go, [name])\nname = FormControl("Name", Input("name", "Your name"))\ngo = Buttons([send])\nsend = Button("Send")`;

/** A store in a folder of its own, and a page in it with its first version. */
async function withStore(
  run: (t: {
    store: SessionStore;
    hub: Hub;
    dir: string;
    page(name: string, body?: string): Session;
    status(s: Session): ShellPage["status"] | undefined;
    row(s: Session): ShellPage | undefined;
  }) => Promise<void> | void,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(WORK, "t-"));
  const store = await SessionStore.open(fs.mkdtempSync(path.join(dir, "state-")));
  try {
    const hub = new Hub(store.db);
    const row = (s: Session): ShellPage | undefined =>
      shellPages(hub, "open", () => false).find((p) => p.copies.some((c) => c.id === s.id));
    await run({
      store,
      hub,
      dir,
      page(name, body = PLAIN) {
        const file = path.join(PAGES, path.basename(dir), `${name}.html`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, html(body, name));
        const s = store.ensure(file);
        recordRevision(store.db, s.id, fs.readFileSync(file, "utf8"), { source: "file" });
        return s;
      },
      row,
      status: (s) => row(s)?.status,
    });
  } finally {
    store.close();
  }
}

const look = (db: DatabaseSync, s: Session, rev: number): void =>
  void db.prepare("UPDATE artifacts SET last_viewed_rev = ? WHERE id = ?").run(rev, s.id);

test("a page asks its reader something: a form, or a button that answers the agent", () => {
  assert.equal(asksReader(FORM), true);
  assert.equal(asksReader(`root = Button("Ship it")`), true);
  assert.equal(asksReader(`root = Button("Ship it", Action([@ToAssistant("Ship it")]))`), true);
  for (const label of ["l", '"a" + "b"', '$x ? "A" : "B"', "f(1, 2)"])
    assert.equal(asksReader(`root = Button(${label})`), true, label);
  assert.equal(asksReader(PLAIN), false);
  assert.equal(
    asksReader(`root = Button("Docs", Action([@OpenUrl("https://example.com")]))`),
    false,
  );
  assert.equal(asksReader(`root = TextContent("a Form(1) and a Button(2) in words")`), false);
  assert.equal(asksReader(`root = TextContent("hi") // don't use Form("x", b, [])`), false);
  assert.equal(asksReader(`root = Stack([ # Form(1)\n  Button("https://a.b #1")])`), true);
});

test("statuses: asks until answered, held, new, changed, notes, quiet; a new version asks again", () =>
  withStore(({ store, hub, page, status, row }) => {
    const { db } = store;
    const ask = page("ask", FORM);
    assert.equal(status(ask), "asks", "a question nobody answered, opened or not");
    look(db, ask, 1);
    assert.equal(status(ask), "asks", "looking is not answering");
    store.addUserBatch(ask, [{ kind: "message", text: "what is this?" }]);
    assert.equal(status(ask), "asks", "nor is a note");
    store.addUserBatch(ask, [{ kind: "action", message: "Send", form: "choice" }], {
      author: "Ana",
      hold: true,
    });
    assert.equal(status(ask), "asks", "nor is a teammate's answer");
    store.discard(ask, null);
    store.addUserBatch(ask, [{ kind: "action", message: "Send" }]);
    assert.equal(status(ask), "notes", "answered: now it waits for the agent");
    recordRevision(db, ask.id, html(FORM.replace("Your name", "Name?")), { source: "patch" });
    assert.equal(status(ask), "asks", "it changed, and asks again");

    const plain = page("plain");
    assert.equal(status(plain), "new");
    look(db, plain, 1);
    assert.equal(status(plain), "quiet");
    recordRevision(db, plain.id, html(PLAIN.replace("hello", "two")), { source: "patch" });
    recordRevision(db, plain.id, html(PLAIN.replace("hello", "three")), { source: "patch" });
    assert.deepEqual([status(plain), row(plain)?.versions], ["changed", 2]);
    store.addUserBatch(plain, [{ kind: "message", text: "from Ana" }], {
      author: "Ana",
      hold: true,
    });
    assert.deepEqual([status(plain), row(plain)?.held], ["held", 1]);
    look(db, plain, 3);
    store.release(
      plain,
      store.heldEntries(plain).map((e) => e.id),
    );
    assert.deepEqual([status(plain), row(plain)?.unanswered], ["notes", 1]);
    fs.rmSync(ask.file);
    assert.equal(row(ask)?.copies[0].missing, true);
    assert.notEqual(status(ask), "asks", "a page that is gone asks nothing");
    assert.deepEqual(
      shellPages(hub, "open", (id) => id === plain.id)
        .map((p) => p.listening)
        .sort(),
      [false, true],
    );
  }));

test("an upgrade from 0.46.0 puts nothing new at the top: only pages made or changed after it ask or are new", async () => {
  const dir = fs.mkdtempSync(path.join(WORK, "up-"));
  const files = ["form", "unopened", "changed", "never"].map((n) => {
    const f = path.join(dir, `${n}.html`);
    fs.writeFileSync(f, html(n === "form" ? FORM : PLAIN, n));
    return f;
  });
  let store = await SessionStore.open(dir);
  const [form, unopened, changed, never] = files.map((f) => store.ensure(f));
  for (const s of [form, unopened, changed])
    recordRevision(store.db, s.id, fs.readFileSync(s.file, "utf8"), { source: "file" });
  look(store.db, changed, 1);
  recordRevision(store.db, changed.id, html(PLAIN.replace("hello", "new")), { source: "patch" });
  // As 0.46.0 leaves the file.
  store.db.exec(
    "DROP INDEX replies_artifact; ALTER TABLE artifacts DROP COLUMN settled_rev; ALTER TABLE artifacts DROP COLUMN chat_project_id; PRAGMA user_version = 28",
  );
  store.close();

  store = await SessionStore.open(dir);
  try {
    const hub = new Hub(store.db);
    const all = (): Record<string, string> =>
      Object.fromEntries(
        shellPages(hub, "open", () => false).map((p) => [path.parse(p.rel_path).name, p.status]),
      );
    assert.equal(store.db.prepare("PRAGMA user_version").get()?.user_version, SCHEMA_VERSION);
    // `never` had no version recorded: 0.46.0 had not opened it since it kept history. Its first one is no news either.
    recordRevision(store.db, never.id, fs.readFileSync(never.file, "utf8"), { source: "open" });
    assert.deepEqual(all(), {
      form: "quiet",
      unopened: "quiet",
      changed: "changed",
      never: "quiet",
    });
    assert.ok(shellPages(hub, "open", () => false).some((p) => p.unopened));
    recordRevision(store.db, form.id, html(FORM.replace("Your name", "Name?"), "form"), {
      source: "patch",
    });
    recordRevision(store.db, unopened.id, html(PLAIN.replace("hello", "x"), "unopened"), {
      source: "patch",
    });
    assert.deepEqual([all().form, all().unopened], ["asks", "new"]);
  } finally {
    store.close();
  }
});

test("last change: a version, a note or a reply; not opening or checking; a version found on opening is as old as its file", () =>
  withStore(({ store, hub, page, row }) => {
    const { db } = store;
    const s = page("dated");
    const at = (ms: number): void => {
      db.prepare("UPDATE revisions SET at = ? WHERE artifact_id = ?").run(ms, s.id);
      db.prepare("UPDATE artifacts SET updated_at = ? WHERE id = ?").run(ms, s.id);
    };
    at(1_000_000);
    // `check` and `open` register the page again.
    hub.register({ id: s.id, file: s.file });
    assert.equal(row(s)?.changed_at, 1_000_000);
    store.addUserBatch(s, [{ kind: "message", text: "hm" }], { at: 2_000_000 });
    assert.equal(row(s)?.changed_at, 2_000_000);

    const found = path.join(path.dirname(s.file), "found.html");
    fs.writeFileSync(found, html(PLAIN, "found"));
    fs.utimesSync(found, 5_000, 5_000);
    const f = store.ensure(found);
    recordRevision(db, f.id, fs.readFileSync(found, "utf8"), { source: "open" });
    assert.equal(row(f)?.changed_at, 5_000_000);
  }));

test("a folder that cannot be read: its page is missing, the rest of the list still loads", (t) =>
  withStore(({ store, hub, dir, page }) => {
    const locked = path.join(dir, "locked");
    fs.mkdirSync(locked);
    const file = path.join(locked, "p.html");
    fs.writeFileSync(file, html(PLAIN));
    const s = store.ensure(file);
    page("open");
    fs.chmodSync(locked, 0);
    try {
      if (fs.existsSync(file)) return t.skip("this user or system ignores folder permissions");
      const copies = hub.list().flatMap((p) => p.copies);
      assert.equal(copies.find((c) => c.id === s.id)?.missing, true);
      assert.equal(copies.length, 2);
    } finally {
      fs.chmodSync(locked, 0o700);
    }
  }));

test("a page's project: where the owner moved it, else its own repository, else its chat's, else none; no temporary folder", () =>
  withStore(({ store, hub, dir, page, row }) => {
    const { db } = store;
    const repo = (name: string): string => {
      const root = path.join(dir, name);
      fs.mkdirSync(path.join(root, ".git"), { recursive: true });
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      return root;
    };
    const chat = (s: Session, id: string, cwd: string): void => {
      registerSession(
        db,
        { harness: "omp", sessionId: id, cwd },
        { artifactIds: [s.id], action: "patch", at: Date.now() },
      );
      fileByChat(db, s.id);
    };
    const shop = repo("shop");
    const a = page("a");
    assert.equal(row(a)?.project, null);
    chat(a, "one", path.join(shop, "src"));
    assert.equal(row(a)?.project, "shop", "the repository its chat works in");
    assert.equal(row(a)?.access_project_id, null, "which lets no teammate in");
    chat(a, "two", repo("blog"));
    assert.equal(row(a)?.project, "shop", "decided once");
    assert.deepEqual(
      [row(a)?.made_by?.folder, row(a)?.chat?.folder],
      ["src", "blog"],
      "the chat that made it, and the one that wrote it last",
    );
    const b = page("b");
    chat(b, "three", fs.mkdtempSync(path.join(PAGES, "tmp-")));
    assert.equal(row(b)?.project, null, "a temporary folder is no project");

    const own = store.ensure(path.join(repo("own"), "p.html"));
    fs.writeFileSync(own.file, html(PLAIN));
    chat(own, "four", shop);
    assert.equal(row(own)?.project, "own", "its own repository first");

    const names = new Map(
      (db.prepare("SELECT id, name FROM projects").all() as { id: string; name: string }[]).map(
        (p) => [p.name, p.id],
      ),
    );
    hub.movePage(a.id, { project: null });
    assert.equal(row(a)?.project, null, "No project is a choice");
    hub.movePage(a.id, { project: names.get("own")! });
    assert.equal(row(a)?.project, "own");
    hub.movePage(a.id, null);
    assert.equal(row(a)?.project, "shop");
    mergeProjects(db, names.get("own")!, names.get("shop")!);
    assert.equal(row(a)?.project, "own", "a merged project's pages go along");

    const tools = repo("tools");
    const c = page("c");
    chat(c, "five", tools);
    assert.equal(row(c)?.project, "tools");
    const two = repo("two");
    const kept = page("kept");
    chat(kept, "six", two);
    chat(kept, "seven", repo("news"));
    const id = (name: string): string =>
      String(db.prepare("SELECT id FROM projects WHERE name = ?").get(name)?.id);
    mergeProjects(db, id("tools"), id("two"));
    fs.rmSync(two, { recursive: true });
    addRoot(db, tools, "kit", { yes: true });
    assert.equal(row(c)?.project, "kit", "its chat's folder went to another project");
    assert.equal(row(kept)?.project, "tools", "a chat whose folder is gone stays");
  }));

test("search finds a page by its chat's name, after the pages whose title matches", () =>
  withStore(({ store, hub, page }) => {
    const [one, two] = [page("one"), page("two rockets")];
    registerSession(
      store.db,
      { harness: "omp", sessionId: "s" },
      { artifactIds: [one.id], action: "patch", at: 1 },
    );
    store.db.prepare("UPDATE agent_sessions SET title = 'Fix the rockets'").run();
    assert.deepEqual(
      shellSearch(hub, "ROCKETS", () => false).pages.map((p) => p.open_id),
      [two.id, one.id],
    );
  }));

test("500 pages are listed in under 150 ms", async () => {
  const dir = fs.mkdtempSync(path.join(WORK, "many-"));
  const db = await openDatabase(path.join(dir, "hub.db"));
  try {
    const now = Date.now();
    db.exec("BEGIN");
    for (let i = 0; i < 500; i++) {
      const id = i.toString(16).padStart(12, "0");
      db.prepare(
        "INSERT INTO artifacts (id, file, project, title, created_at, updated_at, reviewed, last_viewed_rev) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
      ).run(id, path.join(dir, `page-${i}.html`), dir, `Page ${i}`, now, now, i % 3 ? 0 : 1);
      for (let rev = 1; rev <= 3; rev++)
        db.prepare(
          "INSERT INTO revisions (artifact_id, rev, at, source, program, program_sha) VALUES (?, ?, ?, 'patch', ?, '')",
        ).run(id, rev, now - i * 1000 + rev, FORM);
      for (let n = 0; n < 2; n++)
        db.prepare(
          "INSERT INTO items (id, artifact_id, entry_id, at, kind, text, status, data) VALUES (?, ?, ?, ?, 'message', 'x', ?, '{}')",
        ).run(`${id}-${n}`, id, `e${id}-${n}`, now - n, i % 4 ? "addressed" : "open");
    }
    db.exec("COMMIT");
    const hub = new Hub(db);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      assert.equal(shellPages(hub, "open", () => false).length, 500);
      best = Math.min(best, performance.now() - start);
    }
    assert.ok(best < 150, `took ${best.toFixed(1)} ms`);
  } finally {
    db.close();
  }
});

test("Move to project… offers the project a page is only shown in, and the one it only gives access to", () => {
  const at = (project_id: string | null, access_project_id: string | null): unknown[] =>
    moveItem({ project_id, access_project_id } as ShellPage, {} as PageIO, [
      { id: "shop", name: "shop" },
    ])
      .choices!.filter((c) => c.project !== "new")
      .map((c) => c.current);
  assert.deepEqual(at("shop", "shop"), [true, false]);
  assert.deepEqual(at(null, null), [false, true]);
  assert.deepEqual(at("shop", null), [false, false], "its chat's project: no teammate gets in yet");
  assert.deepEqual(at(null, "tmp"), [false, false], "a temporary repository still lets them in");
});

test("search matches an untitled chat by the name its reader sees", () =>
  withStore(({ store, hub, page }) => {
    const s = page("plain");
    registerSession(
      store.db,
      { harness: "copilot", sessionId: "c" },
      { artifactIds: [s.id], action: "open", at: Date.UTC(2025, 11, 26, 23, 30) },
    );
    const found = (q: string, zone: string): number =>
      shellSearch(hub, q, () => false, zone).pages.length;
    assert.equal(found("chat, 26 Dec 2025 23:30", "UTC"), 1);
    assert.equal(found("chat, 27 dec 2025 05:00", "Asia/Kolkata"), 1);
    assert.equal(found("26 Dec", "Asia/Kolkata"), 0);
  }));

test("a new project's name is its own; one that comes back takes the name it had", () =>
  withStore(({ store: { db } }) => {
    newProject(db, "docs");
    assert.throws(() => newProject(db, "Docs"), /already/);
    assert.throws(() => newProject(db, "x".repeat(81)), /80/);
    const id = "0123456789ab";
    assert.equal(newProject(db, "Docs", id), id);
    assert.throws(() => newProject(db, "docs", "ba9876543210"), /already/);
    assert.equal(newProject(db, "x".repeat(90), "ba9876543210"), "ba9876543210");
  }));
