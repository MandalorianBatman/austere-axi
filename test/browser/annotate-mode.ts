// Turns on Annotate the way a reviewer can at any width: Ctrl+I (a page opens in Pointer).
import type { Frame, Page } from "playwright-core";

export async function annotateMode(page: Page, frame: Frame): Promise<void> {
  await page.keyboard.press("Control+i");
  await frame.waitForFunction(() =>
    document.documentElement.classList.contains("austere-annotating"),
  );
}
