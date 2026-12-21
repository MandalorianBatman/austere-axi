// What frames the artifact: the title, the page tools (Annotate and Edit in the top bar; on a phone, the mode switch in the sheet), the ⋯ menu,
// the notice about third-party packs, the iframe itself, and a hosted page's footer with its report box.
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Hand, MousePointer2, Pencil } from "lucide-react";
import { ShapeIcon } from "./icon.tsx";
import type { Shape } from "./icons.ts";
import { BOOT, EMBEDDED, HOSTED, NAV, OWNER, shortcut, tabAsServed } from "./review-env.ts";
import { PageMenuList } from "./page-menu.tsx";
import type { PageMenuItems } from "./page-menu.tsx";
import { moveItem, pinItem } from "./page-actions.ts";
import { REVIEW_IO } from "./review-sidebar.tsx";
import { useSide } from "./review-side.ts";
import { archivePage, unarchivePage } from "./review-page.ts";
import { HOSTED_OFF_HINT, useHostedPages } from "./hosted-state.ts";
import { openPublish, shareFocusing, showShare } from "./review-share.ts";
import { copyAgentPrompt, copyText, loadAgentPrompt } from "./review-clipboard.ts";
import { post } from "./review-bridge.ts";
import { loadFrame } from "./review-frame.ts";
import { mountFrame } from "./review-frame-ahead.ts";
import { downloadStandalone, getInvite } from "./review-hosted.ts";
import { openHistory } from "./review-history.ts";
import { Crumbs } from "./review-nav.tsx";
import { useHere } from "./review-panel.tsx";
import { nextUnanswered, openSwitcher, openUrl, useNav } from "./review-nav.ts";
import { S, readOnly, set, setMode, useReview } from "./review-store.ts";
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
import { Label } from "@/chrome/ui/label";
import { Textarea } from "@/chrome/ui/textarea";

const DOTS: Shape[] = [5, 12, 19].map((cx): Shape => [
  "circle",
  { cx, cy: 12, r: 1.6, fill: "currentColor", stroke: "none" },
]);

/** The page's title, after the owner's breadcrumb. Who a reviewer is shows as their face in the presence (and here,
 * for a screen reader). */
export function TitleBlock(): ReactElement {
  const title = useReview((s) => s.title);
  const name = useReview((s) => s.viewerName);
  useEffect(() => {
    // A public page arrives with its real title in the tab; the boot's may be the placeholder of other hosted pages.
    // Opened inside the app (not the page this document was served for), the tab has another page's title.
    if (HOSTED?.public && title === BOOT.title && tabAsServed()) return;
    nameTab(`${title} · austere`);
  }, [title]);
  return (
    <div className="bar-title">
      {NAV ? <Crumbs /> : null}
      <h1 className="title">{title}</h1>
      {HOSTED?.byline ? (
        <span className="byline" title={HOSTED.byline}>{`by ${HOSTED.byline}`}</span>
      ) : null}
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
  const shown = useReview((s): Mode | "read" => (readOnly(s) ? "read" : s.mode));
  const canWrite = useReview((s) => s.canWrite);
  useEffect(() => {
    post({ type: "mode", mode: shown, readOnly: !canWrite });
  }, [shown, canWrite]);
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

/** The modes this page offers, the one in force, and what each does. An archived page takes no notes, so it is in Pointer. */
function useModes(): { shown: Mode; archived: boolean; modes: Mode[] } {
  const mode = useReview((s) => s.mode);
  const hostedEdit = useReview((s) => s.hostedEdit);
  const archived = useReview((s) => s.archived);
  // Edit: local pages, or hosted ones on a service that knows edits.
  const modes: Mode[] =
    HOSTED && !hostedEdit ? ["pointer", "annotate"] : ["pointer", "annotate", "edit"];
  return { shown: archived ? "pointer" : mode, archived, modes };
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
  const { shown, archived, modes } = useModes();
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
      {modes.filter((m) => m !== "pointer").map(item)}
    </ToggleGroup>
  );
}

/** The mode switch on a phone: Pointer, Annotate and Edit, named, across the top of the notes sheet. */
export function ModeSwitch(): ReactElement {
  const { shown, archived, modes } = useModes();
  return (
    <ToggleGroup
      type="single"
      aria-label="Mode"
      value={shown}
      onValueChange={(next) => next && setMode(next as Mode)}
      className="seg"
    >
      {modes.map((m) => (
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

/** The ⋯ menu. Choosing an item closes it; the share note and a download in progress keep it open. */
export function MoreMenu(): ReactElement {
  const open = useReview((s) => s.menuOpen);
  const unlisted = useReview((s) => s.unlisted);
  const archived = useReview((s) => s.archived);
  const exporting = useReview((s) => s.exporting);
  const trigger = useRef<HTMLButtonElement>(null);
  const page = useNav((s) => s.page);
  const pins = useSide((s) => s.pins);
  const projects = useSide((s) => s.projects);
  const here = useHere();
  const hostedOff = useHostedPages((s) => s.on === false);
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
    ...((OWNER || HOSTED) && !(HOSTED && !unlisted)
      ? {
          "copy-link": {
            label: HOSTED ? "Copy page link" : "Copy review link",
            // Hosted, the URL without its fragment: the invite token is already out of the address bar.
            onSelect: () =>
              void copyText(
                HOSTED ? location.origin + location.pathname : S().links?.remote || location.href,
                HOSTED ? "Page link" : "Review link",
              ),
          },
        }
      : {}),
    ...(OWNER
      ? {
          share: {
            label: "Share…",
            title: "Every link to this page, and a named link for one teammate's device",
            onSelect: showShare,
          },
          publish: hostedOff
            ? { label: "Publish", locked: true, title: HOSTED_OFF_HINT }
            : {
                label: "Publish",
                title: "Publish a hosted link to this page",
                onSelect: openPublish,
              },
          // The owner's menu only: OWNER is never a reviewer or a hosted viewer. An archived page may be moved too.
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
        {NAV && !EMBEDDED ? (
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
        {OWNER && !EMBEDDED ? (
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
        {HOSTED && unlisted === false ? (
          <div
            data-share-note
            className="max-w-75 cursor-text px-2.5 py-2 text-[length:var(--fs-sm)] leading-[1.45] text-muted-foreground"
          >
            Only the owner can share this page. To invite someone, they run
            <code className="my-1 block text-2xs whitespace-nowrap text-foreground select-all">
              austere-axi publish &lt;file&gt; --invite "Name"
            </code>
            which prints a link for that person.
          </div>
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
        {HOSTED ? (
          <DropdownMenuItem
            data-cmd="export"
            className={ITEM}
            disabled={exporting}
            // The menu stays open on "Preparing download…" until the file is saved or the banner says why not.
            onSelect={(e) => {
              e.preventDefault();
              void downloadStandalone().then(() => set({ menuOpen: false }));
            }}
          >
            {exporting ? "Preparing download…" : "Download standalone HTML"}
          </DropdownMenuItem>
        ) : OWNER ? (
          <DropdownMenuItem asChild className={ITEM}>
            <a data-cmd="export" href={`${BOOT.hosted?.base ?? `/s/${BOOT.id}`}/export`}>
              Download standalone HTML
            </a>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Hosted: a report box that sends to the service, and the footer that opens it. */
export function HostedFoot(): ReactElement | null {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const [done, setDone] = useState(false);
  const [sending, setSending] = useState(false);
  const openButton = useRef<HTMLButtonElement>(null);
  const doneText = useRef<HTMLSpanElement>(null);
  const wasOpen = useRef(false);
  // Opening the box puts the cursor in it; closing it (Cancel) gives the keyboard back to Report.
  useEffect(() => {
    if (open) document.getElementById("austere-report")?.focus();
    else if (wasOpen.current) openButton.current?.focus();
    wasOpen.current = open;
  }, [open]);
  // A sent report replaces the Report button: the keyboard goes to the thanks, which is announced.
  useEffect(() => {
    if (done) doneText.current?.focus();
  }, [done]);
  if (!HOSTED) return null;
  const report = HOSTED.report;
  const send = async (): Promise<void> => {
    const text = reason.trim();
    if (!text || !report || sending) return;
    setSending(true);
    setStatus("Sending…");
    try {
      const invite = getInvite();
      const r = await fetch(report, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(invite ? { "X-Austere-Invite": invite } : {}),
        },
        body: JSON.stringify({ reason: text }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setReason("");
      setStatus("");
      setOpen(false);
      setDone(true);
    } catch (err) {
      setStatus(
        err instanceof Error && err.message.startsWith("HTTP ")
          ? `The service answered ${err.message.slice(5)}. Your report is still here: try again.`
          : "Couldn't reach the service. Your report is still here: try again.",
      );
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      {report ? (
        <form
          className="report-box"
          hidden={!open}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Label htmlFor="austere-report">What is wrong with this page?</Label>
          <Textarea
            id="austere-report"
            rows={3}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="report-row">
            <span className="report-status" role="status">
              {status}
            </span>
            <Button type="button" size="xs" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={!reason.trim() || sending}>
              Send report
            </Button>
          </div>
        </form>
      ) : null}
      <footer className="hosted-foot">
        <a
          href="https://github.com/MandalorianBatman/austere-axi"
          target="_blank"
          rel="noopener noreferrer"
        >
          Made with austere-axi
        </a>
        {report ? (
          <>
            <span aria-hidden="true">·</span>
            {done ? (
              <span className="report-done" role="status" tabIndex={-1} ref={doneText}>
                Reported. Thank you.
              </span>
            ) : (
              <Button
                type="button"
                variant="link"
                size="xs"
                ref={openButton}
                className="report-open h-auto p-0 font-[inherit] text-muted-foreground no-underline hover:text-foreground hover:underline"
                onClick={() => {
                  setOpen(true);
                  setStatus("");
                }}
              >
                Report
              </Button>
            )}
          </>
        ) : null}
      </footer>
    </>
  );
}
