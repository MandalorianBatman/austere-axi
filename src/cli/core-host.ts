// Runs the pinned Infinitary core (dist/core, built by scripts/build-core.ts) inside the server:
// what the core asks of its host, and the First mate's on and off.
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { CORE_PROTOCOL_VERSION, isHubCoreChannel } from "../shared/core-channels.ts";
import type { FirstMateStatus } from "../shared/hub-api.ts";
import { cardFrame, type CardFrame, type FrameModule } from "./core-frames.ts";
import { openUrl } from "./client.ts";
import { assetPath } from "./paths.ts";

/** The oldest Node the core runs on; review pages keep the package's own floor. */
export const CORE_NODE_MAJOR = 24;

export interface Core {
  events: { subscribe(sink: (channel: string, payload: unknown) => void): () => void };
  dispatch(channel: string, args: unknown): Promise<unknown>;
  dispose(): Promise<void>;
}

/** The exports of vendor/infinitary/entry.ts this file uses; the built bundle carries no types. */
interface CoreModule extends FrameModule {
  startCore(host: unknown, options: { startedByCommand: boolean }): Promise<Core>;
  PROTOCOL_VERSION: string;
  absentKeychain: unknown;
  createProcessKeychain(options: unknown): unknown;
  createProcessKeychainFile(options: unknown): unknown;
  nativeSecrets(input: unknown): unknown;
  captureLoginPath(): Promise<unknown>;
  findWindowsGit(env: NodeJS.ProcessEnv): Promise<unknown>;
  configureWindowsGit(git: unknown): void;
  memoryPressureStandIn(env: NodeJS.ProcessEnv, packaged: boolean): unknown;
  readResourceMemory(pressure: unknown, gate: unknown): Promise<unknown>;
  threadDiscovery(): () => unknown;
  /** Hands the core the browser sign-ins its bundle cannot load by itself. */
  registerSignIns(): void;
}

export class CoreRefusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface FirstMateOptions {
  stateDir: string;
  /** Where the built core is: dist/core. */
  coreDir?: string;
  nodeVersion?: string;
  log: (event: string, detail: string) => void;
  onPush: (channel: string, payload: unknown) => void;
  onStatus: (status: FirstMateStatus) => void;
}

/** A card picture as a card's body names it. */
const PICTURE = /app-frame:\/\/images\/([A-Za-z0-9_-]+\.(?:png|jpg|webp))/g;

/** How long `stop` waits for the core to put its crew and database away. */
const DISPOSE_MS = 10_000;

export class FirstMate {
  private readonly options: FirstMateOptions;
  private readonly coreDir: string;
  private readonly nodeVersion: string;
  private on = false;
  private state: FirstMateStatus["state"] = "off";
  private reason: string | null = null;
  private core: Core | null = null;
  private module: CoreModule | null = null;
  private unsubscribe: (() => void) | null = null;
  /** Turning on and off run one after another, so a quick off-on never holds two cores. */
  private tail: Promise<void> = Promise.resolve();

  constructor(options: FirstMateOptions) {
    this.options = options;
    this.coreDir = options.coreDir ?? assetPath("core");
    this.nodeVersion = options.nodeVersion ?? process.versions.node;
  }

  status(): FirstMateStatus {
    const ok = Number(this.nodeVersion.split(".")[0]) >= CORE_NODE_MAJOR;
    const unavailable = this.unavailable(ok);
    return {
      on: this.on,
      state: this.on && unavailable ? "unavailable" : this.state,
      reason: unavailable ?? this.reason,
      node: { version: this.nodeVersion, ok },
    };
  }

  private unavailable(nodeOk: boolean): string | null {
    if (!nodeOk)
      return `The First mate needs Node ${CORE_NODE_MAJOR} or later; this server runs Node ${this.nodeVersion}.`;
    if (!fs.existsSync(path.join(this.coreDir, "host.js")))
      return "This build of austere-axi ships no First mate core.";
    return null;
  }

  set(on: boolean): Promise<void> {
    this.on = on;
    this.tail = this.tail.then(() => (this.on ? this.start() : this.stop()));
    return this.tail;
  }

  /** Puts the core away for a server that is stopping, without forgetting that it is on. */
  close(): Promise<void> {
    this.tail = this.tail.then(() => this.stop());
    return this.tail;
  }

  async invoke(channel: unknown, args: unknown): Promise<unknown> {
    if (!isHubCoreChannel(channel))
      throw new CoreRefusal(403, "the hub does not send this request");
    const core = this.core;
    if (!core) throw new CoreRefusal(409, "the First mate is not running");
    return core.dispatch(channel, args);
  }

  /** The frame of one card on the First mate's list, or null when it is not there. */
  async cardFrame(id: string, theme: "light" | "dark"): Promise<CardFrame | null> {
    const { core, module } = this;
    if (!core || !module) return null;
    const cards = (await core.dispatch("inf:cards:list", [])) as { id: string; body: string }[];
    const card = cards.find((c) => c.id === id);
    if (!card) return null;
    const pictures = new Map<string, string>();
    // The body names each picture by the file name the core reads it under.
    for (const [url, name] of card.body.matchAll(PICTURE)) {
      try {
        const read = (await core.dispatch("inf:cards:picture", [name])) as {
          contentType: string;
          data: string;
        };
        pictures.set(url, `data:${read.contentType};base64,${read.data}`);
      } catch (error) {
        // A picture that is gone leaves the card and its form to be answered.
        this.options.log("first-mate", `no card picture ${name}: ${String(error)}`);
      }
    }
    return cardFrame(module, card.body, theme, pictures);
  }

  private change(state: FirstMateStatus["state"], reason: string | null = null): void {
    this.state = state;
    this.reason = reason;
    this.options.onStatus(this.status());
  }

  private async start(): Promise<void> {
    if (this.core) return;
    const status = this.status();
    if (status.state === "unavailable") return this.options.onStatus(status);
    this.change("starting");
    try {
      const core = await this.boot();
      this.core = core;
      this.unsubscribe = core.events.subscribe(this.options.onPush);
      this.change("running");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log("first-mate", `did not start: ${message}`);
      this.change("failed", message);
    }
  }

  private async stop(): Promise<void> {
    const core = this.core;
    if (!core) return this.change("off");
    this.change("stopping");
    this.core = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        core.dispose(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DISPOSE_MS);
        }),
      ]);
    } catch (error) {
      this.options.log("first-mate", `did not stop cleanly: ${String(error)}`);
    } finally {
      clearTimeout(timer);
    }
    this.change("off");
  }

  private async boot(): Promise<Core> {
    const module = (await import(
      pathToFileURL(path.join(this.coreDir, "host.js")).href
    )) as CoreModule;
    this.module = module;
    if (module.PROTOCOL_VERSION.split(".")[0] !== CORE_PROTOCOL_VERSION.split(".")[0])
      throw new Error(
        `This build's core speaks version ${module.PROTOCOL_VERSION}, and the hub speaks ${CORE_PROTOCOL_VERSION}.`,
      );
    // A server started by a service or a desktop shortcut has a shorter PATH than the owner's
    // shell, and the core looks for the coding clients and git on it.
    await module.captureLoginPath();
    if (process.platform === "win32") {
      // Found without the app's dialog: with no Git the core says so at the work that needs it.
      module.configureWindowsGit(await module.findWindowsGit(process.env));
    } else {
      // npm keeps no executable bit on files that are not a package's `bin`.
      makeExecutable(path.join(this.coreDir, "resources", "axi-bin"));
      makeExecutable(path.join(this.coreDir, "resources", "git-askpass"));
    }
    const dataDir = path.join(this.options.stateDir, "firstmate");
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    module.registerSignIns();
    return module.startCore(this.host(module, dataDir), { startedByCommand: true });
  }

  private host(module: CoreModule, dataDir: string): unknown {
    const entry = (name: string) => path.join(this.coreDir, `${name}.js`);
    const { version } = JSON.parse(
      fs.readFileSync(path.join(this.coreDir, "package.json"), "utf8"),
    ) as { version: string };
    const keychainOptions = {
      helperPath: entry("keychainProcess"),
      fork: (file: string, args: string[]) => fork(file, args, { execArgv: [], stdio: quiet }),
      allowInteraction: true,
    };
    const secrets = module.nativeSecrets({
      platform: process.platform,
      choice: { kind: "flavor", flavor: "release", dir: dataDir },
      keychainFile: module.createProcessKeychainFile(keychainOptions),
    });
    return {
      app: {
        version,
        platform: process.platform,
        // False keeps the app's own updater and packaged paths out: austere-axi is updated by npm.
        packaged: false,
        userDataDir: dataDir,
        appDir: this.coreDir,
        resourcesDir: this.coreDir,
        flavor: "release",
        sourceOnOwnData: true,
      },
      openExternal: async (url: string) => {
        // With AUSTERE_AXI_NO_OPEN the sign-in's link in Settings is the way to it.
        if (/^(1|true|yes)$/i.test(process.env.AUSTERE_AXI_NO_OPEN ?? "")) return;
        if (!openUrl(url)) this.options.log("first-mate", "no browser could be opened");
      },
      temporaryDir: () => os.tmpdir(),
      // None: the core posts none for a first mate a command started, and the hub raises none for its cards.
      notifications: { supported: () => false, focused: () => false, show: () => {} },
      presence: {
        getStartAtLogin: () => false,
        setStartAtLogin: () => {},
        setShowInDock: () => {},
      },
      keychain:
        process.platform === "darwin"
          ? module.createProcessKeychain(keychainOptions)
          : module.absentKeychain,
      ...(secrets ? { secrets } : {}),
      resourceMemory: (gate: unknown) =>
        module.readResourceMemory(module.memoryPressureStandIn(process.env, false), gate),
      // The pinned disk probe process listens only to Electron's utility parent, so disks are read
      // on threads, as the core's own default does without Electron.
      diskDiscovery: Object.assign(module.threadDiscovery(), { recheck: module.threadDiscovery() }),
      sqlProcess: spawner(entry("sqlProcess")),
      recordProcess: spawner(entry("recordProcess")),
      axiProcess: spawner(entry("axiProcess")),
      programProcess: spawner(entry("programProcess")),
      panelProcess: spawner(entry("panelProcess")),
      setAsideProcess: spawner(entry("setAsideProcess")),
    };
  }
}

/**
 * A helper's output goes nowhere: a task command's arguments may hold what a crewmate types, and
 * a copied file's content never reaches a log.
 */
const quiet: ("ignore" | "ipc")[] = ["ignore", "ignore", "ignore", "ipc"];

/** A helper process of the core's (its `HostChildSpawner`). */
function spawner(file: string) {
  return {
    spawn: () => {
      const child = fork(file, [], { execArgv: [], stdio: quiet });
      let exited = false;
      const listeners: ((code: number | null) => void)[] = [];
      const kill = () => {
        if (!exited) child.kill("SIGKILL");
      };
      // A helper that cannot be started or written to ends; unheard, the error would end the server.
      child.on("error", kill);
      child.once("exit", (code) => {
        exited = true;
        for (const listener of listeners) listener(code);
      });
      return {
        pid: child.pid,
        postMessage: (message: unknown) => {
          if (exited || !child.connected) return;
          // The child can close its channel before Node marks it so; a failed write ends it,
          // so its owner hears one exit for any interruption.
          child.send(message as never, (error) => {
            if (error) kill();
          });
        },
        onMessage: (listener: (message: unknown) => void) => child.on("message", listener),
        onExit: (listener: (code: number | null) => void) => {
          listeners.push(listener);
        },
        kill,
      };
    },
  };
}

function makeExecutable(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    try {
      fs.chmodSync(path.join(dir, name), 0o755);
    } catch {
      // A read-only install already set what it could.
    }
  }
}
