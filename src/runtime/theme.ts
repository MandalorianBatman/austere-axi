// The page's theme, dark or light. The review chrome names it in the frame URL's fragment (`#austere-theme=light`)
// and later posts "theme" over the bridge (index.tsx). Anywhere else (a page opened on its own, an export) the page
// is dark. The theme's variables (austere:tokens: `--austere-theme-*` and the `--austere-*` aliases) follow
// <html data-austere-theme>, and OpenUI's colours with them (openui-theme.ts); OpenUI's mode and the chart palette
// follow useTheme().
import { useSyncExternalStore } from "react";

export type Theme = "dark" | "light";

let theme: Theme = "dark";
const listeners = new Set<() => void>();

/** The theme the URL's fragment names, else dark. */
export function initialTheme(): Theme {
  return /(?:^#|&)austere-theme=light(?:&|$)/.test(location.hash) ? "light" : "dark";
}

export function setTheme(next: Theme): void {
  theme = next;
  const root = document.documentElement;
  root.dataset.austereTheme = next;
  root.style.colorScheme = next;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const current = (): Theme => theme;

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, current, current);
}
