# Design system: austere chrome

Maintainer-only. Not shipped (`.agents/` is not in `package.json` `files`).

The chrome is the review page and the hub shell (`src/chrome/`). This folder states how the hub redesign looks, with numbers and with the token names in `src/chrome/tokens.css`. Read it before you build or change chrome.

## What this folder holds

Values, rules and guidance only. No third-party UI code, no CSS, no icons, no logos.

- The values live in `src/chrome/tokens.css`. The table below copies them; the file wins if they differ.
- The code lives in `src/chrome/`. Icons (`lucide-react`) and fonts come from npm through the build. Never copy them into this folder.

## Layout rules

### Rows

List rows (inbox, sidebar) use one shape:

- Status icon at the left, 16px square, in a state color (`--accent`, `--green`, `--amber`, `--red`).
- Title: one line, `--fs`, `--text`. A long title is cut short with an ellipsis. It never wraps.
- Time at the right: `--fs-sm`, `--faint`.
- Rows sit 29px apart: 29px from the top of one row to the top of the next.

### Lines

- A line is 1px of `--line`.
- Lines separate regions (sidebar, list, side panel). A line never boxes a card: a card has no border.
- Between stacked cards, one line runs only as wide as the text: it starts at the left edge of the text and stops at its right edge, not at the card edge.

### Panels

- The right panel is a stack of label-and-value rows, 30px apart.
- Label: `--fs`, `--muted`, in an 84px column. Value: `--fs`, `--text-2`. One pair per row.
- On a phone the panel's sections fold to one 40px row each (chevron, name, a muted summary at the right).

### Density

- The sidebar shows up to 10 inbox rows.
- Each project in the sidebar shows up to 5 pages.

## Tokens

Every custom property in `src/chrome/tokens.css`, in file order. Group rules from the file:

- Grounds go darkest first: `--bg` through `--surface-3`.
- Text goes brightest first. Every text token passes 4.5:1 on `--bg` through `--surface-2`.
- Type has 5 steps (`--fs-xs` through `--fs-title`). Weights: 400 body, 500 controls and nav, 600 headings and the active item. No 700. Mono only for paths, commands, ids and branches.
- Exception: text fields are 16px at `max-xs` (iOS zooms a focused field under 16px).
- The page sets `color-scheme: dark`.

| Token | Value | Use (comment in `tokens.css`) | Tailwind name (`tailwind.css`) |
| --- | --- | --- | --- |
| `--bg` | `#0b0b0d` | | `background` |
| `--bg-page` | `#0a0a0a` | behind the artifact frame | |
| `--bg-2` | `#101013` | sidebar, side panel, list cards | `card`, `sidebar` |
| `--bg-3` | `#0d0d10` | sub-bars, text inputs | |
| `--surface` | `#17171b` | note previews, popovers, raised rows | `popover` |
| `--surface-2` | `#1f1f25` | active nav item, filled buttons | `secondary`, `accent`, `sidebar-accent` |
| `--surface-3` | `#24242a` | tags, inline code chips | `muted` |
| `--line` | `#24242a` | region separators, text-wide line between stacked cards; never a card border | `sidebar-border` |
| `--line-2` | `#2a2a31` | ghost buttons, inputs | `border` |
| `--line-3` | `#32323a` | filled buttons, popover edge, kbd | |
| `--text` | `#ececef` | | `foreground`, `card-foreground`, `popover-foreground`, `accent-foreground`, `sidebar-accent-foreground` |
| `--text-2` | `#c9c9d1` | ghost button text, secondary emphasis | `secondary-foreground` |
| `--text-3` | `#b4b4be` | inactive nav and tabs | `sidebar-foreground` |
| `--muted` | `#a6a6b0` | supporting copy | `muted-foreground` |
| `--faint` | `#878791` | meta, timestamps, paths | |
| `--accent` | `#8fb0ff` | | `primary`, `ring`, `sidebar-primary` |
| `--accent-hover` | `#b3c9ff` | | |
| `--accent-ink` | `#0d1220` | | `primary-foreground`, `sidebar-primary-foreground` |
| `--accent-soft` | `rgba(143, 176, 255, 0.14)` | | |
| `--accent-wash` | `rgba(143, 176, 255, 0.07)` | | |
| `--accent-line` | `rgba(143, 176, 255, 0.5)` | | `sidebar-ring` |
| `--green` | `#74d3a0` | | |
| `--green-ink` | `#0b1f15` | | |
| `--green-soft` | `rgba(116, 211, 160, 0.12)` | | |
| `--amber` | `#f2c46d` | | |
| `--amber-soft` | `rgba(242, 196, 109, 0.12)` | | |
| `--amber-pill` | `rgba(242, 196, 109, 0.16)` | | |
| `--red` | `#f08a8a` | | `destructive` |
| `--red-soft` | `rgba(240, 138, 138, 0.12)` | | |
| `--font-sans` | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | | |
| `--font-mono` | `"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` | | |
| `--fs-xs` | `11px` | kbd, counts, badges, mono chips | `text-2xs` |
| `--fs-sm` | `12px` | meta, hints, timestamps, help | `text-xs` |
| `--fs` | `13px` | body, nav, buttons, inputs, dialog body | `text-sm`, `text-base` |
| `--fs-md` | `15px` | dialog title, Settings card h2, phone row title | `text-md` |
| `--fs-title` | `22px` | view h1 at every width | `text-title` |
| `--line-input` | `#6b6b75` | edge of a field, switch or radio: 3.1–3.7:1 on --bg … --surface-2 | `input` |
| `--red-ink` | `#240b0b` | text on a --red fill: 7.7:1 | `destructive-foreground` |
| `--radius-sm` | `6px` | chips, kbd, inline code | |
| `--radius-md` | `8px` | every control: button, input, select, tab, menu item | |
| `--radius-lg` | `12px` | cards, dialogs, popovers, sheets | |
| `--pill` | `999px` | status and count badges only; a button is never a pill | |
| `--shadow-pop` | `0 18px 44px rgba(0, 0, 0, 0.6)` | | |
| `--control-h` | `32px` | row actions, icon buttons, sm buttons | |
| `--control-h-lg` | `36px` | default buttons | |
| `--touch` | `44px` | minimum touch target on phones | |
| `--dialog-w` | `480px` | Share, Archive, hub confirm/prompt | |

Notes:

- The Tailwind name is the theme name in `tailwind.css` (`@theme inline`), used as `bg-card`, `text-muted-foreground`, `text-sm` and so on. Tailwind's `muted` and `accent` are not austere's `--muted` and `--accent`.
- `tailwind.css` also sets bare aliases in `:root` for `ui/sidebar.tsx` and `ui/sonner.tsx`: `--sidebar-border` and `--sidebar-accent` (`--line`, `--surface-2`), `--popover` and `--popover-foreground` (`--surface`, `--text`), `--border` (`--line-3`). The Tailwind `border` color is `--line-2`.
- `src/cli/hub-page.ts` does not load `tokens.css`. It writes the colors out as hex. Change it with the tokens.

## Adding or changing a token

1. Change `src/chrome/tokens.css`.
2. Change the table above in the same commit: same name, same value, same order.
3. Use an existing token before you add one. Do not add a second name for a value that has one.
