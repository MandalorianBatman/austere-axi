// The hub's lists as the review page reads them (its ⋯ menu, Move, the crumb): the owner's app (shell.tsx) puts them here.
import { create } from "zustand";
import type { ProjectSummary, ShellPage, SidebarRow } from "../shared/hub-api.ts";

interface SideState {
  projects: ProjectSummary[];
  pages: ShellPage[];
  /** The Pinned section, in the owner's order. */
  pins: SidebarRow[];
}

export const useSide = create<SideState>()(() => ({ projects: [], pages: [], pins: [] }));
