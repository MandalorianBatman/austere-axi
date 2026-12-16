import React from "react";
import { z } from "zod";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";

/** How many thumbnails a group shows under its first picture; the rest are counted by a "+N" tile. */
const THUMBS = 5;

const Picture = openuiLibrary.components.Image.ref;

const groupProps = z.object({
  pictures: z.array(Picture),
  caption: z.string().optional(),
});

const compareProps = z.object({
  before: z.optional(Picture),
  after: Picture,
  caption: z.string().optional(),
});

interface Shot {
  src: string;
  alt: string;
}

/** An Image element's picture; null for anything else or one with no src. */
function shot(node: unknown): Shot | null {
  const p = (node as { props?: { src?: unknown; alt?: unknown } } | null)?.props;
  if (!p || typeof p.src !== "string" || !p.src) return null;
  return { src: p.src, alt: typeof p.alt === "string" ? p.alt : "" };
}

// The layout is the stylesheet's (austere.css): a lead and thumbnails only where the host can open a picture large.
// Anywhere else every picture shows whole, one under the other, so none is out of reach.
function PictureGroupView({ props }: RendererArgs<z.infer<typeof groupProps>>) {
  const shots = (Array.isArray(props.pictures) ? props.pictures : [])
    .map(shot)
    .filter((s) => s !== null);
  if (!shots.length) return null;
  const more = shots.length - 1 - THUMBS;
  return (
    <figure className="austere-pictures">
      <div className="austere-pictures-set">
        {shots.map((s, i) => (
          <img
            key={i}
            src={s.src}
            alt={s.alt}
            data-austere-part={`picture ${i + 1}`}
            data-austere-rest={i > THUMBS ? "" : undefined}
          />
        ))}
        {more > 0 ? (
          // Its words are CSS (attr), so they stay out of notes and quotes.
          <button
            type="button"
            className="austere-pictures-more"
            data-austere-more={THUMBS + 1}
            data-count={`+${more}`}
            aria-label={`${more} more ${more === 1 ? "picture" : "pictures"}`}
          />
        ) : null}
      </div>
      {props.caption ? <figcaption>{props.caption}</figcaption> : null}
    </figure>
  );
}

function Side({ label, part, picture }: { label: string; part: string; picture: Shot }) {
  return (
    <div className="austere-compare-side" data-austere-picture-where={label}>
      <span className="austere-compare-label">{label}</span>
      <img src={picture.src} alt={picture.alt} data-austere-part={part} />
    </div>
  );
}

function BeforeAfterView({ props }: RendererArgs<z.infer<typeof compareProps>>) {
  // New only when no before was given: one that draws nothing is a missing picture, not a new view.
  const added = props.before == null;
  const before = shot(props.before);
  const after = shot(props.after);
  if (!before && !after) return null;
  return (
    <figure className="austere-compare">
      <div className="austere-compare-set">
        {before ? <Side label="Before" part="before picture" picture={before} /> : null}
        {after ? (
          <Side
            label={added ? "New" : "After"}
            part={added ? "new picture" : "after picture"}
            picture={after}
          />
        ) : null}
      </div>
      {props.caption ? <figcaption>{props.caption}</figcaption> : null}
    </figure>
  );
}

export default [
  austereComponent({
    name: "PictureGroup",
    group: "Content",
    tier: "extended",
    props: groupProps,
    description:
      'Several Images as one group under one caption. On a hub card (card post) the first is large, the rest thumbnails ("+N" past five), and each opens in a viewer; on a page they show whole. A note on one reaches the agent as "picture N".',
    renderer: PictureGroupView,
    keywords: ["pictures", "screenshots", "gallery", "images", "thumbnails"],
    example: `shots = PictureGroup([Image("The export button", "button.png"), Image("The saved file", "file.png")], "The export, step by step")`,
    stress: `stressShots = PictureGroup([Image("", "a.png"), Image("b", ""), Image("c", "c.png"), Image("d", "d.png"), Image("e", "e.png"), Image("f", "f.png"), Image("g", "g.png"), Image("h", "h.png")], "A_caption_with_no_spaces_that_must_wrap_inside_the_card_on_a_phone_screen_without_overflowing_the_column")`,
  }),
  austereComponent({
    name: "BeforeAfter",
    group: "Content",
    tier: "extended",
    props: compareProps,
    description:
      'One view before and after a change: two Images side by side, labelled Before and After. Give null for before when the view is new; it is marked New. On a hub card each opens in a viewer. A note on one reaches the agent as "before picture", "after picture" or "new picture".',
    renderer: BeforeAfterView,
    keywords: ["before after", "screenshot", "compare", "visual change", "new", "merge"],
    example: [
      `spending = BeforeAfter(Image("The Spending page with no export", "before.png"), Image("The same page with an Export CSV button", "after.png"), "Spending page")`,
      `added = BeforeAfter(null, Image("The new budgets page", "budgets.png"), "Budgets page")`,
    ],
    stress: `stressPage = BeforeAfter(Image("", ""), Image("A_very_long_alt_with_no_spaces_that_must_wrap_inside_the_card_on_a_phone_screen", "missing.png"), "")`,
  }),
];
