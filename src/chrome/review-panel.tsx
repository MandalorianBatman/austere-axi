// The review page's side panel: the toggle in the top bar, and the panel's top part, the owner's rows and the Share
// section, with the divider that sets its height. The notes (or History) fill the bottom part (review-app.tsx).
// On a phone the top part is two folded rows, Details and Share, each with a one-line summary, and the same divider.
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Archive, ChevronRight, Copy, Folder, PanelRight } from "lucide-react";
import type { ChatSummary, ShellPage } from "../shared/hub-api.ts";
import { chatName } from "../shared/chat-name.ts";
import { flash } from "./review-banner.ts";
import { copyCommand, moveItem } from "./page-actions.ts";
import { OWNER, SID } from "./review-env.ts";
import { ago } from "./review-format.ts";
import { openHistory } from "./review-history.ts";
import { useNarrow, useNow } from "./review-hooks.ts";
import { unarchivePage } from "./review-page.ts";
import { ShareSection, useShareData, useShareSummary } from "./review-share.tsx";
import { REVIEW_IO } from "./review-io.ts";
import { useSide } from "./review-side.ts";
import {
  SPLIT_MAX,
  SPLIT_MIN,
  setPanelOpen,
  setSplit,
  toggleFold,
  useReview,
} from "./review-store.ts";
import type { Fold } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";

/** The list's row for this page (the owner's): found by any of its copies. */
export function useHere(): ShellPage | undefined {
  const pages = useSide((s) => s.pages);
  return OWNER
    ? pages.find((p) => p.id === SID || p.open_id === SID || p.copies.some((c) => c.id === SID))
    : undefined;
}

/** Collapses the panel, so the page has the full width, or brings it back. */
export function PanelToggle(): ReactElement {
  const open = useReview((s) => s.panelOpen);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="icon-btn panel-toggle"
      aria-label="Toggle the review panel"
      aria-expanded={open}
      aria-controls="review-panel"
      title="Toggle the review panel"
      onClick={() => setPanelOpen(!open)}
    >
      <PanelRight />
    </Button>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="prop">
      <span className="prop-label">{label}</span>
      <span className="prop-value">{children}</span>
    </div>
  );
}

/** Drag, or use the arrow keys, to set how tall the top part is. Until then the top part is as tall as its rows. */
function Divider({ height }: { height: number }): ReactElement {
  const drag = useRef<{ y: number; height: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the page properties"
      aria-valuenow={height}
      aria-valuemin={SPLIT_MIN}
      aria-valuemax={SPLIT_MAX}
      tabIndex={0}
      className="panel-divider"
      onPointerDown={(e) => {
        drag.current = { y: e.clientY, height };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current) setSplit(drag.current.height + e.clientY - drag.current.y);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16;
        const to =
          e.key === "ArrowUp"
            ? height - step
            : e.key === "ArrowDown"
              ? height + step
              : e.key === "Home"
                ? SPLIT_MIN
                : e.key === "End"
                  ? SPLIT_MAX
                  : null;
        if (to === null) return;
        e.preventDefault();
        setSplit(to);
      }}
    />
  );
}

/** The agent's state in one word: it listens, works, or nobody is there. */
function useAgentWord(): string {
  return useReview((s) => {
    if (s.presence === "listening") return "Listening";
    if (s.presence === "working" || s.presence === "stale") return "Working";
    return "Nobody";
  });
}

/** Whether an agent takes the notes, in one word. */
function AgentRow(): ReactElement {
  const word = useAgentWord();
  const presence = useReview((s) => s.presence);
  return (
    <Row label="Agent">
      <span className="agent-dot" data-presence={presence} aria-hidden="true" />
      <span className="prop-text">{word}</span>
    </Row>
  );
}

/** Project, with Move to file the page in another one (not on an archived page: Unarchive comes first). */
function ProjectRow({
  here,
  move = true,
}: {
  here: ShellPage | undefined;
  move?: boolean;
}): ReactElement {
  const projects = useSide((s) => s.projects);
  const moves = move && here ? moveItem(here, REVIEW_IO, projects).choices : undefined;
  return (
    <Row label="Project">
      <Folder className="prop-icon" aria-hidden="true" />
      <span className="prop-text">{here ? (here.project ?? "No project") : "…"}</span>
      {moves ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="prop-move"
              title="File this page in another project"
            >
              Move
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
            {moves.map((c) => (
              <DropdownMenuItem
                key={c.project}
                data-project={c.project}
                disabled={c.current}
                aria-current={c.current ? "true" : undefined}
                onSelect={c.onSelect}
              >
                {c.label}
                {c.current ? <span className="sr-only"> (current)</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Row>
  );
}

/** A chat's name, its agent and folder, and the button that copies the command to open it again. */
function ChatRow({ label, chat }: { label: string; chat: ChatSummary | null }): ReactElement {
  if (!chat)
    return (
      <Row label={label}>
        <span className="prop-text prop-muted">Unknown chat</span>
      </Row>
    );
  const name = chatName(chat);
  const where = [chat.agent, chat.folder].filter(Boolean).join(" · ");
  const { resume } = chat;
  return (
    <Row label={label}>
      <span
        className="prop-chat"
        title={`${name}\n${where}\nShow the pages this chat made or last wrote`}
      >
        <a className="prop-text" href={`/?chat=${encodeURIComponent(chat.id)}`}>
          <span>{name}</span>
        </a>
        <span className="prop-text prop-muted">{where}</span>
      </span>
      {resume ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="prop-move"
          aria-label={`Copy command that reopens the chat ${name}`}
          title="Copy the command that reopens this chat. Paste it in a terminal."
          onClick={() => void copyCommand(resume, flash)}
        >
          <Copy />
          Copy command
        </Button>
      ) : null}
    </Row>
  );
}

/** The chat that last wrote the page, and the one that made it when that was another. */
function ChatRows(): ReactElement | null {
  const chat = useReview((s) => s.hist?.chat);
  const madeBy = useReview((s) => s.hist?.madeBy);
  if (chat === undefined) return null;
  return (
    <>
      <ChatRow label="Chat" chat={chat} />
      {madeBy ? <ChatRow label="Made by" chat={madeBy} /> : null}
    </>
  );
}

/** The page's properties: Project, Chat, Agent, Updated and Versions; an archived page shows its status and Unarchive instead. */
function Props({ here }: { here: ShellPage | undefined }): ReactElement {
  const archived = useReview((s) => s.archived);
  const versions = useReview((s) => s.hist?.revisions.length);
  useNow();
  if (archived)
    return (
      <div className="props">
        <Row label="Status">
          <Archive className="prop-icon" aria-hidden="true" />
          <span className="prop-text">Archived</span>
        </Row>
        <ProjectRow here={here} move={false} />
        <ChatRows />
        <Button
          type="button"
          variant="outline"
          className="prop-unarchive"
          data-prop="unarchive"
          onClick={() => void unarchivePage()}
        >
          Unarchive
        </Button>
      </div>
    );
  return (
    <div className="props">
      <ProjectRow here={here} />
      <ChatRows />
      <AgentRow />
      <Row label="Updated">
        {here ? (
          <time
            dateTime={new Date(here.changed_at).toISOString()}
            title={new Date(here.changed_at).toLocaleString()}
          >
            {ago(here.changed_at)}
          </time>
        ) : (
          "…"
        )}
      </Row>
      <Row label="Versions">
        <Button
          type="button"
          variant="ghost"
          className="prop-versions"
          title="Every version of this page, and what changed since you last looked"
          onClick={() => openHistory()}
        >
          <span>
            {versions ?? "…"}
            <span className="prop-muted"> · History</span>
          </span>
          <ChevronRight className="prop-chevron" aria-hidden="true" />
        </Button>
      </Row>
    </div>
  );
}

/** A phone's folded section: one row with its name and a summary; a tap unfolds what it holds. */
function FoldRow({
  id,
  label,
  summary,
  keep,
  children,
}: {
  id: Fold;
  label: string;
  summary: string;
  /** The summary's end that is never cut short (counts, the version): the rest gives way first. */
  keep?: string;
  children: ReactNode;
}): ReactElement {
  const open = useReview((s) => s.folds.includes(id));
  return (
    <div className={`fold${open ? " open" : ""}`} data-fold={id}>
      <button
        type="button"
        className="fold-row"
        aria-expanded={open}
        aria-controls={`fold-${id}`}
        onClick={() => toggleFold(id)}
      >
        <ChevronRight className="fold-chevron" aria-hidden="true" />
        <span className="fold-label">{label}</span>
        <span className="fold-summary">
          <span className="fold-summary-main">{summary}</span>
          {keep ? <span className="fold-summary-keep">{summary ? ` · ${keep}` : keep}</span> : null}
        </span>
      </button>
      {open ? (
        <div className="fold-body" id={`fold-${id}`}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** The folded Details row, as the board's "austere-axi · Listening · v4": the project and the agent's word, then what is
 * kept whole (notes no agent has yet, as the bar's pill says them, and the version). */
function usePropsSummary(here: ShellPage | undefined): { summary: string; keep: string } {
  const archived = useReview((s) => s.archived);
  const revision = useReview((s) => s.hist?.head ?? s.revision);
  const agent = useAgentWord();
  const waiting = useReview((s) =>
    s.presence === "listening" || s.presence === "working" || s.presence === "stale" ? 0 : s.unread,
  );
  const project = here ? (here.project ?? "No project") : "";
  if (archived) return { summary: ["Archived", project].filter(Boolean).join(" · "), keep: "" };
  return {
    summary: [project, agent].filter(Boolean).join(" · "),
    keep: [waiting ? `${waiting} not answered` : "", revision > 0 ? `v${revision}` : ""]
      .filter(Boolean)
      .join(" · "),
  };
}

/** The owner's top part: the page's properties and the Share section, and under them the divider. */
export function PanelTop(): ReactElement {
  const here = useHere();
  const archived = useReview((s) => s.archived);
  const split = useReview((s) => s.split);
  const narrow = useNarrow();
  const propsSummary = usePropsSummary(here);
  useShareData();
  const shareSummary = useShareSummary(here);
  // On a phone the divider's height counts only once a fold is open: two folded rows keep their own height.
  const unfolded = useReview((s) => s.folds.length > 0);
  const top = useRef<HTMLElement>(null);
  // As tall as its rows until the divider moves it: the divider starts from the height it has.
  const [natural, setNatural] = useState(0);
  useLayoutEffect(() => {
    const el = top.current;
    if (!el) return;
    const measure = (): void => setNatural(Math.round(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [narrow]);
  if (narrow) {
    const height = unfolded ? split : null;
    return (
      <>
        <section
          className="panel-top folds"
          aria-label="Page properties"
          ref={top}
          style={height === null ? undefined : { height }}
        >
          <div className="fold-list">
            <FoldRow
              id="props"
              label="Details"
              summary={propsSummary.summary}
              keep={propsSummary.keep}
            >
              <Props here={here} />
            </FoldRow>
            {archived ? null : (
              <FoldRow id="share" label="Share" summary={shareSummary}>
                <ShareSection here={here} />
              </FoldRow>
            )}
          </div>
        </section>
        {/* Both folds closed, a height would change nothing: the line and grip show, but it cannot be dragged. */}
        {unfolded ? (
          <Divider height={height ?? natural} />
        ) : (
          <div className="panel-divider" data-static="" aria-hidden="true" />
        )}
      </>
    );
  }
  return (
    <>
      <section
        className="panel-top"
        aria-label="Page properties"
        ref={top}
        style={split === null ? undefined : { height: split }}
      >
        <Props here={here} />
        {archived ? null : <ShareSection here={here} />}
      </section>
      <Divider height={split ?? natural} />
    </>
  );
}
