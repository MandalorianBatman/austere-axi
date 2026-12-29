// How the review page speaks and copies, for a page's actions (page-actions.ts).
import type { PageIO, Undo } from "./page-actions.ts";
import { copyText } from "./review-clipboard.ts";
import { bannerText, showBanner } from "./review-banner.ts";

/** The review page speaks in its banner: one message at a time, as the hub's toast. */
let latest = 0;
let latestText = "";
const say = (text: string, undo?: Undo): number => {
  showBanner(text, undo ? [{ label: undo.label, onClick: () => void undo.onClick() }] : []);
  latestText = text;
  return ++latest;
};
export const REVIEW_IO: PageIO = {
  say,
  fail: say,
  // Only while the banner is still the message the change put up: a newer one stays.
  clear: (numbers) => {
    if (numbers.includes(latest) && bannerText() === latestText) showBanner("");
  },
  // The owner's app reads the one sidebar again (shell.tsx).
  reload: () => {},
  copy: (text, what) => void copyText(text, what),
};
