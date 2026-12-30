// The hub's lists as the review page reads them (its ⋯ menu, Move, the crumb): the owner's app (shell.tsx) puts them here.
import { create } from "zustand";
import type { PagesResponse, ShellPage } from "../shared/hub-api.ts";

interface SideState {
  projects: PagesResponse["projects"];
  pages: ShellPage[];
}

export const useSide = create<SideState>()(() => ({ projects: [], pages: [] }));
