// The review page: the artifact frame and, beside it, the side panel (the page's properties and the notes). Panels read the store (review-store.ts).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { Menu, PanelLeft, Search } from "lucide-react";
import { EMBEDDED, HOSTED, NAV, OWNER, enterPage, leavePage, shortcut } from "./review-env.ts";
import { startPage } from "./review-start.ts";
import type { Boot } from "./review-types.ts";
import { useAttachFeed } from "./review-attach.ts";
import { useBanner } from "./review-banner.ts";
import { PanelBoundary } from "./review-boundary.tsx";
import { ChangesButton, PresencePill, SheetStatus, SinceBar } from "./review-bar.tsx";
import { useHighlightSync } from "./review-changes.ts";
import { useNotesSync } from "./review-note-marks.ts";
import { Composer } from "./review-composer.tsx";
import { Dialogs } from "./review-dialogs.tsx";
import { useFrameMessages } from "./review-frame.ts";
import { useHistoryFeed } from "./review-history.ts";
import { HistoryPanel } from "./review-history-panel.tsx";
import { LogoMark } from "./logo-mark.tsx";
import { useNarrow, useRootClass } from "./review-hooks.ts";
import { Log } from "./review-log.tsx";
import { OwnerNav } from "./review-nav.tsx";
import { openSwitcher } from "./review-nav.ts";
import { setViewers } from "./review-presence.ts";
import { Queue } from "./review-queue.tsx";
import { PanelHead, SheetToggle, useCovered } from "./review-tabs.tsx";
import { PanelToggle, PanelTop } from "./review-panel.tsx";
import { setSheet, useReview } from "./review-store.ts";
import {
  Frame,
  HostedFoot,
  ModeBar,
  ModeSwitch,
  MoreMenu,
  Notice,
  TitleBlock,
  useModeEffects,
} from "./review-viewer.tsx";
import { ReviewSidebar, SideData } from "./review-sidebar.tsx";
import { useSidebarOpen } from "./side-state.ts";
import { Button } from "@/chrome/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/chrome/ui/sheet";
import { SidebarProvider, useSidebar } from "@/chrome/ui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/chrome/ui/tooltip";

/** What the page says above the frame: a notice with its buttons, and short confirmations. */
function Banner(): ReactElement {
  const { text, actions } = useBanner();
  return (
    <div className="banner" hidden={!text}>
      <span>{text}</span>
      {actions.map((a) =>
        a.href ? (
          <Button asChild size="xs" variant="outline" key={a.label}>
            <a href={a.href}>{a.label}</a>
          </Button>
        ) : (
          <Button type="button" size="xs" variant="outline" key={a.label} onClick={a.onClick}>
            {a.label}
          </Button>
        ),
      )}
    </div>
  );
}

/** What the owner's page does on its own while it is open: keeps the history and the agent setting current. */
function OwnerEffects(): null {
  useHistoryFeed();
  useAttachFeed();
  return null;
}

/**
 * The bar's toggle for the projects sidebar (Ctrl/Cmd+B too), as the hub's: under SHEET_BELOW it opens the sheet (on a
 * phone, a menu button); on a wide screen it is there only while the sidebar is folded (the sidebar's own header folds it).
 */
function SideToggle(): ReactElement | null {
  const { isMobile, state, open, openMobile, toggleSidebar } = useSidebar();
  const btn = useRef<HTMLButtonElement>(null);
  const was = useRef(state);
  useEffect(() => {
    const before = was.current;
    was.current = state;
    if (isMobile || before === state) return;
    const active = document.activeElement;
    const lost = !active || active === document.body;
    // Opened from here (a press, Ctrl+B): this button is gone with the focus it had. The sidebar's fold button takes it.
    if (state === "expanded") {
      if (lost)
        document
          .querySelector<HTMLElement>('[data-slot="sidebar-container"] .side-collapse')
          ?.focus();
      return;
    }
    // Folded from inside the sidebar (its button, Ctrl+B): focus would stay in a part that is gone. It comes here.
    if (lost || active.closest('[data-slot="sidebar-container"]')) btn.current?.focus();
  }, [isMobile, state]);
  if (!isMobile && state !== "collapsed") return null;
  const label = `Toggle the projects sidebar (${shortcut("B")})`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={btn}
          type="button"
          variant="ghost"
          size="icon-sm"
          data-sidebar="trigger"
          className="side-toggle flex-none"
          aria-controls="side"
          aria-expanded={isMobile ? openMobile : open}
          aria-keyshortcuts="Control+B Meta+B"
          aria-label={label}
          onClick={toggleSidebar}
        >
          <PanelLeft className="max-xs:hidden" aria-hidden="true" />
          <Menu className="hidden max-xs:block" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The local owner's way home and to the search on a phone, where the top bar is not drawn over a page: the mark, and a
 * button for the quick switcher.
 */
function PhoneNav(): ReactElement {
  return (
    <>
      <a className="bar-home flex-none" href="/?view=inbox" aria-label="Inbox">
        <LogoMark size={20} />
      </a>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="bar-search icon-btn flex-none"
        aria-label="Search pages and parts"
        onClick={() => openSwitcher()}
      >
        <Search aria-hidden="true" />
      </Button>
    </>
  );
}

/** The review header needs about 900 px of its own: under this width the sidebar is a sheet over the page, not a column. */
export const SHEET_BELOW = 1100;

/** The page of a viewer signed in to the cloud sits beside the projects sidebar (wide: it pushes the page; narrow: a sheet over it). */
function WithSidebar({ children }: { children: ReactElement }): ReactElement {
  // Open on a wide screen, so the viewer moves between pages without the hub; a sheet starts closed. A stored choice wins.
  const side = useSidebarOpen(window.innerWidth >= SHEET_BELOW);
  return (
    <SidebarProvider className="review-shell min-h-0" breakpoint={SHEET_BELOW} {...side}>
      <PanelBoundary name="The projects sidebar">
        <SideData />
        <ReviewSidebar />
      </PanelBoundary>
      {children}
    </SidebarProvider>
  );
}

function App({ inApp }: { inApp: boolean }): ReactElement {
  useRootClass(
    "is-archived",
    useReview((s) => s.archived),
  );
  useHighlightSync();
  useNotesSync();
  useFrameMessages();
  // History takes the place of the notes, the queue and the composer: what is covered takes no focus.
  const covered = useCovered();
  const narrow = useNarrow();
  // Collapsed, the panel leaves the page the full width (narrow, the bar's toggle opens the sheet instead).
  const closed = useReview((s) => !s.panelOpen);
  useRootClass("panel-closed", closed && !narrow);
  const sheetOpen = useReview((s) => s.sheetOpen);
  const canWrite = useReview((s) => s.canWrite);
  useModeEffects();
  const panel = (
    <>
      <PanelBoundary name="The sheet's grip">
        <PanelHead>{narrow && canWrite ? <ModeSwitch /> : null}</PanelHead>
      </PanelBoundary>
      {/* Narrow, the bar has no room for the agent's state: the sheet says what the owner's Details fold cannot. */}
      {narrow ? (
        <PanelBoundary name="The agent's state">
          <SheetStatus />
        </PanelBoundary>
      ) : null}
      {OWNER ? (
        <PanelBoundary name="The page properties">
          <PanelTop />
        </PanelBoundary>
      ) : null}
      <div className={`panel-bottom${covered ? " covered" : ""}`}>
        <PanelBoundary name="The conversation">
          <Log inert={covered} />
        </PanelBoundary>
        <PanelBoundary name="The queue">
          <Queue inert={covered} />
        </PanelBoundary>
        <PanelBoundary name="The note box">
          <Composer inert={covered} />
        </PanelBoundary>
        {OWNER ? (
          <PanelBoundary name="The history">
            <HistoryPanel />
          </PanelBoundary>
        ) : null}
        <PanelBoundary name="The page footer">
          <HostedFoot />
        </PanelBoundary>
      </div>
    </>
  );
  const page = (
    <>
      <div className="app">
        <header className="bar">
          <div className="bar-start">
            {NAV && !EMBEDDED ? HOSTED ? <SideToggle /> : <PhoneNav /> : null}
            {/* The owner's bar or sidebar carries the name; a reviewer's page, which has neither, starts with the mark. */}
            {NAV && !EMBEDDED ? null : (
              <span className="bar-mark flex-none" aria-hidden="true">
                <LogoMark size={18} />
              </span>
            )}
            <PanelBoundary name="The page title">
              <TitleBlock />
            </PanelBoundary>
          </div>
          <div className="bar-right">
            <PanelBoundary name="The page bar">
              {/* The page tools, at the top of the page: Annotate (click a part) and Edit text. */}
              {narrow || !canWrite ? null : <ModeBar />}
              <ChangesButton />
              <span
                className="viewers"
                role="group"
                aria-label="On this page"
                ref={setViewers}
                hidden
              />
              <PresencePill />
              <MoreMenu />
              {/* Narrow, the panel is the notes sheet: the same place in the bar opens it. */}
              {narrow ? <SheetToggle /> : <PanelToggle />}
            </PanelBoundary>
          </div>
        </header>
        <PanelBoundary name="The banner">
          <Banner />
        </PanelBoundary>
        {OWNER ? (
          <PanelBoundary name="The page's live feeds">
            <OwnerEffects />
          </PanelBoundary>
        ) : null}
        {OWNER ? (
          <PanelBoundary name="The dialogs">
            <Dialogs />
          </PanelBoundary>
        ) : null}
        {NAV && !EMBEDDED ? (
          <PanelBoundary name="The page switcher">
            <OwnerNav />
          </PanelBoundary>
        ) : null}
        <PanelBoundary name="The pack notice">
          <Notice />
        </PanelBoundary>
        {OWNER ? (
          <PanelBoundary name="The changes since you looked">
            <SinceBar />
          </PanelBoundary>
        ) : null}
        <div className="main">
          <main className="stage" id="content" tabIndex={-1} aria-label="Page under review">
            <PanelBoundary name="The page">
              <Frame />
            </PanelBoundary>
          </main>
          {narrow ? (
            // A phone: the notes are a bottom sheet. Closed, it is not in the page at all; open, it holds focus.
            <Sheet open={sheetOpen} onOpenChange={setSheet}>
              <SheetContent
                side="bottom"
                showCloseButton={false}
                id="notes-sheet"
                className="panel"
                aria-describedby={undefined}
                onCloseAutoFocus={(ev) => {
                  ev.preventDefault();
                  document.querySelector<HTMLElement>(".panel-toggle")?.focus();
                }}
              >
                <SheetTitle className="sr-only">Review notes</SheetTitle>
                {panel}
              </SheetContent>
            </Sheet>
          ) : (
            <aside className="panel" id="review-panel" aria-label="Review panel">
              {panel}
            </aside>
          )}
        </div>
      </div>
    </>
  );
  // In the owner's app the shell draws the bar or sidebar and the skip link.
  if (inApp) return <TooltipProvider>{page}</TooltipProvider>;
  return (
    <TooltipProvider>
      {/* First in the document, so it is the first Tab stop whatever the sidebar holds. */}
      <a className="skip-link" href="#content">
        Skip to the page
      </a>
      {NAV ? <WithSidebar>{page}</WithSidebar> : page}
    </TooltipProvider>
  );
}

/** Draws the page into the body, at once: the code that boots after this finds the markup there. */
export function mountApp(): void {
  // A public page's text, written by the service for search engines: the first render clears the body.
  const text = document.getElementById("page-text");
  const root = createRoot(document.body);
  // The panels have their own boundaries; this one is for what is left (the hooks of App, the tooltip provider).
  flushSync(() =>
    root.render(
      <PanelBoundary name="The review page">
        <App inApp={false} />
      </PanelBoundary>,
    ),
  );
  if (!text) return;
  text.setAttribute("aria-hidden", "true");
  // Also keeps it out of the tab order, text selection and find-in-page (the frame shows the same words).
  text.inert = true;
  // Inline: the service styles the article by its id for readers without JavaScript.
  text.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)";
  document.body.append(text);
}

/**
 * One page in the owner's app (shell.tsx), keyed by its id there: it enters the page before anything of it draws,
 * starts it once the frame is in the page, and leaves it in the same commit that draws the next one.
 */
export function ReviewPage({ boot }: { boot: Boot }): ReactElement | null {
  const [shown, setShown] = useState<Boot | null>(null);
  useLayoutEffect(() => {
    enterPage(boot);
    // The page's modules (review-env.ts) move to it first; then it draws, before the browser paints.
    // oxlint-disable-next-line react/set-state-in-effect
    setShown(boot);
    return leavePage;
  }, [boot]);
  return shown === boot ? (
    <PanelBoundary name="The review page">
      <Started />
    </PanelBoundary>
  ) : null;
}

/** A layout effect runs after the children's refs: the frame is there for startPage to load. */
function Started(): ReactElement {
  useLayoutEffect(() => startPage(), []);
  return <App inApp />;
}
