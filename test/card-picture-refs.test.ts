// The intent, "pictures still load only through the card's own asset route": the hub's viewer draws in its own document
// what a sandboxed card frame names, so only that card's own asset addresses may pass.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownPictures } from "../src/shared/pictures.ts";

const ORIGIN = "http://127.0.0.1:4388";
const CARD = "3f9c1a2b4d5e";
const TOKEN = "Zk8_qR2-mN5pXa7LcE1vTbY4uWj9sHd3oGfK6iQrAcU";
const own = `${ORIGIN}/hub/card/${CARD}/a/${TOKEN}/after.png`;

test("only the card's own asset addresses reach the viewer, and the pressed one keeps its place", () => {
  const found = ownPictures(
    ORIGIN,
    CARD,
    [
      { src: "data:image/png;base64,iVBORw0KGgo=", alt: "inline" },
      { src: "https://example.com/tracker.png", alt: "elsewhere" },
      { src: `${ORIGIN}/hub/card/000000000000/a/${TOKEN}/after.png`, alt: "another card" },
      { src: `${ORIGIN}/hub/card/${CARD}/a/${TOKEN}/../../../api/cards`, alt: "climbs out" },
      { src: `${own}?as=1`, alt: "with a query" },
      { src: "after.png", alt: "relative" },
      null,
      { src: own, alt: "The page after", where: "After" },
    ],
    7,
  );
  assert.deepEqual(found, {
    pictures: [{ src: own, alt: "The page after", where: "After" }],
    at: 0,
    from: 7,
  });
});

test("a press on a picture that may not pass opens nothing, whatever else is in the list", () => {
  const list = [
    { src: "https://example.com/a.png", alt: "" },
    { src: own, alt: "" },
  ];
  assert.equal(ownPictures(ORIGIN, CARD, list, 0), null);
  assert.equal(ownPictures(ORIGIN, CARD, "after.png", 0), null);
  assert.equal(ownPictures(ORIGIN, CARD, list, "1"), null);
});
