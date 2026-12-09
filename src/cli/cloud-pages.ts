// The account's pages on austere cloud, for the local hub's list (GET /hub/api/cloud/pages in server.ts). The server
// asks the service with the account's token, which stays in this process. The hub reads its lists often (every
// change, every return to the tab), so: one request to the service at a time, an answer kept for a short while, a
// failure too, and a caller waits only so long for it. The hub neither waits on the service nor asks it on every read.
import {
  CLOUD_OFF,
  CloudError,
  LOGIN_REQUIRED,
  PAGE_ID_RE,
  cloudEnabled,
  cloudUrl,
  listPages,
  readCloud,
} from "./cloud.ts";
import type { ListedPage } from "./cloud.ts";
import { msEnv } from "./paths.ts";
import type { CloudPage, CloudPagesResponse } from "../shared/hub-api.ts";

/** How long an answer of the service is good for. A failure is kept a third as long. */
const KEEP_MS = msEnv("AUSTERE_AXI_CLOUD_PAGES_KEEP_MS", 30_000);
/** How long a caller waits for the service, and how long the service has to answer the list. */
const WAIT_MS = msEnv("AUSTERE_AXI_CLOUD_PAGES_WAIT_MS", 4_000) || 4_000;

type State = CloudPagesResponse["state"];

/** What a failed list says: signed out (the session ended), off (switched off meanwhile), else the service did not answer. */
function stateOf(err: unknown): State {
  if (!(err instanceof CloudError)) return "unreachable";
  if (err.code === CLOUD_OFF) return "off";
  if (err.code === LOGIN_REQUIRED || err.code === "invalid_grant") return "signed_out";
  return "unreachable";
}

export interface CloudPagesReader {
  /** The answer for the hub now. `known(file)`: whether the hub has a page for that file. Never rejects. */
  read(known: (file: string) => boolean): Promise<CloudPagesResponse>;
}

/** @param log the server's log, for a list that failed */
export function cloudPagesReader(log: (...a: unknown[]) => void): CloudPagesReader {
  /** The last answer and the last failure, each for one account on one service (`key`). */
  let listed: { key: string; at: number; pages: ListedPage[] } | null = null;
  let failed: { key: string; at: number; state: State } | null = null;
  /** The request on its way. */
  let flight: { key: string; done: Promise<void> } | null = null;

  function ask(key: string): Promise<void> {
    const mine = {
      key,
      done: listPages({ timeoutMs: WAIT_MS })
        .then(
          (pages) => {
            listed = { key, at: Date.now(), pages };
            if (failed?.key === key) failed = null;
          },
          (err: unknown) => {
            failed = { key, at: Date.now(), state: stateOf(err) };
            log("cloud-pages", err instanceof Error ? err.message : String(err));
          },
        )
        .finally(() => {
          if (flight === mine) flight = null;
        }),
    };
    flight = mine;
    return mine.done;
  }

  return {
    async read(known) {
      const service = cloudUrl();
      // The account is named only while this machine is signed in to the service.
      const answer = (
        state: State,
        account: string | null = null,
        pages: CloudPage[] = [],
      ): CloudPagesResponse => ({
        state,
        service,
        account: state === "ok" || state === "unreachable" ? account : null,
        pages,
      });
      if (!cloudEnabled()) {
        // Nothing of the account is kept while the switch is off.
        listed = failed = null;
        return answer("off");
      }
      const cloud = readCloud();
      // An account for another service is not one for this service: it is not sent there (cloud.ts stateFor).
      if (!cloud.account || (cloud.url && cloud.url !== service)) return answer("signed_out");
      const account = cloud.account.user.email;
      const key = `${service}\0${cloud.account.user.id}`;
      const fresh = (): ListedPage[] | null =>
        listed?.key === key && Date.now() - listed.at < KEEP_MS ? listed.pages : null;
      let pages = fresh();
      if (!pages) {
        if (failed?.key === key && Date.now() - failed.at < KEEP_MS / 3)
          return answer(failed.state, account);
        const since = Date.now();
        const done = flight?.key === key ? flight.done : ask(key);
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          done,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, WAIT_MS);
          }),
        ]);
        clearTimeout(timer);
        // Only an answer that came in during this wait: an older one is past its time, and is not shown as current.
        if (listed?.key === key && listed.at >= since) pages = listed.pages;
        else
          // It failed, or it is still on its way: the request goes on, and a later read has its answer.
          return answer(
            failed?.key === key && failed.at >= since ? failed.state : "unreachable",
            account,
          );
      }
      // The files published from here, as cloud.json has them now (a page opened since the answer is local at once).
      const fileOf = new Map(Object.entries(cloud.pages).map(([file, e]) => [e.id, file]));
      const only: CloudPage[] = [];
      for (const p of pages) {
        // The answer is the service's: a row that is not a page with an expiry (or a public one) is left out.
        if (typeof p.id !== "string" || !PAGE_ID_RE.test(p.id)) continue;
        const isPublic = p.public === true;
        // A date a browser can write: outside ±8.64e15 ms there is none.
        if (!isPublic && !(typeof p.expiresAt === "number" && Math.abs(p.expiresAt) <= 8.64e15))
          continue;
        const file = fileOf.get(p.id);
        if (file && known(file)) continue;
        only.push({
          id: p.id,
          title: typeof p.title === "string" && p.title.trim() ? p.title.trim() : null,
          // Built here, never taken from the answer: the link goes to the service this machine is signed in to.
          url: `${service}/p/${p.id}`,
          expires_at: isPublic ? null : p.expiresAt,
          public: isPublic,
        });
      }
      return answer("ok", account, only);
    },
  };
}
