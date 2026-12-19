# AGENTS.md

austere-axi is a CLI, a local review server, and a browser runtime for agent review artifacts written in OpenUI Lang. Only rules that apply to almost every change live here.

## Where things are owned

- **User-facing contract:** the guides in `docs/` (listed in `docs/README.md`). `README.md` is the product page for people who do not read flags (what it is, how to use it, how to start): keep it plain; reference detail goes in `docs/`.
- **What agents are told while using the tool:** CLI output: `--help` (`src/cli/main.ts`) and `spec` (generated from `src/runtime/prompt.ts`, the component files and `src/runtime/stock.ts`).
- **Shipped skills:**
  - `skills/austere/SKILL.md` stays a stub pointing at the CLI; don't copy CLI guidance into it. One exception: its line that the agent must not open, screenshot or inspect the page unless asked (it must override a harness's "verify UI visually" rule before the agent reads the CLI).
  - `skills/austere-setup/SKILL.md` walks an agent through setup; keep its commands in step with the CLI.
  - `skills/austere-cards/SKILL.md` teaches card bodies (one example per kind; `test/skills.test.ts` checks them); keep its commands in step with `card post`, and `BRIEF_TEXT` in `src/cli/firstmate-brief.ts` (what `card firstmate --brief` tells firstmate crewmates) in step with both.
  - None installs anything (no `npx`, `npm install`, `skills add`; `test/skills.test.ts`): they run the user's installed `austere-axi`. Installing is documented in `README.md`, `docs/install.md` and the site.
- **MCP server and Claude Code plugin:** `austere-axi mcp` (`src/cli/mcp.ts`) runs the CLI as a child process per tool call and returns its output; keep logic in the CLI commands. A new tool argument maps to an existing CLI flag. `.claude-plugin/` holds the marketplace and plugin manifests (in git, not in the npm package).
- **Adding or changing a component:** follow `.agents/skills/add-component/SKILL.md`.
- **Reviewing a change before committing:** follow `.agents/skills/review-change/SKILL.md`. It runs the checks and the agents in `.agents/agents/` (change-reviewer, visual-qa, cold-start-author).
- **Chrome design system (hub and review page look):** `.agents/design-system/README.md`: the hub redesign's layout rules and the theme's name table. Values live in `src/theme/` (`tweakcn.css`, a tweakcn export; `derived.css`, built from it; see its README); change the table with the names. Chrome, runtime and pack CSS hold no literal colours, only theme variables (`test/no-literal-colours.test.ts`).

- **The First mate's core:** Infinitary at the commit `vendor/infinitary/pin.json` names, built into `dist/core` by `scripts/build-core.ts`. Its source changes only through patches in `vendor/infinitary/patches/`; austere-axi's side is `src/cli/core-*.ts`, `src/chrome/core-*.tsx` and `src/shared/core-channels.ts`.

## Commands

```sh
npm run build        # dist/: runtime, packs, pack-kit, spec.json, prompt.md, catalog.json, chrome, cli.mjs, text-roles.mjs, host-assets.json
npm test             # rebuilds spec, sync and text roles first; unit, server loop, and library guards (the host-assets test needs `npm run build`)
npm run typecheck    # tsc over every source, script and test (strict)
npm run lint         # Oxlint (React and react-hooks rules on); config in .oxlintrc.json
npm run format       # Oxfmt, in place; `npm run format:check` only checks (CI runs it); config in .oxfmtrc.json
npm run shakedown    # the First mate from a request to landed work, on a stand-in model (Node 24, after build)
npm run test:browser # real review loop in headless Chrome (one hover check also in Firefox): render checks + every part annotatable
npm run signatures   # record new component signatures (refuses breaking changes)
npm run gallery      # .dev/gallery.html with every custom component's example
npm run shot -- <page> [--width 390] [--full] [--parts]   # needs Chrome or CHROME_PATH
npm run site         # _site/: landing page + example gallery for GitHub Pages; needs Chrome or CHROME_PATH
npm run bench        # austere-axi vs lavish-axi benchmark (model keys from env); see docs/benchmark.md
npm run demo         # re-record docs/demo.{gif,mp4,webm} (after build; needs Chrome and ffmpeg)
npm run social       # re-render docs/social-preview.png, 1200x630 (after build; needs Chrome)
npm run icons        # re-render the hub's app icons, src/chrome/icons/, from site/app-icon.svg (needs Chrome)
```

## Rules

- Released component props are positional and append-only (`test/fixtures/signatures.json`).
- Third-party packs build against `src/runtime/pack-api.ts` (what `austere-axi/pack` exports) and the catalog format in `src/shared/catalog.ts`. Change either additively; a breaking change bumps `PACK_API` or `CATALOG_FORMAT`.
- austere-cloud builds against `austere-axi/sync` (`src/shared/sync.ts`, typed by `types/sync.d.ts`). Change it additively and bump `SYNC_VERSION` per `docs/sync-protocol.md` ("Versioning and compatibility"). Keep it free of Node APIs; the chrome and the Worker run it too. A feature that needs both sides ships behind a capability the other side reads (a boot field, a sync version), so either can ship first.
- Every component, core or in a bundled pack, says how its arguments read as plain text in `src/shared/text-roles.ts` (`austere-axi/text-roles`; austere-cloud reads a public page's text with it). A new component or an appended prop needs its roles; `test/text-roles.test.ts` fails without them.
- What a host serves at `/rt/<version>/` is `dist/host-assets.json` (`austere-axi/host-assets`), which the build writes from the runtime, pack and chrome files it wrote. A file of a new type needs its content type in `scripts/build.ts`.
- The component reference has a token budget (`test/library.test.ts`). Raise it only deliberately.
- The served artifact must equal the file on disk, except for the runtime `<script>` tag.
- The server binds to loopback, plus the Tailscale IP when Tailscale is up, plus one local-network address when the owner switches it on (`server lan`, Settings), and never to `0.0.0.0`.
  - `/api/*` answers loopback callers only, and only with the owner key (`x-austere-key`), except `/api/health`.
  - Loopback is not the owner; the owner key (header) or the cookie derived from it is. Never put the key on a command line, in printed output, or in a cookie; browsers sign in with a single-use login code.
  - Browser POST routes reject a foreign `Origin`.
  - Which listener accepted a connection decides what it may do (`via` in `src/cli/server.ts`), never what the request says. `tailscale whois` is asked only for connections accepted on the tailnet listener, with the socket's own remote address; never from a header (`Tailscale-User-*`, `X-Forwarded-For`). `tailscale` missing or failing, or a tagged device, means unknown, not an error.
  - An address or hostname is a label for the owner, never a credential.
  - The local-network listener serves reviewers only: owner sign-in, the owner's key link, the owner cookie, the hub and `/api/*` answer 403 there, and no link that carries the owner key points at it.
  - Artifact files are served from the artifact's own directory only, with no dotfiles.
  - The frame's subresources send no cookie (opaque origin), so the frame's URL carries a per-viewer token, `/s/:id/a/<token>/<file>` (`assetToken` in `src/cli/server.ts`). It opens only what that route already serves; keep `allow-same-origin` out of the sandbox. `export` reads sibling images through the same `resolveSibling` rules (`src/cli/assets.ts`).
- Every CLI run from a checkout (tests, scripts, commands by hand or from an agent) sets `AUSTERE_AXI_STATE_DIR` to a scratch dir; tests that start the server also use an ephemeral port. Without it a checkout falls back to `.dev/state` and its own port (`src/cli/paths.ts`), never `~/.austere-axi` and 4388, but name the dir anyway. `test/dev-state.test.ts` fails when a test or script runs the CLI without it.
- A change to hub.db's schema goes in `migrate()` (`src/cli/hub.ts`), additive, and raises `SCHEMA_VERSION`.
- A read of the hub (`GET /`, `GET /hub/api/*`) writes nothing to hub.db; the one exception is the first read of Settings ever, which stores a default once. Every write moves the tick of `GET /hub/api/pulse`, and each open hub tab then reads its lists again (`src/chrome/hub-watch.ts`): a read that writes each time would loop. The pulse itself never counts as use (`activity()` in `src/cli/server.ts`). `test/pulse.test.ts` checks both; add a new read to its list.
- Nothing an installed pack ships runs in the CLI or the server; its code runs only in the sandboxed artifact frame. (`components build` does load the pack being built, in Node, to read its components.)
- Only `dist`, `skills`, `README.md` and `LICENSE` are published (`package.json` `files`). `.agents/`, `.dev/`, `bench/`, `scripts/` and `test/` are maintainer-only. `docs/` holds the user guides, read on GitHub and not shipped in the npm package.
- Website: `site/` (hand-written), `examples/` (gallery source) and `docs/*.md` (rendered to `_site/docs/` with `marked`; relative `.md` links become `.html`; the build fails on a broken internal link or #fragment), built to `_site/` by `scripts/site.ts`, deployed by `.github/workflows/pages.yml`. Keep links relative (served under `/austere-axi/`) and `site/` out of `package.json` `files`.
- The playground (`site/play/`) runs `src/shared/check-program.ts`, `src/shared/feedback.ts` and `src/shared/statements.ts` in the browser, and the artifact frame over the review bridge in `src/runtime/index.tsx`. Keep those shared modules free of Node APIs; if a bridge message changes, change `site/play/play.ts` with it.
- The owner's app (`src/chrome/shell.tsx`, shell.js) shows the hub and many review pages in one document: the local owner's `/s/<id>`, and on austere-cloud (`HubBoot.pageApp`) the `/p/<id>` pages of a signed-in account with access. A local reviewer's `/s/<id>`, and a hosted page opened without an account that has access (an invite, the open link, a public reader), keep a document of their own (chrome.js). So a review module reads `BOOT`, `SID`, `BASE` and who is looking (`HOSTED`, `SIGN_IN`, `VIEWER`, `OWNER`, `ACCOUNT`, `NAV`) when it needs them (`src/chrome/review-env.ts`), a function that awaits takes `thisPage()` first, sends to its `base` and checks `live()` before it writes, and per-page module state resets in `onPageLeave`. Hosted code keeps its state per visit instead (`review-hosted.ts`): a visit can end while its page stays shown, so it checks `alive(v)`, not only `live()`.
- Sources are strict TypeScript (`tsconfig.json`; `npm run typecheck`): no `any`; only erasable syntax (Node runs `.ts` directly), so no `enum`, `namespace` or parameter properties; relative imports name the `.ts`/`.tsx` file; type-only imports use `import type`.
