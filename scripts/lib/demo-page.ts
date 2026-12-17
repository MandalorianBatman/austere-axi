// The page the demo's agent writes (PAGE), the two statements it patches (PATCH), and the theme and
// fonts the scripts draw their own parts in (THEME_CSS, FONTS_CSS). Shared by scripts/demo.ts,
// scripts/movie.ts (through scripts/lib/demo-stage.ts and movie-cut.ts) and scripts/social.ts.
import { resolve } from "../../src/theme/theme.ts";
import { fontFacesCss, themeWithFonts } from "./theme-fonts.ts";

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

const { theme, fonts } = themeWithFonts();

/**
 * The theme's sans and mono fonts (scripts/lib/theme-fonts.ts), inlined from the same npm packages the
 * build inlines: the demo's terminal and the social card match the review page, and no font comes from
 * a CDN. font-display block, so a frame is never drawn in a fallback font.
 */
export const FONTS_CSS = fontFacesCss(fonts, { display: "block" });

/**
 * Every theme variable (src/theme/) under its own name with its dark value, var()s resolved, as one
 * `:root` rule: the stage and the card are dark, as the review page is by default.
 */
export const THEME_CSS = `:root{${[...resolve(theme, "dark")]
  .map(([name, value]) => `${name}:${value.replace(/\s+/g, " ").trim()};`)
  .join("")}}`;
