// The pages and projects around a review page, for a signed-in hosted viewer's sidebar (review-sidebar.tsx), the crumb
// and the page's menu, and which projects are folded (the list the hub keeps, side-state.ts). In the local owner's app
// the lists are the hub's (shell.tsx shares them here).
import { create } from "zustand";
import type {
  PagesResponse,
  ProjectSummary,
  ProjectsResponse,
  SharedPage,
  SharedResponse,
  ShellPage,
  SidebarRow,
} from "../shared/hub-api.ts";
import { ACCOUNT } from "./review-env.ts";
import { get } from "./hub-http.ts";
import type { SideStatus } from "./views.ts";
import { CLOSED_PROJECTS, flip, stored } from "./side-state.ts";

interface SideState {
  projects: ProjectSummary[];
  pages: ShellPage[];
  /** The owner's pinned pages in order (the owner's app shares the hub's); empty for a hosted viewer. */
  pins: SidebarRow[];
  closed: string[];
  status: SideStatus;
}

export const useSide = create<SideState>()(() => ({
  projects: [],
  pages: [],
  pins: [],
  closed: stored<string[]>(CLOSED_PROJECTS, []),
  status: "loading",
}));

export function toggleClosed(id: string): void {
  useSide.setState({ closed: flip(CLOSED_PROJECTS, useSide.getState().closed, id) });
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

/**
 * Reads a signed-in viewer's lists again (the local owner's come from the hub's store). A failure leaves the old ones
 * and says so in `status`: the sidebar is a convenience, the review is the page.
 */
export async function loadSide(signal: AbortSignal): Promise<void> {
  try {
    const [p, pg, shared] = await Promise.all([
      get<ProjectsResponse>("/hub/api/projects", signal),
      get<PagesResponse>("/hub/api/pages", signal),
      loadShared(signal),
    ]);
    const group = sharedGroup(shared.length);
    if (!signal.aborted)
      useSide.setState({
        projects: [...p.projects, ...group],
        pages: [...pg.pages, ...shared],
        status: "ready",
      });
  } catch {
    // not signed in, or the service is gone: the sidebar keeps what it had
    if (!signal.aborted) useSide.setState({ status: "error" });
  }
}
