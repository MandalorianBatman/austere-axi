import assert from "node:assert/strict";
import { test } from "node:test";
import { describeItem, locator } from "../src/shared/feedback.ts";

test("an edit reads to the agent as a fixed instruction, its statement, the old and new text, the comment and the revision", () => {
  const at = locator(new Map([["intro", { line: 2, text: 'intro = TextContent("hello")' }]]));
  assert.deepEqual(
    describeItem(
      {
        kind: "edit",
        target: "intro",
        component: "TextContent",
        path: ["root", "card", "intro"],
        detail: { part: "p" },
        old: "hello",
        new: "hello, world",
        note: "friendlier",
        revision: 3,
      },
      at,
    ),
    {
      edit: "intro (TextContent)",
      instruction:
        "The reviewer changed this text on the page. Put the new text in the source exactly as written; don't reword it.",
      line: 2,
      source: 'intro = TextContent("hello")',
      within: "card",
      detail: { part: "p" },
      old: "hello",
      new: "hello, world",
      comment: "friendlier",
      revision: 3,
    },
  );
});
