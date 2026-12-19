// The First mate's cards in the Cards view. Each body is the core's own HTML in a sandboxed frame
// (GET /hub/api/core/card); the buttons, the thread and the reply box are the hub's.
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { core, useCore } from "./core-client.ts";
import { errorText } from "./hub-http.ts";
import { fail } from "./hub-toast.ts";
import { go } from "./hub-store.ts";
import { currentTheme, onTheme } from "./theme.ts";

interface CoreAction {
  id: string;
  label: string;
  default?: boolean;
  danger?: boolean;
  variant?: string;
  effect?: { kind: string; target?: string };
}

interface CoreCard {
  id: string;
  author: string;
  title: string;
  meta: string;
  body: string;
  offerId?: string;
  status: "streaming" | "ready";
  createdAt: number;
  actions: CoreAction[];
  noteDone?: { label: string };
  risk?: Record<string, { level: string; why: string }>;
  requiredActions?: { id: string; title: string; whyOnlyYou?: string }[];
  files?: { name?: string }[];
}

interface CoreMessage {
  id: number;
  who: string;
  text: string;
}

interface Answer {
  name: string;
  values: string[];
  changed: boolean;
  written?: string;
}

interface Reading {
  answered: number;
  of: number;
  answers: Answer[];
}

/** The groups core cards share with austere-axi's own, in the dashboard's order. */
const GROUPS = ["Stopped on you", "Waiting on you", "New since you looked"] as const;

function groupOf(card: CoreCard): (typeof GROUPS)[number] {
  if (!card.actions.length) return "New since you looked";
  // The host's own decisions are what stopped the crew.
  return card.author === "host" ? "Stopped on you" : "Waiting on you";
}

/** The frame's tokens, from the hub's theme as it stands. */
const TOKENS: Record<string, string> = {
  "--fg-1": "--foreground",
  "--fg-2": "--muted-foreground",
  "--fg-3": "--faint-foreground",
  "--bg-0": "--background",
  "--bg-1": "--card",
  "--bg-2": "--muted",
  "--bg-3": "--accent",
  "--line-1": "--border",
  "--line-2": "--border-strong",
  "--accent": "--primary",
  "--danger": "--destructive",
  "--ok": "--hue-tone-success",
  "--warn": "--drawing-amber-stroke",
  "--idle": "--faint-foreground",
};

function themeColors(): string {
  const style = getComputedStyle(document.documentElement);
  const rules = Object.entries(TOKENS).flatMap(([theirs, ours]) => {
    const value = style.getPropertyValue(ours).trim();
    return value ? [`${theirs}: ${value};`] : [];
  });
  return `:root, :root[data-theme] { ${rules.join(" ")} }`;
}

/** The frame bridge's version (the core's FRAME_BRIDGE_VERSION). */
const FM = 2;
/** How long a button waits for the frame to read its form. */
const COLLECT_MS = 2000;

interface FrameHandle {
  collect(): Promise<Reading | null>;
}

function CardBody({
  card,
  handleRef,
  onAction,
}: {
  card: CoreCard;
  handleRef: { current: FrameHandle | null };
  onAction(id: string, value: unknown): Promise<void>;
}): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const act = useRef(onAction);
  act.current = onAction;
  // The first theme rides the address, so the frame is born in it; later switches are posted.
  const [born] = useState(currentTheme);
  useEffect(() => {
    let documentId: string | undefined;
    let seq = 0;
    const waiting = new Map<number, (reading: Reading) => void>();
    const post = (message: object) =>
      ref.current?.contentWindow?.postMessage({ fm: FM, ...message }, "*");
    const paint = () => post({ type: "theme", theme: currentTheme(), colors: themeColors() });
    const onMessage = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (e.source !== ref.current?.contentWindow || !d || d.fm !== FM) return;
      if (d.type === "ready") {
        documentId = d.document as string;
        paint();
      } else if (d.type === "resize" && typeof d.height === "number") {
        setHeight(Math.ceil(d.height));
      } else if (d.type === "answers" && typeof d.seq === "number") {
        waiting.get(d.seq)?.(d as unknown as Reading);
        waiting.delete(d.seq);
      } else if (d.type === "link" && typeof d.url === "string") {
        if (/^https?:/i.test(d.url)) window.open(d.url, "_blank", "noopener,noreferrer");
      } else if (d.type === "request" && d.verb === "action") {
        const answer = { type: "response", id: d.id, document: documentId };
        act.current(String(d.action), d.value).then(
          () => post({ ...answer, ok: true }),
          (error: unknown) =>
            post({
              ...answer,
              ok: false,
              error: { code: "action_not_declared", message: errorText(error) },
            }),
        );
      }
    };
    handleRef.current = {
      collect: () =>
        new Promise((resolve) => {
          const mine = ++seq;
          const timer = setTimeout(() => resolve(null), COLLECT_MS);
          waiting.set(mine, (reading) => {
            clearTimeout(timer);
            resolve(reading);
          });
          post({ type: "collect", seq: mine });
        }),
    };
    window.addEventListener("message", onMessage);
    const off = onTheme(paint);
    return () => {
      window.removeEventListener("message", onMessage);
      off();
      handleRef.current = null;
    };
  }, [handleRef]);
  return (
    <iframe
      ref={ref}
      title={card.title}
      className="core-frame"
      src={`/hub/api/core/card?id=${encodeURIComponent(card.id)}&theme=${born}&v=${encodeURIComponent(card.offerId ?? String(card.createdAt))}`}
      sandbox="allow-scripts"
      // Kept out of sight until it has drawn at its own height, so nothing flashes or jumps.
      style={{ height, visibility: height ? "visible" : "hidden" }}
    />
  );
}

function Thread({ card }: { card: CoreCard }): ReactElement | null {
  const { data } = useCore<{ messages: CoreMessage[] }>("inf:cards:thread", [card.id]);
  if (!data?.messages.length) return null;
  return (
    <ul className="core-thread">
      {data.messages.map((m) => (
        <li key={m.id}>
          <b>{m.who === "captain" ? "You" : "First mate"}</b> {m.text}
        </li>
      ))}
    </ul>
  );
}

/** Where a card's "open settings" action lands in the hub. */
const openSettings = () => {
  go(null, { view: "settings" });
  requestAnimationFrame(() => document.getElementById("set-first-mate-h")?.focus());
};

function CoreCardView({ card }: { card: CoreCard }): ReactElement {
  const frame = useRef<FrameHandle | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const act = async (actionId: string, source: "chrome" | "frame", value: unknown) => {
    const result = await core<{ effect?: { kind: string; target?: string }; refusal?: string }>(
      "inf:cards:act",
      card.id,
      actionId,
      source,
      value,
    );
    setRefusal(result.refusal ?? null);
    // Every place a card asks to open (settings, sign-ins, projects) is in the First mate section here.
    if (result.effect?.kind === "open" && result.effect.target !== "browser") openSettings();
  };
  const press = async (action: CoreAction) => {
    setBusy(true);
    try {
      const reading = await frame.current?.collect();
      if (action.default && reading && reading.answered < reading.of)
        throw new Error("Answer every question the card asks first.");
      // Words left in the box go with the choice.
      const written = reply.trim();
      const answers = [
        ...(reading?.answers ?? []),
        ...(written ? [{ name: "anything_else", values: [], changed: true, written }] : []),
      ];
      await act(action.id, "chrome", answers.length ? { answers } : undefined);
      setReply("");
    } catch (error) {
      fail(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    work()
      .catch((error: unknown) => fail(errorText(error)))
      .finally(() => setBusy(false));
  };

  return (
    <article className="core-card" data-core-card={card.id}>
      <header>
        <h3>{card.title}</h3>
        <span className="core-meta">{card.meta}</span>
      </header>
      <CardBody card={card} handleRef={frame} onAction={(id, value) => act(id, "frame", value)} />
      {card.risk ? (
        <dl className="core-risk" aria-label="Risk">
          {Object.entries(card.risk).map(([name, r]) => (
            <div key={name} data-level={r.level} title={r.why}>
              <dt>{name}</dt>
              <dd>{r.level}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {card.requiredActions?.length ? (
        <ul className="core-steps">
          {card.requiredActions.map((s) => (
            <li key={s.id}>
              {s.title} {s.whyOnlyYou ? <span className="core-meta">{s.whyOnlyYou}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <Thread card={card} />
      {refusal ? <p className="core-refusal">{refusal}</p> : null}
      <textarea
        rows={1}
        value={reply}
        aria-label={`Reply under ${card.title}`}
        placeholder="Reply"
        onChange={(e) => setReply(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const words = reply.trim();
          if (words)
            run(async () => {
              await core("inf:cards:reply", card.id, words);
              setReply("");
            });
        }}
      />
      <footer>
        {card.actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className={`btn sm${a.default ? " primary" : ""}${a.danger ? " danger" : ""}`}
            disabled={busy || card.status !== "ready"}
            onClick={() => void press(a)}
          >
            {a.label}
          </button>
        ))}
        {card.noteDone ? (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => run(() => core("inf:cards:note-done", card.id))}
          >
            {card.noteDone.label}
          </button>
        ) : null}
      </footer>
    </article>
  );
}

/** How many core cards are up, and how many of them ask something: the view's header counts them too. */
export function useCoreCardCount(): { all: number; asking: number } {
  const { data } = useCore<CoreCard[]>("inf:cards:list");
  return { all: data?.length ?? 0, asking: data?.filter((c) => c.actions.length).length ?? 0 };
}

export function CoreCards(): ReactElement | null {
  const { data, error } = useCore<CoreCard[]>("inf:cards:list");
  if (error && !data) return <p className="core-refusal">{error}</p>;
  if (!data?.length) return null;
  return (
    <div className="core-cards">
      {GROUPS.map((group) => {
        const cards = data.filter((c) => groupOf(c) === group);
        if (!cards.length) return null;
        return (
          <section key={group} className="cards-group" aria-label={`First mate, ${group}`}>
            <h2>
              {group} <span className="n">{cards.length}</span>
              <span className="core-meta">from the First mate</span>
            </h2>
            <div className="core-grid">
              {cards.map((c) => (
                <CoreCardView key={c.id} card={c} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
