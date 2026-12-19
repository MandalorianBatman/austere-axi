// The First mate's cards in the Cards view. Each body is the core's own HTML in a sandboxed frame
// (GET /hub/api/core/card); the buttons, the thread, the reply box and what the app draws beside a
// body (risk, after-merge steps, files) are the hub's. They join the grid's own groups and filters.
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { CardGroup, CardKind } from "../shared/hub-api.ts";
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
  effect?: { kind: string; target?: string; mode?: string };
}

export interface CoreCard {
  id: string;
  taskId?: string;
  author: string;
  title: string;
  meta: string;
  body: string;
  offerId?: string;
  status: "streaming" | "ready";
  createdAt: number;
  actions: CoreAction[];
  noteDone?: { label: string };
  requiredActions?: { id: string; title: string; whyOnlyYou?: string }[];
  risk?: { declared: Record<string, { level: string; why: string }> };
  afterMerge?: { title: string; goal?: string }[];
  answerDone?: { taskId: string; label: string; restWords: string };
  files?: { id: string; name: string; bytes: number }[];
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

/** The group a core card joins among austere-axi's own. */
export function coreGroup(card: CoreCard): CardGroup {
  if (!card.actions.length) return "New since you looked";
  // The host's own decisions are what stopped the crew.
  return card.author === "host" ? "Stopped on you" : "Waiting on you";
}

/** The kind filter's answer for a core card. */
export function coreKind(card: CoreCard): CardKind {
  if (card.author === "host") return "attention";
  const merges = card.actions.some(
    (a) => a.effect?.kind === "merge" || (a.effect?.kind === "settle" && a.effect.mode === "merge"),
  );
  if (merges) return "merge";
  return card.actions.length ? "decision" : "note";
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
  onDrawn,
}: {
  card: CoreCard;
  handleRef: { current: FrameHandle | null };
  onDrawn(): void;
  onAction(id: string, value: unknown): Promise<void>;
}): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const act = useRef(onAction);
  act.current = onAction;
  const drew = useRef(onDrawn);
  drew.current = onDrawn;
  useEffect(() => {
    if (height) drew.current();
  }, [height]);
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
        // The frame keeps its drawing back until the host has answered its birth.
        post({ type: "initialize", document: documentId });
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
      // Kept clear until it has drawn at its own height, so nothing flashes or jumps. Not hidden or
      // zero high: Chrome draws no frames for such a sandboxed frame, which then never reports.
      style={{ height: height || 1, opacity: height ? 1 : 0 }}
    />
  );
}

/** The seven dimensions of a merge card's risk, in the app's order around the chart. */
const RISK: [string, string][] = [
  ["blast", "Blast radius"],
  ["behavior", "Behavior"],
  ["undo", "Undo"],
  ["evidence", "Evidence"],
  ["sensitivity", "Sensitivity"],
  ["novelty", "Novelty"],
  ["deps", "Dependencies"],
];
const LEVELS = ["low", "medium", "high"];

function RiskChart({ risk }: { risk: NonNullable<CoreCard["risk"]> }): ReactElement {
  const at = (i: number, r: number) => {
    const t = ((i * 360) / RISK.length - 90) * (Math.PI / 180);
    return [115 + r * Math.cos(t), 64 + r * Math.sin(t)];
  };
  const ring = (r: number) => RISK.map((_, i) => at(i, r).join(",")).join(" ");
  const points = RISK.map(([key], i) => {
    const rating = risk.declared[key];
    return { rating, xy: at(i, (42 * (LEVELS.indexOf(rating?.level ?? "") + 1)) / 3) };
  });
  const said = RISK.map(([key, name]) => `${name} ${risk.declared[key]?.level}`).join(", ");
  return (
    <svg className="core-risk" viewBox="-20 0 270 132" role="img" aria-label={`Risk: ${said}`}>
      {[14, 28, 42].map((r) => (
        <polygon key={r} className="ring" points={ring(r)} />
      ))}
      <polygon className="shape" points={points.map((p) => p.xy.join(",")).join(" ")} />
      {RISK.map(([key, name], i) => {
        const [x, y] = at(i, 52);
        const anchor = x > 120 ? "start" : x < 110 ? "end" : "middle";
        return (
          <text key={key} x={x} y={y + 4} textAnchor={anchor}>
            {name}
          </text>
        );
      })}
      {points.map((p, i) => (
        <circle key={RISK[i][0]} cx={p.xy[0]} cy={p.xy[1]} r={4} data-level={p.rating?.level}>
          <title>{`${RISK[i][1]}, ${p.rating?.level}: ${p.rating?.why}`}</title>
        </circle>
      ))}
    </svg>
  );
}

/** Reads a card's file from the core in pieces and hands it to the browser as a download. */
async function saveFile(cardId: string, file: { id: string; name: string }): Promise<void> {
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (;;) {
    const piece = await core<{ bytes: number; data: string }>(
      "inf:cards:file",
      cardId,
      file.id,
      offset,
    );
    const data = Uint8Array.from(atob(piece.data), (c) => c.charCodeAt(0));
    pieces.push(data);
    offset += data.length;
    if (offset >= piece.bytes || !data.length) break;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(pieces, { type: "application/octet-stream" }));
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

const WHO: Record<string, string> = { captain: "You", crewmate: "Crewmate" };

function Thread({ card }: { card: CoreCard }): ReactElement | null {
  const { data } = useCore<{ messages: CoreMessage[] }>("inf:cards:thread", [card.id]);
  if (!data?.messages.length) return null;
  return (
    <ul className="core-thread">
      {data.messages.map((m) => (
        <li key={m.id}>
          <b>{WHO[m.who] ?? "First mate"}</b> {m.text}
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

/** Words typed under a card and not sent, kept while the card's view is away. */
const drafts = new Map<string, string>();

export function CoreCardView({
  card,
  onLook,
  onDrawn,
}: {
  card: CoreCard;
  /** The body's frame has drawn at its height. */
  onDrawn(): void;
  onLook(id: string, on: boolean, how: "hover" | "focus"): void;
}): ReactElement {
  const frame = useRef<FrameHandle | null>(null);
  const draft = `${card.id} ${card.offerId ?? ""}`;
  const [reply, setWords] = useState(() => drafts.get(draft) ?? "");
  const setReply = (words: string) => {
    drafts.set(draft, words);
    setWords(words);
  };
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
    // The core answers a refusal instead of throwing: nothing was taken.
    if (result.refusal) return false;
    // Every place a card asks to open (settings, sign-ins, projects) is in the First mate section here.
    if (result.effect?.kind === "open" && result.effect.target !== "browser") openSettings();
    return true;
  };
  const press = async (action: CoreAction) => {
    setBusy(true);
    try {
      const reading = await frame.current?.collect();
      // Without the frame's answers, a choice would reach the agent as if nothing were picked.
      if (!reading) throw new Error("The card has not drawn yet. Try again in a moment.");
      if (action.default && reading.answered < reading.of)
        throw new Error("Answer every question the card asks first.");
      // Words left in the box go with the choice.
      const written = reply.trim();
      const answers = [
        ...reading.answers,
        ...(written ? [{ name: "anything_else", values: [], changed: true, written }] : []),
      ];
      const sent = await act(action.id, "chrome", answers.length ? { answers } : undefined);
      if (sent) setReply("");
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
    <article
      className="core-card"
      data-core-card={card.id}
      onPointerEnter={() => onLook(card.id, true, "hover")}
      onPointerLeave={() => onLook(card.id, false, "hover")}
      onFocus={() => onLook(card.id, true, "focus")}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          onLook(card.id, false, "focus");
      }}
    >
      <header>
        <h3>{card.title}</h3>
        <span className="core-meta">{card.meta} · First mate</span>
      </header>
      <CardBody
        onDrawn={onDrawn}
        card={card}
        handleRef={frame}
        onAction={async (id, value) => {
          if (!(await act(id, "frame", value))) throw new Error("The choice was refused.");
        }}
      />
      {card.risk ? <RiskChart risk={card.risk} /> : null}
      {card.afterMerge?.length ? (
        <ul className="core-steps" aria-label="After merge">
          {card.afterMerge.map((s) => (
            <li key={s.title}>
              After merge: {s.title} {s.goal ? <span className="core-meta">{s.goal}</span> : null}
            </li>
          ))}
        </ul>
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
      {card.files?.length ? (
        <ul className="core-steps" aria-label="Files">
          {card.files.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                className="btn sm"
                onClick={() => run(() => saveFile(card.id, f))}
              >
                Save {f.name}
              </button>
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
          if (words && !busy)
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
            className={`btn sm${a.default ? " ink" : ""}${a.danger ? " danger" : ""}`}
            disabled={busy || card.status !== "ready"}
            onClick={() => void press(a)}
          >
            {a.label}
          </button>
        ))}
        {card.answerDone && !card.noteDone ? (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            title={card.answerDone.restWords}
            onClick={() =>
              run(async () => {
                const done = await core<{ ok: boolean; text?: string }>(
                  "inf:task:run",
                  card.answerDone?.taskId,
                  "answer-done",
                );
                if (!done.ok) throw new Error(done.text);
              })
            }
          >
            {card.answerDone.label}
          </button>
        ) : null}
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
