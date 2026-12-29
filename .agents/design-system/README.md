# Design system: austere chrome

Maintainer-only. Not shipped (`.agents/` is not in `package.json` `files`).

The chrome is the review page and the hub shell (`src/chrome/`). This folder states how the hub redesign looks, with numbers and with the theme's variable names (`src/theme/`). Read it before you build or change chrome.

## What this folder holds

Values, rules and guidance only. No third-party UI code, no CSS, no icons, no logos.

- The values live in `src/theme/`. The tables below name every variable and what it is for; they copy no values.
- The code lives in `src/chrome/`. Icons (`lucide-react`) and fonts come from npm through the build. Never copy them into this folder.

## Layout rules

### Rows

Sidebar rows use one shape:

- Status icon at the left, 16px square, in a state color (`--primary`, `--success`, `--warning`, `--destructive`).
- Title: one line, `--fs`, `--foreground`. A long title is cut short with an ellipsis. It never wraps.
- Time at the right: `--fs-xs`, `--muted-foreground`.
- Rows sit 29px apart: 29px from the top of one row to the top of the next.
- A page that is only on austere cloud (the local hub's On austere cloud section and group) has a 16px cloud in `--muted-foreground` where the status icon goes, since the service tells no state, and a 12px `--faint-foreground` out-link mark: it opens in a new tab. It has no time and no ⋯; in Pages its last cell is the expiry (amber from 3 days out), which stays on hover, under an "Expires" label in the group's header. On a phone, where no header shows, the cell says it: "Expires in 6 days".

Inbox rows (the hub's Inbox and Search) have two lines: the same icon, a `--fs-title` 500 title with the project and the time, then one `--fs` line in `--muted-foreground` on why the page is there. Pages rows are one 36px line under a column header.

On hover a Pages or sidebar row swaps its time for ⋯. An Inbox row keeps its time and shows the next step and Archive beside it, with no ⋯: its menu opens on a right-click, and Tab or a phone shows the ⋯.

### Lines

- A line is 1px of `--border-subtle`.
- Lines separate regions (sidebar, list, side panel). A line boxes only the view (a `--radius-lg` card 8px in from the window, beside the sidebar) and Settings' cards; other cards have no border.
- Between stacked cards, one line runs only as wide as the text: it starts at the left edge of the text and stops at its right edge, not at the card edge.

### Panels

- The right panel is a stack of label-and-value rows, 30px apart.
- Label: `--fs`, `--muted-foreground`, in an 84px column. Value: `--fs`, `--subtle-foreground`. One pair per row.
- On a phone the panel's sections fold to one 40px row each (chevron, name, a muted summary at the right). They start folded each time the sheet opens, so only the notes are open.

### Tips and toasts

- A tooltip is a raised `--muted` chip with a 1px `--border-strong` edge: `--fs-sm` on a 16px line in `--foreground`, 6px 9px padding, `--radius-md`, `--shadow-pop`, at most 260px wide, no arrow. It sits 6px from its trigger and 8px clear of the window's edge.
- A toast is centred on the view card, not the window, and never wider than the card. It names a page in curly quotes: Moved “Plan” to austere-cloud.

### Dragging

- The row being dragged stays where it is, lifted: 40% opacity, on `--accent` (`--sidebar-accent` in the sidebar) with a dashed 1px `--border-strong` outline.
- A project the page can move to lights up while the page is over it: `--primary-wash` with a 1px inset `--primary-line` edge. The page's own project does not light up, since dropping there is no move.
- Reordering Pinned: a static 2px `--primary` line, inset at the edge of the row where the dragged row will land (its top when the row comes from below, its bottom when from above). The other rows do not move until the drop.

### Density

- The sidebar shows up to 10 inbox rows.
- Each project in the sidebar shows up to 5 pages.
- The sidebar's On austere cloud section shows up to 5 pages, then the rest on request.

## The theme

Every value lives in `src/theme/` (its `README.md` says how to retheme):

- `tweakcn.css` is a [tweakcn](https://tweakcn.com) export, pasted as it is: shadcn's names. `:root` holds light and the settings both modes share, `.dark` holds dark.
- `derived.css` holds everything shadcn has no name for, written with `var()` of tweakcn's names, `color-mix()` and `calc()`, so a retheme moves it too. Same selectors. Literal colours appear only in its fixed palettes (`--chart-6`, `--drawing-*`, `--hue-*`).
- `theme.ts` writes the CSS each output needs. The chrome gets every name as it is (`austere:theme`), the server's plain pages (`src/cli/page-tokens.ts`) and the website the same values, and the artifact frame every name as `--austere-theme-<name>` plus the older `--austere-*` aliases packs use (`FRAME_ALIASES`), resolved at build time.

Rules:

- Two modes, one set of names. A name in `.dark` too differs by mode; a name only in `:root` is the same in both. Settings that are not colours (fonts, radii, sizes, type, motion) are the same in both.
- No literal colour outside `src/theme/`: chrome, runtime and pack CSS and inline styles use theme variables, mixing with `color-mix()` where they need a shade the theme lacks (`test/no-literal-colours.test.ts`).
- Every colour means what shadcn means by it, so any tweakcn theme reads right. A `*-foreground` is text on its own surface only: `--secondary-foreground` on `--secondary`, `--accent-foreground` on `--accent`, `--primary-foreground` on `--primary`.
  - Text on the page, a card or a popover: `--foreground`, then `--subtle-foreground`, `--muted-foreground`, `--faint-foreground` (the last two built from `--foreground`/`--muted-foreground` and `--background`, never from `--input` or another surface's text).
  - Hover, selected and open rows, the highlighted menu item, the active tab or segment: `--accent` with `--accent-foreground`: the row's title, a tab's count and a sidebar row's time switch to `--accent-foreground` too, while other meta stays `--muted-foreground`, as in shadcn's lists. In the sidebar: `--sidebar-accent` and `--sidebar-accent-foreground`, sidebar text in `--sidebar-foreground`.
  - Filled buttons: `--primary` with `--primary-foreground` (hover `--primary-fill-hover`). Chips and tags: `--secondary` or `--muted` with their own text colour.
  - `test/shadcn-pairs.test.ts` keeps `--secondary-foreground` to rules that put `--secondary` under it.
  - `--border` and `--input` are lines; `--chart-N` are chart and category series, never states. Success and warning have no shadcn name: they are fixed (`--hue-status-*`).
- `--muted` and `--accent` are surfaces, not text and not the blue. Supporting text is `--muted-foreground`; the blue is `--primary`.
- Grounds go darkest first in dark and lightest first in light: `--background`, `--card`, `--popover`, `--secondary`, `--muted`.
- Text goes brightest first in dark and darkest first in light. In both, every text colour passes 4.5:1 on `--background`, `--page`, `--card`, `--sunken`, `--popover` and `--secondary`, `--input` 3:1 there, and `--primary-foreground`, `--destructive-foreground` and `--success-foreground` 4.5:1 on their fill (`test/page-tokens.test.ts` checks the resolved colours).
- Type has 5 steps: `--fs-xs` 11, `--fs-sm` 12, `--fs` 13, `--fs-title` 14, `--fs-md` 15. Weights: 400 body; 500 controls, nav, the view title, card titles and row titles; 600 the brand, document headings and the active item. No 700. Mono only for paths, commands, ids and branches.
- Exception: text fields are 16px at `max-xs` (iOS zooms a focused field under 16px).
- Dark sets `color-scheme: dark`, light `color-scheme: light`.

The tables list every name in both files, in file order, except the fixed palettes. "Was" is the name before the theme moved to `src/theme/` (an `--austere-*` one was the artifact page's own). `test/design-system.test.ts` checks the tables against the files.

### tweakcn's names (`tweakcn.css`)

Each colour is also a Tailwind colour of the same name (`@theme inline` in `src/chrome/tailwind.css`): `bg-card`, `text-muted-foreground`, `border-border`.

| Name | Was | Use |
| --- | --- | --- |
| `--background` | `--bg` | the window's ground |
| `--foreground` | `--text` | body text, titles |
| `--card` | `--bg-2` | sidebar, side panel, list cards |
| `--card-foreground` | | text on `--card` |
| `--popover` | `--surface` | note previews, popovers, raised rows |
| `--popover-foreground` | | text on `--popover` |
| `--primary` | `--accent` | the accent: links, filled buttons, state icons |
| `--primary-foreground` | `--accent-ink` | text on a `--primary` fill |
| `--secondary` | `--surface-2` | chips and tags (with `--secondary-foreground` on it) |
| `--secondary-foreground` | `--text-2` | text on `--secondary` only |
| `--muted` | `--surface-3` | tags, inline code chips, tooltips (a surface) |
| `--muted-foreground` | `--muted` | supporting copy |
| `--accent` | | hover, selected and open rows, the highlighted menu item, the active tab (not the blue) |
| `--accent-foreground` | | text on `--accent` |
| `--destructive` | `--red` | errors, delete |
| `--destructive-foreground` | `--red-ink` | text on a `--destructive` fill |
| `--border` | `--line-2` | ghost buttons, inputs |
| `--input` | `--line-input` | edge of a field, switch or radio: 3:1 on the grounds |
| `--ring` | | focus ring |
| `--chart-1` | | chart series 1 (blue) |
| `--chart-2` | | chart series 2 (green) |
| `--chart-3` | | chart series 3 (amber) |
| `--chart-4` | | chart series 4 (orange) |
| `--chart-5` | | chart series 5 (violet) |
| `--sidebar` | | `ui/sidebar`'s ground |
| `--sidebar-foreground` | `--text-3` | text in the sidebar |
| `--sidebar-primary` | | `ui/sidebar`'s accent |
| `--sidebar-primary-foreground` | | text on `--sidebar-primary` |
| `--sidebar-accent` | | the sidebar's hover, current page and lifted row |
| `--sidebar-accent-foreground` | | text on `--sidebar-accent` |
| `--sidebar-border` | | `ui/sidebar`'s lines |
| `--sidebar-ring` | | `ui/sidebar`'s focus ring |
| `--font-sans` | | every UI font; the build inlines its first family (Inter) |
| `--font-serif` | | unused; tweakcn writes it |
| `--font-mono` | | paths, commands, ids, code; the build inlines its first family (JetBrains Mono) |
| `--radius` | | the control radius (8px); `--radius-*` are built from it |
| `--shadow-x` | | the shadow settings `--shadow-pop`, `--shadow-soft` and `--elevation-*` are built from |
| `--shadow-y` | | |
| `--shadow-blur` | | |
| `--shadow-spread` | | |
| `--shadow-opacity` | | |
| `--shadow-color` | | |
| `--tracking-normal` | | body letter-spacing |
| `--spacing` | | the size step (0.25rem) control heights, the touch target and dialog widths count in |

### Derived names (`derived.css`)

"Modes" says `each` where a name has its own formula per mode. Tailwind's `text-*` sizes read the type steps (named in Use).

| Name | Was | Modes | Use |
| --- | --- | --- | --- |
| `--page` | `--bg-page` | each | behind the artifact frame |
| `--sunken` | `--bg-3` | each | sub-bars, text inputs |
| `--border-subtle` | `--line` | | region separators, the view's and Settings cards' edge, text-wide line between stacked cards |
| `--border-strong` | `--line-3` | | filled buttons, popover edge, kbd, toasts |
| `--subtle-foreground` | `--text-2` | | page text one step below `--foreground`: labels, values, ghost buttons |
| `--faint-foreground` | `--faint` | | meta, timestamps, paths |
| `--success` | `--green` | | done, added (`--hue-status-success`) |
| `--warning` | `--amber` | | changed, expiring (`--hue-status-warning`) |
| `--soft-alpha` | | each | the alpha of the translucent `-soft` fills |
| `--primary-hover` | `--accent-hover` | each | `--primary` text under the pointer |
| `--primary-fill-hover` | | each | a `--primary` fill under the pointer: darker in light, `bg-primary/90` in dark |
| `--primary-soft` | `--accent-soft` | | a selected item, the count badge |
| `--primary-wash` | `--accent-wash` | | a drop target |
| `--primary-line` | `--accent-line` | | a drop target's edge |
| `--success-foreground` | `--green-ink` | each | text on a `--success` fill |
| `--warning-foreground` | `--amber-ink` | each | text on a `--warning` fill (the pressed "Outline them") |
| `--success-soft` | `--green-soft` | | |
| `--warning-soft` | `--amber-soft` | | |
| `--warning-pill` | `--amber-pill` | | |
| `--destructive-soft` | `--red-soft` | | |
| `--radius-xs` | | | 2px |
| `--radius-sm` | | | 6px: chips, kbd, inline code |
| `--radius-md` | | | 8px: every control: button, input, select, tab, menu item |
| `--radius-lg` | | | 12px: cards, dialogs, popovers, sheets |
| `--radius-xl` | | | 12px: `ui/sidebar`'s inset variant |
| `--pill` | | | status and count badges only; a button is never a pill |
| `--shadow-pop` | | each | popovers, menus, tooltips, dialogs |
| `--elevation-2xs` | | | Tailwind's `shadow-2xs`; OpenUI's `shadowS` |
| `--elevation-xs` | | | `shadow-xs` (inputs, buttons, switches); OpenUI's `shadowM` (its buttons, sunk cards) |
| `--elevation-sm` | | | `shadow-sm`; OpenUI's `shadowL` |
| `--elevation-md` | | | `shadow-md` (menus, selects, popovers); OpenUI's `shadowXl` |
| `--elevation-lg` | | | `shadow-lg` (dialogs, sheets); OpenUI's `shadow2xl` |
| `--elevation-xl` | | | `shadow-xl`; OpenUI's `shadow3xl` |
| `--elevation-2xl` | | | `shadow-2xl` |
| `--control-h` | | | 32px: row actions, icon buttons, sm buttons |
| `--control-h-lg` | | | 36px: default buttons |
| `--touch` | | | 44px: minimum touch target on phones |
| `--dialog-w` | | | 480px: Share, Archive, hub confirm/prompt |
| `--dialog-w-people` | | | 520px: the cloud hub's People: a public page's `/read` link on one line beside Copy |
| `--fs-xs` | | | 11px: kbd, counts, badges, mono chips (`text-2xs`) |
| `--fs-sm` | | | 12px: meta, hints, timestamps, help (`text-xs`) |
| `--fs` | | | 13px: body, nav, buttons, inputs, dialog body (`text-sm`, `text-base`) |
| `--fs-md` | | | 15px: dialog title, phone view title, phone row title (`text-md`) |
| `--fs-title` | | | 14px: view h1 in its 44px header, list row titles, Settings card h2 (`text-title`) |
| `--ease-out` | | | |
| `--ease-drawer` | | | the phone drawer and sheet |
| `--dur-hover` | | | 120ms: a row or link fades off its hover |
| `--dur-press` | | | 160ms: a pressed control scales to 0.97 |
| `--dur-state` | | | 200ms: switch thumb, toast |
| `--chart-6` | | each | chart series 6 (sky); fixed |
| `--surface-raised` | `--austere-surface` | | artifact page: a raised block |
| `--surface-raised-2` | `--austere-surface-2` | | artifact page: a block on a raised block |
| `--ink` | `--austere-ink` | | artifact page: code in diffs and file trees |
| `--ink-2` | `--austere-ink-2` | | artifact page: diagram labels and members |
| `--ink-3` | `--austere-ink-3` | | artifact page: lane heads |
| `--ink-dim` | `--austere-ink-dim` | | artifact page: a diff's +/- column, meta |
| `--ink-faint` | `--austere-ink-faint` | | artifact page: line numbers |
| `--icon` | `--austere-icon` | | artifact page: file icons, diagram edges |
| `--frame` | `--austere-frame` | | artifact page: a diagram group's dashed frame |
| `--node` | `--austere-node` | each | artifact page: a diagram box |
| `--node-deep` | `--austere-node-deep` | | artifact page: a diagram chip |
| `--node-behind` | `--austere-node-behind` | | artifact page: a box drawn behind another |
| `--node-strong` | `--austere-node-strong` | each | artifact page: an emphasised box |
| `--node-info` | `--austere-node-info` | each | artifact page: an info-toned box |
| `--node-success` | `--austere-node-success` | | artifact page: a success-toned box |
| `--node-warning` | `--austere-node-warning` | each | artifact page: a warning-toned box |
| `--node-danger` | `--austere-node-danger` | each | artifact page: a danger-toned box |
| `--primary-strong` | `--austere-accent-strong` | each | artifact page: text on `--primary-soft` |
| `--shadow-soft` | `--austere-shadow-soft` | each | artifact page: toast, Comment |
| `--scrim` | | each | the dim behind a dialog or sheet |

Fixed palettes, not in the tables: `--drawing-<hue>-fill|-stroke|-text|-sub` (the hues a `Drawing` names as `c-<hue>`: gray, teal, coral, purple, amber, blue, green, red, pink) and `--hue-<name>` (pack and category colours no chart slot fits). A name that differs by mode has its light value in `:root` and its dark one in `.dark`; the rest are in `:root` only. `--hue-status-success` and `--hue-status-warning` are `--success` and `--warning`, which shadcn has no name for. The other status hues (`--hue-tone-success`/`-danger`, `--hue-diagram-red`/`-red-ink`/`-amber`) read the theme in light and keep a stronger literal in dark.

Notes:

- Tailwind's `rounded-*` read `--radius-*` and `font-sans`/`font-mono` read `--font-*`: the theme's `:root` wins over Tailwind's own.
- `src/cli/hub-page.ts` and `src/cli/door-page.ts` (the invite, request-access and refusal pages) do not load the chrome's CSS. They get the theme from `src/cli/page-tokens.ts` (`pageCss`, light under `prefers-color-scheme: light`).

## Themes

The theme choice is System (follow the OS, the default), Dark or Light: the owner's in Settings → Appearance or with the sidebar's quick switch (top row, beside the fold button: a sun on dark, a moon on light; one click goes to the other and is saved), a hosted visitor's from austere-cloud's boot object (`docs/sync-protocol.md`, "Chrome boot object").

- The server writes the choice on `<html data-theme="system|dark|light">`. The theme's CSS (`chromeCss`) puts dark on `:root`, light on `:root[data-theme="light"]` and the same light values under `@media (prefers-color-scheme: light)` for `data-theme="system"`, so the first paint is right with no script.
- `src/chrome/theme.ts` then sets the resolved `dark` or `light` on `<html data-theme>` and follows the OS live while the choice is System. Style for a theme with `:root[data-theme="light"]` (in `review.css`, `hub.css` and `settings.css` a top-level rule of that exact selector also gets the System copy, `chromeThemePlugin`) or Tailwind's `dark:`.
- The artifact frame starts in the theme its URL's fragment names (`#austere-theme=light`) and follows the bridge's `theme` message; its colours are `--austere-theme-*` and `--austere-*` under `data-austere-theme`.

## Adding or changing a value

1. A colour tweakcn controls: change it in tweakcn (or in `tweakcn.css`, both blocks), never in `derived.css`.
2. A value shadcn has no name for: add it to `derived.css` as a formula of theme names. Give it a `.dark` value too only where one formula cannot fit both modes. A fixed category colour goes in the "Pack and category hues" section as `--hue-<name>`.
3. Change the tables above in the same commit: same names, same order.
4. Use an existing name before you add one. Do not add a second name for a value that has one.
