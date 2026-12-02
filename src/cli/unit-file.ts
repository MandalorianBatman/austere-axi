// What a unit `server install` replaces runs with, read out of its text: a systemd unit (the
// one it wrote, or one the owner wrote by hand), a launchd agent, or on Windows the launcher
// the scheduled task runs and a task's XML. Text in, settings out; service.ts does the file and
// service manager work.

/** The variables the unit `server install` writes sets itself, from its options. */
const MANAGED_ENV: Record<string, true> = {
  AUSTERE_AXI_LINK_URL: true,
  AUSTERE_AXI_STATE_DIR: true,
  AUSTERE_AXI_PORT: true,
};

/** Settings a drop-in carries over to the new unit, by section. Everything else is the new unit's own. */
const KEPT_KEYS: Record<string, Record<string, true>> = {
  Unit: { After: true, Wants: true, Requires: true },
  Service: { Environment: true, EnvironmentFile: true, ExecStartPre: true, ExecStartPost: true },
};

/** One assignment of a systemd unit. */
interface Assignment {
  section: string;
  key: string;
  value: string;
  /** The line as written, trimmed (continuation lines joined). */
  raw: string;
}

/** A line the new unit carries over, in its section. */
export interface KeptLine {
  section: "Unit" | "Service";
  line: string;
}

/** What a unit runs with. Null: the unit does not say (the server's default applies). */
export interface UnitSettings {
  /** The script node runs (the CLI), with systemd's `%%` and `$$` undone; specifiers such as `%h` are left as written. */
  cli: string | null;
  /** The node the unit runs the CLI with, as written, or null. */
  node: string | null;
  port: number | null;
  stateDir: string | null;
  linkUrl: string | null;
  /** Lines the new unit keeps: in a drop-in for systemd, in the agent's environment for launchd. */
  kept: KeptLine[];
  /** Other lines, as written; the caller leaves out those the new unit has too. */
  other: string[];
}

/** The assignments of a systemd unit, in order. Comments and blank lines are left out; a trailing `\` joins the next line. */
function assignments(text: string): Assignment[] {
  const out: Assignment[] = [];
  const lines = text.split(/\r?\n/);
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    while (line.endsWith("\\") && i + 1 < lines.length) line = `${line.slice(0, -1)} ${lines[++i]}`;
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith(";")) continue;
    const head = /^\[(.+)\]$/.exec(t);
    if (head) {
      section = head[1];
      continue;
    }
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    out.push({ section, key: t.slice(0, eq).trim(), value: t.slice(eq + 1).trim(), raw: t });
  }
  return out;
}

/** A value split into words the way systemd splits ExecStart= and Environment=: spaces, with quotes grouping. */
function words(value: string): { raw: string; text: string }[] {
  const out: { raw: string; text: string }[] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /\s/.test(value[i])) i++;
    if (i >= value.length) break;
    const start = i;
    let text = "";
    while (i < value.length && !/\s/.test(value[i])) {
      const q = value[i];
      if (q === '"' || q === "'") {
        i++;
        while (i < value.length && value[i] !== q) {
          if (value[i] === "\\" && i + 1 < value.length) i++;
          text += value[i++];
        }
        i++;
      } else {
        if (q === "\\" && i + 1 < value.length) i++;
        text += value[i++];
      }
    }
    out.push({ raw: value.slice(start, i), text });
  }
  return out;
}

/** Where node is in a command: the word that is `node` (or `nodejs`), or -1. */
const nodeIndex = (argv: string[]): number =>
  argv.findIndex((a) => /(^|[\\/])(node|nodejs)(\.exe)?$/i.test(a));

/** The script a command runs with node: the word after `node` (or `nodejs`), or null. */
function scriptOf(argv: string[]): string | null {
  const i = nodeIndex(argv);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

const portOf = (s: string | undefined): number | null => {
  const n = Number(s);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
};

/** The port a command line names, as the CLI reads it: `--port n` or `--port=n`. */
function portArg(argv: string[]): number | null {
  const i = argv.indexOf("--port");
  return portOf(
    i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith("--port="))?.slice("--port=".length),
  );
}

/** What a systemd unit runs with, and what of it a drop-in keeps. */
export function systemdSettings(text: string): UnitSettings {
  const env = new Map<string, string>();
  const kept: KeptLine[] = [];
  const other: string[] = [];
  let argv: string[] = [];
  for (const a of assignments(text)) {
    if (a.section === "Service" && a.key === "ExecStart") {
      // A prefix such as `-` or `@` changes how systemd runs it, not what.
      // systemd's escapes for a literal `%` and `$`, undone.
      argv = words(a.value.replace(/^[-@:+!]+/, "")).map((w) =>
        w.text.replace(/%%/g, "%").replace(/\$\$/g, "$"),
      );
      continue;
    }
    if (a.section === "Service" && a.key === "Environment") {
      // The new unit sets its own variables; the rest of the line is kept, as written.
      const rest: string[] = [];
      for (const w of words(a.value)) {
        const eq = w.text.indexOf("=");
        const name = eq > 0 ? w.text.slice(0, eq) : w.text;
        if (MANAGED_ENV[name] === true) env.set(name, w.text.slice(eq + 1));
        else rest.push(w.raw);
      }
      if (rest.length) kept.push({ section: "Service", line: `Environment=${rest.join(" ")}` });
      continue;
    }
    if (a.section === "Unit" && a.key === "Description") continue;
    if (KEPT_KEYS[a.section]?.[a.key] === true)
      kept.push({ section: a.section as KeptLine["section"], line: a.raw });
    else other.push(a.raw);
  }
  return {
    cli: scriptOf(argv),
    node: argv[nodeIndex(argv)] ?? null,
    port: portArg(argv) ?? portOf(env.get("AUSTERE_AXI_PORT")),
    stateDir: env.get("AUSTERE_AXI_STATE_DIR") || null,
    linkUrl: env.get("AUSTERE_AXI_LINK_URL") || null,
    kept,
    other,
  };
}

const unxml = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** What a launchd agent runs with; the variables it sets besides the managed ones are kept. */
export function launchdSettings(text: string): UnitSettings {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] ?? "";
  const argv = [...array.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unxml(m[1]));
  const dict = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] ?? "";
  return settingsOf(
    argv,
    [...dict.matchAll(/<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/g)].map((m) => [
      unxml(m[1]),
      unxml(m[2]),
    ]),
  );
}

/** Settings out of a command and the variables it runs with; the variables besides the managed ones are kept. */
function settingsOf(argv: string[], vars: [string, string][]): UnitSettings {
  const env = new Map<string, string>();
  const kept: KeptLine[] = [];
  for (const [name, value] of vars) {
    if (MANAGED_ENV[name] === true) env.set(name, value);
    else kept.push({ section: "Service", line: `${name}=${value}` });
  }
  return {
    cli: scriptOf(argv),
    node: argv[nodeIndex(argv)] ?? null,
    port: portArg(argv) ?? portOf(env.get("AUSTERE_AXI_PORT")),
    stateDir: env.get("AUSTERE_AXI_STATE_DIR") || null,
    linkUrl: env.get("AUSTERE_AXI_LINK_URL") || null,
    kept,
    other: [],
  };
}

/**
 * A Windows command line split into words as the Microsoft C runtime (2008 and later) splits
 * it: spaces, with double quotes grouping, `""` inside quotes a quote that keeps the quoted run
 * going, and backslashes escaping only a quote that follows them. shell32's CommandLineToArgvW
 * ends the quoted run at `""` instead; the two differ only on quotes, which Windows paths cannot
 * hold.
 */
export function windowsWords(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i++;
    if (i >= line.length) break;
    let word = "";
    let quoted = false;
    while (i < line.length && (quoted || !/\s/.test(line[i]))) {
      if (line[i] === "\\") {
        const start = i;
        while (line[i] === "\\") i++;
        const n = i - start;
        if (line[i] !== '"') word += "\\".repeat(n);
        else {
          word += "\\".repeat(Math.floor(n / 2));
          if (n % 2) {
            word += '"';
            i++;
          }
        }
      } else if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') {
          word += '"';
          i += 2;
        } else {
          quoted = !quoted;
          i++;
        }
      } else word += line[i++];
    }
    out.push(word);
  }
  return out;
}

/** The command a scheduled task's first Exec action runs, as words. */
export function taskCommand(xml: string): string[] {
  return taskCommands(xml)[0] ?? [];
}

/** Every Exec action of a scheduled task, in the order Task Scheduler runs them, as words. */
export function taskCommands(xml: string): string[][] {
  // `<Exec>` may carry attributes (`<Exec id="server">`); `<ExecutionTimeLimit>` is not one.
  return [...xml.matchAll(/<Exec(?:\s[^>]*)?>([\s\S]*?)<\/Exec>/g)]
    .map(([, exec]) => {
      const field = (key: string): string =>
        unxml(new RegExp(`<${key}>([\\s\\S]*?)</${key}>`).exec(exec)?.[1] ?? "").trim();
      // Command is one field, a path with spaces or not, quoted or not.
      const command = field("Command").replace(/"/g, "");
      return command ? [command, ...windowsWords(field("Arguments"))] : [];
    })
    .filter((words) => words.length > 0);
}

/** What a scheduled task runs with, out of its XML: a task has no variables of its own. */
export function taskSettings(xml: string): UnitSettings {
  return settingsOf(taskCommand(xml), []);
}

/** The launcher's settings line: the command it runs, its variables, the log and the state file. */
export interface LauncherConfig {
  argv: string[];
  env: Record<string, string>;
  log: string;
  state: string;
}

const LAUNCHER_CONFIG = /^const config = (\{.*\});\r?$/m;

/** The settings line out of the launcher `server install` writes on Windows, or null. */
export function launcherConfig(text: string): LauncherConfig | null {
  const line = LAUNCHER_CONFIG.exec(text)?.[1];
  if (!line) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const o = parsed as Record<string, unknown>;
  const argv = Array.isArray(o.argv)
    ? o.argv.filter((a): a is string => typeof a === "string")
    : [];
  const env: Record<string, string> = {};
  if (o.env && typeof o.env === "object")
    for (const [k, v] of Object.entries(o.env as Record<string, unknown>))
      if (typeof v === "string") env[k] = v;
  return {
    argv,
    env,
    log: typeof o.log === "string" ? o.log : "",
    state: typeof o.state === "string" ? o.state : "",
  };
}

/** What the Windows launcher runs with; the variables it sets besides the managed ones are kept. */
export function launcherSettings(text: string): UnitSettings {
  const config = launcherConfig(text);
  return settingsOf(config?.argv ?? [], Object.entries(config?.env ?? {}));
}
