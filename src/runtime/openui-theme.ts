// OpenUI's stock components in the page's theme. Every --openui-* colour, font, letter spacing and radius below is a
// var() of the frame's copy of src/theme/ (austere:tokens writes each theme variable as --austere-theme-<name>), so a
// tweakcn edit moves them too. Those variables follow <html data-austere-theme>, so one object serves both modes;
// ThemeProvider's `mode` still drives OpenUI's JS (markdown, code, chart ramps). Only the chart palette is read as
// values, per mode: OpenUI measures palette entries on a canvas, which takes no var().
import type * as UI from "@openuidev/react-ui";
import type { Theme as Mode } from "./theme.ts";

/** src/theme/theme.ts's FRAME_PREFIX (not imported: the runtime does not ship the parser). */
const PREFIX = "--austere-theme-";
const v = (name: string): string => `var(${PREFIX}${name})`;
/** `name` at `pct`% over transparent: a tint that follows whatever ground it sits on, as OpenUI's defaults do. */
const a = (name: string, pct: number): string =>
  `color-mix(in srgb, ${v(name)} ${pct}%, transparent)`;
/** No theme colour is pink: red and violet mixed on the short hue arc. */
const PINK = `color-mix(in oklch, ${v("destructive")}, ${v("chart-5")})`;

// OpenUI's `foreground` is a raised surface (cards, menus, tabs), not text: it is the theme's --card. Its
// `background` is the ground the frame paints, --page.
const COLOURS: UI.Theme = {
  background: v("page"),
  foreground: v("card"),
  popoverBackground: v("popover"),
  sunkLight: a("foreground", 2),
  sunk: a("foreground", 4),
  sunkDeep: a("foreground", 8),
  elevatedLight: a("foreground", 4),
  elevated: a("foreground", 8),
  elevatedStrong: a("foreground", 16),
  elevatedIntense: a("foreground", 32),
  overlay: a("shadow-color", 50),
  highlightSubtle: a("foreground", 2),
  highlight: a("foreground", 4),
  highlightStrong: a("foreground", 8),
  highlightIntense: a("foreground", 30),
  invertedBackground: v("foreground"),
  // No info, alert, purple or pink in the theme: info is the primary, alert the warning, purple chart-5.
  infoBackground: v("primary-soft"),
  successBackground: v("success-soft"),
  alertBackground: v("warning-pill"),
  dangerBackground: v("destructive-soft"),
  purpleBackground: a("chart-5", 12),
  pinkBackground: `color-mix(in srgb, ${PINK} 12%, transparent)`,
  textNeutralPrimary: v("foreground"),
  textNeutralSecondary: v("muted-foreground"),
  textNeutralTertiary: v("faint-foreground"),
  textNeutralLink: v("foreground"),
  textBrand: v("primary"),
  textAccentPrimary: v("primary-foreground"),
  textAccentSecondary: a("primary-foreground", 50),
  textAccentTertiary: a("primary-foreground", 20),
  textSuccessPrimary: v("success"),
  textSuccessInverted: v("success-foreground"),
  // Each status colour reads at 4.5:1 or more on the ground, so the ground reads on the status fill.
  textAlertPrimary: v("warning"),
  textAlertInverted: v("background"),
  textDangerPrimary: v("destructive"),
  textDangerSecondary: a("destructive", 70),
  textDangerTertiary: a("destructive", 45),
  textDangerInvertedPrimary: v("destructive-foreground"),
  textDangerInvertedSecondary: a("destructive-foreground", 50),
  textDangerInvertedTertiary: a("destructive-foreground", 30),
  textInfoPrimary: v("primary"),
  textInfoInverted: v("primary-foreground"),
  textPinkPrimary: PINK,
  textPinkInverted: v("background"),
  textPurplePrimary: v("chart-5"),
  textPurpleInverted: v("background"),
  interactiveAccentDefault: v("primary"),
  interactiveAccentHover: v("primary-hover"),
  interactiveAccentPressed: v("primary"),
  interactiveAccentDisabled: a("primary", 40),
  interactiveDestructiveDefault: a("destructive", 2),
  interactiveDestructiveHover: a("destructive", 8),
  interactiveDestructiveDisabled: a("destructive", 2),
  interactiveDestructivePressed: a("destructive", 10),
  interactiveDestructiveAccentDefault: v("destructive"),
  interactiveDestructiveAccentHover: `color-mix(in oklab, ${v("destructive")} 85%, ${v("foreground")})`,
  interactiveDestructiveAccentPressed: `color-mix(in oklab, ${v("destructive")} 85%, ${v("background")})`,
  interactiveDestructiveAccentDisabled: a("destructive", 40),
  // borderInteractive is the resting edge of fields and buttons alike: --border, as the chrome's ghost buttons.
  borderDefault: v("border-subtle"),
  borderInteractive: v("border"),
  borderInteractiveEmphasis: v("ring"),
  borderInteractiveSelected: v("foreground"),
  borderAccent: a("primary", 20),
  borderAccentEmphasis: v("primary-line"),
  borderInfo: a("primary", 8),
  borderInfoEmphasis: v("primary"),
  borderAlert: a("warning", 8),
  borderAlertEmphasis: v("warning"),
  borderSuccess: a("success", 8),
  borderSuccessEmphasis: v("success"),
  borderDanger: v("destructive-soft"),
  borderDangerEmphasis: v("destructive"),
  chatUserResponseBg: a("foreground", 8),
  chatUserResponseText: v("foreground"),
};

const SANS = v("font-sans");
const MONO = v("font-mono");
/** OpenUI's tracking, relative to the theme's: -0.01em on text, -0.1px/-0.2px on the tight steps, 0 on code. */
const track = (offset: string): string => `calc(${v("tracking-normal")} - ${offset})`;
const TEXT = track("0.01em");

// OpenUI's type shorthands name "Inter" outright (built in JS from its own constants): the same sizes and weights
// (400 and 560), in the theme's fonts.
const TYPE: UI.Theme = {
  fontBody: SANS,
  fontHeading: SANS,
  fontLabel: SANS,
  fontNumbers: SANS,
  fontCode: MONO,
  letterSpacingNormal: TEXT,
  letterSpacingTight: track("0.1px"),
  letterSpacingTighter: track("0.2px"),
  textBodyXs: `400 12px/1.5 ${SANS}`,
  textBodyXsLetterSpacing: TEXT,
  textBodyXsHeavy: `560 12px/1.5 ${SANS}`,
  textBodyXsHeavyLetterSpacing: TEXT,
  textBodySm: `400 14px/1.5 ${SANS}`,
  textBodySmLetterSpacing: TEXT,
  textBodySmHeavy: `560 14px/1.5 ${SANS}`,
  textBodySmHeavyLetterSpacing: TEXT,
  textBodyDefault: `400 16px/1.5 ${SANS}`,
  textBodyDefaultLetterSpacing: TEXT,
  textBodyDefaultHeavy: `560 16px/1.5 ${SANS}`,
  textBodyDefaultHeavyLetterSpacing: TEXT,
  textBodyLg: `400 18px/1.5 ${SANS}`,
  textBodyLgLetterSpacing: TEXT,
  textBodyLgHeavy: `560 18px/1.5 ${SANS}`,
  textBodyLgHeavyLetterSpacing: TEXT,
  textHeadingXs: `600 16px/1.25 ${SANS}`,
  textHeadingXsLetterSpacing: TEXT,
  textHeadingSm: `600 18px/1.25 ${SANS}`,
  textHeadingSmLetterSpacing: TEXT,
  textHeadingMd: `600 24px/1.1 ${SANS}`,
  textHeadingMdLetterSpacing: TEXT,
  textHeadingLg: `600 28px/1.1 ${SANS}`,
  textHeadingLgLetterSpacing: track("0.1px"),
  textHeadingXl: `700 32px/1.1 ${SANS}`,
  textHeadingXlLetterSpacing: track("0.1px"),
  textLabelXs: `400 12px/1.25 ${SANS}`,
  textLabelXsLetterSpacing: TEXT,
  textLabelXsHeavy: `560 12px/1.25 ${SANS}`,
  textLabelXsHeavyLetterSpacing: TEXT,
  textLabelSm: `400 14px/1.25 ${SANS}`,
  textLabelSmLetterSpacing: TEXT,
  textLabelSmHeavy: `560 14px/1.25 ${SANS}`,
  textLabelSmHeavyLetterSpacing: TEXT,
  textLabelDefault: `400 16px/1.25 ${SANS}`,
  textLabelDefaultLetterSpacing: TEXT,
  textLabelDefaultHeavy: `560 16px/1.25 ${SANS}`,
  textLabelDefaultHeavyLetterSpacing: TEXT,
  textLabelLg: `400 18px/1.25 ${SANS}`,
  textLabelLgLetterSpacing: TEXT,
  textLabelLgHeavy: `560 18px/1.25 ${SANS}`,
  textLabelLgHeavyLetterSpacing: TEXT,
  textNumbersXs: `400 12px/1.5 ${SANS}`,
  textNumbersXsLetterSpacing: TEXT,
  textNumbersXsHeavy: `560 12px/1.5 ${SANS}`,
  textNumbersXsHeavyLetterSpacing: TEXT,
  textNumbersSm: `400 14px/1.5 ${SANS}`,
  textNumbersSmLetterSpacing: TEXT,
  textNumbersSmHeavy: `560 14px/1.5 ${SANS}`,
  textNumbersSmHeavyLetterSpacing: TEXT,
  textNumbersDefault: `400 16px/1.5 ${SANS}`,
  textNumbersDefaultLetterSpacing: TEXT,
  textNumbersDefaultHeavy: `560 16px/1.5 ${SANS}`,
  textNumbersDefaultHeavyLetterSpacing: TEXT,
  textNumbersLg: `400 18px/1.5 ${SANS}`,
  textNumbersLgLetterSpacing: TEXT,
  textNumbersLgHeavy: `560 18px/1.5 ${SANS}`,
  textNumbersLgHeavyLetterSpacing: TEXT,
  textNumbersHeadingSm: `600 18px/1.25 ${SANS}`,
  textNumbersHeadingSmLetterSpacing: TEXT,
  textNumbersHeadingMd: `600 24px/1.1 ${SANS}`,
  textNumbersHeadingMdLetterSpacing: TEXT,
  textNumbersHeadingLg: `600 28px/1.1 ${SANS}`,
  textNumbersHeadingLgLetterSpacing: TEXT,
  textNumbersHeadingXl: `600 32px/1.1 ${SANS}`,
  textNumbersHeadingXlLetterSpacing: TEXT,
  textCodeSm: `400 12px/1.5 ${MONO}`,
  textCodeSmLetterSpacing: v("tracking-normal"),
  textCodeSmHeavy: `700 12px/1.5 ${MONO}`,
  textCodeSmHeavyLetterSpacing: v("tracking-normal"),
  textCodeDefault: `400 14px/1.5 ${MONO}`,
  textCodeDefaultLetterSpacing: v("tracking-normal"),
  textCodeDefaultHeavy: `700 14px/1.5 ${MONO}`,
  textCodeDefaultHeavyLetterSpacing: v("tracking-normal"),
};

/** OpenUI's default radius of `px` scaled by the theme's --radius (8px today), so a 0rem theme squares it too. */
const r = (px: number): string => `calc(${v("radius")} * ${px / 8})`;

// The theme's radii (--radius steps); the steps the theme has no name for keep OpenUI's size at today's --radius
// (cards use 2xl). radiusNone and radiusFull stay. OpenUI's spacing scale (6, 10, 18px…) is no multiple of
// --spacing, so it stays.
const SHAPE: UI.Theme = {
  radius3xs: r(1),
  radius2xs: v("radius-xs"),
  radiusXs: r(4),
  radiusS: v("radius-sm"),
  radiusM: v("radius-md"),
  radiusL: v("radius-lg"),
  radiusXl: v("radius-lg"),
  radius2xl: r(14),
  radius3xl: r(16),
  radius4xl: r(20),
  radius5xl: r(24),
  radius6xl: r(28),
  radius7xl: r(32),
  radius8xl: r(40),
  radius9xl: r(48),
};

// The theme's elevation scale (derived.css, built from tweakcn's shadow settings), by weight: OpenUI's buttons and
// cards use shadowS and shadowM, as faint as Tailwind's shadow-2xs and shadow-xs.
const DEPTH: UI.Theme = {
  shadowS: v("elevation-2xs"),
  shadowM: v("elevation-xs"),
  shadowL: v("elevation-sm"),
  shadowXl: v("elevation-md"),
  shadow2xl: v("elevation-lg"),
  shadow3xl: v("elevation-xl"),
};

/** The chart slots in order: tweakcn's five, then derived.css's sixth. */
const CHART_SLOTS = [1, 2, 3, 4, 5, 6];

/**
 * The theme's chart colours as values, for the mode <html> is in now (canvas takes no var(), so a palette entry
 * must be a colour). Empty before austere:tokens is in the document.
 */
export function chartPalette(): string[] {
  const style = getComputedStyle(document.documentElement);
  return CHART_SLOTS.map((n) => style.getPropertyValue(`${PREFIX}chart-${n}`).trim()).filter(
    Boolean,
  );
}

const byMode = new Map<Mode, UI.Theme>();

/**
 * One stable object per mode (ThemeProvider memoises on its identity). Call it while <html data-austere-theme>
 * names `mode` (theme.ts sets the attribute before it tells a listener), so the chart palette is that mode's.
 */
export function openuiTheme(mode: Mode): UI.Theme {
  let theme = byMode.get(mode);
  if (!theme) {
    const palette = chartPalette();
    theme = { ...COLOURS, ...TYPE, ...SHAPE, ...DEPTH };
    // Not kept until the tokens are in (OpenUI's own palette meanwhile): a later call reads them.
    if (palette.length) {
      theme.defaultChartPalette = palette;
      byMode.set(mode, theme);
    }
  }
  return theme;
}
