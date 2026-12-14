# The theme

Every colour, font, radius, shadow and size the hub, the review page, the artifact page, the server's plain pages
and the website use comes from this folder.

- `tweakcn.css`: [tweakcn](https://tweakcn.com)'s export, pasted as it is. `:root` holds the light theme and the
  settings both modes share, `.dark` the dark theme. tweakcn controls the colours (shadcn's names, `--chart-1` to
  `--chart-5`, the sidebar's), `--font-sans/-serif/-mono`, `--radius`, the shadow settings (`--shadow-x`, `-y`,
  `-blur`, `-spread`, `-opacity`, `-color`), `--tracking-normal` and `--spacing`. An `@theme inline` block and the
  ready-made `--shadow-2xs` to `--shadow-2xl` strings in an export are ignored: derived.css builds its own shadows
  (`--shadow-pop`, `--shadow-soft`, the `--elevation-*` scale behind Tailwind's `shadow-*` and OpenUI's shadows) from
  the shadow settings. Colours may be hex, `oklch()`, `hsl()` or anything else CSS reads.
- `derived.css`: everything shadcn has no name for (`--page`, `--sunken`, `--border-subtle`, `--success`,
  `--primary-soft`, the artifact page's `--ink`/`--node` colours…), written only with `var()` of tweakcn's names,
  `color-mix()` and `calc()`, so a tweakcn edit moves them too. It also fixes what tweakcn has no field for: the type
  scale (`--fs*`), motion (`--ease-*`, `--dur-*`), `--pill`, `--chart-6` and the category palettes (`--drawing-*`,
  `--hue-*`), which are literal colours on purpose (the status hues among them read the theme in light). Same selectors as tweakcn.css.
- `theme.ts`: reads both files (`parseTheme`) and writes the CSS each output needs (`chromeCss`, `frameCss`,
  `pageCss`, `siteCss`). No Node APIs. The artifact frame sees every variable as `--austere-theme-<name>` (plus the
  older `--austere-*` names packs use), resolved at build time.

## To retheme

tweakcn → Code → copy the CSS → paste it over `tweakcn.css` → `npm run build`.

The build checks the files: a missing tweakcn name, a `derived.css` value that redefines a tweakcn name or reads an
undefined one, or a cycle stops it with the file and variable named.

## Fonts

The first family of `--font-sans` and `--font-mono` is inlined into the built CSS from an installed Fontsource
package (`@fontsource-variable/<id>`, else `@fontsource/<id>`): the server fetches nothing from the network. A
system family (`ui-sans-serif`, `system-ui`, …) needs no package. A font that is not installed stops the build with
the `npm install -D` line to run. Fonts are the same in both modes.
