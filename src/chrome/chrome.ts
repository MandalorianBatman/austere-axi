// Review chrome: artifact frame + conversation panel, in React (review-app.tsx) over one store (review-store.ts).
// This file starts a page's own document (a reviewer's, a hosted page's): it draws the page, then starts what lives
// outside React (review-start.ts). The owner opens pages inside the hub's app instead (shell.tsx).
//
// The local server inlines the boot object as window.__AUSTERE__. The hosted service's CSP forbids inline
// scripts, so it ships the same object as JSON in <script type="application/json" id="austere-boot">.
import "./zod-jitless.ts";
import { mountApp } from "./review-app.tsx";
import { BOOT } from "./review-env.ts";
import { startPage } from "./review-start.ts";
import { startTheme } from "./theme.ts";

startTheme(BOOT.theme);
mountApp();
startPage();
