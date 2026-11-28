// What the server wrote into the hub page (src/cli/server.ts; austere-cloud for the cloud), and the one formatter that needs it.
import type { HubBoot } from "../shared/hub-api.ts";
// The cloud listener's CSP allows no inline script, so it ships the boot object as JSON in #austere-hub-boot.
export const BOOT: HubBoot = (window as Window & { __AUSTERE_HUB__?: HubBoot }).__AUSTERE_HUB__ ??
  (JSON.parse(
    document.getElementById("austere-hub-boot")?.textContent || "null",
  ) as HubBoot | null) ?? {
    version: "",
    home: "",
    sep: "/",
  };

/** Served on the local server's cloud listener (`server --cloud`): owner-only, signed in with a passkey. */
export const ON_CLOUD_LISTENER = BOOT.listener === "cloud";

/** The shell runs on austere-cloud: the cloud's views, and no local machine behind it. */
export const CLOUD = BOOT.mode === "cloud";

/** `/home/me/code` as `~/code`. */
export function tilde(p: string): string {
  const home = BOOT.home;
  return home && (p === home || p.startsWith(home + BOOT.sep)) ? `~${p.slice(home.length)}` : p;
}
