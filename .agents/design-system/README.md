# Design system: austere chrome

Maintainer-only. Not shipped (`.agents/` is not in `package.json` `files`).

The chrome is the review page and the hub shell (`src/chrome/`). This folder states how the hub redesign looks, with numbers and with the token names in `src/chrome/tokens.css`. Read it before you build or change chrome.

## What this folder holds

Values, rules and guidance only. No third-party UI code, no CSS, no icons, no logos.

- The values live in `src/chrome/tokens.css`. The table below copies them; the file wins if they differ.
- The code lives in `src/chrome/`. Icons (`lucide-react`) and fonts come from npm through the build. Never copy them into this folder.

## Layout rules

### Rows

Sidebar rows use one shape:

- Status icon at the left, 16px square, in a state color (`--accent`, `--green`, `--amber`, `--red`).
- Title: one line, `--fs`, `--text`. A long title is cut short with an ellipsis. It never wraps.
- Time at the right: `--fs-xs`, `--muted`.
- Rows sit 29px apart: 29px from the top of one row to the top of the next.
- A page that is only on austere cloud (the local hub's On austere cloud section and group) has a 16px cloud in `--muted` where the status icon goes, since the service tells no state, and a 12px `--faint` out-link mark: it opens in a new tab. It has no time and no ⋯; in Pages its last cell is the expiry (amber from 3 days out), which stays on hover, under an "Expires" label in the group's header. On a phone, where no header shows, the cell says it: "Expires in 6 days".

Inbox rows (the hub's Inbox and Search) have two lines: the same icon, a `--fs-title` 500 title with the project and the time, then one `--fs` line in `--muted` on why the page is there. Pages rows are one 36px line under a column header.

On hover a Pages or sidebar row swaps its time for ⋯. An Inbox row keeps its time and shows the next step and Archive beside it, with no ⋯: its menu opens on a right-click, and Tab or a phone shows the ⋯.

### Lines

- A line is 1px of `--line`.
- Lines separate regions (sidebar, list, side panel). A line boxes only the view (a `--radius-lg` card 8px in from the window, beside the sidebar) and Settings' cards; other cards have no border.
- Between stacked cards, one line runs only as wide as the text: it starts at the left edge of the text and stops at its right edge, not at the card edge.

### Panels

- The right panel is a stack of label-and-value rows, 30px apart.
- Label: `--fs`, `--muted`, in an 84px column. Value: `--fs`, `--text-2`. One pair per row.
- On a phone the panel's sections fold to one 40px row each (chevron, name, a muted summary at the right). They start folded each time the sheet opens, so only the notes are open.

### Tips and toasts

- A tooltip is a raised `--surface-3` chip with a 1px `--line-3` edge: `--fs-sm` on a 16px line in `--text`, 6px 9px padding, `--radius-md`, `--shadow-pop`, at most 260px wide, no arrow. It sits 6px from its trigger and 8px clear of the window's edge.
- A toast is centred on the view card, not the window, and never wider than the card. It names a page in curly quotes: Moved “Plan” to austere-cloud.

### Dragging

- The row being dragged stays where it is, lifted: 40% opacity, on `--surface-2` with a dashed 1px `--line-3` outline.
- A project the page can move to lights up while the page is over it: `--accent-wash` with a 1px inset `--accent-line` edge. The page's own project does not light up, since dropping there is no move.
- Reordering Pinned: a static 2px `--accent` line, inset at the edge of the row where the dragged row will land (its top when the row comes from below, its bottom when from above). The other rows do not move until the drop.

### Density

- The sidebar shows up to 10 inbox rows.
- Each project in the sidebar shows up to 5 pages.
- The sidebar's On austere cloud section shows up to 5 pages, then the rest on request.

## Tokens

Every custom property in `src/chrome/tokens.css`, in file order. Group rules from the file:

- Two themes, one set of names. Dark is `:root`; light is `:root[data-theme="light"]` and overrides colours only (grounds, lines, text, the accent and state families, `--line-input`, `--red-ink`, `--shadow-pop`). The Light column below is empty where a token has one value for both.
- Grounds go darkest first in dark and lightest first in light: `--bg` through `--surface-3`.
- Text goes brightest first in dark and darkest first in light. In both, every text token passes 4.5:1 on `--bg` through `--surface-2`, `--line-input` 3:1 there, and `--accent-ink` 4.5:1 on `--accent` (`test/page-tokens.test.ts` checks these, and this table against the file).
- Type has 5 steps: `--fs-xs` 11, `--fs-sm` 12, `--fs` 13, `--fs-title` 14, `--fs-md` 15. Weights: 400 body; 500 controls, nav, the view title, card titles and row titles; 600 the brand, document headings and the active item. No 700. Mono only for paths, commands, ids and branches.
- Exception: text fields are 16px at `max-xs` (iOS zooms a focused field under 16px).
- Dark sets `color-scheme: dark`, light `color-scheme: light`.

| Token | Value | Light | Use (comment in `tokens.css`) | Tailwind name (`tailwind.css`) |
| --- | --- | --- | --- | --- |
| `--bg` | `#0b0b0d` | `#f9f9fa` | | `background` |
| `--bg-page` | `#0a0a0a` | `#ffffff` | behind the artifact frame | |
| `--bg-2` | `#101013` | `#f3f3f5` | sidebar, side panel, list cards | `card`, `sidebar` |
| `--bg-3` | `#0d0d10` | `#fcfcfd` | sub-bars, text inputs | |
| `--surface` | `#17171b` | `#eeeef1` | note previews, popovers, raised rows | `popover` |
| `--surface-2` | `#1f1f25` | `#e7e7eb` | active nav item, filled buttons | `secondary`, `accent`, `sidebar-accent` |
| `--surface-3` | `#24242a` | `#e0e0e6` | tags, inline code chips | `muted` |
| `--line` | `#24242a` | `#e0e0e6` | region separators, the view's and Settings cards' edge, text-wide line between stacked cards | `sidebar-border` |
| `--line-2` | `#2a2a31` | `#d6d6dd` | ghost buttons, inputs | `border` |
| `--line-3` | `#32323a` | `#cacad2` | filled buttons, popover edge, kbd | |
| `--text` | `#ececef` | `#16161a` | | `foreground`, `card-foreground`, `popover-foreground`, `accent-foreground`, `sidebar-accent-foreground` |
| `--text-2` | `#c9c9d1` | `#34343c` | ghost button text, secondary emphasis | `secondary-foreground` |
| `--text-3` | `#b4b4be` | `#43434b` | inactive nav and tabs | `sidebar-foreground` |
| `--muted` | `#a6a6b0` | `#51515a` | supporting copy | `muted-foreground` |
| `--faint` | `#878791` | `#62626b` | meta, timestamps, paths | |
| `--accent` | `#8fb0ff` | `#2a56c6` | | `primary`, `ring`, `sidebar-primary` |
| `--accent-hover` | `#b3c9ff` | `#1f45a6` | | |
| `--accent-ink` | `#0d1220` | `#ffffff` | | `primary-foreground`, `sidebar-primary-foreground` |
| `--accent-soft` | `rgba(143, 176, 255, 0.14)` | `rgba(42, 86, 198, 0.12)` | | |
| `--accent-wash` | `rgba(143, 176, 255, 0.07)` | `rgba(42, 86, 198, 0.06)` | | |
| `--accent-line` | `rgba(143, 176, 255, 0.5)` | `rgba(42, 86, 198, 0.5)` | | `sidebar-ring` |
| `--green` | `#74d3a0` | `#14703f` | | |
| `--green-ink` | `#0b1f15` | `#ffffff` | | |
| `--green-soft` | `rgba(116, 211, 160, 0.12)` | `rgba(20, 112, 63, 0.1)` | | |
| `--amber` | `#f2c46d` | `#875700` | | |
| `--amber-soft` | `rgba(242, 196, 109, 0.12)` | `rgba(135, 87, 0, 0.1)` | | |
| `--amber-pill` | `rgba(242, 196, 109, 0.16)` | `rgba(135, 87, 0, 0.14)` | | |
| `--red` | `#f08a8a` | `#b83232` | | `destructive` |
| `--red-soft` | `rgba(240, 138, 138, 0.12)` | `rgba(184, 50, 50, 0.1)` | | |
| `--font-sans` | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | | | |
| `--font-mono` | `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` | | | |
| `--fs-xs` | `11px` | | kbd, counts, badges, mono chips | `text-2xs` |
| `--fs-sm` | `12px` | | meta, hints, timestamps, help | `text-xs` |
| `--fs` | `13px` | | body, nav, buttons, inputs, dialog body | `text-sm`, `text-base` |
| `--fs-md` | `15px` | | dialog title, phone view title, phone row title | `text-md` |
| `--fs-title` | `14px` | | view h1 in its 44px header, list row titles, Settings card h2 | `text-title` |
| `--line-input` | `#6b6b75` | `#7d7d87` | edge of a field, switch or radio: 3.1–3.7:1 on --bg … --surface-2 | `input` |
| `--red-ink` | `#240b0b` | `#ffffff` | text on a --red fill: 7.7:1 | `destructive-foreground` |
| `--radius-sm` | `6px` | | chips, kbd, inline code | |
| `--radius-md` | `8px` | | every control: button, input, select, tab, menu item | |
| `--radius-lg` | `12px` | | cards, dialogs, popovers, sheets | |
| `--pill` | `999px` | | status and count badges only; a button is never a pill | |
| `--shadow-pop` | `0 18px 44px rgba(0, 0, 0, 0.6)` | `0 12px 32px rgba(22, 22, 26, 0.14), 0 2px 6px rgba(22, 22, 26, 0.06)` | | |
| `--control-h` | `32px` | | row actions, icon buttons, sm buttons | |
| `--control-h-lg` | `36px` | | default buttons | |
| `--touch` | `44px` | | minimum touch target on phones | |
| `--dialog-w` | `480px` | | Share, Archive, hub confirm/prompt | |
| `--dialog-w-people` | `520px` | | the cloud hub's People: a public page's `/read` link on one line beside Copy | |
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | | | |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | | the phone drawer and sheet | |
| `--dur-hover` | `120ms` | | a row or link fades off its hover | |
| `--dur-press` | `160ms` | | a pressed control scales to 0.97 | |
| `--dur-state` | `200ms` | | switch thumb, toast | |

Notes:

- The Tailwind name is the theme name in `tailwind.css` (`@theme inline`), used as `bg-card`, `text-muted-foreground`, `text-sm` and so on. Tailwind's `muted` and `accent` are not austere's `--muted` and `--accent`.
- `tailwind.css` also sets bare aliases in `:root` for `ui/sidebar.tsx` and `ui/sonner.tsx`: `--sidebar-border` and `--sidebar-accent` (`--line`, `--surface-2`), `--popover` and `--popover-foreground` (`--surface`, `--text`), `--border` (`--line-3`). The Tailwind `border` color is `--line-2`.
- `src/cli/hub-page.ts` and `src/cli/door-page.ts` (the invite, request-access and refusal pages) do not load `tokens.css`. They take the colours they use from `src/cli/page-tokens.ts`, written out for both themes (light under `prefers-color-scheme: light`). Change them with the tokens; `test/page-tokens.test.ts` fails when they differ.
- The runtime (artifact pages) reads a set of tokens at build time as `--austere-*` (`RUNTIME_TOKENS` in `scripts/lib/plugins.ts`), both themes.

## Themes

The theme choice is System (follow the OS, the default), Dark or Light: the owner's in Settings → Appearance or with the sidebar's quick switch (top row, beside the fold button: a sun on dark, a moon on light; one click goes to the other and is saved), a hosted visitor's from austere-cloud's boot object (`docs/sync-protocol.md`, "Chrome boot object").

- The server writes the choice on `<html data-theme="system|dark|light">`. The build copies the light block under `@media (prefers-color-scheme: light)` for `data-theme="system"` (`chromeThemePlugin`), so the first paint is right with no script.
- `src/chrome/theme.ts` then sets the resolved `dark` or `light` on `<html data-theme>` and follows the OS live while the choice is System. Style for a theme with `:root[data-theme="light"]` (a stylesheet's top-level rule of that exact selector also gets the System copy) or Tailwind's `dark:`.
- The artifact frame starts in the theme its URL's fragment names (`#austere-theme=light`) and follows the bridge's `theme` message; its colours are `--austere-*` under `data-austere-theme`.

## Adding or changing a token

1. Change `src/chrome/tokens.css`: a colour in both blocks, dark and light.
2. Change the table above in the same commit: same name, same values, same order.
3. Use an existing token before you add one. Do not add a second name for a value that has one.
