// The pages a browser sees at the door of a review, before it is a reviewer: joining by a link, asking the owner for
// access, and why a link or a page does not open. Plain HTML from the server with the chrome's look written out
// (tokens.css values; no bundle, no font fetched), so they work on every listener and before anyone signs in.
import { escapeHtml } from "./artifact.ts";
import { PAGE_TOKEN_STYLE } from "./page-tokens.ts";

// tokens.css's colours (page-tokens.ts: dark, or light when the browser prefers it): --bg, --bg-2 (the card), --bg-3
// (inputs), --line, --line-input (a field's edge), --text, --text-2, --muted, --faint, --accent (the primary button
// and the focus ring) and --accent-ink, --amber-soft, --red; the type scale 12/13/15.
const STYLE = `${PAGE_TOKEN_STYLE}*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{display:flex;flex-direction:column;gap:16px;max-width:420px;margin:14vh auto 48px;padding:0 16px}
.brand{display:flex;align-items:center;gap:8px;margin:0;color:var(--text-2);font-weight:600}
.tile{display:grid;place-items:center;width:18px;height:18px;border-radius:5px;background:var(--text-2);color:var(--accent-ink);font-size:11px;font-weight:600;line-height:1}
.card{display:flex;flex-direction:column;gap:12px;padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--bg-2)}
h1{margin:0;font-size:15px;font-weight:600;line-height:1.35}
p{margin:0;color:var(--muted)}
strong{color:var(--text);font-weight:500}
.meta{color:var(--faint);font-size:12px}
.warn{padding:10px 12px;border-radius:8px;background:var(--amber-soft);color:var(--text-2)}
.warn strong{color:var(--amber)}
.err{color:var(--red)}
.wait{display:flex;align-items:flex-start;gap:8px;color:var(--text-2)}
.wait::before{content:"";flex:none;width:7px;height:7px;margin-top:6px;border-radius:50%;background:var(--amber)}
code{padding:1px 5px;border-radius:6px;background:var(--surface-3);color:var(--text-2);font:12px/1.4 ui-monospace,"SF Mono",Menlo,Consolas,monospace}
form{display:flex;flex-direction:column;gap:12px;margin:0}
label{display:flex;flex-direction:column;gap:6px;color:var(--muted);font-size:12px}
input{height:36px;padding:0 10px;border:1px solid var(--line-input);border-radius:8px;background:var(--bg-3);color:var(--text);font:inherit;font-size:13px}
input:focus{border-color:var(--accent)}
button{height:36px;padding:0 16px;border:0;border-radius:8px;background:var(--accent);color:var(--accent-ink);font:inherit;font-weight:500;cursor:pointer;transition:background-color 120ms,transform 160ms}
button:hover{background:var(--accent-hover)}
button:active{transform:scale(0.97)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (max-width:480px){main{margin-top:10vh}input{font-size:16px}button,input{min-height:44px}}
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
<title>${escapeHtml(title)}</title><style>
${STYLE}</style></head>
<body><main>
<p class="brand"><span class="tile" aria-hidden="true">a</span>austere-axi</p>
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
