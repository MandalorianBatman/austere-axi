// The GitHub source: cards from the pull requests of the repositories `card github` names, read with the owner's own
// `gh` login (austere stores no token). One GraphQL query per repository and pass (1 point of 5,000 an hour); the
// server asks every 3 minutes and waits longer after a rate limit. One card per PR, keyed by (repo, "#<number>").
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type * as sqlite from "node:sqlite";
import { dropPrFacts, prFacts, writePrFacts } from "./card-prs.ts";
import { PUT_AWAY, adoptFormat, prUrl, sourceCard, writeIfNew } from "./cards.ts";
import type { CardPatch } from "./cards.ts";
import { programFile } from "./programs.ts";
import { inTransaction } from "./projects.ts";
import type { PrFacts } from "../shared/hub-api.ts";

const PR_FIELDS = `number title url state isDraft updatedAt mergedAt closedAt mergeable reviewDecision headRefOid
  additions deletions
  author { __typename login }
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
    __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } } } } }`;

export const PULLS_QUERY = `query($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
    open: pullRequests(states: OPEN, first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${PR_FIELDS} } }
    ended: pullRequests(states: [MERGED, CLOSED], first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${PR_FIELDS} } }
  }
}`;

export interface GhCheck {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  context?: string;
  state?: string;
}

export interface GhPull {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  updatedAt: string;
  mergedAt: string | null;
  closedAt?: string | null;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  reviewDecision: string | null;
  headRefOid: string;
  additions: number;
  deletions: number;
  author: { __typename: string; login: string } | null;
  reviewRequests: { nodes: { requestedReviewer: { login?: string } | null }[] };
  commits: {
    nodes: {
      commit: { statusCheckRollup: { state: string; contexts: { nodes: GhCheck[] } } | null };
    }[];
  };
}

/** What `gh api graphql` answers to PULLS_QUERY. */
export interface GhPulls {
  data: {
    viewer: { login: string };
    repository: {
      nameWithOwner: string;
      squashMergeAllowed: boolean;
      mergeCommitAllowed: boolean;
      rebaseMergeAllowed: boolean;
      open: { nodes: GhPull[] };
      ended: { nodes: GhPull[] };
    } | null;
  };
}

/** `owner/repo` as GitHub spells it in a URL, lowercased; null when it is not one. */
export function repoName(s: string): string | null {
  const m = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(s.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/**
 * The `gh` to start, by its full path on Windows: the server's folder is a project's, and Windows would start a gh.exe
 * there before the one PATH names, with the owner's GitHub login.
 */
function ghFile(): string {
  const file = programFile("gh");
  if (!file) throw new Error("gh is not on PATH");
  return file;
}

/** `gh api graphql` for one repository: the owner's `gh` login does the asking. */
export async function fetchPulls(repo: string): Promise<GhPulls> {
  const [owner, name] = repo.split("/");
  const { stdout } = await promisify(execFile)(
    ghFile(),
    ["api", "graphql", "-f", `query=${PULLS_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`],
    { timeout: 60_000, maxBuffer: 16 << 20 },
  );
  return JSON.parse(stdout) as GhPulls;
}

/** The merge the repository allows, squash first: the flag `gh pr merge` takes. */
export function mergeMethod(r: NonNullable<GhPulls["data"]["repository"]>): string | null {
  return r.squashMergeAllowed
    ? "squash"
    : r.mergeCommitAllowed
      ? "merge"
      : r.rebaseMergeAllowed
        ? "rebase"
        : null;
}

/** The label of a GitHub merge card's one button: `Merge (squash)`; the method is read back from it. */
export function mergeLabel(method: string): string {
  return `Merge (${method})`;
}

function checkName(c: GhCheck): string {
  return (c.name ?? c.context ?? "a check").slice(0, 120);
}

function checkPassed(c: GhCheck): boolean | null {
  if (c.__typename === "CheckRun")
    return c.status !== "COMPLETED"
      ? null
      : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion ?? "");
  return c.state === "PENDING" || c.state === "EXPECTED" ? null : c.state === "SUCCESS";
}

/** What is news of a PR though its card leaves it to the status line: each check's result, and a review still owed. */
function newsOf(pr: GhPull, kind: string | undefined): string[] {
  const checks = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [];
  // A review asked of the owner and an ended PR do not wait on anyone else's review.
  const owed =
    kind !== "decision" &&
    pr.state === "OPEN" &&
    (pr.reviewDecision === "CHANGES_REQUESTED" || pr.reviewDecision === "REVIEW_REQUIRED");
  return [
    ...checks.map((c) => `${checkName(c)} ${checkPassed(c)}`),
    ...(owed ? [pr.reviewDecision!] : []),
  ];
}

/** What a PR's card shows of its checks, review and size, which the hub draws as its status line. */
export function factsOf(
  pr: Pick<GhPull, "state" | "reviewDecision" | "commits" | "additions" | "deletions">,
): PrFacts {
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup;
  const checks = rollup?.contexts.nodes ?? [];
  const failed = checks.filter((c) => checkPassed(c) === false).map(checkName);
  // The rollup decides: the names are only the first 100 contexts.
  const state = rollup?.state;
  return {
    state: pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : "open",
    checks: !state
      ? "none"
      : state === "FAILURE" || state === "ERROR"
        ? "failed"
        : state === "SUCCESS"
          ? "passed"
          : "running",
    failed,
    review:
      pr.reviewDecision === "CHANGES_REQUESTED"
        ? "changes"
        : pr.reviewDecision === "REVIEW_REQUIRED"
          ? "needed"
          : pr.reviewDecision === "APPROVED"
            ? "approved"
            : null,
    additions: pr.additions,
    deletions: pr.deletions,
  };
}

/** The owner's own PR, or a bot's (an agent's or a dependency bot's). */
function isOurs(pr: GhPull, viewer: string): boolean {
  return pr.author?.login.toLowerCase() === viewer.toLowerCase() || pr.author?.__typename === "Bot";
}

/**
 * The card a pull request makes, or null for none: a PR waiting on the owner's review is a decision; the owner's or a
 * bot's PR is a merge when its checks are green and it merges cleanly, attention when its checks fail or it
 * conflicts, and a working note before that; a merged or closed PR is a note, done. Anyone else's PR makes no card.
 */
export function pullPatch(pr: GhPull, viewer: string, method: string | null): CardPatch | null {
  const url = prUrl(pr.url) ?? pr.url;
  const name = `#${pr.number} ${pr.title}`.slice(0, 200);
  const base: CardPatch = { url, text: null, priority: null, holds: 0, actions: "[]" };
  // The body holds the card's detail line (who asked, why it stopped) and the commit; the checks and review are the
  // hub's status line's to say.
  const at = `at = TextContent("Head commit \`${pr.headRefOid.slice(0, 7)}\`.", "small")\n`;
  const card = (p: CardPatch & { title: string }): CardPatch => ({
    ...base,
    body: p.text
      ? `root = Stack([detail, at])\ndetail = TextContent(${JSON.stringify(p.text)})\n${at}`
      : `root = Stack([at])\n${at}`,
    ...p,
  });
  if (pr.state === "MERGED")
    return card({
      kind: "note",
      raised_by: "app",
      state: "done",
      stopped: 0,
      title: `Merged: ${name}`,
    });
  if (pr.state === "CLOSED")
    return card({
      kind: "note",
      raised_by: "app",
      state: "done",
      stopped: 0,
      title: `Closed: ${name}`,
    });
  const me = viewer.toLowerCase();
  if (
    pr.reviewRequests.nodes.some((n) => n.requestedReviewer?.login?.toLowerCase() === me) &&
    pr.author?.login.toLowerCase() !== me
  )
    return card({
      kind: "decision",
      raised_by: "agent",
      state: "open",
      stopped: 0,
      title: `Review: ${name}`,
      text: `${pr.author?.login ?? "Someone"} asked for your review.`,
    });
  if (!isOurs(pr, viewer)) return null;
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null;
  if (rollup === "FAILURE" || rollup === "ERROR")
    return card({
      kind: "attention",
      raised_by: "app",
      state: "open",
      stopped: 1,
      title: `Checks failing: ${name}`,
    });
  if (pr.mergeable === "CONFLICTING")
    return card({
      kind: "attention",
      raised_by: "app",
      state: "open",
      stopped: 1,
      title: `Conflicts: ${name}`,
      text: "It no longer merges cleanly into its base.",
    });
  if (!pr.isDraft && rollup === "SUCCESS" && pr.mergeable === "MERGEABLE" && method)
    return card({
      kind: "merge",
      raised_by: "agent",
      state: "open",
      stopped: 0,
      title: `Ready to merge: ${name}`,
      actions: JSON.stringify([{ label: mergeLabel(method) }]),
    });
  return card({
    kind: "note",
    raised_by: "agent",
    state: "working",
    stopped: 0,
    title: `${pr.isDraft ? "Draft" : rollup === "SUCCESS" ? "Waiting on GitHub" : "Checks running"}: ${name}`,
  });
}

/**
 * One pass over a repository. A PR that ended (merged, closed) makes a card only when it had one, or is the owner's or a bot's
 * and ended after the repository was added; an open PR that no longer makes a card (a review given, a PR handed on) puts its card away.
 * Each card is written only when what it shows, its checks or its review change (`writeIfNew`), with the head it
 * shows, for `mergePull`.
 */
export async function syncGithub(
  db: sqlite.DatabaseSync,
  repo: string,
  {
    fetch = fetchPulls,
    now = Date.now(),
    every = PR_EVERY_MS,
  }: { fetch?: (repo: string) => Promise<GhPulls>; now?: number; every?: number } = {},
): Promise<{ pulls: number }> {
  const res = await fetch(repo);
  const r = res.data.repository;
  if (!r) throw new Error(`${repo}: no such repository, or this gh login cannot see it`);
  const added =
    (
      db
        .prepare("SELECT added_at FROM card_sources WHERE home = ? AND kind = 'github'")
        .get(repo) as { added_at: number } | undefined
    )?.added_at ?? now;
  const method = mergeMethod(r);
  inTransaction(db, () => {
    for (const pr of [...r.open.nodes, ...r.ended.nodes]) {
      const key = `#${pr.number}`;
      const old = sourceCard(db, "github", repo, key);
      const ended = pr.state !== "OPEN";
      // An ended PR makes a card only when it had one, or it is the owner's (or a bot's) and ended since the add.
      if (
        ended &&
        !old &&
        (Date.parse(pr.mergedAt ?? pr.closedAt ?? pr.updatedAt) < added ||
          !isOurs(pr, res.data.viewer.login))
      )
        continue;
      const patch = pullPatch(pr, res.data.viewer.login, method) ?? (old ? PUT_AWAY : null);
      if (!patch) continue;
      const view = { project: r.nameWithOwner.split("/")[1], ...patch };
      // A card only being put away (no body) has nothing of its PR to say.
      const unshown = patch.body ? newsOf(pr, patch.kind) : undefined;
      // A body that lists the checks is in the older format: rewriting it is not news to the owner.
      if (
        old?.body?.includes("= CheckedFacts(") &&
        adoptFormat(db, old, view, pr.headRefOid, unshown)
      )
        continue;
      writeIfNew(db, "github", repo, key, view, now, pr.headRefOid, unshown);
    }
    // Facts only for the pull requests some card names: the rest would never be shown.
    const named = new Set(
      (db.prepare("SELECT url FROM cards WHERE url IS NOT NULL").all() as { url: string }[]).map(
        (c) => prUrl(c.url),
      ),
    );
    for (const pr of [...r.open.nodes, ...r.ended.nodes]) {
      const url = prUrl(pr.url);
      if (!url || !named.has(url)) continue;
      writePrFacts(db, url, factsOf(pr));
      // Read with its repository: not again on its own until the repository's next pass is due.
      readsOf(db).set(url, { next: now + every, wait: PR_EVERY_MS });
    }
  });
  return { pulls: r.open.nodes.length + r.ended.nodes.length };
}

const PULL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${PR_FIELDS} } }
}`;

/** `gh api graphql` for one pull request, by its URL in prUrl's spelling. */
export async function fetchPull(url: string): Promise<GhPull> {
  const [, , , owner, name, , number] = url.split("/");
  const { stdout } = await promisify(execFile)(
    ghFile(),
    [
      ...["api", "graphql", "--hostname", "github.com", "-f", `query=${PULL_QUERY}`],
      ...["-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`],
    ],
    { timeout: 30_000, maxBuffer: 4 << 20 },
  );
  const pr = (JSON.parse(stdout) as { data: { repository: { pullRequest: GhPull | null } | null } })
    .data.repository?.pullRequest;
  if (!pr) throw new Error("no such pull request, or this gh login cannot see it");
  return pr;
}

/** How often an open card's pull request is read again. */
const PR_EVERY_MS = 3 * 60_000;
/** A card or chat untouched this long no longer has its pull request read. */
export const PR_FRESH_MS = 14 * 24 * 60 * 60_000;
/** At most this many pull requests a pass, the most recently changed cards first. */
const PR_PER_PASS = 20;

/** When each URL may be read again, per open database; memory only, so a quiet pass writes nothing. */
const reads = new WeakMap<sqlite.DatabaseSync, Map<string, { next: number; wait: number }>>();
function readsOf(db: sqlite.DatabaseSync): Map<string, { next: number; wait: number }> {
  let m = reads.get(db);
  if (!m) reads.set(db, (m = new Map()));
  return m;
}

/**
 * Read the pull requests cards name, whichever source posted them, for the hub's status line: those not merged, on
 * cards changed in the last 14 days, each at most every `every` ms (after a failure it waits twice as long each
 * time, up to an hour, and its old facts go). Returns what failed, one line each.
 */
export async function syncCardPrs(
  db: sqlite.DatabaseSync,
  {
    fetch = fetchPull,
    now = Date.now(),
    every = PR_EVERY_MS,
    also = [],
  }: {
    fetch?: (url: string) => Promise<GhPull>;
    now?: number;
    every?: number;
    /** Pull requests no card names, such as a chat's: read after the cards' own. */
    also?: readonly string[];
  } = {},
): Promise<string[]> {
  if (process.env.AUSTERE_AXI_NO_PR_STATUS === "1") return [];
  const facts = prFacts(db);
  const state = readsOf(db);
  const rows = db
    .prepare(
      "SELECT url FROM cards WHERE url IS NOT NULL AND updated_at > ? ORDER BY updated_at DESC",
    )
    .all(now - PR_FRESH_MS) as { url: string }[];
  const due = [...new Set([...rows.map((r) => r.url), ...also].map((u) => prUrl(u)))]
    .filter((u): u is string => !!u)
    .filter((u) => facts.get(u)?.state !== "merged" && (state.get(u)?.next ?? 0) <= now)
    .slice(0, PR_PER_PASS);
  const errors: string[] = [];
  for (const url of due) {
    try {
      writePrFacts(db, url, factsOf(await fetch(url)));
      state.set(url, { next: now + every, wait: every });
    } catch (err) {
      const wait = Math.min(60 * 60_000, (state.get(url)?.wait ?? every) * 2);
      state.set(url, { next: now + wait, wait });
      dropPrFacts(db, url);
      const why = (err as { stderr?: unknown }).stderr;
      errors.push(
        `${url}: ${(typeof why === "string" && why.trim()) || (err instanceof Error ? err.message : String(err))}`.slice(
          0,
          300,
        ),
      );
    }
  }
  return errors;
}

/**
 * The owner pressed Merge on a GitHub merge card: `gh pr merge` with the method the button names, and only at the head
 * the card showed (`--match-head-commit`), so a commit pushed since is never merged unseen. Returns the command run.
 */
export async function mergePull(
  db: sqlite.DatabaseSync,
  card: { source_ref: string; task_key: string | null; url: string | null },
  label: string,
  run: (args: string[]) => Promise<unknown> = (args) =>
    promisify(execFile)(ghFile(), args, { timeout: 120_000 }),
): Promise<string> {
  const method = /^Merge \((squash|merge|rebase)\)$/.exec(label)?.[1];
  if (!method || !card.task_key || !card.url) throw new Error("not a merge button");
  const head = (
    db
      .prepare("SELECT hash FROM card_events WHERE source_ref = ? AND task_key = ?")
      .get(card.source_ref, card.task_key) as { hash: string } | undefined
  )?.hash.split(":")[0];
  if (!head) throw new Error("the head this card showed is not known; wait for the next pass");
  const args = ["pr", "merge", card.url, `--${method}`, "--match-head-commit", head];
  await run(args);
  return `gh pr merge --${method}`;
}
