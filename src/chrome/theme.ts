// Light or dark, for the hub and the review page. The choice is "system" (follow the OS), "dark" or "light": the local
// server keeps the owner's (Settings → Appearance) and hands it over in the boot object; austere-cloud passes the
// visitor's (docs/sync-protocol.md, "Chrome boot object"). The server also writes it on <html data-theme>, and
// the theme (src/theme/) covers "system" with a media query, so the first paint is right before this runs. From here on
// <html data-theme> holds the resolved theme, "dark" or "light", which the stylesheets, Tailwind's `dark:` and the
// toasts read; the artifact frame is told over the bridge (review-frame.ts).
import { useSyncExternalStore } from "react";
import type { ThemeChoice } from "../shared/hub-api.ts";

export type Theme = "dark" | "light";

/** A choice from the boot object or the page, else "system". */
const isThemeChoice = (v: unknown): v is ThemeChoice =>
  v === "dark" || v === "light" || v === "system";

export function themeChoice(v: unknown): ThemeChoice {
  return isThemeChoice(v) ? v : "system";
}

const LIGHT_QUERY = "(prefers-color-scheme: light)";
let choice: ThemeChoice = "system";
// The choice the server holds, as far as this page knows: the boot's, then each save it took.
let kept: ThemeChoice = "system";
// The last save (saveThemeChoice): the next one waits for it.
let saves: Promise<unknown> = Promise.resolve();
let resolved: Theme = "dark";
const listeners = new Set<(theme: Theme) => void>();
const choiceListeners = new Set<() => void>();
let watching = false;
// The boot named the viewer's theme: the page's service keeps one, so the sidebar's switch can save to it.
let named = false;

function systemTheme(): Theme {
  try {
    return window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function apply(): void {
  const next: Theme = choice === "system" ? systemTheme() : choice;
  const root = document.documentElement;
  root.dataset.theme = next;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", next);
  if (next === resolved) return;
  resolved = next;
  for (const fn of listeners) fn(next);
}

/**
 * Starts theming from the boot object's `theme` when it is a choice, else what the server wrote on <html data-theme>,
 * else "system". Call once, before the first render.
 */
export function startTheme(fromBoot: unknown): void {
  const attr = document.documentElement.dataset.theme;
  named = isThemeChoice(fromBoot);
  choice = isThemeChoice(fromBoot) ? fromBoot : themeChoice(attr);
  kept = choice;
  resolved = attr === "light" ? "light" : "dark";
  if (!watching) {
    watching = true;
    try {
      // The OS switching between light and dark shows at once while the choice is "system".
      window.matchMedia(LIGHT_QUERY).addEventListener("change", () => {
        if (choice === "system") apply();
      });
    } catch {
      // no matchMedia: the choice alone decides
    }
  }
  apply();
}

/**
 * Whether the page's service keeps the viewer's theme: its boot named one (the local server always does; austere-cloud
 * once it keeps the visitor's choice). Only then does the sidebar show the switch, which saves to that service.
 */
export function serviceKeepsTheme(): boolean {
  return named;
}

/** The owner picked another theme (Settings → Appearance, the sidebar's switch): it shows now, before the server answers. */
export function setThemeChoice(next: ThemeChoice): void {
  choice = next;
  apply();
  for (const fn of choiceListeners) fn();
}

export function getThemeChoice(): ThemeChoice {
  return choice;
}

/**
 * Saves the choice on screen once the saves before it are done, whether Settings or the sidebar's switch picked it, so
 * the choice picked last is the last the server takes. `post` sends it: null when the server took it, else its error. A
 * choice the server holds already is not sent. Resolves to the error when the server refused the choice still on
 * screen, and the kept one is back on screen.
 */
export function saveThemeChoice(
  post: (next: ThemeChoice) => Promise<string | null>,
): Promise<string | null> {
  const saved = saves.then(async () => {
    const next = choice;
    if (next === kept) return null;
    const error = await post(next);
    if (error === null) kept = next;
    // Taken; or refused, but picked again meanwhile, and that choice has a save of its own.
    if (error === null || choice !== next) return null;
    setThemeChoice(kept);
    return error;
  });
  saves = saved.catch(() => null);
  return saved;
}

function onChoice(fn: () => void): () => void {
  choiceListeners.add(fn);
  return () => {
    choiceListeners.delete(fn);
  };
}

/** The owner's choice ("system", "dark" or "light"), for Settings → Appearance. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(onChoice, getThemeChoice, getThemeChoice);
}

/** The theme on screen. */
export function currentTheme(): Theme {
  return resolved;
}

/**
 * The fragment that starts the artifact frame in the page's theme (src/runtime/index.tsx reads it before it paints);
 * a later change goes over the bridge as "theme". A fragment never reaches the server.
 */
export function frameTheme(): string {
  return `#austere-theme=${resolved}`;
}

/** Calls `fn` with the theme each time it changes; returns the unsubscribe. */
export function onTheme(fn: (theme: Theme) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The theme on screen, for a component (the toasts). */
export function useTheme(): Theme {
  return useSyncExternalStore(onTheme, currentTheme, currentTheme);
}
