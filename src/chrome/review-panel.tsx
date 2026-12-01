// The review page's side panel: the toggle in the top bar, and the panel's top part, the owner's rows and actions,
// with the divider that sets its height. The notes (or History) fill the bottom part (review-app.tsx).
import { useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import { PanelRight } from "lucide-react";
import type { ShellPage } from "../shared/hub-api.ts";
import { moveItem, pinItem } from "./page-actions.ts";
import { AgentRow } from "./review-attach.tsx";
import { OWNER, SID } from "./review-env.ts";
import { ago } from "./review-format.ts";
import { openHistory } from "./review-history.ts";
import { useNow } from "./review-hooks.ts";
import { archivePage, unarchivePage } from "./review-page.ts";
import { ShareSection } from "./review-share.tsx";
import { REVIEW_IO } from "./review-sidebar.tsx";
import { useSide } from "./review-side.ts";
import { SPLIT_MAX, SPLIT_MIN, setPanelOpen, setSplit, useReview } from "./review-store.ts";
import { Button } from "@/chrome/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";

/** The sidebar's row for this page (the owner's): the page's id is what the pins are listed by. */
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

/** Drag, or use the arrow keys, to set how tall the top part is. */
function Divider(): ReactElement {
  const split = useReview((s) => s.split);
  const drag = useRef<{ y: number; height: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the page properties"
      aria-valuenow={split}
      aria-valuemin={SPLIT_MIN}
      aria-valuemax={SPLIT_MAX}
      tabIndex={0}
      className="panel-divider"
      onPointerDown={(e) => {
        drag.current = { y: e.clientY, height: split };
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
            ? split - step
            : e.key === "ArrowDown"
              ? split + step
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

/** The owner's top part: the page's properties and actions, and under them the divider. The actions are the ⋯ menu's. */
export function PanelTop(): ReactElement {
  const here = useHere();
  const archived = useReview((s) => s.archived);
  const split = useReview((s) => s.split);
  const versions = useReview((s) => s.hist?.revisions.length);
  const pins = useSide((s) => s.pins);
  const projects = useSide((s) => s.projects);
  useNow();
  const moves = here ? moveItem(here, REVIEW_IO, projects).choices : undefined;
  // An archived page is not pinned (the server refuses it).
  const pin =
    here && !archived
      ? pinItem(
          here,
          pins.some((r) => r.id === here.id),
          REVIEW_IO,
        )
      : undefined;
  return (
    <>
      <section className="panel-top" aria-label="Page properties" style={{ height: split }}>
        <Row label="Project">
          <span className="prop-text">{here ? (here.project ?? "No project") : "…"}</span>
          {moves ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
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
        <AgentRow />
        <Row label="Updated">
          {here ? (
            <time
              dateTime={new Date(here.updated_at).toISOString()}
              title={new Date(here.updated_at).toLocaleString()}
            >
              {ago(here.updated_at)}
            </time>
          ) : (
            "…"
          )}
        </Row>
        <Row label="Versions">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="prop-versions"
            title="Every version of this page, and what changed since you last looked"
            onClick={() => openHistory()}
          >
            {versions ?? "…"}
          </Button>
        </Row>
        {archived ? (
          <Row label="Archived">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-prop="unarchive"
              onClick={() => void unarchivePage()}
            >
              Unarchive
            </Button>
          </Row>
        ) : null}
        <div className="prop prop-actions">
          {pin ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-prop={pin.cmd}
              title={pin.title}
              onClick={pin.onSelect}
            >
              {pin.label}
            </Button>
          ) : null}
          {archived ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-prop="archive"
              title="Put this page away; its notes are kept"
              onClick={() => void archivePage()}
            >
              Archive
            </Button>
          )}
        </div>
        <ShareSection here={here} />
      </section>
      <Divider />
    </>
  );
}
