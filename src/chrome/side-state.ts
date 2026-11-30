// What the hub and the review page share about the projects sidebar: whether it is open (Ctrl/Cmd+B, the trigger)
// and which projects are folded. Both live in localStorage under one key each, so a choice made on one page holds
// on the other. (shadcn's own `sidebar_state` cookie is gone: ui/sidebar.tsx does not write it.)
import { useCallback, useState } from "react";

export const SIDEBAR_OPEN = "austere:sidebar-open";
export const CLOSED_PROJECTS = "austere:hub:closed-projects";
/** The sidebar's sections the owner folded ("inbox", "projects"). */
export const CLOSED_SECTIONS = "austere:hub:closed-sections";

export function stored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}
export function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode or full: the page still works, it just forgets
  }
}

/**
 * The props for a `<SidebarProvider>`: open as the owner left it, else `fallback` (the hub opens it; the review page,
 * where the artifact is what the owner came for, folds it), and kept when it changes.
 */
export function useSidebarOpen(fallback: boolean): {
  open: boolean;
  onOpenChange(open: boolean): void;
} {
  const [open, setOpen] = useState(() => stored<boolean>(SIDEBAR_OPEN, fallback));
  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    store(SIDEBAR_OPEN, next);
  }, []);
  return { open, onOpenChange };
}

/** `id` in or out of the list kept under `key`: the new list. */
export function flip(key: string, list: readonly string[], id: string): string[] {
  const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  store(key, next);
  return next;
}
