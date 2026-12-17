import React, { useRef, useState } from "react";
import { z } from "zod";
import type { RendererArgs } from "../../../types/pack.d.ts";
import { copyLegacy } from "../../shared/copy-legacy.ts";
import { austereComponent } from "../define.ts";
import { useTerminal } from "../terminal.ts";
import { ownerSteps } from "./_card-parse.ts";
import { Inline } from "./_card-view.tsx";

const YourStep = austereComponent({
  name: "YourStep",
  group: "Content",
  tier: "extended",
  props: z.object({
    step: z.string(),
    command: z.string().optional(),
    why: z.string().optional(),
    where: z.string().optional(),
    done: z.string().optional(),
    after: z.array(z.number()).optional(),
  }),
  description:
    "A YourSteps step. command: mono block with Copy, and Run in Terminal on a card (exit 0 on every step, no two the same, answers Done: safe as written, no placeholder); backslash as \\\\. why only you. where: which computer. done: what shows it worked. after: PlanStrip parts.",
  renderer: () => null,
  slots: null,
  tagged: false,
});

const stepsProps = z.object({
  steps: z.array(z.union([z.string(), YourStep.definition.ref])),
  title: z.string().optional(),
});

interface Copied {
  n: number;
  text: string;
  ok: boolean;
}

/** The command, its Copy button and, where the host offers it, Run in Terminal. */
function Command({
  n,
  text,
  state,
  onCopy,
}: {
  n: number;
  text: string;
  /** What the last press did, when it was this command: the clipboard holds one at a time. */
  state: Copied | null;
  onCopy: (copied: Copied) => void;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const run = useTerminal();
  const label = !state ? "Copy" : state.ok ? "Copied" : "Selected";
  const copy = async () => {
    // First, while the click still counts: the card's frame is sandboxed and may refuse the other way.
    let ok = copyLegacy(text);
    if (!ok)
      ok =
        (await navigator.clipboard?.writeText(text).then(
          () => true,
          () => false,
        )) ?? false;
    // Nothing could copy: leave it selected, for the reader's own copy key.
    if (!ok && pre.current) window.getSelection()?.selectAllChildren(pre.current);
    onCopy({ n, text, ok });
  };
  return (
    <div className="austere-yoursteps-command">
      {/* No part of its own: a note on the command is a note on its step. */}
      <pre ref={pre}>{text}</pre>
      <div className="austere-yoursteps-buttons">
        <button
          type="button"
          data-label={label}
          aria-label={`${label}: command of step ${n}`}
          onClick={() => void copy()}
        />
        {run ? (
          <button
            type="button"
            data-label="Run in Terminal"
            aria-label={`Run in Terminal: command of step ${n}`}
            onClick={() => run(text)}
          />
        ) : null}
      </div>
    </div>
  );
}

function Fact({ label, text }: { label: string; text: string }) {
  if (!text) return null;
  return (
    <div className="austere-yoursteps-fact">
      <span className="austere-yoursteps-label" data-label={label} />
      <Inline text={text} />
    </div>
  );
}

function YourStepsView({ props }: RendererArgs<z.infer<typeof stepsProps>>) {
  const steps = ownerSteps(props.steps);
  // Ticks are the reader's own way to keep their place; they reach no one.
  const [done, setDone] = useState(() => new Set<number>());
  const [copied, setCopied] = useState<Copied | null>(null);
  if (!steps.length) return null;
  return (
    <div
      className="austere-yoursteps"
      role="group"
      aria-label={props.title || "Only you can do these"}
    >
      <div className="austere-yoursteps-title">{props.title || "Only you can do these"}</div>
      <ol>
        {steps.map((s, i) => (
          <li
            key={s.id ?? i}
            className={done.has(i) ? "is-done" : undefined}
            data-oui-id={s.id}
            data-oui-c={s.id ? "YourStep" : undefined}
          >
            {/* The part sits inside the statement's element, so a note names both. */}
            <div className="austere-yoursteps-row" data-austere-part={`step ${i + 1}`}>
              <label className="austere-yoursteps-tick">
                <input
                  type="checkbox"
                  aria-label={`Done: step ${i + 1}`}
                  checked={done.has(i)}
                  onChange={() =>
                    setDone((prev) => {
                      const next = new Set(prev);
                      if (next.has(i)) next.delete(i);
                      else next.add(i);
                      return next;
                    })
                  }
                />
              </label>
              <span className="austere-yoursteps-n" data-n={`${i + 1}.`} aria-hidden="true" />
              <div className="austere-yoursteps-text">
                {s.text ? (
                  <div className="austere-yoursteps-what">
                    <Inline text={s.text} />
                  </div>
                ) : null}
                <Fact label="Why only you: " text={s.why} />
                {s.command ? (
                  <Command
                    n={i + 1}
                    text={s.command}
                    // Its text too: a command edited by a live update is not the one copied.
                    state={copied?.n === i + 1 && copied.text === s.command ? copied : null}
                    onCopy={setCopied}
                  />
                ) : null}
                <Fact label="Where: " text={s.where} />
                <Fact label="Done when: " text={s.done} />
              </div>
            </div>
          </li>
        ))}
      </ol>
      {/* Outside the list, so a note's quote of a step never carries it. */}
      <span className="austere-sr-only" role="status">
        {copied?.ok ? `Command of step ${copied.n} copied` : ""}
      </span>
    </div>
  );
}

const YourSteps = austereComponent({
  name: "YourSteps",
  group: "Content",
  tier: "extended",
  props: stepsProps,
  description:
    'Steps only the reader can do (sign in, enter a password, approve a payment), numbered, each with a tick box for their own use. A step is a string, or a YourStep with a command to copy, why only them, where and when it is done. Clicked steps reach the agent as "step N".',
  renderer: YourStepsView,
  keywords: ["your steps", "manual steps", "you need to", "action required", "owner only", "todo"],
  example: `unstick = YourSteps([ffmpeg, pressDone], "Only you can unstick this")
ffmpeg = YourStep("Install ffmpeg", "sudo apt install ffmpeg", "It asks for your password.", "The computer running the export", "\`ffmpeg -version\` prints a version.")
pressDone = YourStep("Press Done.")`,
  stress: `stressSteps = YourSteps(["Run \`AUSTERE_AXI_STATE_DIR=/tmp/a/very/long/path/that/never/breaks/at/a/space/so/it/must/wrap npm run build\`", "", "Unclosed \`backtick at the end", "1. Already numbered step", "- bulleted step", sys1, sys2, sys3])
sys1 = YourStep("A_step_title_with_no_spaces_at_all_that_must_wrap_inside_the_row_on_a_phone", "curl -fsSL https://example.com/a/very/long/path/that/never/breaks/at/a/space/install.sh | sudo AUSTERE_AXI_STATE_DIR=/tmp/a/very/long/path sh", "Why_with_no_spaces_at_all_that_must_wrap_inside_the_row_on_a_phone_screen", "Where_with_no_spaces_at_all_that_must_wrap_inside_the_row_on_a_phone_screen", "Done_with_no_spaces_at_all_that_must_wrap_inside_the_row_on_a_phone_screen")
sys2 = YourStep("", "$ cd ~/trail\\n$ git push", null, null, null)
sys3 = YourStep("Only a title")`,
});

export default [YourSteps, YourStep];
