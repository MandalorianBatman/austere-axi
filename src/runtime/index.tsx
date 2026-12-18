// First: component packs read React, zod and the pack API from the host it installs.
import "./host.ts";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Renderer } from "@openuidev/react-lang";
import type { ActionEvent, Library, OpenUIError } from "@openuidev/react-lang";
import { ThemeProvider } from "@openuidev/react-ui/ThemeProvider";
import type * as UI from "@openuidev/react-ui";
import uiDefaultsCss from "@openuidev/react-ui/defaults.css";
import uiCss from "@openuidev/react-ui/styles/index.css";
import tokensCss from "austere:tokens";
import austereCss from "./austere.css";
import fontCss from "austere:frame-fonts.css";
import { austereLibrary, buildLibrary } from "./library.tsx";
import { boxOf, createAnnotator } from "./annotate.ts";
import { setupPictures } from "./pictures.ts";
import type { PictureMessage } from "./pictures.ts";
import { placeholderCss, withPlaceholders } from "./placeholders.ts";
import type { Annotator, AnnotatorMessage, FocusMark, NoteMark, RefsTo } from "./annotate.ts";
import { onRuntimeError, reportRuntimeError } from "./env.ts";
import { onFolds, openFolds, restoreFolds } from "./folds.ts";
import { offerTerminal } from "./terminal.ts";
import type { RuntimeErrorEntry } from "./env.ts";
import { CARD, focusQuestion, onQuestions, questionList } from "./card-questions.tsx";
import { isMetaKey } from "../shared/card-questions.ts";
import type { CardQuestion } from "../shared/card-questions.ts";
import { registeredPacks } from "./pack-api.ts";
import {
  bundledFirst,
  declaredPacks,
  injectPackStyles,
  loadPacks,
  packsFor,
  replacedByBundled,
  served,
} from "./packs.ts";
import type { WantedPack } from "./packs.ts";
import type { PackRef } from "../shared/packs-meta.ts";
import { changedStatementIds, referencesTo, statementMap } from "../shared/statements.ts";
import type { StatementMap } from "../shared/statements.ts";
import { normalizeProgram } from "../shared/program-strings.ts";
import { initialTheme, setTheme, useTheme } from "./theme.ts";
import { openuiTheme } from "./openui-theme.ts";

/** A button press queued for the agent. */
export interface ActionItem {
  kind: "action";
  message: string;
  form?: Record<string, unknown>;
  context?: unknown;
}

/** A render error as the frame reports it to the chrome. */
export interface ReportedError {
  source: OpenUIError["source"];
  code: OpenUIError["code"];
  statementId?: string;
  message: string;
  hint?: string;
}

/**
 * What the chrome posts to the frame. Fields that the handlers check before use
 * are `unknown`: the data crosses a postMessage boundary.
 */
export type ChromeToFrame =
  | { type: "source"; program: unknown; state?: unknown }
  /** A card's frame: the body starts again from this form state (the owner's sent answer), on the same program. */
  | { type: "form"; state: unknown }
  | { type: "reveal"; id: string }
  | { type: "highlight"; ids: unknown; scroll: unknown; card?: unknown }
  | { type: "presence"; marks: unknown }
  | { type: "history-counts"; counts: unknown }
  | { type: "notes"; notes: unknown }
  | {
      type: "init";
      mode: unknown;
      state?: Record<string, unknown> | null;
      scrollY: number;
      quickSwitch?: unknown;
      /** The hub's focused card: forward its keys (`card-key`). */
      cardKeys?: unknown;
      readOnly?: unknown;
      /** The folds that were open in this card's frame before its reload (`folds`). */
      folds?: unknown;
      /** The host can open a terminal on this computer for a step's command (`terminal`). */
      terminal?: unknown;
      /** The hub's card frames. `true`: its pictures open in the hub's viewer; `"layout"`: drawn the same, opening nothing. */
      pictures?: unknown;
    }
  | { type: "focus-picture"; index: unknown }
  | { type: "mode"; mode: unknown; readOnly?: unknown }
  | { type: "theme"; theme: unknown }
  /** The hub's focused card: put the keyboard on this question. */
  | { type: "focus-question"; key: unknown };

/** What the frame posts to the chrome, sent as { austere: 1, ...message }. */
export type FrameToChrome =
  | AnnotatorMessage
  | PictureMessage
  | { type: "open-url"; url: string }
  | { type: "changes"; ids: string[] }
  | { type: "action"; item: ActionItem }
  | { type: "errors"; errors: ReportedError[] }
  /** The form values; `field` is the one the reader last used (form.name), when one was. */
  | { type: "state"; state: Record<string, unknown>; field?: string }
  /** A card body's choice questions, in page order, each time one of them changes. */
  | { type: "questions"; questions: CardQuestion[] }
  | { type: "runtime-error"; error: RuntimeErrorEntry }
  | { type: "hello"; title: string; version: string }
  | { type: "ready"; title: string; version: string; served?: string }
  | { type: "scroll"; y: number }
  /** The folds now open, for a host that reloads the frame and hands them back in `init`. */
  | { type: "folds"; open: string[] }
  /** Run in Terminal was pressed on a step; only after `init` offered it. */
  | { type: "terminal"; command: string }
  /** In card density or with `#austere-fit` only: the page's height, so the host can size its frame to it. */
  | { type: "size"; height: number };

type ChromeMessageOf<T extends ChromeToFrame["type"]> = Extract<ChromeToFrame, { type: T }>;

interface Bridge {
  framed: boolean;
  connected: boolean;
  /** The viewer cannot write notes: a press of a page button goes nowhere. */
  readOnly: boolean;
  send(msg: FrameToChrome): void;
  on<T extends ChromeToFrame["type"]>(type: T, fn: (msg: ChromeMessageOf<T>) => void): () => void;
}

// The subpath's declarations re-export "./ThemeProvider" without an extension,
// which NodeNext resolution cannot follow; name the export from the package root.
declare module "@openuidev/react-ui/ThemeProvider" {
  export const ThemeProvider: typeof UI.ThemeProvider;
}

declare global {
  interface Window {
    __austere: { version: string; library: Library; packs: typeof registeredPacks };
  }
}

const VERSION = typeof __AUSTERE_VERSION__ === "string" ? __AUSTERE_VERSION__ : "dev";
const PROGRAM_SELECTOR = 'script[type="text/openui"], script[type="text/openui-lang"]';

function injectStyles() {
  if (document.getElementById("austere-styles")) return;
  const style = document.createElement("style");
  style.id = "austere-styles";
  style.textContent = [fontCss, uiDefaultsCss, uiCss, tokensCss, austereCss].join("\n");
  document.head.appendChild(style);
  if (!document.querySelector('meta[name="viewport"]')) {
    const meta = document.createElement("meta");
    meta.name = "viewport";
    meta.content = "width=device-width, initial-scale=1";
    document.head.appendChild(meta);
  }
  document.documentElement.classList.add("austere");
  setTheme(initialTheme());
  // A host that shows the page inside a small card asks for less room around it (`#austere-density=card`).
  if (/(?:^#|&)austere-density=card(?:&|$)/.test(location.hash))
    document.documentElement.dataset.austereDensity = "card";
}

/** The form field the reader last pressed or typed in (its node's `data-austere-field`): which one a state change is. */
let lastField: string | undefined;
for (const type of ["pointerdown", "keydown", "input"])
  document.addEventListener(
    type,
    (e) => {
      const at =
        e.target instanceof Element ? e.target.closest<HTMLElement>("[data-austere-field]") : null;
      if (at) lastField = at.dataset.austereField;
    },
    true,
  );

/** Form payloads arrive as { form: { field: { value, componentType } } }; keep just the values. */
function plainForm(state: unknown): Record<string, unknown> | undefined {
  if (!state || typeof state !== "object") return undefined;
  const out: Record<string, unknown> = {};
  const entries: [string, unknown][] = Object.entries(state);
  for (const [k, v] of entries) {
    if (k.startsWith("$") || isMetaKey(k)) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      if ("value" in v && Object.keys(v).length <= 3) out[k] = v.value;
      else {
        const inner = plainForm(v);
        if (inner && Object.keys(inner).length) out[k] = inner;
      }
    } else out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

// ── Review bridge (only when framed by the austere-axi chrome) ──

/** A message from the chrome: austere: 1 and a string type. Each handler checks the fields it reads. */
function isChromeMessage(d: unknown): d is ChromeToFrame {
  return (
    !!d &&
    typeof d === "object" &&
    "austere" in d &&
    d.austere === 1 &&
    "type" in d &&
    typeof d.type === "string"
  );
}

function createBridge(): Bridge {
  const framed = window.parent && window.parent !== window;
  const handlers = new Map<string, Set<(msg: ChromeToFrame) => void>>();
  const send = (msg: FrameToChrome) => {
    if (framed) window.parent.postMessage({ austere: 1, ...msg }, "*");
  };
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const d: unknown = e.data;
    if (!isChromeMessage(d)) return;
    handlers.get(d.type)?.forEach((fn) => fn(d));
  });
  return {
    framed,
    connected: false,
    readOnly: false,
    send,
    on<T extends ChromeToFrame["type"]>(type: T, fn: (msg: ChromeMessageOf<T>) => void) {
      // Dispatch is keyed by type, so a handler only ever sees its own kind of message.
      const handler = fn as (msg: ChromeToFrame) => void;
      const set = handlers.get(type) ?? new Set();
      handlers.set(type, set);
      set.add(handler);
      return () => {
        set.delete(handler);
      };
    },
  };
}

// The frame's popups stay sandboxed, so in review the chrome opens links.
function openExternal(bridge: Bridge, url: string) {
  if (bridge.framed) bridge.send({ type: "open-url", url });
  else window.open(url, "_blank", "noopener");
}

function toast(text: string) {
  const t = document.createElement("div");
  t.className = "austere-toast";
  t.setAttribute("data-austere-ui", "");
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add("out"), 2600);
  setTimeout(() => t.remove(), 3100);
}

function actionText(item: ActionItem) {
  const lines = [item.message];
  if (item.form) lines.push(`form: ${JSON.stringify(item.form)}`);
  if (item.context !== undefined) lines.push(`context: ${JSON.stringify(item.context)}`);
  return lines.join("\n");
}

// ── Packs ──

let declared: PackRef[] | null = null; // read at first use: a hand-written tag may sit after the runtime <script>
const failed = new Set<string>(); // packs that failed to load: not retried on every live update
let currentLibrary = austereLibrary;
let librarySignature = "";

function packError(pack: WantedPack, err: Error) {
  failed.add(pack.name);
  // A script's onerror carries no reason; for an installed pack, check knows it.
  const why = !pack.bundled && served() ? " (`austere-axi check <file>` says why)" : "";
  reportRuntimeError({
    source: "pack",
    component: pack.name,
    message: `pack ${pack.name}@${pack.version}: ${err.message}${why}`,
  });
}

/** The library with every registered pack, rebuilt only when the set of packs changes. */
function libraryWithPacks() {
  const packs = bundledFirst(registeredPacks());
  const signature = packs.map((p) => `${p.name}@${p.version}`).join(",");
  if (signature === librarySignature) return currentLibrary;
  librarySignature = signature;
  injectPackStyles(packs);
  try {
    currentLibrary = packs.length
      ? buildLibrary(
          packs.flatMap((p) => p.components),
          {
            onSkip: (c, message) => {
              const from = packs.find((p) => p.components.includes(c));
              if (from && replacedByBundled(from.name, c.name)) return;
              reportRuntimeError({ source: "pack", component: c.name, message });
            },
          },
        )
      : austereLibrary;
  } catch (err) {
    // Never let a pack blank the page: render with the core components.
    reportRuntimeError({
      source: "pack",
      message: `packs could not be added (${(err as Error).message}); rendering without them`,
    });
    currentLibrary = austereLibrary;
  }
  window.__austere.library = currentLibrary;
  return currentLibrary;
}

/** Load what a program needs (declared packs, and bundled ones it calls), then the library to render it with. */
async function prepare(program: string): Promise<Library> {
  declared ||= declaredPacks();
  const want = packsFor(program, declared).filter((p) => !failed.has(p.name));
  if (want.some((p) => !registeredPacks().some((r) => r.name === p.name)))
    await loadPacks(want, { onError: packError });
  return libraryWithPacks();
}

/** Keys that scroll the page: a scroll right after one is the reviewer's. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/**
 * The update from `prev` to `next` only adds statements (a draft page's next section): nothing is removed, no
 * statement the page had changes, and each new one the page already named was drawn as a placeholder. Then no
 * block on the page changes, and one being typed in can stay open.
 */
function onlyAdds(prev: string, next: string, changed: string[], placeholders: string[]): boolean {
  const before = statementMap(prev);
  const after = statementMap(next);
  for (const id of before.keys()) if (!after.has(id)) return false;
  return changed.every(
    (id) => !before.has(id) && (placeholders.includes(id) || !referencesTo(before, id).length),
  );
}

/** A key pressed while typing (a field, a block being edited) scrolls nothing. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
  );
}

interface AppProps {
  /** The program on screen; App replaces it on live updates. */
  programRef: { current: string };
  initialLibrary: Library;
  bridge: Bridge;
  annotator: Annotator | null;
  initialState: Record<string, unknown> | undefined;
}

function App({ programRef, initialLibrary, bridge, annotator, initialState }: AppProps) {
  // `restart` remounts the whole body (see the "source" handler); `state` is what a mount starts from.
  const [view, setView] = useState({
    program: programRef.current,
    library: initialLibrary,
    restart: 0,
    state: initialState,
  });
  const theme = useTheme();
  const program = view.program;
  const pendingFlash = useRef<string[] | null>(null);
  // Placeholders on screen, in program order (see below).
  const lastPlaceholders = useRef<string[]>([]);
  // Follow: a section that takes a placeholder's place scrolls into view, until the reviewer scrolls by hand
  // away from the newest one written, or the chrome scrolls the page to something.
  const follow = useRef<{ on: boolean; newest: string | null }>({ on: true, newest: null });
  // In review: the chrome's init may come after the first render (the fallback render), and renders again.
  const connected = useSyncExternalStore(
    useCallback((changed: () => void) => bridge.on("init", changed), [bridge]),
    () => bridge.connected,
  );

  useEffect(
    () =>
      bridge.on("source", async ({ program: next, ...rest }) => {
        if (typeof next !== "string" || next === programRef.current) return;
        const changed = changedStatementIds(programRef.current, next);
        const keepTyping = onlyAdds(programRef.current, next, changed, lastPlaceholders.current);
        programRef.current = next;
        // The last turn's marks are stale now; the chrome sends this turn's.
        annotator?.highlight([]);
        // Edited text shown in place goes back first, so the render updates the page's own text.
        // A block being typed in stays when the update only adds sections.
        annotator?.clearEdits(keepTyping);
        // A new call to a bundled pack's component may need its pack first.
        const library = await prepare(next);
        if (programRef.current !== next) return;
        pendingFlash.current = changed;
        // A card's frame sends the owner's touched answers along with a new body (`state`, null for none). The
        // form keeps the values it stored for the old body, untouched defaults included, so a changed default
        // would stay hidden (a card's questions need no Form: PlanStrip, TradeoffChart): the body starts again from those
        // answers, as a reload would have.
        const restart = "state" in rest;
        // The restarted body has had no owner action; a field used in the old one is not a pick in it.
        if (restart) lastField = undefined;
        const state =
          rest.state && typeof rest.state === "object"
            ? (rest.state as Record<string, unknown>)
            : undefined;
        setView((v) =>
          restart
            ? { program: next, library, restart: v.restart + 1, state }
            : { ...v, program: next, library },
        );
      }),
    [bridge],
  );

  useEffect(
    () =>
      bridge.on("form", ({ state }) => {
        // As for a new body: a field used before the restart is not a pick in it.
        lastField = undefined;
        const start =
          state && typeof state === "object" && !Array.isArray(state)
            ? (state as Record<string, unknown>)
            : undefined;
        setView((v) => ({ ...v, restart: v.restart + 1, state: start }));
      }),
    [bridge],
  );

  useEffect(
    () =>
      bridge.on("reveal", ({ id }) => {
        // The chrome takes the page somewhere: new sections no longer pull it away.
        if (annotator?.reveal(id, statementMap(programRef.current), referencesTo))
          follow.current.on = false;
      }),
    [bridge, annotator],
  );

  useEffect(
    () =>
      bridge.on("highlight", ({ ids, scroll }) => {
        if (scroll && Array.isArray(ids) && ids.length) follow.current.on = false;
      }),
    [bridge],
  );

  // In review, a section the program names but does not define yet is drawn as a placeholder until a
  // patch writes it (`open --draft`). Only the render input changes; a page on its own renders as written.
  const drawn = useMemo(() => {
    const normalized = normalizeProgram(program);
    return connected
      ? withPlaceholders(normalized, view.library, CARD)
      : { response: normalized, names: [] };
  }, [program, view.library, connected]);
  const placeholders = drawn.names;

  useLayoutEffect(() => annotator?.setPlaceholders(placeholders), [annotator, placeholders]);

  useEffect(() => {
    if (!connected) return;
    let byHand = 0;
    let raf = 0;
    const input = () => {
      byHand = Date.now();
    };
    const key = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.has(e.key) && !typing(e.target)) input();
    };
    // A press on the window's scrollbar.
    const press = (e: PointerEvent) => {
      const html = document.documentElement;
      if (e.clientX >= html.clientWidth || e.clientY >= html.clientHeight) input();
    };
    const scrolled = () => {
      if (raf || Date.now() - byHand > 1000) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const near = follow.current.newest ?? lastPlaceholders.current[0];
        const el = near && document.querySelector(`[data-oui-id="${CSS.escape(near)}"]`);
        const r = el ? boxOf(el) : null;
        follow.current.on = !!r && r.bottom > 0 && r.top < window.innerHeight;
      });
    };
    const opts = { passive: true };
    window.addEventListener("wheel", input, opts);
    window.addEventListener("touchmove", input, opts);
    window.addEventListener("keydown", key, opts);
    window.addEventListener("pointerdown", press, opts);
    window.addEventListener("scroll", scrolled, opts);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("wheel", input);
      window.removeEventListener("touchmove", input);
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", press);
      window.removeEventListener("scroll", scrolled);
    };
  }, [connected]);

  // Flash what changed once the new program has painted.
  useEffect(() => {
    const before = lastPlaceholders.current;
    lastPlaceholders.current = placeholders;
    const ids = pendingFlash.current;
    if (!ids) return;
    pendingFlash.current = null;
    const t = setTimeout(() => {
      const map = statementMap(programRef.current);
      const shown = ids.filter((id) => id !== "root");
      annotator?.flash(shown, "changed", map, referencesTo);
      bridge.send({ type: "changes", ids: shown });
      // The first section written in a placeholder's place.
      const written = before.find((id) => !placeholders.includes(id) && map.has(id));
      if (!written) return;
      follow.current.newest = written;
      const el = document.querySelector(`[data-oui-id="${CSS.escape(written)}"]`);
      const r = el ? boxOf(el) : null;
      // Not while the reviewer is typing, writing a note or has text selected: the page stays where they are.
      if (
        follow.current.on &&
        !annotator?.busy() &&
        r &&
        (r.top < 0 || r.bottom > window.innerHeight)
      )
        annotator?.reveal(written, map, referencesTo, false);
    }, 120);
    return () => clearTimeout(t);
  }, [program, placeholders, annotator, bridge]);

  const onAction = useCallback(
    (event: ActionEvent) => {
      if (event.type === "open_url") {
        const url = event.params?.url;
        if (typeof url === "string" && /^(https?:|mailto:)/i.test(url)) openExternal(bridge, url);
        return;
      }
      if (event.type !== "continue_conversation") return;
      const item: ActionItem = {
        kind: "action",
        message: event.humanFriendlyMessage || "(button)",
      };
      const form = plainForm(event.formState);
      if (form) item.form = form;
      if (event.params?.context !== undefined) item.context = event.params.context;
      if (bridge.readOnly) toast("Nothing was sent: this page is read-only for you");
      else if (bridge.connected) {
        bridge.send({ type: "action", item });
        toast("Queued for the agent — press Send when ready");
      } else {
        const text = actionText(item);
        navigator.clipboard?.writeText(text).then(
          () => toast("Copied — paste it to your agent"),
          () => toast(text),
        );
      }
    },
    [bridge],
  );

  const onError = useCallback(
    (errors: OpenUIError[]) => {
      bridge.send({
        type: "errors",
        errors: (errors || []).map((e) => ({
          source: e.source,
          code: e.code,
          statementId: e.statementId,
          message: e.message,
          hint: e.hint,
        })),
      });
    },
    [bridge],
  );

  const onStateUpdate = useCallback(
    (state: Record<string, unknown>) =>
      bridge.send({ type: "state", state, ...(lastField ? { field: lastField } : {}) }),
    [bridge],
  );

  // Said again after a restart: the hub starts the new body's draft without questions and waits for them, and a body
  // that asks none would otherwise never say so.
  useEffect(() => {
    if (CARD)
      return onQuestions(() => bridge.send({ type: "questions", questions: questionList() }));
  }, [bridge, view.restart]);

  // OpenUI in the page theme: one object for the mode now on <html> (its chart palette is that mode's).
  const ui = openuiTheme(theme);

  return (
    <ThemeProvider mode={theme} lightTheme={ui} darkTheme={ui}>
      {placeholders.length ? <style>{placeholderCss(placeholders, CARD)}</style> : null}
      <main className="austere-page">
        <Renderer
          response={drawn.response}
          key={view.restart}
          library={view.library}
          isStreaming={false}
          onAction={onAction}
          onError={onError}
          onStateUpdate={onStateUpdate}
          initialState={view.state}
        />
      </main>
    </ThemeProvider>
  );
}

function boot() {
  injectStyles();
  const programEl = document.querySelector(PROGRAM_SELECTOR);
  const program = programEl?.textContent ?? "";
  const mount = document.createElement("div");
  mount.id = "austere-root";
  document.body.appendChild(mount);
  const bridge = createBridge();
  // The program on screen; App replaces it on live updates.
  const live = { current: program };
  let annotator: Annotator | null = null;
  let started: Promise<void> | null = null;

  // Packs load while the chrome handshakes; rendering waits for them.
  const ready = prepare(program);
  // The first render commits before this resolves: "ready" then means the page is drawn (the owner's app shows it
  // only then), and App's listeners are on before the chrome's first updates.
  const render = (initialState: Record<string, unknown> | undefined) =>
    (started ||= ready.then((library) => {
      const root = createRoot(mount);
      flushSync(() =>
        root.render(
          <App
            programRef={live}
            initialLibrary={library}
            bridge={bridge}
            annotator={annotator}
            initialState={initialState}
          />,
        ),
      );
    }));

  if (!bridge.framed) {
    render(undefined);
    return;
  }

  // A host showing the page in a card sizes its frame to the page (card density, or `#austere-fit` at normal density).
  if (
    document.documentElement.dataset.austereDensity === "card" ||
    /(?:^#|&)austere-fit(?:&|$)/.test(location.hash)
  ) {
    document.documentElement.dataset.austereFitted = "";
    new ResizeObserver(() =>
      bridge.send({ type: "size", height: Math.ceil(mount.getBoundingClientRect().height) }),
    ).observe(mount);
  }

  onFolds(() => bridge.send({ type: "folds", open: openFolds() }));

  // The chrome's theme changed (Settings, or the OS while the choice is "system").
  bridge.on("theme", ({ theme }) => {
    if (theme === "dark" || theme === "light") setTheme(theme);
  });

  // Starts empty: its null program never matches the one on screen.
  let mapped: { program: string | null; map: StatementMap } = { program: null, map: new Map() };
  const lookup = (): [StatementMap, RefsTo] => {
    if (mapped.program !== live.current)
      mapped = { program: live.current, map: statementMap(live.current) };
    return [mapped.map, referencesTo];
  };
  const ann = createAnnotator({ post: (msg) => bridge.send(msg), lookup });
  annotator = ann;
  // Registered here, not in App: the chrome may send it as soon as the frame is ready.
  bridge.on("highlight", ({ ids, scroll, card }) => {
    ann.highlight(
      Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
      !!scroll,
      card === true,
    );
  });
  // The owner's history: how many revisions changed each statement.
  bridge.on("history-counts", ({ counts }) => {
    const out: Record<string, number> = {};
    if (counts && typeof counts === "object")
      for (const [id, n] of Object.entries(counts).slice(0, 2000))
        if (typeof n === "number" && Number.isInteger(n) && n > 0) out[id] = n;
    ann.setHistory(out);
  });
  // The notes the chrome's log shows. Only well-formed active ones are kept; their text is shown as text, never as markup.
  const STATUSES = ["queued", "sending", "held", "sent", "seen", "working", "done", "discarded"];
  bridge.on("notes", ({ notes }) => {
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
    const other: NoteMark[] = [];
    const queued: NoteMark[] = [];
    for (const raw of Array.isArray(notes) ? notes : []) {
      const n = raw as Partial<Record<keyof NoteMark, unknown>> | null;
      const id = text(n?.id, 300);
      const target = text(n?.target, 200);
      if (
        !n ||
        !id ||
        !target ||
        typeof n.status !== "string" ||
        !STATUSES.includes(n.status) ||
        n.status === "done" ||
        n.status === "discarded"
      )
        continue;
      const p = n.piece as Record<string, unknown> | null | undefined;
      const piece: NonNullable<NoteMark["piece"]> = {};
      if (p && typeof p === "object") {
        const [part, row, column] = [text(p.part, 200), text(p.row, 200), text(p.column, 200)];
        if (part !== undefined) piece.part = part;
        if (row !== undefined) piece.row = row;
        if (column !== undefined) piece.column = column;
        if (typeof p.rowIndex === "number" && Number.isInteger(p.rowIndex) && p.rowIndex > 0)
          piece.rowIndex = p.rowIndex;
      }
      const e = n.edit as Record<string, unknown> | null | undefined;
      const edit =
        e &&
        typeof e.old === "string" &&
        typeof e.new === "string" &&
        e.old.length <= 20_000 &&
        e.new.length <= 20_000
          ? { old: e.old, new: e.new }
          : undefined;
      const mark: NoteMark = {
        id,
        target,
        ...(Object.keys(piece).length ? { piece } : {}),
        quote: text(n.quote, 600),
        note: text(n.note, 2000) ?? "",
        author: text(n.author, 100),
        status: n.status as NoteMark["status"],
        queued: n.queued === true,
        ...(edit ? { edit } : {}),
      };
      (mark.queued ? queued : other).push(mark);
    }
    const keptQueued = queued.slice(-500);
    const keptOther = other.slice(-Math.max(0, 500 - keptQueued.length));
    ann.setNotes([...keptOther, ...keptQueued]);
  });
  // Other viewers' last clicks. Only well-formed marks are drawn; the colour goes into CSS.
  bridge.on("presence", ({ marks }) => {
    const ok = (m: unknown): m is FocusMark => {
      const f = m as Partial<FocusMark> | null;
      return (
        !!f &&
        typeof f.statement === "string" &&
        typeof f.name === "string" &&
        typeof f.colour === "string" &&
        /^#[0-9a-f]{6}$/i.test(f.colour)
      );
    };
    ann.focus(Array.isArray(marks) ? marks.filter(ok).slice(0, 50) : []);
  });
  // Links that would open a new window (markdown, URL cells) would get a
  // sandboxed popup that breaks most sites, so the chrome opens them instead.
  // The chrome refuses this server's own URLs; those keep the sandboxed popup.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    // An SVG <a> has no string href, so it never matched the pattern either.
    if (
      !(a instanceof HTMLAnchorElement) ||
      !/^(https?|mailto):/i.test(a.href) ||
      (a.protocol === location.protocol && a.host === location.host)
    )
      return;
    const target = (a.getAttribute("target") || "").toLowerCase();
    if (!target || target === "_self") return;
    e.preventDefault();
    openExternal(bridge, a.href);
  });
  onRuntimeError((err) => bridge.send({ type: "runtime-error", error: err }));
  bridge.on("init", async (d) => {
    bridge.connected = true;
    bridge.readOnly = d.readOnly === true;
    ann.setMode(d.mode);
    ann.setQuickSwitch(d.quickSwitch === true);
    ann.setCardKeys(d.cardKeys === true);
    restoreFolds(d.folds);
    if (d.terminal === true) offerTerminal((command) => bridge.send({ type: "terminal", command }));
    if (d.pictures === true || d.pictures === "layout")
      pictures ||= setupPictures(bridge.send, d.pictures === true);
    // "ready" only once rendering has started: the chrome sends live updates after it.
    await render(d.state || undefined);
    if (d.scrollY > 0) {
      // Restore position after a full reload once layout has settled.
      let tries = 0;
      const restore = () => {
        window.scrollTo(0, d.scrollY);
        if (Math.abs(window.scrollY - d.scrollY) > 2 && ++tries < 20) setTimeout(restore, 50);
      };
      setTimeout(restore, 30);
    }
    bridge.send({
      type: "ready",
      title: document.title,
      version: VERSION,
      served: document.documentElement.dataset.austereServed,
    });
  });
  bridge.on("focus-question", (d) => {
    if (typeof d.key === "string") focusQuestion(d.key);
  });
  let pictures: ReturnType<typeof setupPictures> | null = null;
  bridge.on("focus-picture", ({ index }) => {
    if (typeof index === "number") pictures?.focus(index);
  });
  bridge.on("mode", (d) => {
    bridge.readOnly = d.readOnly === true;
    ann.setMode(d.mode, bridge.readOnly);
  });
  window.addEventListener("scroll", () => bridge.send({ type: "scroll", y: window.scrollY }), {
    passive: true,
  });
  bridge.send({ type: "hello", title: document.title, version: VERSION });
  // Framed by something that is not the review chrome: render anyway.
  setTimeout(() => render(undefined), 600);
}

window.__austere = { version: VERSION, library: austereLibrary, packs: registeredPacks };

// Run late (an exported page's loader runs this script after the page has loaded): wait a
// task, so the pack scripts the loader runs right after this one have registered.
if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", boot, { once: true });
else setTimeout(boot, 0);
