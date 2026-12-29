// The data behind the review page's projects sidebar (review-sidebar.tsx): the hub's projects and pages, and which
// projects are folded (the same list the hub keeps, side-state.ts). Owner on the local server only.
import { create } from "zustand";
import type { AccessRequestsResponse } from "../cli/server.ts";
import type {
  PagesResponse,
  ProjectSummary,
  ProjectsResponse,
  SharedPage,
  SharedResponse,
  ShellPage,
  SidebarInbox,
  SidebarProjects,
  SidebarResponse,
  SidebarRow,
} from "../shared/hub-api.ts";
import { ACCOUNT } from "./review-env.ts";
import { loadHostedPages } from "./hosted-state.ts";
import { get } from "./hub-http.ts";
import { pinMark, pinsAfterRead } from "./page-actions.ts";
import type { SideStatus } from "./views.ts";
import { CLOSED_PROJECTS, CLOSED_SECTIONS, flip, stored } from "./side-state.ts";
import { keepMore, sameRun, withMore } from "./side-more.ts";

interface SideState {
  projects: ProjectSummary[];
  pages: ShellPage[];
  /** The Inbox section; null for a hosted viewer (austere cloud has no such route). */
  inbox: SidebarInbox | null;
  /** The Projects section the server builds; null for a hosted viewer. */
  sideProjects: SidebarProjects | null;
  /** The Pinned section, in the owner's order; empty hides it. */
  pins: SidebarRow[];
  /** Access requests waiting for the owner: the count on Settings. */
  waiting: number;
  closed: string[];
  /** Sections the owner folded ("inbox", "projects"). */
  closedSections: string[];
  status: SideStatus;
}

export const useSide = create<SideState>()(() => ({
  projects: [],
  pages: [],
  inbox: null,
  sideProjects: null,
  pins: [],
  waiting: 0,
  closed: stored<string[]>(CLOSED_PROJECTS, []),
  closedSections: stored<string[]>(CLOSED_SECTIONS, []),
  status: "loading",
}));

export function toggleClosed(id: string): void {
  useSide.setState({ closed: flip(CLOSED_PROJECTS, useSide.getState().closed, id) });
}

export function toggleSection(id: string): void {
  useSide.setState({
    closedSections: flip(CLOSED_SECTIONS, useSide.getState().closedSections, id),
  });
}

/** The pinned rows in `ids` order, before the server has said so. */
export function setPinOrder(ids: string[]): void {
  const byId = new Map(useSide.getState().pins.map((r) => [r.id, r]));
  useSide.setState({ pins: ids.flatMap((id) => byId.get(id) ?? []) });
}

/** A project's next 5 open pages, added to the sidebar. Rejects when they could not be read. */
export async function loadMoreProject(id: string): Promise<void> {
  const project = useSide.getState().sideProjects?.items.find((p) => p.id === id);
  if (!project) return;
  const more = await withMore(project);
  useSide.setState((s) =>
    s.sideProjects
      ? {
          sideProjects: {
            ...s.sideProjects,
            items: s.sideProjects.items.map((p) => (p.id === id && sameRun(p, project) ? more : p)),
          },
        }
      : {},
  );
}

/** The group of pages other accounts granted this one: a project in the sidebar, as the cloud's Shared view lists them. */
export const SHARED = "~shared";

export function sharedPage(p: SharedPage): ShellPage {
  return {
    id: p.id,
    project_id: SHARED,
    project: "Shared with you",
    rel_path: p.title ? "" : p.id,
    title: p.title,
    updated_at: 0,
    activity: 0,
    open_id: p.id,
    copies: [],
    unanswered: 0,
    addressed: 0,
    held: 0,
    attach: "off",
    needs_you: false,
    changed: 0,
    failed: 0,
    waiting_on_agent: false,
    taker: null,
    run_active: false,
    group: "quiet",
  };
}

/** The sidebar's "Shared with you" group for `pages` shared pages: none when there are none. */
export function sharedGroup(pages: number): ProjectSummary[] {
  return pages
    ? [
        {
          id: SHARED,
          name: "Shared with you",
          roots: [],
          same_as: null,
          pages,
          unanswered: 0,
          needs_you: 0,
        },
      ]
    : [];
}

/** The pages shared with the signed-in account. A failure shows none: the account's own pages still list. */
async function loadShared(signal: AbortSignal): Promise<ShellPage[]> {
  if (!ACCOUNT) return [];
  try {
    return (await get<SharedResponse>("/hub/api/shared", signal)).pages.map(sharedPage);
  } catch {
    return [];
  }
}

/** Reads the lists again. A failure leaves the old ones and says so in `status`: the sidebar is a convenience, the review is the page. */
export async function loadSide(signal: AbortSignal): Promise<void> {
  const mark = pinMark();
  try {
    const [p, pg, shared, side, asks] = await Promise.all([
      get<ProjectsResponse>("/hub/api/projects", signal),
      get<PagesResponse>("/hub/api/pages", signal),
      loadShared(signal),
      ACCOUNT ? null : get<SidebarResponse>("/hub/api/sidebar", signal),
      ACCOUNT ? { waiting: [] } : get<AccessRequestsResponse>("/hub/api/people/requests", signal),
      // The Publish item's lock in every menu; never rejects.
      ACCOUNT ? null : loadHostedPages(signal),
    ]);
    const group = sharedGroup(shared.length);
    if (!signal.aborted)
      useSide.setState({
        projects: [...p.projects, ...group],
        pages: [...pg.pages, ...shared],
        inbox: side?.inbox ?? null,
        sideProjects: keepMore(useSide.getState().sideProjects, side?.projects ?? null),
        // A save of the pin order on its way, or landed since this read began: the owner's order stands.
        pins: pinsAfterRead(mark, useSide.getState().pins, side?.pins),
        waiting: asks.waiting.length,
        status: "ready",
      });
  } catch {
    // not signed in as the owner, or the server is gone: the sidebar keeps what it had
    if (!signal.aborted) useSide.setState({ status: "error" });
  }
}
