// The device channel: one socket from this machine to the owner's account on the hosted service
// (`GET /api/devices/sync`, docs/sync-protocol.md "Device channel"). The service rings a doorbell
// when notes change on one of the account's pages; the server then pulls that page over its page
// socket (peer.ts), and the note takes the usual way to a poll, a woken session or a run. So a
// note sent from a phone reaches this machine without a page socket held open per attached page.
//
// What the service learns: this machine's random id and label, and which hosted pages it takes
// notes for unattended. What a frame from it can do: make the server pull one of the owner's
// pages. Nothing it sends becomes a file, an argument, a session or a prompt (D2, D4 in
// .agents/agent-loop-v2.md).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { DEVICE_SUBPROTOCOL, SYNC_VERSION, parseDeviceServerFrame } from "../shared/sync.ts";
import type { DeviceHello, DevicePages } from "../shared/sync.ts";
import {
  LOGIN_REQUIRED,
  cloudEnabled,
  cloudUrl,
  credential,
  onRefusal,
  readCloud,
  requireCloud,
  signedIn,
} from "./cloud.ts";
import type { CloudError } from "./cloud.ts";
import { VERSION, msEnv, stateDir } from "./paths.ts";

const MAX_RETRY_MS = 5 * 60_000;
/** While signed out or refused, how often to look again (a `cloud login` may have happened since). */
const IDLE_RECHECK_MS = 60_000;
/** A service without the channel (404, 426): how often to look again, in case it has been deployed since. */
const UNSUPPORTED_RECHECK_MS = msEnv("AUSTERE_AXI_DEVICE_RECHECK_MS", 60 * 60_000) || 60 * 60_000;
/** Without a frame from the service for this long, the socket is taken for dead and reopened. */
const SILENT_MS = 90_000;
/** How often the socket is pinged and the attached pages looked at again (tests shorten it). */
const PING_MS = msEnv("AUSTERE_AXI_DEVICE_PING_MS", 30_000) || 30_000;

export interface DeviceHost {
  log: (...a: unknown[]) => void;
  /** The hosted page ids whose notes this machine takes unattended (attach on), sorted. */
  attachedPages: () => string[];
  /** A doorbell: notes changed on the account's page `page`, whose rows now reach `seq`. */
  ring: (page: string, seq: number) => void;
  /** The channel opened or closed: what keeps an attached page's socket open changes. */
  changed: (connected: boolean) => void;
}

/** This machine's id and label on the device channel, kept in `<state>/device.json` (0600). */
export function deviceIdentity(dir = stateDir()): { id: string; name: string } {
  const file = path.join(dir, "device.json");
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8")) as { id?: unknown; name?: unknown };
    if (typeof d.id === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(d.id))
      return {
        id: d.id,
        name: typeof d.name === "string" && d.name ? d.name.slice(0, 40) : label(),
      };
  } catch {
    // none yet, or unreadable: make one
  }
  const identity = { id: crypto.randomBytes(18).toString("base64url"), name: label() };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(identity, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return identity;
}

function label(): string {
  return (os.hostname() || "this computer").slice(0, 40);
}

/** The device channel's URL on the service at `base`. */
export function deviceUrl(base: string): string {
  return `${base.replace(/^http/, "ws")}/api/devices/sync?cli=${encodeURIComponent(VERSION)}`;
}

export class DeviceChannel {
  private host: DeviceHost;
  private ws: WebSocket | null = null;
  private connecting = false;
  private retry: NodeJS.Timeout | null = null;
  private ping: NodeJS.Timeout | null = null;
  private delay = msEnv("AUSTERE_AXI_SYNC_RETRY_MS", 1000) || 1000;
  private firstDelay = this.delay;
  private closed = false;
  private sentPages = "";
  private lastFrame = 0;
  /** The service answered a ping on this socket: from then on, silence means a dead socket. */
  private answers = false;
  /**
   * The socket is open and `hello` is sent; the service has not necessarily answered yet (one that
   * refuses the hello closes the socket, and this turns false again). The server's `agentWaiting`
   * reads it: while it is false, every attached page keeps its own page socket.
   */
  connected = false;
  /** Why the channel last failed or is not open. Only this class reads it; refusals and errors are logged where they happen. */
  lastError = "";
  /**
   * The service answered 404 or 426: it has no device channel (an older service), and page sockets
   * do its work. The channel looks again every UNSUPPORTED_RECHECK_MS. Only this class reads it.
   */
  unsupported = false;

  constructor(host: DeviceHost) {
    this.host = host;
  }

  /** Server start, or cloud features turned on: open the channel when signed in. */
  start(): void {
    this.closed = false;
    // A service found without the channel is looked at again now, not at the next hourly look.
    if (this.unsupported) {
      clearTimeout(this.retry ?? undefined);
      this.retry = null;
    }
    this.unsupported = false;
    this.kick();
  }

  /** Cloud features turned off, or the server stops: close and stay closed until `start`. */
  close(): void {
    this.closed = true;
    clearTimeout(this.retry ?? undefined);
    this.retry = null;
    this.drop();
  }

  /** The pages attached on this machine may have changed: tell the service when they did. */
  pagesChanged(): void {
    if (!this.connected || !this.ws) return;
    const pages = this.host.attachedPages();
    const key = pages.join(",");
    if (key === this.sentPages) return;
    const frame: DevicePages = { v: SYNC_VERSION, t: "pages", pages };
    this.ws.send(JSON.stringify(frame));
    this.sentPages = key;
  }

  private kick(): void {
    if (this.closed || this.ws || this.connecting || this.retry) return;
    if (!cloudEnabled()) return;
    const state = readCloud();
    if (!signedIn(state) || !state.account) return this.later(IDLE_RECHECK_MS, "not signed in");
    this.connecting = true;
    const base = state.url || cloudUrl();
    credential(state).then(
      (cred) => {
        this.connecting = false;
        if (!this.closed && !this.ws && cloudEnabled()) this.open(base, cred);
      },
      (err: CloudError) => {
        this.connecting = false;
        const signedOut = err.code === "invalid_grant" || err.code === LOGIN_REQUIRED;
        this.later(signedOut ? IDLE_RECHECK_MS : this.backoff(), err.message);
      },
    );
  }

  private open(base: string, cred: string): void {
    let ws: WebSocket;
    try {
      requireCloud();
      ws = new WebSocket(deviceUrl(base), [DEVICE_SUBPROTOCOL], {
        headers: { "user-agent": `austere-axi/${VERSION}`, authorization: `Bearer ${cred}` },
        followRedirects: false,
      });
    } catch (err) {
      return this.later(this.backoff(), (err as Error).message);
    }
    this.ws = ws;
    ws.on("open", () => {
      if (ws !== this.ws) return;
      this.unsupported = false;
      let pages: string[];
      try {
        // A state dir it cannot write (device.json) fails the channel, never the server: the
        // page sockets carry attached pages meanwhile.
        const { id, name } = deviceIdentity();
        pages = this.host.attachedPages();
        const hello: DeviceHello = { v: SYNC_VERSION, t: "hello", device: id, name, pages };
        ws.send(JSON.stringify(hello));
      } catch (err) {
        this.lastError = `device channel: ${(err as Error).message}`;
        this.host.log("device-hello", this.lastError);
        this.drop();
        return this.later(Math.max(this.backoff(), IDLE_RECHECK_MS), this.lastError);
      }
      this.sentPages = pages.join(",");
      this.lastFrame = Date.now();
      this.answers = false;
      this.connected = true;
      this.delay = this.firstDelay;
      this.lastError = "";
      this.host.log("device-open", base);
      this.host.changed(true);
      // Keep the socket warm, and notice a dead one: the service answers a ping with a pong. A
      // runtime that never answers pings (a proxy in between) gets no silence check, or the channel
      // would drop every SILENT_MS while healthy; the OS still reports a broken connection.
      this.ping = setInterval(() => {
        if (ws !== this.ws) return;
        if (this.answers && Date.now() - this.lastFrame > SILENT_MS) {
          this.lastError = `${base} went silent`;
          this.lost(ws);
          return;
        }
        if (ws.readyState === WebSocket.OPEN) ws.ping();
        // Attached pages also change where this process does not see it (a `publish` or
        // `unpublish` from another CLI process writes cloud.json): look again each tick.
        try {
          this.pagesChanged();
        } catch (err) {
          this.host.log("device-pages", (err as Error).message);
        }
      }, PING_MS);
      this.ping.unref();
    });
    ws.on("pong", () => {
      this.answers = true;
      this.lastFrame = Date.now();
    });
    ws.on("message", (data, isBinary) => {
      if (isBinary || ws !== this.ws) return;
      this.lastFrame = Date.now();
      const parsed = parseDeviceServerFrame(data.toString());
      if (!parsed.ok) return this.host.log("device-frame", parsed.error.message);
      const frame = parsed.value;
      if (!frame) return;
      if (frame.t === "doorbell") return this.host.ring(frame.page, frame.seq);
      this.lastError = `${base}: ${frame.message}`;
      this.host.log("device-error", frame.code, frame.message);
      // `forbidden` before a close: the account lost access, or another process with this machine's
      // id replaced this socket (a copied state dir). Coming straight back would knock it off in turn.
      if (frame.code === "forbidden") this.delay = Math.max(this.delay, IDLE_RECHECK_MS);
    });
    onRefusal(ws, base, (err, retryAfter) => {
      if (ws !== this.ws) return;
      this.lastError = err.message;
      this.drop();
      // 404: a service without the channel; the page sockets carry attached pages instead, until a
      // later look finds it deployed.
      if (err.status === 404 || err.status === 426) {
        this.unsupported = true;
        this.host.log("device-unsupported", err.message);
        return this.later(UNSUPPORTED_RECHECK_MS, err.message);
      }
      // The message names the service, the status and its error, never the credential.
      this.host.log("device-refused", err.status ?? 0, err.message);
      if (err.status === 429) return this.later((retryAfter ?? 60) * 1000, err.message);
      this.later(
        err.status === 401 || err.status === 403 ? IDLE_RECHECK_MS : this.backoff(),
        err.message,
      );
    });
    ws.on("error", (err) => {
      this.lastError = `could not reach ${base}: ${err.message}`;
    });
    ws.on("close", () => {
      if (ws === this.ws) this.lost(ws);
    });
  }

  private lost(ws: WebSocket): void {
    if (ws !== this.ws) return;
    this.drop();
    this.later(this.backoff(), this.lastError || "the device channel closed");
  }

  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    clearInterval(this.ping ?? undefined);
    this.ping = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on("error", () => {});
      if (ws.readyState === WebSocket.OPEN) ws.close(1000);
      else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    }
    if (this.connected) {
      this.connected = false;
      this.host.changed(false);
    }
  }

  private backoff(): number {
    const ms = this.delay;
    this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
    return ms;
  }

  private later(ms: number, why: string): void {
    this.lastError = why;
    if (this.closed) return;
    clearTimeout(this.retry ?? undefined);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.kick();
    }, ms);
    this.retry.unref();
  }
}
