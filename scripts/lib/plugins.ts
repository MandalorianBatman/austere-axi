// esbuild plugins and helpers shared by the build, the tests and the
// maintainer scripts.
import * as esbuild from "esbuild";
import type { Plugin, TsconfigRaw } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  Catalog,
  CatalogEntry,
  CatalogFromSpecOptions,
  EntryDetails,
  LibrarySpec,
  PromptSpecOptions,
  Recipe,
} from "../../types/catalog.d.ts";
import type { AustereComponent } from "../../types/pack.d.ts";
import { chromeCss, frameCss } from "../../src/theme/theme.ts";
import { DERIVED_CSS, TWEAKCN_CSS, fontFacesCss, themeWithFonts } from "./theme-fonts.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const COMPONENTS_DIR = path.join(ROOT, "src/runtime/components");
export const PACKS_DIR = path.join(ROOT, "packs");
const ENTRY_CANDIDATES = ["src/index.jsx", "src/index.js", "index.jsx", "index.js"];

/**
 * tsconfig for the browser scripts bundled as IIFEs (runtime, chrome, site/copy.js). The repo's tsconfig.json
 * is `strict`, which makes esbuild prepend "use strict" to an IIFE and so run every bundled dependency in
 * strict mode; these bundles keep the sloppy-mode wrapper they had as JavaScript.
 */
export const IIFE_TSCONFIG: TsconfigRaw = { compilerOptions: { verbatimModuleSyntax: true } };

export interface BundledPackSource {
  id: string;
  dir: string;
  name: string;
  entry: string;
}

interface PackPackageJson {
  name: string;
  austere?: { entry?: string };
}

/** Packs bundled with austere-axi: packs/<id>/ with a package.json and an entry module (package.json "austere.entry", else the first of ENTRY_CANDIDATES). */
export function bundledPackSources(): BundledPackSource[] {
  if (!fs.existsSync(PACKS_DIR)) return [];
  return fs
    .readdirSync(PACKS_DIR)
    .sort()
    .filter((id) => fs.existsSync(path.join(PACKS_DIR, id, "package.json")))
    .map((id) => {
      const dir = path.join(PACKS_DIR, id);
      const pkg = JSON.parse(
        fs.readFileSync(path.join(dir, "package.json"), "utf8"),
      ) as PackPackageJson;
      const candidates = pkg.austere?.entry ? [pkg.austere.entry] : ENTRY_CANDIDATES;
      const entry = candidates.map((c) => path.join(dir, c)).find((f) => fs.existsSync(f));
      if (!entry) throw new Error(`packs/${id} has no entry module (${candidates.join(", ")})`);
      return { id, dir, name: pkg.name, entry };
    });
}

/**
 * `import bundledPacks from "austere:bundled-packs"` in the runtime → { <id>: { name, version,
 * components } } from dist/packs/<id>/catalog.json, so the runtime knows which
 * components load which bundled pack without carrying their code.
 */
export function bundledPacksPlugin(distDir: string): Plugin {
  return {
    name: "austere-bundled-packs",
    setup(build) {
      build.onResolve({ filter: /^austere:bundled-packs$/ }, () => ({
        path: "bundled-packs",
        namespace: "austere-bundled-packs",
      }));
      build.onLoad({ filter: /.*/, namespace: "austere-bundled-packs" }, () => {
        const index: Record<string, { name: string; version: string; components: string[] }> = {};
        for (const { id } of bundledPackSources()) {
          const file = path.join(distDir, "packs", id, "catalog.json");
          if (!fs.existsSync(file))
            throw new Error(
              `dist/packs/${id}/catalog.json is missing: build the packs first (node scripts/build.ts packs)`,
            );
          const cat = JSON.parse(fs.readFileSync(file, "utf8")) as Catalog;
          index[id] = {
            name: cat.pack,
            version: cat.version,
            components: cat.components.map((c) => c.name),
          };
        }
        return { contents: `export default ${JSON.stringify(index)};`, loader: "js" };
      });
    },
  };
}

/** In Node builds of the library, a bundled pack's "austere-axi/pack" import is the runtime's pack API. */
const packApiAlias: Plugin = {
  name: "austere-pack-api",
  setup(build) {
    build.onResolve({ filter: /^austere-axi\/pack$/ }, () => ({
      path: path.join(ROOT, "src/runtime/pack-api.ts"),
    }));
  },
};

/** Component files: every .ts/.tsx in components/ whose name does not start with "_". */
export function componentFiles(): string[] {
  return fs
    .readdirSync(COMPONENTS_DIR)
    .filter((f) => /\.tsx?$/.test(f) && !f.startsWith("_"))
    .sort();
}

/**
 * `import components from "austere:components"` → every component file's
 * default export, in file order. A file exports one component, or an array
 * for a family (a container and its value-only parts, in prompt order).
 */
export const registryPlugin: Plugin = {
  name: "austere-registry",
  setup(build) {
    build.onResolve({ filter: /^austere:components$/ }, () => ({
      path: "components",
      namespace: "austere-registry",
    }));
    build.onLoad({ filter: /.*/, namespace: "austere-registry" }, () => {
      const files = componentFiles();
      const imports = files.map((f, i) => `import c${i} from ${JSON.stringify(`./${f}`)};`);
      const check = files.map(
        (f, i) =>
          `for (const c of [].concat(c${i})) if (!c || !c.definition) throw new Error(${JSON.stringify(
            `src/runtime/components/${f} must \`export default austereComponent({...})\` or an array of them (or start its name with "_" if it is a helper)`,
          )});`,
      );
      return {
        contents: [
          ...imports,
          ...check,
          `export default [${files.map((_, i) => `c${i}`).join(", ")}].flat();`,
        ].join("\n"),
        resolveDir: COMPONENTS_DIR,
        loader: "js",
        watchFiles: files.map((f) => path.join(COMPONENTS_DIR, f)),
      };
    });
  },
};

/**
 * The theme (src/theme/tweakcn.css and derived.css, read by src/theme/theme.ts), with its fonts inlined
 * (scripts/lib/theme-fonts.ts), for each output:
 * - `@import "austere:theme";` in a chrome stylesheet: the @font-face rules and the variables under their own names,
 *   dark, light, and light for "system" when the browser prefers it.
 * - `import tokensCss from "austere:tokens"` in the runtime: every variable as `--austere-theme-<name>` plus the
 *   frame's older `--austere-*` names, resolved (a page or pack never sees a generic `--primary` or `--background`).
 * - `import fontCss from "austere:frame-fonts.css"` in the runtime: the frame's @font-face rules (sans and mono).
 */
export const themePlugin: Plugin = {
  name: "austere-theme",
  setup(build) {
    build.onResolve({ filter: /^austere:(theme|tokens|frame-fonts\.css)$/ }, (args) => ({
      path: args.path,
      namespace: "austere-theme",
    }));
    build.onLoad({ filter: /.*/, namespace: "austere-theme" }, (args) => {
      const { theme, fonts } = themeWithFonts();
      const watchFiles = [TWEAKCN_CSS, DERIVED_CSS];
      if (args.path === "austere:theme")
        return { contents: fontFacesCss(fonts) + chromeCss(theme), loader: "css", watchFiles };
      if (args.path === "austere:tokens")
        return { contents: JSON.stringify(frameCss(theme)), loader: "json", watchFiles };
      return { contents: fontFacesCss(fonts), loader: "text", watchFiles };
    });
  },
};

/** The body of the first top-level rule in `src` whose selector is exactly `selector`, or "". */
function ruleBody(src: string, selector: string): string {
  const at = src.indexOf(`\n${selector} {`);
  if (at < 0) return "";
  const start = src.indexOf("{", at) + 1;
  return src.slice(start, src.indexOf("\n}", start));
}

/**
 * The chrome's "System" theme without a script: a chrome stylesheet's top-level `:root[data-theme="light"]` rule is
 * copied under `@media (prefers-color-scheme: light)` for `:root[data-theme="system"]`. The local server and
 * austere-cloud write the choice on <html>; src/chrome/theme.ts then sets the resolved "dark" or "light".
 */
export const chromeThemePlugin: Plugin = {
  name: "austere-chrome-theme",
  setup(build) {
    build.onLoad({ filter: /src[\\/]chrome[\\/](review|hub|settings)\.css$/ }, (args) => {
      const src = fs.readFileSync(args.path, "utf8").replace(/\r\n/g, "\n");
      const body = ruleBody(src, ':root[data-theme="light"]');
      const contents = body
        ? `${src}\n@media (prefers-color-scheme: light) {\n  :root[data-theme="system"] {${body}\n  }\n}\n`
        : src;
      return { contents, loader: "css", resolveDir: path.dirname(args.path) };
    });
  },
};

// src/chrome/tailwind-hub.css and tailwind-review.css are Tailwind v4 input: run them through PostCSS and hand esbuild plain CSS.
export const tailwindPlugin: Plugin = {
  name: "austere-tailwind",
  setup(build) {
    build.onLoad({ filter: /chrome[\\/]tailwind(-hub|-review)?\.css$/ }, async (args) => {
      const [{ default: postcss }, { default: tailwindcss }] = await Promise.all([
        import("postcss"),
        import("@tailwindcss/postcss"),
      ]);
      const css = fs.readFileSync(args.path, "utf8");
      const out = await postcss([tailwindcss({ optimize: { minify: false } })]).process(css, {
        from: args.path,
      });
      return { contents: out.css, loader: "css", resolveDir: path.dirname(args.path) };
    });
  },
};

// OpenUI's CodeBlock imports the full Prism build and every theme; swap in
// the light build with common languages (saves ~0.5 MB).
export const slimHighlighterPlugin: Plugin = {
  name: "austere-slim-highlighter",
  setup(build) {
    build.onResolve({ filter: /^react-syntax-highlighter$/ }, () => ({
      path: path.join(ROOT, "src/runtime/highlighter.ts"),
    }));
    build.onResolve(
      { filter: /^react-syntax-highlighter\/dist\/cjs\/styles\/prism(\/index\.js)?$/ },
      () => ({
        path: path.join(ROOT, "src/runtime/highlighter-styles.ts"),
      }),
    );
  },
};

/**
 * The x-axis of a chart that fits its width cuts labels to the plot's edges, so the first one of a thinned axis reads
 * "17…" beside the free space under the y-axis. With these lines it uses as much of that space as it needs, and a last
 * label that only the edge would cut is left out, as the ones between are. OpenUI ships the library as one file, so its
 * lines are replaced as text.
 */
const CHART_LABEL_LINES = [
  [
    "const left = Math.max(0, cx - labelWidth / 2);",
    "const left = Math.max(-yAxisWidth, cx - labelWidth / 2);",
  ],
  [
    "const right = Math.min(chartWidth, cx + labelWidth / 2);",
    "const right = Math.min(chartWidth, cx + labelWidth / 2); const full = ctx.measureText(label).width; if (full > right - left && full <= labelWidth) return null;",
  ],
  [
    "const x = Math.min(Math.max(cx, left + half), right - half);",
    "const x = Math.min(Math.max(cx, half), right - half);",
  ],
];

/**
 * HorizontalBarChart and ScatterChart hand their axis titles to the legend, which prints them under the plot as
 * "X-Axis: Hours" / "Y-Axis: …". The legend draws them as the other charts do (CartesianChartLayout's fit mode):
 * the x title in .openui-cartesian-x-axis-label between the plot and the legend, the y title in
 * .openui-cartesian-y-axis-label, which austere.css puts above the plot. No "$" in the new text: String#replace reads "$1".
 */
const AXIS_TITLE_LINES = [
  [
    "const DefaultLegend = memo(React.forwardRef((",
    'const DefaultLegend = React.forwardRef(({ xAxisLabel, yAxisLabel, ...legend }, ref) => jsxs(React.Fragment, { children: [yAxisLabel && jsx("div", { className: "openui-cartesian-y-axis-label", children: yAxisLabel }), xAxisLabel && jsx("div", { className: "openui-cartesian-x-axis-label", children: xAxisLabel }), jsx(SeriesLegend, { ...legend, ref })] })); const SeriesLegend = memo(React.forwardRef((',
  ],
];

export const chartLabelsPlugin: Plugin = {
  name: "austere-chart-labels",
  setup(build) {
    build.onLoad({ filter: /react-ui[\\/]dist[\\/]genui-lib[\\/]index\.mjs$/ }, (args) => {
      let contents = fs.readFileSync(args.path, "utf8");
      for (const [from, to] of [...CHART_LABEL_LINES, ...AXIS_TITLE_LINES]) {
        if (contents.split(from).length !== 2)
          throw new Error(`${args.path} has changed (chartLabelsPlugin): no single "${from}"`);
        contents = contents.replace(from, to);
      }
      return { contents, loader: "js" };
    });
  },
};

/**
 * zod exports every locale (about 250 KB minified) through `z.locales`, and esbuild keeps them all
 * because the namespace is reachable. Nothing here switches locale: keep English only.
 */
export const zodLocalesPlugin: Plugin = {
  name: "austere-zod-locales",
  setup(build) {
    build.onResolve({ filter: /^\.\.\/locales\/index\.js$/ }, (args) =>
      /[\\/]zod[\\/]v4[\\/]/.test(args.importer)
        ? {
            path: path.join(path.dirname(args.importer), "../locales/en.js"),
            namespace: "austere-zod-locales",
          }
        : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "austere-zod-locales" }, (args) => ({
      contents: `export { default as en } from ${JSON.stringify(args.path)};`,
      loader: "js",
      resolveDir: path.dirname(args.path),
    }));
  },
};

// Keep node_modules external when bundling for Node, except OpenUI component
// subpaths whose ESM uses extensionless imports Node cannot load.
const nodeExternals: Plugin = {
  name: "externals",
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith("austere:")) return undefined;
      // The Prism styles (src/runtime/highlighter-styles.ts) are extensionless ESM paths Node cannot import: bundle them.
      if (args.path.startsWith("react-syntax-highlighter/dist/esm/styles/")) return undefined;
      return args.path.startsWith("@openuidev/react-ui/") &&
        args.path !== "@openuidev/react-ui/genui-lib"
        ? undefined
        : { path: args.path, external: true };
    });
  },
};

/**
 * Bundle and import the library in Node: { austereLibrary, CUSTOM_COMPONENTS
 * (ours plus the bundled packs'), BUNDLED_PACKS, GROUPS, TIERS, EXAMPLES,
 * buildLibrary, PROMPT_OPTIONS, prompt(), catalog(version), schema() }.
 */
export interface AustereLibrary {
  components: Record<string, { description?: string }>;
  root?: string;
  toSpec(): LibrarySpec;
  toJSONSchema(): Record<string, unknown>;
}

export interface BuildLibraryOptions {
  onSkip?: (component: AustereComponent, message: string) => void;
}

export interface BundledPack {
  id: string;
  name: string;
  components: AustereComponent[];
}

/** What the bundled library module exports. */
interface LibraryModule {
  austereLibrary: AustereLibrary;
  CUSTOM_COMPONENTS: AustereComponent[];
  BUNDLED_PACKS: BundledPack[];
  GROUPS: { name: string; components: string[]; notes?: string[] }[];
  TIERS: Record<string, string>;
  EXAMPLES: Record<string, string[]>;
  DETAILS: Record<string, EntryDetails>;
  RECIPES: Recipe[];
  DIAGRAM_FAMILIES: string[];
  CONTENT_SLOTS: string[];
  slotsFor: (spec: LibrarySpec, components: AustereComponent[]) => Record<string, string[] | null>;
  buildLibrary: (extra?: AustereComponent[], options?: BuildLibraryOptions) => AustereLibrary;
  catalogFromSpec: (spec: LibrarySpec, options?: CatalogFromSpecOptions) => Catalog;
  recipeEntry: (recipe: Recipe) => CatalogEntry;
  detailsProblem: (d: EntryDetails, props?: string[]) => string | null;
  inChooser: (entry: CatalogEntry, group: string) => boolean;
  promptSpec: (
    spec: LibrarySpec,
    tiers?: Record<string, string>,
    options?: PromptSpecOptions,
  ) => LibrarySpec;
  PROMPT_OPTIONS: unknown;
  generateSystemPrompt: (options: { library: LibrarySpec; promptOptions: unknown }) => string;
}

export interface LoadedLibrary extends LibraryModule {
  prompt: () => string;
  catalog: (version: string) => Catalog;
  schema: () => Record<string, unknown> & { root: string };
}

/** Recipes as catalog entries, refused when one takes a component's name or uses one that does not exist. */
function recipeEntries(mod: LibraryModule, componentNames: Set<string>): CatalogEntry[] {
  return mod.RECIPES.map((r) => {
    const where = `recipe ${r.name}`;
    if (!/^[A-Z][A-Za-z0-9]*$/.test(r.name)) throw new Error(`${where}: name must be PascalCase`);
    if (componentNames.has(r.name))
      throw new Error(`${where}: a component has that name; list the component instead`);
    const missing = r.uses.filter((n) => !componentNames.has(n));
    if (!r.uses.length || missing.length)
      throw new Error(`${where}: uses must name components (unknown: ${missing.join(", ")})`);
    if (r.examples.length < 1 || !r.guide) throw new Error(`${where}: needs a guide and examples`);
    const problem = mod.detailsProblem(r);
    if (problem) throw new Error(`${where}: ${problem}`);
    return mod.recipeEntry(r);
  });
}

export async function loadLibrary(): Promise<LoadedLibrary> {
  const tmp = path.join(ROOT, "node_modules/.austere-build");
  fs.mkdirSync(tmp, { recursive: true });
  const out = path.join(tmp, `library-${process.pid}-${Date.now()}.mjs`);
  const packs = bundledPackSources();
  await esbuild.build({
    stdin: {
      contents: `
        import { buildLibrary, CUSTOM_COMPONENTS as CORE_COMPONENTS, groupsFor, tiersFor, examplesFor, detailsFor, slotsFor } from "./src/runtime/library.tsx";
        ${packs.map((p, i) => `import pack${i} from ${JSON.stringify("./" + path.relative(ROOT, p.entry).split(path.sep).join("/"))};`).join("\n")}
        // Bundled packs (shadcn) are part of the core spec: no tag needed to use them.
        export const BUNDLED_PACKS = [${packs
          .map(
            (p, i) =>
              `{ id: ${JSON.stringify(p.id)}, name: ${JSON.stringify(p.name)}, components: [].concat(pack${i}.components || pack${i}) }`,
          )
          .join(", ")}];
        const packComponents = BUNDLED_PACKS.flatMap((p) => p.components);
        export const CUSTOM_COMPONENTS = [...CORE_COMPONENTS, ...packComponents];
        export const austereLibrary = buildLibrary(packComponents);
        export const GROUPS = groupsFor(CUSTOM_COMPONENTS);
        export const TIERS = tiersFor(CUSTOM_COMPONENTS);
        export const EXAMPLES = examplesFor(CUSTOM_COMPONENTS);
        export const DETAILS = detailsFor(CUSTOM_COMPONENTS);
        export { buildLibrary, slotsFor };
        export { RECIPES } from "./src/runtime/recipes/index.ts";
        export { DIAGRAM_FAMILIES } from "./src/runtime/groups.ts";
        export { CONTENT_SLOTS } from "./src/runtime/define.ts";
        export { catalogFromSpec, detailsProblem, inChooser, promptSpec, recipeEntry } from "./src/shared/catalog.ts";
        export { PROMPT_OPTIONS } from "./src/runtime/prompt.ts";
        export { generateSystemPrompt } from "@openuidev/lang-core";
      `,
      resolveDir: ROOT,
      loader: "js",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    loader: { ".css": "empty", ".scss": "empty", ".md": "text" },
    plugins: [themePlugin, registryPlugin, packApiAlias, nodeExternals],
    outfile: out,
    logLevel: "error",
  });
  process.env.OPENUI_TELEMETRY_DISABLED = "1";
  try {
    const mod = (await import(pathToFileURL(out).href)) as LibraryModule;
    const catalog = (version: string): Catalog => {
      const spec = mod.austereLibrary.toSpec();
      const cat = mod.catalogFromSpec(spec, {
        version,
        tiers: mod.TIERS,
        examples: mod.EXAMPLES,
        details: mod.DETAILS,
        slots: mod.slotsFor(spec, mod.CUSTOM_COMPONENTS),
        families: { Diagrams: mod.DIAGRAM_FAMILIES },
      });
      // Mark what a bundled pack provides, so `components` can say where it comes from.
      for (const p of mod.BUNDLED_PACKS) {
        for (const e of cat.components)
          if (p.components.some((c) => c.name === e.name)) e.pack = p.name;
      }
      cat.components.push(...recipeEntries(mod, new Set(cat.components.map((e) => e.name))));
      return cat;
    };
    return {
      ...mod,
      prompt: () => {
        const entries = catalog("").components;
        // The Diagrams line names the diagram types whose signatures the group does not print.
        const diagrams = entries
          .filter(
            (e) => mod.inChooser(e, "Diagrams") && !(e.group === "Diagrams" && e.tier === "core"),
          )
          .map((e) => e.name);
        return mod.generateSystemPrompt({
          library: mod.promptSpec(mod.austereLibrary.toSpec(), mod.TIERS, {
            // Child lists print core components only; the parser still takes the rest.
            lean: {
              parents: mod.CONTENT_SLOTS.map((s) => s.split(".")[0]),
              hide: mod.BUNDLED_PACKS.flatMap((p) => p.components.map((c) => c.name)),
            },
            chooser: { Diagrams: diagrams },
          }),
          promptOptions: mod.PROMPT_OPTIONS,
        });
      },
      catalog,
      schema: () => ({
        ...mod.austereLibrary.toJSONSchema(),
        root: mod.austereLibrary.root || "Stack",
      }),
    };
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/** Rough token estimate used for the prompt budget (matches what the build prints). */
export const estimateTokens = (text: string): number => Math.round(text.length / 3.8);

/** Wrap each component's examples (or its stress examples) in a minimal page program, one card each. */
export function examplePage(
  components: AustereComponent[],
  field: "example" | "stress" = "example",
): string {
  const cards = components
    .flatMap((c) => (c[field] || []).map((program) => ({ name: c.name, program })))
    .map(({ name, program }, i) => {
      const first = program.match(/^\s*([A-Za-z_][\w]*)\s*=/m)?.[1];
      return {
        id: `demo${i}`,
        line: `demo${i} = Card([CardHeader(${JSON.stringify(name)}), ${first}])`,
        program,
      };
    });
  return [
    `root = Stack([${cards.map((c) => c.id).join(", ")}], "column", "l")`,
    ...cards.flatMap((c) => [c.line, c.program]),
  ].join("\n");
}

export function htmlPage(title: string, program: string, runtimeSrc: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="${runtimeSrc}"></script>
</head>
<body>
<script type="text/openui">
${program}
</script>
</body>
</html>
`;
}
