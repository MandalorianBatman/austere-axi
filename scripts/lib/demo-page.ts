// The page the demo's agent writes (PAGE), the two statements it patches (PATCH), and the fonts
// the two scripts draw their own text in (FONTS_CSS). Shared by scripts/demo.ts and scripts/social.ts.
import fs from "node:fs";
import { createRequire } from "node:module";

export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Session storage migration</title>
<script src="https://cdn.jsdelivr.net/npm/austere-axi@0/dist/austere.js"></script></head>
<body><script type="text/openui">
root = Stack([intro, flow, options], "column", "l")
intro = Card([CardHeader("Session storage migration", "Redis → Postgres"), introText])
introText = MarkDownRenderer("Sessions are lost on failover. **Goal:** durable sessions, no forced logout.")
flow = Card([CardHeader("Request path"), flowDiagram])
flowDiagram = Architecture([client, api, pg], [toApi, toPg])
client = Node("Client", "external")
api = Node("API", "backend", "Node :8080")
pg = Node("Postgres", "database", "sessions table", "new")
toApi = Edge(client, api, "HTTPS", "emphasis")
toPg = Edge(api, pg, "SQL")
options = Card([CardHeader("Rollout options"), optionTable])
optionTable = Table([Col("Option", ["Big bang", "Dual-write"]), Col("Effort", effort), Col("Risk", [Tag("high", null, "sm", "danger"), Tag("low", null, "sm", "success")])])
effort = ["2 days", "5 days"]
</script></body></html>
`;
// The Effort column is its own statement so the patch that changes it is a line short enough for the
// demo's terminal to show whole ("3 days" is visible, not cut off at the end of the table).
export const PATCH = `pg = Node("Postgres", "database", "sessions + replica", "new")
effort = ["2 days", "3 days"]
`;

const require = createRequire(import.meta.url);
const face = (family: string, file: string): string =>
  `@font-face{font-family:"${family}";font-style:normal;font-display:block;font-weight:100 900;src:url(data:font/woff2;base64,${fs
    .readFileSync(require.resolve(file))
    .toString("base64")}) format("woff2")}`;

/**
 * Inter and JetBrains Mono under the names src/chrome/tokens.css uses, read from the npm packages the
 * chrome build inlines (scripts/lib/plugins.ts): the demo's terminal and the social card match the
 * review page, and no font comes from a CDN.
 */
export const FONTS_CSS =
  face("Inter Variable", "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2") +
  face(
    "JetBrains Mono Variable",
    "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2",
  );
