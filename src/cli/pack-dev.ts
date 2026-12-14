// Writing your own pack: `components new` scaffolds one, `components build`
// turns it into dist/pack.js + dist/catalog.json with the pack kit.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { BuildPackOptions, BuildPackResult } from "../../types/pack-kit.d.ts";
import { VERSION, packKitPath } from "./paths.ts";
import { coreCatalog } from "./packs.ts";
import { isValidPackName } from "../shared/packs-meta.ts";

type Esbuild = BuildPackOptions["esbuild"];

/** The pack kit module (dist/pack-kit.mjs, or src/pack-kit in development). */
interface PackKit {
  buildPack(options: BuildPackOptions): Promise<BuildPackResult>;
}

const TEMPLATE: Record<string, string> = {
  "src/index.js": `// The pack: every component it adds, plus CSS the runtime puts on the page once.
import Milestones from "./Milestones.jsx";
import css from "./style.css";

export default { components: [Milestones], css };
`,
  "src/Milestones.jsx": `// One component per file. austereComponent is the same contract the core
// components follow: PascalCase name, zod props in positional order (append
// only once published), a one-line description, an example program.
// React, zod and "austere-axi/pack" come from the page's runtime; do not
// bundle your own copies (the build maps them for you).
import React from "react";
import { z } from "zod";
import { austereComponent } from "austere-axi/pack";

// Lenient: a line without "|" is just the event; blank lines are skipped.
function parseEvents(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .map((line) => {
      if (!line.includes("|")) return { when: "", what: line, detail: "" };
      const [when, what, ...rest] = line.split("|").map((s) => s.trim());
      return { when, what, detail: rest.join(" | ") };
    });
}

function MilestonesView({ props }) {
  const events = parseEvents(props.events);
  return (
    <ol className="pack-milestones">
      {events.map((e, i) => (
        // data-austere-part makes each event its own annotation target.
        <li key={i} data-austere-part={e.what || e.when}>
          {e.when ? <time>{e.when}</time> : null}
          <strong>{e.what}</strong>
          {e.detail ? <span>{e.detail}</span> : null}
        </li>
      ))}
    </ol>
  );
}

export default austereComponent({
  name: "Milestones",
  // A core group (Layout Content Data Charts Diagrams Forms Buttons) or a category of your own.
  group: "Content",
  props: z.object({
    events: z.array(z.string()),
  }),
  description: 'Vertical milestones. events are "when | what | detail" strings (detail optional), oldest first. A click reaches the agent as the event.',
  renderer: MilestonesView,
  example: \`launch = Milestones(["Mon | Freeze | branch cut", "Wed | Canary | 5% of traffic", "Fri | GA"])\`,
});
`,
  "src/style.css": `/* Use the page's theme variables (--austere-*, or any theme colour as --austere-theme-<name>)
   so the pack fits the dark and the light theme and any retheme, write no colour of your own, and prefix
   every class with the pack's name. */
.pack-milestones {
  list-style: none;
  margin: 0;
  padding: 0 0 0 18px;
  border-left: 2px solid var(--austere-line);
  display: grid;
  gap: 16px;
  font-size: 14px;
  min-width: 0;
}
.pack-milestones li {
  position: relative;
  display: grid;
  gap: 2px;
  overflow-wrap: anywhere;
}
.pack-milestones li::before {
  content: "";
  position: absolute;
  left: -24px;
  top: 5px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--austere-accent);
}
.pack-milestones time {
  font-size: 12px;
  color: var(--austere-muted);
}
.pack-milestones span {
  color: var(--austere-muted);
}
`,
};

function packageJson(name: string) {
  return {
    name,
    version: "0.1.0",
    description: "Components for austere-axi review pages.",
    keywords: ["austere-axi-pack"],
    license: "MIT",
    files: ["dist"],
    scripts: { build: "austere-axi components build ." },
    devDependencies: { "austere-axi": `^${VERSION}`, esbuild: "^0.28.0" },
    austere: { api: 1 },
  };
}

function readme(name: string): string {
  return `# ${name}

Components for [austere-axi](https://github.com/MandalorianBatman/austere-axi) review pages.

\`\`\`sh
npm install
npm run build                          # dist/pack.js + dist/catalog.json
npx austere-axi components add .       # use it on this machine
npx austere-axi components show Milestones
\`\`\`

A page that uses it must declare it: \`austere-axi check --fix page.html\` writes the
\`<meta name="austere-packs">\` tag, with the build's integrity hash.

Publish with \`npm publish\` after \`npm run build\`. Others install it with
\`austere-axi components add ${name} --trust\`.
`;
}

export function newPack(
  dir: string | undefined,
  { name }: { name?: string } = {},
): { dir: string; name: string; files: string[] } {
  if (!dir)
    throw new Error("new needs a folder: austere-axi components new austere-pack-milestones");
  const abs = path.resolve(dir);
  if (fs.existsSync(abs) && fs.readdirSync(abs).length) throw new Error(`${abs} is not empty`);
  const pkgName =
    name ||
    path
      .basename(abs)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-");
  if (!isValidPackName(pkgName))
    throw new Error(`${JSON.stringify(pkgName)} is not an npm package name; pass --name`);
  const files: Record<string, string> = {
    "package.json": JSON.stringify(packageJson(pkgName), null, 2) + "\n",
    "README.md": readme(pkgName),
    ".gitignore": "node_modules\n",
    ...TEMPLATE,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(abs, rel)), { recursive: true });
    fs.writeFileSync(path.join(abs, rel), text);
  }
  return { dir: abs, name: pkgName, files: Object.keys(files) };
}

/** esbuild from the pack's own node_modules, else the current folder's, else ours (development). */
async function findEsbuild(dir: string): Promise<Esbuild | null> {
  for (const base of [
    path.join(dir, "package.json"),
    path.join(process.cwd(), "package.json"),
    import.meta.url,
  ]) {
    try {
      const resolved = createRequire(base).resolve("esbuild");
      const esbuild: Esbuild = await import(pathToFileURL(resolved).href);
      return esbuild;
    } catch {
      // next
    }
  }
  return null;
}

export async function buildPackDir(dir = "."): Promise<{
  name: string;
  version: string;
  components: string[];
  size: number;
  files: string[];
  warnings: string[];
}> {
  const abs = path.resolve(dir);
  if (!fs.existsSync(path.join(abs, "package.json")))
    throw new Error(
      `${abs} has no package.json (\`austere-axi components new <dir>\` makes a pack)`,
    );
  const esbuild = await findEsbuild(abs);
  if (!esbuild)
    throw new Error(`components build needs esbuild: run \`npm install -D esbuild\` in ${abs}`);
  process.env.OPENUI_TELEMETRY_DISABLED ||= "1";
  const kit: PackKit = await import(pathToFileURL(packKitPath()).href);
  const { catalog, warnings, packFile, catalogFile } = await kit.buildPack({
    dir: abs,
    esbuild,
    coreNames: coreCatalog()
      .components.filter((c) => !c.uses)
      .map((c) => c.name),
  });
  return {
    name: catalog.pack,
    version: catalog.version,
    components: catalog.components.map((c) => c.name),
    size: catalog.size,
    files: [packFile, catalogFile],
    warnings,
  };
}
