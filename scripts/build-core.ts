// Builds the pinned Infinitary core (vendor/infinitary/pin.json) into dist/core/: the source
// archive is fetched and checked, patched, installed with its own lockfile, renamed and bundled.
// The result is kept in .dev/core-cache/ by a key of everything that shapes it, so a rebuild of
// austere-axi does not fetch or compile it again. Needs Node 24, git and the network the first time.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import * as esbuild from "esbuild";
import { renameTree } from "./lib/core-names.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const VENDOR = path.join(ROOT, "vendor", "infinitary");
const CACHE = process.env.AUSTERE_AXI_CORE_CACHE || path.join(ROOT, ".dev", "core-cache");

type Pin = {
  repo: string;
  version: string;
  commit: string;
  archiveSha256: string;
  pnpm: string;
};

const pin = JSON.parse(fs.readFileSync(path.join(VENDOR, "pin.json"), "utf8")) as Pin;

// Every npm package is bundled but these: native modules (prebuilt for the three systems), and
// packages only reached lazily for features austere-axi does not draw (personal panels, OTLP export).
const EXTERNAL = [
  "better-sqlite3",
  "koffi",
  "@koromix/*",
  "electron",
  "original-fs",
  "typescript",
  "@grpc/grpc-js",
];

// The core's own helper processes (electron.vite.config.ts in the pinned copy), by the name
// src/cli/core-host.ts forks them.
const HELPERS: Record<string, string> = {
  sqlProcess: "src/core/sql/sqlProcess.ts",
  recordProcess: "src/core/recordReads/recordProcess.ts",
  axiProcess: "src/core/axi/axiProcess.ts",
  programProcess: "src/core/program/programProcess.ts",
  panelProcess: "src/core/panels/panelProcess.ts",
  setAsideProcess: "src/core/files/setAsideProcess.ts",
  keychainProcess: "src/main/host/keychainProcessMain.ts",
};

function patches(): string[] {
  const dir = path.join(VENDOR, "patches");
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((n) => n.endsWith(".patch"))
        .sort()
        .map((n) => path.join(dir, n))
    : [];
}

/** Everything that shapes the output, so a change to any of it rebuilds. */
export function coreKey(): string {
  const hash = createHash("sha256");
  for (const file of [
    path.join(VENDOR, "pin.json"),
    path.join(VENDOR, "entry.ts"),
    ...patches(),
    path.join(ROOT, "scripts", "build-core.ts"),
    path.join(ROOT, "scripts", "lib", "core-names.ts"),
  ])
    hash.update(fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
  return hash.digest("hex").slice(0, 16);
}

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
  // npx is a .cmd on Windows, which only a shell runs.
  const shell = process.platform === "win32" && command === "npx";
  const r = spawnSync(command, args, { cwd, env, stdio: "inherit", shell });
  if (r.status !== 0)
    throw new Error(`core: ${command} ${args.join(" ")} failed (${r.status ?? r.signal})`);
}

export async function checkArchive(file: string, sha256: string): Promise<void> {
  const hash = createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  const got = hash.digest("hex");
  if (got !== sha256)
    throw new Error(`core: ${file} has sha256 ${got}, not the pinned ${sha256}; delete it`);
}

async function fetchArchive(): Promise<string> {
  const file = path.join(CACHE, `${pin.commit}.tar.gz`);
  if (!fs.existsSync(file)) {
    const url = `https://codeload.github.com/${pin.repo}/tar.gz/${pin.commit}`;
    console.log(`core     fetching ${url}`);
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`core: ${url} answered ${response.status}`);
    const partial = `${file}.partial`;
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      fs.createWriteStream(partial),
    );
    fs.renameSync(partial, file);
  }
  await checkArchive(file, pin.archiveSha256);
  return file;
}

async function prepareSource(work: string): Promise<string> {
  const archive = await fetchArchive();
  const src = path.join(work, "src");
  const done = path.join(work, "prepared");
  if (fs.existsSync(done)) return src;
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(src, { recursive: true });
  // Only what the build reads: the apps for phones and the release pictures are most of the archive.
  const top = `${pin.repo.split("/")[1]}-${pin.commit}`;
  const members = [
    "src",
    "resources",
    "packaging",
    "patches",
    "scripts",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "LICENSE",
    "NOTICE",
  ].map((m) => `${top}/${m}`);
  console.log("core     extracting the pinned source");
  // Relative paths: GNU tar reads "C:" in an archive name as a remote host.
  run("tar", ["-xzf", path.relative(src, archive), "--strip-components=1", ...members], src);
  // git apply inside a folder of a repository reads paths from its root and skips what it misses;
  // the ceiling keeps it from finding austere-axi's own repository.
  for (const patch of patches())
    run("git", ["apply", "--whitespace=nowarn", patch], src, {
      ...process.env,
      GIT_CEILING_DIRECTORIES: path.dirname(src),
    });
  // Only this computer's native builds: the copy's own list also fetches the Mac app's two.
  const workspace = path.join(src, "pnpm-workspace.yaml");
  fs.writeFileSync(
    workspace,
    fs.readFileSync(workspace, "utf8").replace(/^supportedArchitectures:\n(?:[ -].*\n)+/m, ""),
  );
  run(
    "npx",
    [
      "--yes",
      `pnpm@${pin.pnpm}`,
      "install",
      "--prod",
      "--frozen-lockfile",
      "--ignore-scripts",
      // The bundle takes no optional package: the Claude SDK's are whole programs of over 100 MB each,
      // and the core runs the owner's installed client. better-sqlite3 and koffi come from our own install.
      "--no-optional",
      "--reporter=append-only",
      "--config.fetch-timeout=900000",
      "--config.strict-dep-builds=false",
    ],
    src,
    { ...process.env, CI: "true" },
  );
  console.log(`core     renamed the product in ${renameTree(src)} files`);
  run(process.execPath, ["scripts/generate-messages.ts", "--compiled"], src);
  fs.writeFileSync(done, "");
  return src;
}

/** Vite's `?raw` imports, which the frame stylesheet uses. */
const rawPlugin: esbuild.Plugin = {
  name: "raw",
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.slice(0, -4)),
      namespace: "raw",
    }));
    build.onLoad({ filter: /.*/, namespace: "raw" }, (args) => ({
      contents: fs.readFileSync(args.path, "utf8"),
      loader: "text",
    }));
  },
};

const aliases = (src: string): Record<string, string> => ({
  "@core": path.join(src, "src/core"),
  "@shared": path.join(src, "src/shared"),
  "@infinitary/contracts": path.join(src, "src/shared/personal/contracts.ts"),
  "@firstmate/contracts": path.join(src, "src/shared/personal/contracts.ts"),
});

/** The names the pinned build config defines: the contract files by name, and telemetry off. */
function defines(src: string): Record<string, string> {
  const listed = (dir: string) =>
    fs
      .readdirSync(path.join(src, dir))
      .filter((n) => n.endsWith(".md") && n !== "README.md")
      .sort();
  return {
    __FM_CONTRACT_REVISIONS__: JSON.stringify(listed("src/core/prompts/contract-revisions")),
    __INF_CONTRACT_CHANGES__: JSON.stringify(listed("src/shared/contract-changes")),
    // Empty keeps telemetry off (src/core/telemetry.ts in the pinned copy).
    "process.env.INFINITARY_BUILD_UMAMI_HOST": '""',
    "process.env.INFINITARY_BUILD_UMAMI_WEBSITE_ID": '""',
  };
}

/**
 * The pinned copy, prepared as the core is built from it, with its tests beside its sources
 * (scripts/lib/stand-in.ts bundles the stand-in model from them). `out` is not part of the core.
 */
export async function prepareStandInSource(): Promise<{
  src: string;
  out: string;
  alias: Record<string, string>;
  define: Record<string, string>;
}> {
  fs.mkdirSync(CACHE, { recursive: true });
  const work = path.join(CACHE, coreKey());
  const src = await prepareSource(work);
  const tests = path.join(src, "tests");
  if (!fs.existsSync(tests)) {
    const top = `${pin.repo.split("/")[1]}-${pin.commit}`;
    const archive = await fetchArchive();
    run("tar", ["-xzf", path.relative(src, archive), "--strip-components=1", `${top}/tests`], src);
    renameTree(tests);
  }
  const out = path.join(work, "stand-in");
  fs.mkdirSync(out, { recursive: true });
  return { src, out, alias: aliases(src), define: defines(src) };
}

async function bundle(src: string, out: string): Promise<void> {
  fs.rmSync(out, { recursive: true, force: true });
  // The entry imports the copy by relative path, so it is bundled from inside the copy.
  const entryDir = path.join(src, "src", "austere", "entry");
  fs.mkdirSync(entryDir, { recursive: true });
  fs.copyFileSync(path.join(VENDOR, "entry.ts"), path.join(entryDir, "host.ts"));
  await esbuild.build({
    absWorkingDir: src,
    entryPoints: {
      host: path.join(entryDir, "host.ts"),
      ...Object.fromEntries(Object.entries(HELPERS).map(([n, p]) => [n, path.join(src, p)])),
    },
    outdir: out,
    bundle: true,
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    platform: "node",
    format: "esm",
    target: "node24",
    minify: true,
    // Names stay readable in a crew's stack traces and in checks the core makes by name.
    keepNames: true,
    legalComments: "none",
    logLevel: "error",
    external: EXTERNAL,
    plugins: [rawPlugin],
    define: defines(src),
    alias: aliases(src),
    loader: { ".md": "text", ".css": "text", ".html": "text", ".txt": "text" },
    banner: {
      js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __fu}from'node:url';import{dirname as __dn}from'node:path';const require=__cr(import.meta.url);const __filename=__fu(import.meta.url);const __dirname=__dn(__filename);",
    },
  });
  fs.cpSync(path.join(src, "resources"), path.join(out, "resources"), { recursive: true });
  for (const file of ["LICENSE", "NOTICE"])
    fs.copyFileSync(path.join(src, file), path.join(out, file));
  // The core reads its own version and the SDK's beside itself.
  fs.writeFileSync(
    path.join(out, "package.json"),
    JSON.stringify({ name: "austere-axi-core", type: "module", version: pin.version }) + "\n",
  );
}

/** Puts the built core at `dist/core`, building it when the cache has none for this key. */
export async function buildCore(dist = path.join(ROOT, "dist")): Promise<void> {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 24)
    throw new Error(`core: building the First mate's core needs Node 24, not ${major}`);
  fs.mkdirSync(CACHE, { recursive: true });
  const key = coreKey();
  const work = path.join(CACHE, key);
  const out = path.join(work, "out");
  const stamp = path.join(out, ".key");
  if (!fs.existsSync(stamp)) {
    const src = await prepareSource(work);
    await bundle(src, out);
    fs.writeFileSync(stamp, key);
  }
  const to = path.join(dist, "core");
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(out, to, { recursive: true });
  console.log(`core     dist/core from Infinitary ${pin.version} (${pin.commit.slice(0, 7)})`);
}

if (import.meta.main) await buildCore();
