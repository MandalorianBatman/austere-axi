// The pages a browser sees at the door of a review, before it is a reviewer: joining by a link, asking the owner for
// access, and why a link or a page does not open. Plain HTML from the server with the chrome's look written out
// (the theme's values; no bundle, no font fetched), so they work on every listener and before anyone signs in.
import { FAVICON_INLINE_LINK, markTile } from "../shared/brand.ts";
import { escapeHtml } from "./artifact.ts";
import { PAGE_TOKEN_STYLE } from "./page-tokens.ts";

// The theme's variables (page-tokens.ts: dark, or light when the browser prefers it): --background, --card (the card),
// --sunken (inputs), --border-subtle, --input (a field's edge), --foreground, --secondary-foreground,
// --muted-foreground, --faint-foreground, --primary (the primary button) and --primary-foreground, --ring,
// --warning-soft, --destructive; the theme's fonts, type scale, radii, control heights and motion.
const STYLE = `${PAGE_TOKEN_STYLE}*{box-sizing:border-box}
body{margin:0;background:var(--background);color:var(--foreground);font:var(--fs)/1.5 var(--font-sans);letter-spacing:var(--tracking-normal);-webkit-font-smoothing:antialiased}
main{display:flex;flex-direction:column;gap:16px;max-width:420px;margin:14vh auto 48px;padding:0 16px}
.brand{display:flex;align-items:center;gap:8px;margin:0;color:var(--secondary-foreground);font-weight:600}
.tile{display:block;flex:none}
.card{display:flex;flex-direction:column;gap:12px;padding:20px;border:1px solid var(--border-subtle);border-radius:var(--radius-lg);background:var(--card)}
h1{margin:0;font-size:var(--fs-md);font-weight:600;line-height:1.35}
p{margin:0;color:var(--muted-foreground)}
strong{color:var(--foreground);font-weight:500}
.meta{color:var(--faint-foreground);font-size:var(--fs-sm)}
.warn{padding:10px 12px;border-radius:var(--radius-md);background:var(--warning-soft);color:var(--secondary-foreground)}
.warn strong{color:var(--warning)}
.err{color:var(--destructive)}
.wait{display:flex;align-items:flex-start;gap:8px;color:var(--secondary-foreground)}
.wait::before{content:"";flex:none;width:7px;height:7px;margin-top:6px;border-radius:50%;background:var(--warning)}
code{padding:1px 5px;border-radius:var(--radius-sm);background:var(--muted);color:var(--secondary-foreground);font:var(--fs-sm)/1.4 var(--font-mono)}
form{display:flex;flex-direction:column;gap:12px;margin:0}
label{display:flex;flex-direction:column;gap:6px;color:var(--muted-foreground);font-size:var(--fs-sm)}
input{height:var(--control-h-lg);padding:0 10px;border:1px solid var(--input);border-radius:var(--radius-md);background:var(--sunken);color:var(--foreground);font:inherit;font-size:var(--fs)}
input:focus{border-color:var(--primary)}
button{height:var(--control-h-lg);padding:0 16px;border:0;border-radius:var(--radius-md);background:var(--primary);color:var(--primary-foreground);font:inherit;font-weight:500;cursor:pointer;transition:background-color var(--dur-hover),transform var(--dur-press)}
button:hover{background:var(--primary-hover)}
button:active{transform:scale(0.97)}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
@media (max-width:480px){main{margin-top:10vh}input{font-size:16px}button,input{min-height:var(--touch)}}
@media (prefers-reduced-motion:reduce){button{transition:none}button:active{transform:none}}
`;

/**
 * A whole page: the mark, then one card with `heading` and `body` (HTML: the caller escapes what it puts in).
 * `title` is the tab's title; a request page keeps one that names neither the page nor its file.
 */
export function doorPage({
  title,
  heading,
  body,
  script = "",
}: {
  title: string;
  heading: string;
  body: string;
  script?: string;
}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="dark light">
<title>${escapeHtml(title)}</title>${FAVICON_INLINE_LINK}<style>
${STYLE}</style></head>
<body><main>
<p class="brand">${markTile(18)}austere-axi</p>
<section class="card" aria-labelledby="door-h"><h1 id="door-h">${escapeHtml(heading)}</h1>
${body}</section>
</main>${script}</body></html>`;
}

/** Plain text as paragraphs, one per line, escaped; `a command` in backticks becomes code. */
export function paragraphs(text: string): string {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map(
      (line) =>
        `<p>${escapeHtml(line).replace(/`([^`]+)`/g, (_, code: string) => `<code>${code}</code>`)}</p>`,
    )
    .join("");
}
