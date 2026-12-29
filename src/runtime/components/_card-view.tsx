import React from "react";

/** Text with `code` spans: the backticks become code, everything else stays text. An unclosed backtick is text. */
export function Inline({ text }: { text: string }) {
  const bits = text.split(/(`[^`]+`)/g);
  return (
    <>
      {bits.map((b, i) =>
        b.length > 2 && b.startsWith("`") && b.endsWith("`") ? (
          <code key={i}>{b.slice(1, -1)}</code>
        ) : (
          b
        ),
      )}
    </>
  );
}
