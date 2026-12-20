// Run in Terminal on a card's step: the owner's terminal on the server's computer shows
// the command and runs it only after Return, and its exit status and last lines come back to the card's thread.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  MAX_OUTPUT_LINES,
  cardSteps,
  claimFinished,
  plainOutput,
  stepsAllRan,
  takeFinished,
  terminalLauncher,
  writeRun,
} from "../src/cli/card-terminal.ts";
import { systemProgram } from "../src/cli/programs.ts";
import type { CardsResponse, HubCard } from "../src/shared/hub-api.ts";
import { waitForHealth } from "./health.ts";
import { ownerHeaders } from "./owner.ts";
import { freePort } from "./port.ts";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "austere-terminal-")));
const windows = process.platform === "win32";
let server: ChildProcess | undefined;

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
  fs.rmSync(TMP, { recursive: true, force: true });
});

/** The wrapper a terminal would run, with `keys` as what is typed in it. */
function runWrapper(command: string, keys: string) {
  const state = fs.mkdtempSync(path.join(TMP, "run-"));
  const { script } = writeRun(state, { card: "c", version: 1, command, step: 1 });
  const shell = windows
    ? { file: systemProgram("powershell.exe"), args: ["-NoProfile", "-ExecutionPolicy", "Bypass"] }
    : { file: "/bin/sh", args: [] };
  // Elsewhere the keys come down a pipe from cat: Node's own input is a socket, which macOS's script(1) refuses.
  const argv = windows ? [...shell.args, "-File", script] : ["-c", 'cat | /bin/sh "$0"', script];
  const r = spawnSync(shell.file, argv, {
    input: keys,
    encoding: "utf8",
    env: { ...process.env, SHELL: "/bin/sh", HOME: TMP },
    timeout: 60_000,
  });
  return { screen: r.stdout + r.stderr, finished: takeFinished(state) };
}

test("the wrapper shows the command and runs it only after Return", () => {
  const marker = path.join(TMP, "marker");
  const command = `echo ran > "${marker}"`;

  const closed = runWrapper(command, "");
  assert.ok(closed.screen.includes(command), closed.screen);
  assert.equal(fs.existsSync(marker), false, "no Return, nothing runs");
  assert.deepEqual(closed.finished, []);

  // A space or tab and Return is not the bare Return the prompt asks for.
  const blank = runWrapper(command, " \t\n\n");
  assert.equal(fs.existsSync(marker), false, blank.screen);
  assert.deepEqual(blank.finished, []);

  // Declining with n is not agreeing.
  const declined = runWrapper(command, "n\n\n");
  assert.equal(fs.existsSync(marker), false, declined.screen);
  assert.deepEqual(declined.finished, []);

  const pressed = runWrapper(command, "\n\n");
  assert.equal(fs.existsSync(marker), true, pressed.screen);
  assert.equal(pressed.finished[0]?.status, 0);
});

// A real terminal: a Return typed after the prompt runs the command. The pipe tests above have no terminal to put back.
const hasScript =
  !windows && process.platform === "linux" && spawnSync("script", ["--version"]).status === 0;
test(
  "on a real terminal the wrapper waits at the prompt and runs after the Return typed there",
  { skip: !hasScript && "needs script(1) on Linux" },
  () => {
    const marker = path.join(TMP, "pty-marker");
    fs.rmSync(marker, { force: true });
    const state = fs.mkdtempSync(path.join(TMP, "run-"));
    const { script } = writeRun(state, {
      card: "c",
      version: 1,
      command: `echo ran > "${marker}"`,
      step: 1,
    });
    // The first Return comes after the wrapper has thrown away type-ahead, as a person's would.
    const r = spawnSync(
      "sh",
      ["-c", `(sleep 2; echo; sleep 4; echo) | script -qec "$0" /dev/null`, script],
      {
        encoding: "utf8",
        env: { ...process.env, SHELL: "/bin/sh", HOME: TMP },
        timeout: 60_000,
      },
    );
    assert.equal(fs.existsSync(marker), true, r.stdout + r.stderr);
    assert.equal(takeFinished(state)[0]?.status, 0);
  },
);

test("the wrapper stops at the first line that fails and hands back its status and output", () => {
  const { screen, finished } = runWrapper(
    "echo first-line\ngit --no-such-option\necho second-line",
    "\n\n",
  );
  assert.equal(finished.length, 1, screen);
  assert.notEqual(finished[0].status, 0);
  assert.match(finished[0].output, /first-line/);
  assert.match(finished[0].output, /no-such-option/);
  // The command itself is printed before the run, so only the output says what ran.
  assert.doesNotMatch(finished[0].output, /second-line/);
});

test("a pipe with a failing part is a failure", { skip: windows && "sh pipes" }, () => {
  const { screen, finished } = runWrapper("false | cat\necho second-line", "\n\n");
  assert.equal(finished.length, 1, screen);
  assert.notEqual(finished[0].status, 0);
  assert.doesNotMatch(finished[0].output, /second-line/);
});

test("output comes back as the last 200 lines of plain text", () => {
  const log = [
    "Script started on 2026-12-16 [COMMAND=x]",
    ...Array.from({ length: 250 }, (_, i) => `line ${i + 1}\r`),
    "\x1b[32mgreen\x1b[0m \x1b]0;title\x07done",
    "10%\r55%\r100%\r",
    "",
    "Script done on 2026-12-16 [COMMAND_EXIT_CODE=0]",
    "",
  ].join("\n");
  const lines = plainOutput(log).split("\n");
  assert.equal(lines.length, MAX_OUTPUT_LINES);
  assert.equal(lines[0], "line 53");
  assert.deepEqual(lines.slice(-2), ["green done", "100%"]);
});

test("a very long log is cleaned in linear time, with its unterminated or blank-heavy parts intact", () => {
  const start = Date.now();
  // Quadratic before: a regex retried every ESC ] opener against the rest of the log.
  const openers = plainOutput("\x1b]".repeat(131_072) + "\nlast line\n");
  const blanks = plainOutput("\n".repeat(1_000_000) + "last line\n");
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
  assert.match(openers, /last line$/);
  assert.equal(blanks, "last line");
  // Terminated by BEL or by ESC \\, whichever ends first; an opener with no end is left to the rest of the cleaning.
  assert.equal(plainOutput("a\x1b]0;t\x07b\x1b]2;u\x1b\\c\n"), "abc");
  assert.equal(plainOutput("a\x1b]0;t\x1b\\b\x07c\n"), "abc");
  assert.equal(plainOutput("a\x1b]0;no end\n"), "a0;no end");
});

test("a result is claimed only when asked for, so runs still waiting survive a stop", () => {
  const state = fs.mkdtempSync(path.join(TMP, "run-"));
  const dirs = [1, 2].map(
    (step) => writeRun(state, { card: "c", version: 1, command: "true", step }).dir,
  );
  for (const dir of dirs) fs.writeFileSync(path.join(dir, "status"), "0");
  const claimed = claimFinished(state);
  assert.equal(claimed.next().value?.status, 0);
  // The generator is stopped here, as a server that shut down would be.
  const left = dirs.filter((d) => fs.existsSync(path.join(d, "status")));
  assert.equal(left.length, 1);
  assert.equal(takeFinished(state).length, 1);
});

test("a card's steps all ran only when it shows some, they differ, and it asks nothing else", () => {
  const body = (...commands: string[]) =>
    `root = Stack([steps])\nsteps = YourSteps([${commands.map((_, i) => `s${i}`).join(", ")}])\n` +
    commands.map((c, i) => `s${i} = YourStep("Step", ${JSON.stringify(c)})`).join("\n");
  assert.equal(stepsAllRan(body("echo a", "echo b"), new Set(["echo a", "echo b"])), true);
  assert.equal(stepsAllRan(body("echo a", "echo b"), new Set(["echo a"])), false);
  assert.equal(stepsAllRan(body("echo a", "echo a"), new Set(["echo a"])), false);
  // A replaced body with no step had nothing run for it.
  assert.equal(stepsAllRan("root = Stack([])", new Set(["echo a"])), false);
});

test("a card's commands are read as they are shown, with whether it asks anything else", () => {
  const body = `root = Stack([steps])
steps = YourSteps([install, "Press Done."])
install = YourStep("Install", "$ echo \\"a </b>\\"")`;
  assert.deepEqual(cardSteps(body), {
    steps: [
      { step: 1, command: 'echo "a </b>"' },
      { step: 2, command: "" },
    ],
    asks: false,
  });
  const form = `root = Stack([steps, pick])
steps = YourSteps([install])
install = YourStep("Install", "true")
pick = Select("os", [SelectItem("mac", "Mac")])`;
  assert.equal(cardSteps(form).asks, true);
});

test("the owner's terminal: $TERMINAL first, then the desktop's, and none without a screen", () => {
  const bin = fs.mkdtempSync(path.join(TMP, "bin-"));
  for (const name of ["x-terminal-emulator", "gnome-terminal", "kitty"])
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\n", { mode: 0o755 });
  const linux = (env: Record<string, string>) =>
    terminalLauncher("linux", { PATH: bin, ...env })?.("/run.sh");
  if (!windows) {
    assert.deepEqual(linux({ DISPLAY: ":0" }), {
      file: path.join(bin, "x-terminal-emulator"),
      args: ["-e", "/run.sh"],
    });
    assert.deepEqual(linux({ TERMINAL: "kitty -1" }), {
      file: path.join(bin, "kitty"),
      args: ["-1", "/run.sh"],
    });
    fs.rmSync(path.join(bin, "x-terminal-emulator"));
    assert.deepEqual(linux({ WAYLAND_DISPLAY: "wayland-0" })?.args, ["--", "/run.sh"]);
    assert.equal(linux({}), undefined);
  }
  assert.deepEqual(terminalLauncher("darwin", {})?.("/run.command"), {
    file: "/usr/bin/open",
    args: ["/run.command"],
  });
});

// The server's side, with a stand-in for $TERMINAL that types Return into the wrapper: only Linux takes $TERMINAL.
test(
  "Run in Terminal: the owner on this computer only, and exit status 0 answers Done",
  { skip: process.platform !== "linux" && "the stand-in terminal is $TERMINAL, Linux only" },
  async () => {
    const state = fs.mkdtempSync(path.join(TMP, "state-"));
    const terminal = path.join(TMP, "terminal.sh");
    fs.writeFileSync(
      terminal,
      // While the `hold` file is there, the owner has not pressed Return yet.
      `#!/bin/sh\necho "$2" >>"${TMP}/opened"\n(while [ -e "${TMP}/hold" ]; do sleep 0.1; done; printf '\\n\\n' | /bin/sh "$2") >/dev/null 2>&1 &\n`,
      { mode: 0o755 },
    );
    const port = await freePort();
    const env = {
      ...process.env,
      AUSTERE_AXI_STATE_DIR: state,
      AUSTERE_AXI_PORT: String(port),
      AUSTERE_AXI_NO_TAILSCALE: "1",
      AUSTERE_AXI_NO_OPEN: "1",
      AUSTERE_AXI_FORMAT: "json",
      OPENUI_TELEMETRY_DISABLED: "1",
      CLAUDE_CONFIG_DIR: path.join(state, "claude"),
      TERMINAL: terminal,
      SHELL: "/bin/sh",
      HOME: TMP,
    };
    server = spawn(
      process.execPath,
      ["src/cli/main.ts", "server", "--port", String(port), "--also-listen", "127.0.0.2"],
      { env, stdio: ["ignore", "ignore", "pipe"] },
    );
    await waitForHealth(port, server);

    const one = (command: string) =>
      `root = Stack([steps])\nsteps = YourSteps([one])\none = YourStep("Run it", ${JSON.stringify(command)})\n`;
    const post = (title: string, command: string) => postBody(title, one(command));
    const postBody = (title: string, program: string, more: string[] = []) => {
      const r = spawnSync(
        process.execPath,
        // prettier-ignore
        ["src/cli/main.ts", "card", "post", "--title", title, "--action", "Done", "--action", "Not now", "--body", "-", ...more],
        { env, input: program, encoding: "utf8" },
      );
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return (JSON.parse(r.stdout) as { id: string }).id;
    };

    const call = (
      method: string,
      route: string,
      opts: { body?: object; headers?: http.OutgoingHttpHeaders; host?: string } = {},
    ) => {
      const { promise, resolve, reject } = Promise.withResolvers<{
        status: number;
        data: string;
      }>();
      const host = opts.host ?? "127.0.0.1";
      const req = http.request(
        {
          host,
          port,
          method,
          path: route,
          headers: {
            host: `${host}:${port}`,
            origin: `http://${host}:${port}`,
            ...ownerHeaders(state),
            "content-type": "application/json",
            ...opts.headers,
          },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => resolve({ status: res.statusCode!, data }));
        },
      );
      req.on("error", reject);
      req.end(opts.body ? JSON.stringify(opts.body) : undefined);
      return promise;
    };
    const card = async (id: string): Promise<HubCard> =>
      (JSON.parse((await call("GET", "/hub/api/cards")).data) as CardsResponse).groups
        .flatMap((g) => g.cards)
        .find((c) => c.id === id)!;
    const opened = () =>
      fs.existsSync(path.join(TMP, "opened"))
        ? fs.readFileSync(path.join(TMP, "opened"), "utf8").trim().split("\n").length
        : 0;

    const good = post("Good", "echo it-ran");
    const bad = post("Bad", "echo it-broke; exit 7");
    const route = `/hub/api/cards/${good}/terminal`;
    const version = (await card(good)).updated_at;
    const body = { version, command: "echo it-ran" };

    const offered = async (headers?: http.OutgoingHttpHeaders, host?: string) =>
      (await call("GET", "/", { headers, host })).data.includes('"terminal":true');
    assert.equal(await offered(), true);
    assert.equal(await offered({ "x-forwarded-for": "203.0.113.7" }), false, "behind a proxy");
    assert.equal(await offered(undefined, "127.0.0.2"), false, "not the loopback listener");

    const refused: [string, number, Parameters<typeof call>[2]][] = [
      ["a foreign Origin", 403, { body, headers: { origin: "http://evil.example" } }],
      ["no Origin", 403, { body, headers: { origin: undefined } }],
      ["not the owner", 403, { body, headers: { cookie: "" } }],
      ["behind a proxy", 403, { body, headers: { "x-forwarded-for": "203.0.113.7" } }],
      ["another listener", 403, { body, host: "127.0.0.2" }],
      ["an older version", 409, { body: { ...body, version: version - 1 } }],
      ["a command the card does not show", 409, { body: { version, command: "echo other" } }],
    ];
    for (const [what, status, opts] of refused) {
      // http.request refuses an undefined header value: a case without Origin sends none.
      if (opts!.headers && opts!.headers.origin === undefined && "origin" in opts!.headers) {
        const r = await fetch(`http://127.0.0.1:${port}${route}`, {
          method: "POST",
          headers: ownerHeaders(state),
          body: JSON.stringify(body),
        });
        assert.equal(r.status, status, what);
        continue;
      }
      assert.equal((await call("POST", route, opts)).status, status, what);
    }
    assert.equal(opened(), 0, "a refused request opens nothing");

    assert.equal((await call("POST", route, { body })).status, 200);
    assert.equal(
      (
        await call("POST", `/hub/api/cards/${bad}/terminal`, {
          body: { version: (await card(bad)).updated_at, command: "echo it-broke; exit 7" },
        })
      ).status,
      200,
    );
    const settled = async (id: string) => {
      const until = Date.now() + 20_000;
      for (;;) {
        const c = await card(id);
        if (c.thread.length && (c.answer || c.thread[0].text.includes("failed"))) return c;
        assert.ok(Date.now() < until, `no result for ${id}`);
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    const done = await settled(good);
    assert.deepEqual(
      done.thread.map((m) => [m.who, m.text]),
      [["terminal", "Step 1 done: exit status 0\nit-ran"]],
    );
    assert.equal(`${done.state} ${done.answer?.action}`, "sent Done");
    const failed = await settled(bad);
    assert.equal(failed.thread[0].text, "Step 1 failed: exit status 7\nit-broke");
    assert.equal(`${failed.state} ${failed.answer}`, "open null", "a failure answers nothing");
    assert.equal(done.answer?.ran_on, version);

    // A run that succeeds still leaves these for the owner to answer.
    const two = (second: string) =>
      `root = Stack([steps])\nsteps = YourSteps([one, two])\none = YourStep("Run it", "true")\ntwo = ${second}\n`;
    const left: [string, string][] = [
      ["a step to do by hand", two('"Press the button."')],
      ["a step not run yet", two('YourStep("And this", "echo later")')],
      ["the same command twice", two('YourStep("On the other computer", "true")')],
      [
        "a question",
        `${one("true").replace("[steps]", "[steps, pick]")}pick = Select("os", [SelectItem("mac", "Mac")])\n`,
      ],
    ];
    const run = async (id: string) => {
      const c = await card(id);
      const r = await call("POST", `/hub/api/cards/${id}/terminal`, {
        body: { version: c.updated_at, command: "true" },
      });
      assert.equal(r.status, 200, r.data);
    };
    const reported = async (id: string) => {
      const until = Date.now() + 20_000;
      for (;;) {
        const c = await card(id);
        if (c.thread.length) return c;
        assert.ok(Date.now() < until, `no result for ${id}`);
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    for (const [what, program] of left) {
      const id = postBody(what, program);
      await run(id);
      const c = await reported(id);
      assert.equal(c.thread[0].text, "Step 1 done: exit status 0", what);
      assert.equal(`${c.state} ${c.answer}`, "open null", what);
    }
    // Posted again between the click and Return: the result is of the old question.
    const hold = path.join(TMP, "hold");
    fs.writeFileSync(hold, "");
    const again = postBody("Again", one("true"), ["--task", "again"]);
    await run(again);
    assert.equal(postBody("Again, asked anew", one("true"), ["--task", "again"]), again);
    fs.rmSync(hold);
    const reposted = await reported(again);
    assert.equal(`${reposted.state} ${reposted.answer}`, "open null", "posted again");
  },
);
