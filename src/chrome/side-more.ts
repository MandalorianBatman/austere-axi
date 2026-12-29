// "Load more" in the sidebar: a project's next 5 open pages, appended to the ones it shows. Shared by the hub's
// store and the review page's.
import type {
  SidebarProject,
  SidebarProjectMoreResponse,
  SidebarProjects,
} from "../shared/hub-api.ts";
import { get } from "./hub-http.ts";

/** The project with its next page of rows added (`total` stays: it is the project's open pages). Throws when the read fails. */
export async function withMore(p: SidebarProject): Promise<SidebarProject> {
  if (!p.next) return p;
  const page = await get<SidebarProjectMoreResponse>(
    `/hub/api/sidebar/project/${encodeURIComponent(p.id)}?after=${encodeURIComponent(p.next)}`,
  );
  const seen = new Set(p.rows.map((r) => r.id));
  return { ...p, rows: [...p.rows, ...page.rows.filter((r) => !seen.has(r.id))], next: page.next };
}

/**
 * A fresh read of the sidebar's projects, keeping the rows Load more added: a project whose first rows are the ones
 * already shown keeps its longer list and its cursor. A project whose head changed starts over from the new 5.
 */
export function keepMore(
  prev: SidebarProjects | null,
  next: SidebarProjects | null,
): SidebarProjects | null {
  if (!prev || !next) return next;
  const old = new Map(prev.items.map((p) => [p.id, p]));
  return {
    ...next,
    items: next.items.map((p) => {
      const o = old.get(p.id);
      if (!o || o.rows.length <= p.rows.length) return p;
      const same = p.rows.every((r, i) => o.rows[i]?.id === r.id);
      // The head is the fresh read (its status is why the sidebar is read again); the rows Load more added stay as they were read.
      return same ? { ...p, rows: [...p.rows, ...o.rows.slice(p.rows.length)], next: o.next } : p;
    }),
  };
}

/** Whether `p` is still the run `from` read: a refresh in between that changed the head or the cursor makes an answer stale. */
export const sameRun = (p: SidebarProject | undefined, from: SidebarProject): boolean =>
  !!p && p.next === from.next && p.rows.length === from.rows.length;
