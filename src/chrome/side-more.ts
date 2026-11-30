// "Load more" in the sidebar: a project's next 5 open pages, appended to the ones it shows. Shared by the hub's
// store and the review page's.
import type { SidebarProject, SidebarProjectMoreResponse } from "../shared/hub-api.ts";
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
