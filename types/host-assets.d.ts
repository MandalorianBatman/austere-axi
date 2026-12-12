// Types for "austere-axi/host-assets": the files of this version's dist/ that a host may serve to
// browsers at /rt/<version>/<path>, and nothing else (no CLI, no server code). Written by the build
// (scripts/build.ts) from the files it wrote; the same list is dist/host-assets.json, so a host can
// read another version's list from the npm CDN. Described in docs/hosting.md.

export interface HostAsset {
  /** Where a browser asks for it, below /rt/<version>/: "austere.js", "chrome/shell.js", "packs/diagrams.js". */
  path: string;
  /** The file in the package, below dist/: "packs/diagrams/pack.js". */
  dist: string;
  /** The Content-Type to serve it with: "text/javascript; charset=utf-8". */
  contentType: string;
}

/** Every file, sorted by `dist`. */
export declare const HOST_ASSETS: readonly HostAsset[];
