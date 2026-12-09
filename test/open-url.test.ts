// What `openUrl` runs to open a link, read without running it. A link can come from another machine
// (`cloud login` opens the one the sign-in service answers with), so no shell may read it and only
// http(s) links are opened. On Windows `cmd /c start "" <link>` cut the link at `&` and ran the rest.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { browserCommand, openUrl } from "../src/cli/client.ts";
import type { BrowserCommand } from "../src/cli/client.ts";

const PLATFORMS = ["win32", "darwin", "linux"] as const;
const WIN: NodeJS.ProcessEnv = { SystemRoot: "C:\\Windows" };

/** Programs that read their arguments as a command line of their own. */
const SHELL = /^(cmd|powershell|pwsh|sh|bash|wscript|cscript|mshta)(\.exe)?$/i;

/** The link with everything cmd.exe reads as syntax: it wrote the probe file when `start` opened it. */
const HOSTILE = "http://127.0.0.1:9/?a=1&echo.injected-%OS%>%TEMP%\\austere-openurl-probe.txt";

function command(target: string, platform: NodeJS.Platform): BrowserCommand {
  const run = browserCommand(target, platform, WIN);
  assert.ok(run, `${platform} opens ${target}`);
  return run;
}

test("Windows: the link is one whole argument to the URL handler, and no shell reads it", () => {
  const links = [
    HOSTILE,
    "http://127.0.0.1:9/?a=1&b=2",
    "http://127.0.0.1:9/?a=1|more",
    "http://127.0.0.1:9/?a=^1&&calc",
    "https://example.com/device?user_code=ABCD-EFGH&next=%2Fhub",
  ];
  for (const link of links) {
    const { cmd, args } = command(link, "win32");
    assert.doesNotMatch(path.win32.basename(cmd), SHELL, `${link} goes to ${cmd}`);
    assert.equal(args.includes("/c"), false, `${link}: no /c`);
    assert.equal(args.includes("start"), false, `${link}: no start`);
    assert.equal(args.at(-1), new URL(link).href, "the link is the last argument, whole");
  }
  assert.deepEqual(command(HOSTILE, "win32"), {
    cmd: "C:\\Windows\\System32\\rundll32.exe",
    args: [
      "url.dll,FileProtocolHandler",
      "http://127.0.0.1:9/?a=1&echo.injected-%OS%%3E%TEMP%\\austere-openurl-probe.txt",
    ],
  });
});

test("Windows: rundll32 is named by its full path, so a program of that name in the working directory is not run", () => {
  const cmdFor = (env: NodeJS.ProcessEnv): string | undefined =>
    browserCommand("http://127.0.0.1:9/", "win32", env)?.cmd;
  assert.equal(cmdFor({ SystemRoot: "D:\\WINNT" }), "D:\\WINNT\\System32\\rundll32.exe");
  assert.equal(cmdFor({ windir: "D:\\WINNT" }), "D:\\WINNT\\System32\\rundll32.exe");
  assert.equal(cmdFor({}), "C:\\Windows\\System32\\rundll32.exe");
});

test("every platform: the single-use login link and a link with several parameters stay whole", () => {
  const login = "http://127.0.0.1:4388/s/ab12cd?login=Zm9v-YmFy_1&part=intro";
  for (const platform of PLATFORMS) {
    const { args } = command(login, platform);
    assert.equal(args.at(-1), login, platform);
    assert.equal(args.filter((a) => a.includes("login=")).length, 1, platform);
  }
  assert.deepEqual(command(login, "darwin"), { cmd: "open", args: [login] });
  assert.deepEqual(command(login, "linux"), { cmd: "xdg-open", args: [login] });
});

test("only http(s) links are opened: a file, a path, an option or another app's scheme starts nothing", () => {
  const refused = [
    "file:///C:/Windows/System32/calc.exe",
    "C:\\Windows\\System32\\calc.exe",
    "\\\\host\\share\\run.exe",
    "ms-settings:display",
    "javascript:alert(1)",
    "mailto:someone@example.com",
    "-aCalculator",
    "--help",
    "/hub",
    "//example.com/x",
    "example.com/x",
    "not a url",
    "http://",
    "",
    // The one place the parser keeps a quote: Node would quote the argument, and the handler would get the quotes.
    'http://a"b/',
  ];
  for (const platform of PLATFORMS)
    for (const target of refused)
      assert.equal(browserCommand(target, platform, WIN), null, `${platform}: ${target}`);
});

test("spaces, quotes and line breaks never reach the command line", () => {
  const cases: [string, string][] = [
    [
      'http://example.com/a b?q="x y"&r=1#f "g"',
      "http://example.com/a%20b?q=%22x%20y%22&r=1#f%20%22g%22",
    ],
    [" https://example.com/x\n", "https://example.com/x"],
    ["http://example.com/\tx\r\ny", "http://example.com/xy"],
    ["HTTP://EXAMPLE.com", "http://example.com/"],
  ];
  for (const platform of PLATFORMS)
    for (const [target, href] of cases) {
      const { args } = command(target, platform);
      assert.equal(args.at(-1), href, platform);
      for (const a of args) assert.doesNotMatch(a, /[\s"]/, `${platform}: ${a}`);
    }
});

test("openUrl starts nothing for a link it refuses", () => {
  assert.equal(openUrl("austere-axi-test:refused"), false);
  assert.equal(openUrl(""), false);
});
