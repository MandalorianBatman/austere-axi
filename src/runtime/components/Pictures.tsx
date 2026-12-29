import React from "react";
import { z } from "zod";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { austereComponent } from "../define.ts";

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

// Every picture shows whole: nothing on a page opens one larger.
function PictureGroupView({ props }: RendererArgs<z.infer<typeof groupProps>>) {
  const shots = (Array.isArray(props.pictures) ? props.pictures : [])
    .map(shot)
    .filter((s) => s !== null);
  if (!shots.length) return null;
  return (
    <figure className="austere-pictures">
      <div className="austere-pictures-set">
        {shots.map((s, i) => (
          <img key={i} src={s.src} alt={s.alt} data-austere-part={`picture ${i + 1}`} />
        ))}
      </div>
      {props.caption ? <figcaption>{props.caption}</figcaption> : null}
    </figure>
  );
}

function Side({ label, part, picture }: { label: string; part: string; picture: Shot }) {
  return (
    <div className="austere-compare-side">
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
      'Several Images as one group under one caption, each shown whole. A note on one reaches the agent as "picture N".',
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
      'One view before and after a change: two Images side by side, labelled Before and After. Give null for before when the view is new; it is marked New. A note on one reaches the agent as "before picture", "after picture" or "new picture".',
    renderer: BeforeAfterView,
    keywords: ["before after", "screenshot", "compare", "visual change", "new", "merge"],
    example: [
      `spending = BeforeAfter(Image("The Spending page with no export", "before.png"), Image("The same page with an Export CSV button", "after.png"), "Spending page")`,
      `added = BeforeAfter(null, Image("The new budgets page", "budgets.png"), "Budgets page")`,
    ],
    stress: `stressPage = BeforeAfter(Image("", ""), Image("A_very_long_alt_with_no_spaces_that_must_wrap_inside_the_card_on_a_phone_screen", "missing.png"), "")`,
  }),
];
