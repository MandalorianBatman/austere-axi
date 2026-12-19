// A core card's body as a document of its own, built with the core's frame script and served to a
// sandboxed frame (no allow-same-origin) under the frame's own policy.
import crypto from "node:crypto";

/** What vendor/infinitary/entry.ts exports for drawing a card. */
export interface FrameModule {
  buildFrameDocument(parts: {
    csp: string;
    theme: "light" | "dark";
    style: string;
    html: string;
    held: boolean;
  }): string;
  frameCsp(scriptHashes: readonly string[], fontSource: string): string;
  cardBodyMarkup(body: string, marks: readonly number[]): { html: string };
  frameStylesheet(): string;
}

/** Every inline script of `html`, as a `script-src` hash: the policy runs those and no other. */
export function scriptHashes(html: string): string[] {
  const scripts = html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi);
  return [...scripts].map(
    (m) => `sha256-${crypto.createHash("sha256").update(m[1], "utf8").digest("base64")}`,
  );
}

/** The app's fonts are served by its own scheme, which a browser has no handler for. */
const withoutAppFonts = (css: string): string => css.replace(/@font-face\s*\{[^}]*\}/g, "");

export interface CardFrame {
  html: string;
  csp: string;
}

export function cardFrame(
  module: FrameModule,
  body: string,
  theme: "light" | "dark",
  pictures: ReadonlyMap<string, string>,
): CardFrame {
  // A browser reads CRLF as LF before it hashes a script.
  let html = module.cardBodyMarkup(body.replace(/\r\n?/g, "\n"), []).html;
  for (const [url, data] of pictures) html = html.replaceAll(url, data);
  const csp = module.frameCsp(scriptHashes(html), "'none'");
  const document = module.buildFrameDocument({
    csp,
    theme,
    style: withoutAppFonts(module.frameStylesheet()),
    html,
    held: false,
  });
  return { html: document, csp };
}
