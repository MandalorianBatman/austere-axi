// What frames the artifact: the title, the page tools (Annotate and Edit in the top bar; on a phone, the mode switch in the sheet), the ⋯ menu,
// the notice about third-party packs, and the iframe itself.
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Hand, MousePointer2, Pencil } from "lucide-react";
import { ShapeIcon } from "./icon.tsx";
import type { Shape } from "./icons.ts";
import { BOOT, OWNER, shortcut } from "./review-env.ts";
import { PageMenuList } from "./page-menu.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { moveItem, pinItem } from "./page-actions.ts";
import { REVIEW_IO } from "./review-io.ts";
import { useSide } from "./review-side.ts";
import { archivePage, unarchivePage } from "./review-page.ts";
import { shareFocusing, showShare } from "./review-share.ts";
import { copyAgentPrompt, copyText, loadAgentPrompt } from "./review-clipboard.ts";
import { post } from "./review-bridge.ts";
import { loadFrame } from "./review-frame.ts";
import { mountFrame } from "./review-frame-ahead.ts";
import { openHistory } from "./review-history.ts";
import { Crumbs } from "./review-nav.tsx";
import { useHere } from "./review-panel.tsx";
import { nextUnanswered, openSwitcher, openUrl, useNav } from "./review-nav.ts";
import { S, set, setMode, useReview } from "./review-store.ts";
import type { Mode } from "./review-types.ts";
import { nameTab } from "./tab-title.ts";
import { Button } from "@/chrome/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/chrome/ui/toggle-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";

const DOTS: Shape[] = [5, 12, 19].map((cx): Shape => [
  "circle",
  { cx, cy: 12, r: 1.6, fill: "currentColor", stroke: "none" },
]);

/** The page's title, after the owner's breadcrumb. Who a reviewer is shows as their face in the bar (and here,
 * for a screen reader). */
export function TitleBlock(): ReactElement {
  const title = useReview((s) => s.title);
  const name = useReview((s) => s.viewerName);
  useEffect(() => {
    nameTab(`${title} · austere`);
  }, [title]);
  return (
    <div className="bar-title">
      {OWNER ? <Crumbs /> : null}
      <h1 className="title">{title}</h1>
      {OWNER || !name ? null : <span className="sr-only">{`reviewing as ${name}`}</span>}
    </div>
  );
}

/**
 * The mode the frame is in, and what its keys do. A page that takes no notes is in Pointer, and tells the frame so
 * ("read": selected text offers no note either). Mounted once: the tools sit in the top bar or, on a phone, the switch
 * in the sheet's header.
 */
export function useModeEffects(): void {
  const shown = useReview((s): Mode | "read" => (s.archived ? "read" : s.mode));
  useEffect(() => {
    post({ type: "mode", mode: shown });
  }, [shown]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Esc leaves Annotate from the chrome too, unless a dialog, menu or field has it.
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        S().mode === "annotate" &&
        !(
          e.target instanceof Element &&
          e.target.closest("input,textarea,[contenteditable],[role=dialog],[role=menu]")
        )
      ) {
        setMode("pointer");
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === "i" || e.key === "I")) {
        // Typing: Ctrl/⌘+I is the field's (italic, or nothing), not the page mode's.
        const t = e.target;
        if (
          t instanceof HTMLElement &&
          (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)
        )
          return;
        e.preventDefault();
        setMode(S().mode === "annotate" ? "pointer" : "annotate");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

const MODES: Mode[] = ["pointer", "annotate", "edit"];

/** The mode in force. An archived page takes no notes, so it is in Pointer. */
function useMode(): { shown: Mode; archived: boolean } {
  const mode = useReview((s) => s.mode);
  const archived = useReview((s) => s.archived);
  return { shown: archived ? "pointer" : mode, archived };
}

const MODE_NAME: Record<Mode, string> = { pointer: "Pointer", annotate: "Annotate", edit: "Edit" };

const modeHint = (m: Mode, archived: boolean): string =>
  m === "pointer"
    ? `Use the page normally: tabs, forms, links; select text to annotate it`
    : archived
      ? `The page is archived: it takes no ${m === "edit" ? "edits" : "notes"}`
      : m === "annotate"
        ? `Click a part to comment on it; Esc stops (${shortcut("I")})`
        : `Click text to change it; the agent gets each change with your notes; Esc undoes a change`;

const MODE_ICON: Record<Mode, ReactElement> = {
  pointer: <Hand aria-hidden="true" />,
  edit: <Pencil aria-hidden="true" />,
  annotate: <MousePointer2 aria-hidden="true" />,
};

/**
 * The page tools on a wide screen, in the top bar: Annotate (click a part to comment on it) and Edit text. Each is a
 * toggle; with neither on, the page is used normally and selected text offers Annotate. Each is named in its tooltip
 * (drawn by review.css from data-tip: a Radix tooltip would put its own data-state on the item).
 */
export function ModeBar(): ReactElement {
  const { shown, archived } = useMode();
  // A pressed button's tooltip stays down until the pointer comes back to it.
  const [pressed, setPressed] = useState<Mode | null>(null);
  const item = (m: Mode): ReactElement => {
    const name = m === "edit" ? "Edit text" : MODE_NAME[m];
    return (
      <ToggleGroupItem
        key={m}
        value={m}
        data-mode={m}
        disabled={archived}
        aria-label={name}
        aria-description={modeHint(m, archived)}
        data-tip={m === "annotate" ? `${name}: click a part (${shortcut("I")}, Esc stops)` : name}
        data-tip-off={pressed === m ? "" : undefined}
        onPointerDown={() => setPressed(m)}
        onPointerEnter={() => setPressed((p) => (p === m ? null : p))}
        className="mb"
      >
        {MODE_ICON[m]}
      </ToggleGroupItem>
    );
  };
  return (
    <ToggleGroup
      type="single"
      aria-label="Page tools"
      value={shown === "pointer" ? "" : shown}
      // Pressing the tool that is on turns it off: back to using the page.
      onValueChange={(next) => setMode(next || "pointer")}
      className="modebar"
    >
      {MODES.filter((m) => m !== "pointer").map(item)}
    </ToggleGroup>
  );
}

/** The mode switch on a phone: Pointer, Annotate and Edit, named, across the top of the notes sheet. */
export function ModeSwitch(): ReactElement {
  const { shown, archived } = useMode();
  return (
    <ToggleGroup
      type="single"
      aria-label="Mode"
      value={shown}
      onValueChange={(next) => next && setMode(next as Mode)}
      className="seg"
    >
      {MODES.map((m) => (
        <ToggleGroupItem
          key={m}
          value={m}
          data-mode={m}
          disabled={archived && m !== "pointer"}
          title={modeHint(m, archived)}
          className="seg-i"
        >
          {MODE_ICON[m]}
          {MODE_NAME[m]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Third-party packs run their own code inside the page, which is also where annotations and button presses come from. */
export function Notice(): ReactElement {
  const packs = useReview((s) => s.packs);
  // Lead with what to do: on a phone the line is cut to fit.
  const text = `Third-party pack code runs in this page: check queued items before you send (${packs.join(", ")}).`;
  return (
    <div className="notice" hidden={!packs.length} title={packs.length ? text : undefined}>
      {packs.length ? text : null}
    </div>
  );
}

/** The artifact, in a sandboxed frame (the bridge talks to it, review-frame.ts). Not React's own: it may be one drawn ahead. */
export function Frame(): ReactElement {
  return <div className="contents" ref={mountFrame} />;
}

const ITEM = "max-xs:min-h-[var(--touch)]";

/** The ⋯ menu. Choosing an item closes it. */
export function MoreMenu(): ReactElement {
  const open = useReview((s) => s.menuOpen);
  const archived = useReview((s) => s.archived);
  const trigger = useRef<HTMLButtonElement>(null);
  const page = useNav((s) => s.page);
  const pins = useSide((s) => s.pins);
  const projects = useSide((s) => s.projects);
  const here = useHere();
  const copies = OWNER && page ? page.copies.filter((c) => c.id !== page.id && !c.missing) : [];
  // The page's own items, in the order every ⋯ menu of a page has (page-menu.tsx); the rest are this page's commands.
  const items: PageMenuItems = {
    ...(copies.length
      ? {
          "open-copy": {
            label: "Open a copy",
            title: "The same page in another worktree",
            copies: copies.map((c) => ({ label: c.label, href: openUrl(c.id) })),
          },
        }
      : {}),
    ...(OWNER
      ? {
          "copy-link": {
            label: "Copy review link",
            onSelect: () => void copyText(S().links?.remote || location.href, "Review link"),
          },
          share: {
            label: "Share…",
            title: "Every link to this page, and a named link for one teammate's device",
            onSelect: showShare,
          },
          // The owner's menu only: OWNER is never a reviewer. An archived page may be moved too.
          ...(here ? { move: moveItem(here, REVIEW_IO, projects) } : {}),
          // An archived page is not pinned (the server refuses it).
          ...(here && !archived
            ? {
                pin: pinItem(
                  here,
                  pins.some((r) => r.id === here.id),
                  REVIEW_IO,
                ),
              }
            : {}),
          "copy-path": {
            label: "Copy file path",
            onSelect: () => void copyText(BOOT.file, "File path"),
          },
          archive: archived
            ? { cmd: "unarchive", label: "Unarchive page", onSelect: () => void unarchivePage() }
            : { label: "Archive page", onSelect: () => void archivePage() },
        }
      : {}),
  };
  return (
    <DropdownMenu
      // Not modal: the page stays live behind the menu, and a click on it both closes the menu and does its work.
      modal={false}
      open={open}
      onOpenChange={(next) => {
        set({ menuOpen: next });
        if (next && OWNER) void loadAgentPrompt();
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon"
          className="icon-btn menu-btn"
          aria-label="More"
        >
          <ShapeIcon shapes={DOTS} size={16} />
        </Button>
      </DropdownMenuTrigger>
      {/* No exit animation: the menu is gone the moment it closes, so a click right after lands on the live page behind it, not on a fading item that would still take it. */}
      <DropdownMenuContent
        align="end"
        className="min-w-55 data-[state=closed]:animate-none!"
        onCloseAutoFocus={(e) => shareFocusing() && e.preventDefault()}
      >
        <PageMenuList items={items} className={ITEM} />
        {Object.keys(items).length ? <DropdownMenuSeparator /> : null}
        {OWNER ? (
          <DropdownMenuItem
            data-cmd="goto"
            className={ITEM}
            title={`Pages and parts of every project (${shortcut("K")})`}
            // After the menu has closed and given its focus back, as the dialog takes focus.
            onSelect={() => setTimeout(() => openSwitcher(trigger.current), 0)}
          >
            Go to page…
            <DropdownMenuShortcut>{shortcut("K")}</DropdownMenuShortcut>
          </DropdownMenuItem>
        ) : null}
        {OWNER ? (
          <>
            <DropdownMenuItem
              data-cmd="next-unanswered"
              className={ITEM}
              title="The next page in the hub's inbox with notes no agent answered"
              onSelect={() => void nextUnanswered()}
            >
              Next page with unanswered notes
            </DropdownMenuItem>
          </>
        ) : null}
        {OWNER ? (
          <DropdownMenuItem
            data-cmd="copy-agent-prompt"
            className={ITEM}
            title="A prompt that tells your agent to poll this page for feedback"
            onSelect={() => void copyAgentPrompt()}
          >
            Copy agent prompt
          </DropdownMenuItem>
        ) : null}
        {OWNER ? (
          <DropdownMenuItem
            data-cmd="history"
            className={ITEM}
            title="Every version of this page, and what changed since you last looked"
            onSelect={() => openHistory()}
          >
            History…
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem data-cmd="reload" className={ITEM} onSelect={() => loadFrame()}>
          Reload page
        </DropdownMenuItem>
        {OWNER ? (
          <DropdownMenuItem asChild className={ITEM}>
            <a data-cmd="export" href={`/s/${BOOT.id}/export`}>
              Download standalone HTML
            </a>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
