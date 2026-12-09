// What the server wrote into the hub page (src/cli/server.ts; austere-cloud for the cloud), and the one formatter that needs it.
import type { HubBoot } from "../shared/hub-api.ts";
export const BOOT: HubBoot = (window as Window & { __AUSTERE_HUB__?: HubBoot }).__AUSTERE_HUB__ ?? {
  version: "",
  home: "",
  sep: "/",
};

/** The shell runs on austere-cloud: the cloud's views, and no local machine behind it. */
export const CLOUD = BOOT.mode === "cloud";

/** On austere-cloud, the service opens its pages (`/p/<id>`) inside this app (HubBoot.pageApp). */
export const PAGE_APP = CLOUD && BOOT.pageApp === true;

/** `a` is a later `x.y.z` release than `b` (a pre-release counts as its release); false when either is not one. */
export function newerRelease(a: string | undefined, b: string | undefined): boolean {
  const parse = (v: string | undefined) =>
    /^(\d+)\.(\d+)\.(\d+)/
      .exec(v ?? "")
      ?.slice(1)
      .map(Number);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** `/home/me/code` as `~/code`. */
export function tilde(p: string): string {
  const home = BOOT.home;
  return home && (p === home || p.startsWith(home + BOOT.sep)) ? `~${p.slice(home.length)}` : p;
}
