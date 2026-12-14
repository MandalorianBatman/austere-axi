// Ambient declarations for the build: esbuild `define`s, the virtual modules
// scripts/lib/plugins.ts serves, and the loaders scripts/build.ts configures.

// Defined by esbuild's `define` in scripts/build.ts; absent when run from source.
declare const __AUSTERE_BUNDLED__: boolean | undefined;
declare const __AUSTERE_VERSION__: string | undefined;
/** The theme files as text (src/theme/tweakcn.css, derived.css), defined in the CLI bundle only. */
declare const __AUSTERE_THEME__: { tweakcn: string; derived: string } | undefined;

/** Every component file in src/runtime/components/ (registryPlugin), flattened, in file order. */
declare module "austere:components" {
  import type { AustereComponent } from "../types/pack.d.ts";
  const components: AustereComponent[];
  export default components;
}

/** The bundled packs' catalogs, reduced to what the runtime needs to load them (bundledPacksPlugin). */
declare module "austere:bundled-packs" {
  const packs: Record<string, { name: string; version: string; components: string[] }>;
  export default packs;
}

/** The theme for the artifact frame: `--austere-theme-*` and the older `--austere-*` names, resolved (themePlugin). */
declare module "austere:tokens" {
  const css: string;
  export default css;
}

/** The frame's @font-face rules, the theme's sans and mono fonts inlined (themePlugin). */
declare module "austere:frame-fonts.css" {
  const css: string;
  export default css;
}

/** The theme for a chrome stylesheet (`@import "austere:theme";`): fonts and variables (themePlugin). */
declare module "austere:theme" {
  const css: string;
  export default css;
}

/** CSS is imported as text (`loader: { ".css": "text" }`) and injected by the runtime or the pack. */
declare module "*.css" {
  const css: string;
  export default css;
}

/** Usage guides are imported as text in Node builds (the catalog) and as empty in browser bundles. */
declare module "*.md" {
  const markdown: string;
  export default markdown;
}
