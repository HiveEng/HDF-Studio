import { test } from "node:test";
import assert from "node:assert/strict";
import { gridDropTarget, fitBox, movedRange } from "../src/ui/organizegrid";

// Two rows of three 100x130 cards with 20px gaps: row 1 at y 0-130, row 2 at y 150-280.
const cards = [0, 1, 2, 3, 4, 5].map((i) => {
  const left = (i % 3) * 120, top = Math.floor(i / 3) * 150;
  return { left, top, right: left + 100, bottom: top + 130 };
});

test("drop on the left or right half of a card inserts before or after it", () => {
  assert.deepEqual(gridDropTarget(cards, 130, 60), { at: 1, card: 1, side: "left" });
  assert.deepEqual(gridDropTarget(cards, 200, 60), { at: 2, card: 1, side: "right" });
});

test("gaps between cards and rows go to the nearest card", () => {
  assert.equal(gridDropTarget(cards, 110, 60)!.at, 1); // in the gap between cards 0 and 1
  assert.equal(gridDropTarget(cards, 300, 138)!.at, 3); // row gap nearer row 1, right half of card 2
  assert.equal(gridDropTarget(cards, 10, 143)!.at, 3); // row gap nearer row 2, left half of card 3
  assert.deepEqual(gridDropTarget(cards, 10, 400), { at: 6, card: 5, side: "right" }); // below everything: append
  assert.equal(gridDropTarget(cards, 900, 400)!.at, 6); // past the end: append
  assert.equal(gridDropTarget(cards, -50, -50)!.at, 0); // before the first page
});

test("empty grid has no target", () => assert.equal(gridDropTarget([], 0, 0), null));

test("fitBox keeps the aspect ratio inside the square", () => {
  assert.deepEqual(fitBox(612, 792, 200), [(200 * 612) / 792, 200]);
  assert.deepEqual(fitBox(1224, 792, 200), [200, (200 * 792) / 1224]);
});

test("movedRange reports where moved pages end up", () => {
  assert.deepEqual(movedRange([0, 1], 4), [2, 3]);
  assert.deepEqual(movedRange([5], 0), [0]);
  assert.deepEqual(movedRange([1, 4], 3), [2, 3]);
});
