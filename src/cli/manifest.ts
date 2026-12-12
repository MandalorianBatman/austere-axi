// The owner's app as an installable web app: Chrome and Edge offer "Install austere-axi hub" for a document that links
// a manifest, and the hub then opens in a window of its own. `GET /manifest.webmanifest` answers with this; only the
// owner's documents link it (hubShell in server.ts). A browser fetches a manifest without cookies, so the route is not
// the owner's only: it names the app and nothing else. The icons are src/chrome/icons/*.png, made from site/app-icon.svg
// by `npm run icons` and copied to dist/chrome/icons by the build.

export const MANIFEST_PATH = "/manifest.webmanifest";

/** The icon sizes an install needs (Chrome asks for 192 and 512), as files under /__austere/chrome/icons/. */
export const ICON_SIZES = [192, 512] as const;

export const iconPath = (size: number): string => `/__austere/chrome/icons/hub-${size}.png`;

/** The manifest, as JSON. `version` is in the icons' addresses, so an upgrade's new art is fetched. */
export function webManifest(version: string): string {
  return JSON.stringify({
    id: "/",
    name: "austere-axi hub",
    short_name: "austere",
    description: "The pages your agents wrote for review, and your notes on them.",
    // The hub. Every page of this server is in scope, so a review page opens in the same window.
    start_url: "/",
    scope: "/",
    display: "standalone",
    icons: ICON_SIZES.map((size) => ({
      src: `${iconPath(size)}?v=${encodeURIComponent(version)}`,
      sizes: `${size}x${size}`,
      type: "image/png",
    })),
  });
}
