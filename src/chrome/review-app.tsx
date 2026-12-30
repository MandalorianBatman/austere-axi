// The review page: the artifact frame and, beside it, the side panel (the page's properties and the notes). Panels read the store (review-store.ts).
import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { OWNER, enterPage, leavePage } from "./review-env.ts";
import { startPage } from "./review-start.ts";
import type { Boot } from "./review-types.ts";
import { useBanner } from "./review-banner.ts";
import { PanelBoundary } from "./review-boundary.tsx";
import { ChangesButton, PresencePill, ReviewerFace, SheetStatus, SinceBar } from "./review-bar.tsx";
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
import { BarNav, OwnerNav } from "./review-nav.tsx";
import { Queue } from "./review-queue.tsx";
import { PanelHead, SheetToggle, useCovered } from "./review-tabs.tsx";
import { PanelToggle, PanelTop } from "./review-panel.tsx";
import { setSheet, useReview } from "./review-store.ts";
import {
  Frame,
  ModeBar,
  ModeSwitch,
  MoreMenu,
  Notice,
  TitleBlock,
  useModeEffects,
} from "./review-viewer.tsx";
import { Button } from "@/chrome/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/chrome/ui/sheet";
import { TooltipProvider } from "@/chrome/ui/tooltip";

/** What the page says above the frame: a notice with its buttons, and short confirmations. */
function Banner(): ReactElement {
  const { text, actions } = useBanner();
  return (
    // Always there, so that a screen reader says what appears in it; aria-live keeps it heard beside an open sheet.
    <div role="status" aria-live="polite">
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
    </div>
  );
}

/** What the owner's page does on its own while it is open: keeps the history and the agent setting current. */
function OwnerEffects(): null {
  useHistoryFeed();
  return null;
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
  useModeEffects();
  const panel = (
    <>
      <PanelBoundary name="The sheet's grip">
        <PanelHead>{narrow ? <ModeSwitch /> : null}</PanelHead>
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
      </div>
    </>
  );
  const page = (
    <>
      <div className="app">
        <header className="bar">
          <div className="bar-start">
            {/* The owner's bar starts with the way back to the list; a reviewer's, who has none, with the mark. */}
            {OWNER ? (
              <BarNav />
            ) : (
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
              {narrow ? null : <ModeBar />}
              <ChangesButton />
              <ReviewerFace />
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
        {OWNER ? (
          <PanelBoundary name="The page's summary">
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
  // In the owner's app the shell draws the skip link.
  if (inApp) return <TooltipProvider>{page}</TooltipProvider>;
  return (
    <TooltipProvider>
      {/* First in the document, so it is the first Tab stop. */}
      <a className="skip-link" href="#content">
        Skip to the page
      </a>
      {page}
    </TooltipProvider>
  );
}

/** Draws the page into the body, at once: the code that boots after this finds the markup there. */
export function mountApp(): void {
  const root = createRoot(document.body);
  // The panels have their own boundaries; this one is for what is left (the hooks of App, the tooltip provider).
  flushSync(() =>
    root.render(
      <PanelBoundary name="The review page">
        <App inApp={false} />
      </PanelBoundary>,
    ),
  );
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
