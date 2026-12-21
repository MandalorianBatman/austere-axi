import type { Page } from "playwright-core";

/**
 * Presses `keys` (named as for page.keyboard.press: "Alt+1") and lets go of them once `shown` resolves. A key that
 * moves to another card or closes the focused one takes the card's body frame away. When the keyboard is in that
 * frame, Chrome can drop the key-up it sends to the frame being removed, and page.keyboard.press, which has no
 * timeout, then never returns. Released after the screen has changed, as a person's key is, the key-up goes to
 * whatever has the keyboard by then.
 */
export async function pressAway(
  page: Page,
  keys: string,
  shown: () => Promise<unknown>,
): Promise<void> {
  const held = keys.split("+");
  for (const key of held) await page.keyboard.down(key);
  await shown();
  for (const key of held.reverse()) await page.keyboard.up(key);
}
