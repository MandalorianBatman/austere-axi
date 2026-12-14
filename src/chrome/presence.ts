// Presence v1 in the review chrome (docs/sync-protocol.md, "Presence"): roster chips
// in the header, other viewers' last click outlined in the frame, and this viewer's own status
// and focus sent on. Transport-neutral: the hosted chrome feeds it the page socket, the local
// review page the server's relay. Frames arrive already parsed (`parseServerFrame`).
import type {
  ClientPresence,
  PresenceStatus,
  ServerPresence,
  SYNC_VERSION,
  Viewer,
} from "austere-axi/sync";
import { buttonVariants } from "@/chrome/ui/button";

/** Other viewers' last click, as the frame draws it (`presence` bridge message). */
export interface FocusMark {
  statement: string;
  name: string;
  colour: string;
}

export interface PresenceHost {
  /** The chips go here: the page bar's element as it is now (null while the bar's panel shows its fallback). */
  chips(): HTMLElement | null;
  /** Draws these marks in the frame, replacing the previous ones. */
  showFocus(marks: FocusMark[]): void;
  /** Scrolls the frame to a statement. */
  reveal(statement: string): void;
  /**
   * The name to join under, from the chrome's name prompt. The server reads it only on an
   * unlisted page without an invite; an invited reviewer's name is the invite name.
   */
  name(): string | undefined;
}

interface Present {
  viewer: Viewer;
  status: PresenceStatus;
  focus: string | null;
}

const V: typeof SYNC_VERSION = 5;
/** `status` doubles as the heartbeat; the server drops a viewer after 60 s of silence. */
const HEARTBEAT_MS = 25_000;
const STATUS_TEXT: Record<PresenceStatus, string> = {
  viewing: "viewing",
  away: "away",
  writing: "writing a note",
};

export type WritingIn = "composer" | "note";

export class Presence {
  private readonly roster = new Map<string, Present>();
  private self: string | null = null;
  private send: ((frame: ClientPresence) => void) | null = null;
  private heartbeat: number | undefined;
  /** Where this viewer is typing: the chrome's composer, the frame's note box. */
  private readonly writing = new Set<WritingIn>();
  private focus: string | null = null;
  private readonly host: PresenceHost;

  constructor(host: PresenceHost) {
    this.host = host;
    document.addEventListener("visibilitychange", () => this.sendStatus());
  }

  private status(): PresenceStatus {
    if (document.visibilityState === "hidden") return "away";
    return this.writing.size ? "writing" : "viewing";
  }

  /** The socket is open: join as a viewer. */
  connect(send: (frame: ClientPresence) => void): void {
    this.send = send;
    this.hello();
    if (this.focus) send({ v: V, t: "focus", statement: this.focus });
    window.clearInterval(this.heartbeat);
    this.heartbeat = window.setInterval(
      () => this.send?.({ v: V, t: "status", status: this.status() }),
      HEARTBEAT_MS,
    );
  }

  /** The socket closed: its roster goes with it. */
  disconnect(): void {
    this.send = null;
    window.clearInterval(this.heartbeat);
    this.self = null;
    this.roster.clear();
    this.render();
  }

  /** The name prompt was answered: join again under the name (same viewer id). */
  rename(): void {
    if (this.send) this.hello();
    // Without a roster entry the own chip is drawn from this name: show the new one now.
    this.render();
  }

  /** Leaving the page (`pagehide`). */
  leave(): void {
    this.send?.({ v: V, t: "bye" });
  }

  /** The owner's app moves to another page: say bye here, and take nothing of this page to the next. */
  end(): void {
    this.leave();
    this.disconnect();
    this.focus = null;
    this.writing.clear();
  }

  private hello(): void {
    const name = this.host.name();
    this.send?.(
      name
        ? { v: V, t: "hello", status: this.status(), name }
        : { v: V, t: "hello", status: this.status() },
    );
  }

  handle(frame: ServerPresence): void {
    if (frame.t === "hello") {
      this.roster.set(frame.viewer.id, {
        viewer: frame.viewer,
        status: frame.status,
        focus: frame.focus,
      });
      if (frame.self) this.self = frame.viewer.id;
    } else if (frame.t === "bye") {
      this.roster.delete(frame.viewer);
      // Our own bye: presence was turned off for the page (`publish --no-presence`).
      if (frame.viewer === this.self) this.self = null;
    } else {
      const p = this.roster.get(frame.viewer);
      if (!p) return;
      if (frame.t === "status") p.status = frame.status;
      else p.focus = frame.statement;
    }
    this.render();
  }

  /** This viewer clicked a statement in the frame. */
  setFocus(statement: string | null): void {
    if (statement === this.focus) return;
    this.focus = statement;
    this.send?.({ v: V, t: "focus", statement });
  }

  /** Typing started or stopped in the composer or the frame's note box. */
  setWriting(where: WritingIn, on: boolean): void {
    const before = this.status();
    if (on) this.writing.add(where);
    else this.writing.delete(where);
    if (this.status() !== before) this.sendStatus();
  }

  /** A reloaded frame starts without marks. */
  redraw(): void {
    this.host.showFocus(this.marks());
  }

  private sendStatus(): void {
    this.send?.({ v: V, t: "status", status: this.status() });
  }

  /** Everyone else, in join order. */
  private others(): Present[] {
    return [...this.roster.values()].filter((p) => p.viewer.id !== this.self);
  }

  private marks(): FocusMark[] {
    return this.others().flatMap((p) =>
      p.focus ? [{ statement: p.focus, name: p.viewer.name, colour: p.viewer.colour }] : [],
    );
  }

  /**
   * The chip of this viewer: first, no status, nothing to scroll to. Without a roster entry (a local reviewer: the relay
   * serves the owner only) it is drawn from the name they review under, in the board's second face colour.
   */
  private selfChip(me: Pick<Viewer, "id" | "name" | "colour">): HTMLElement {
    const chip = document.createElement("span");
    chip.dataset.viewer = me.id;
    chip.className = "viewer self";
    chip.style.setProperty("--viewer", me.colour);
    chip.textContent = [...me.name][0]?.toUpperCase() ?? "?";
    const label = `You · ${me.name}`;
    chip.title = label;
    chip.setAttribute("role", "img");
    chip.setAttribute("aria-label", label);
    return chip;
  }

  /** The chips' element was drawn again (a panel that failed was retried): fill the new one. */
  chipsMoved(): void {
    this.render();
  }

  private render(): void {
    const host = this.host.chips();
    if (!host) return this.redraw();
    // Chips are rebuilt on every change: keep the keyboard on the same viewer's chip.
    const active = document.activeElement;
    const focusedId =
      active instanceof HTMLElement && host.contains(active) ? active.dataset.viewer : undefined;
    const chips = this.others().map((p) => {
      const chip = document.createElement("button");
      chip.dataset.viewer = p.viewer.id;
      chip.type = "button";
      chip.className = `${buttonVariants({ variant: "ghost", size: "icon-sm" })} viewer ${p.status}`;
      chip.style.setProperty("--viewer", p.viewer.colour);
      chip.textContent = [...p.viewer.name][0]?.toUpperCase() ?? "?";
      const label = `${p.viewer.name} · ${STATUS_TEXT[p.status]}${p.focus ? " · click to see where" : ""}`;
      chip.title = label;
      chip.setAttribute("aria-label", label);
      // Nothing to reveal: the chip still takes focus, so a keyboard user can read its status.
      if (!p.focus) chip.setAttribute("aria-disabled", "true");
      chip.addEventListener("click", () => p.focus && this.host.reveal(p.focus));
      return chip;
    });
    // This viewer's own entry, as the server named it (the name the composer posts under); else the name they review
    // under (a named link), so a reviewer always sees who they are posting as.
    const me = this.self ? this.roster.get(this.self)?.viewer : undefined;
    const name = me ? undefined : this.host.name();
    const self = me ?? (name ? { id: "", name, colour: "var(--hue-avatar-green)" } : undefined);
    host.replaceChildren(...(self ? [this.selfChip(self)] : []), ...chips);
    chips.find((c) => c.dataset.viewer === focusedId)?.focus();
    host.hidden = !self && !chips.length;
    this.redraw();
  }
}
