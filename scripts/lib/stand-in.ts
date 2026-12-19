// The stand-in model the First mate is shaken down against: Infinitary's own journey stand-in
// (tests/e2e/mockProvider.ts of the pinned release), bundled from the same renamed copy the core is
// built from, so the words it looks for are the words the core sends. Nothing of it ships.
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { prepareStandInSource } from "../build-core.ts";

/** What a scripted turn is asked with, as far as the hub's scripts read it. */
export interface StandInRequest {
  isFirstmate: boolean;
  wantsStream: boolean;
  latestUserTail: string;
  hasToolResults: boolean;
}

export type StandInScenario = () => (
  request: StandInRequest,
) => { calls: { name: string; args: Record<string, unknown> }[] } | undefined;

export interface StandIn {
  port: number;
  /** How many model requests arrived. */
  requests(): number;
  close(): Promise<void>;
}

export interface StandInModule {
  startMockProvider(options: { scenarios?: StandInScenario[] }): Promise<StandIn>;
  mockProviderOverrideModelsJson(port: number, provider: string): string;
  SPAWN_PROMPT_MARKER: string;
}

export async function loadStandIn(): Promise<StandInModule> {
  const { src, out, alias, define } = await prepareStandInSource();
  const outfile = path.join(out, "stand-in.mjs");
  await esbuild.build({
    absWorkingDir: src,
    stdin: {
      contents:
        'export * from "./tests/e2e/mockProvider";\nexport * from "./tests/e2e/mockModels";\n',
      resolveDir: src,
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    logLevel: "error",
    alias,
    define,
    loader: { ".md": "text", ".css": "text", ".html": "text", ".txt": "text" },
    banner: {
      js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __fu}from'node:url';import{dirname as __dn}from'node:path';const require=__cr(import.meta.url);const __filename=__fu(import.meta.url);const __dirname=__dn(__filename);",
    },
  });
  return (await import(pathToFileURL(outfile).href)) as StandInModule;
}
