// The sidebar's quick theme switch, in its top row beside the fold button, wherever the page's service keeps the
// viewer's theme (the local owner's hub and review pages; austere-cloud's hub and a signed-in viewer's hosted page):
// one click goes light ↔ dark and saves it to /hub/api/settings/appearance, as Settings → Appearance does.
import type { ReactElement } from "react";
import { Moon, Sun } from "lucide-react";
import { cn } from "cn";
import { send } from "./hub-http.ts";
import {
  getThemeChoice,
  keepThemeChoice,
  keptThemeChoice,
  setThemeChoice,
  useTheme,
} from "./theme.ts";
import type { Theme } from "./theme.ts";

/** Shows `next` at once and saves it; refused, the saved choice comes back and `onFail` says why. */
async function switchTheme(next: Theme, onFail: (text: string) => void): Promise<void> {
  setThemeChoice(next);
  const res = await send<unknown>("/hub/api/settings/appearance", { theme: next });
  if (res.ok) return keepThemeChoice(next);
  if (getThemeChoice() !== next) return;
  setThemeChoice(keptThemeChoice());
  onFail(`Could not keep the theme. ${res.error}`);
}

/** Sun on a dark screen, moon on a light one: the icon is where a click goes. */
export function ThemeSwitch({
  className,
  onFail,
}: {
  className: string;
  /** Says a refused save where the page speaks: the hub's toast, the review page's banner. */
  onFail(text: string): void;
}): ReactElement {
  const theme = useTheme();
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = next === "light" ? "Switch to the light theme" : "Switch to the dark theme";
  const Glyph = next === "light" ? Sun : Moon;
  return (
    <button
      type="button"
      className={cn("theme-switch", className)}
      aria-label={label}
      title={label}
      onClick={() => void switchTheme(next, onFail)}
    >
      <Glyph className="size-4" aria-hidden="true" />
    </button>
  );
}
