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

import { splitGroups } from "../src/ui/organizegrid";
import { Engine } from "../src/engine/core";
import { makeSamplePdf } from "./fixtures";

test("splitGroups cuts the document at the markers", () => {
  assert.deepEqual(splitGroups([2, 4], 6), [[0, 1], [2, 3], [4, 5]]);
  assert.deepEqual(splitGroups([0, 9, 3, 3], 5), [[0, 1, 2], [3, 4]]);
  assert.deepEqual(splitGroups([], 2), [[0, 1]]);
});

const first = (e: Engine, id: number) => Array.from({ length: e.info(id).pageCount }, (_, i) => e.pageText(id, i).split("\n")[0].trim());

test("replacePages swaps pages in place, in one undo step", () => {
  const e = new Engine();
  const a = e.open(makeSamplePdf(5, "Main"), "a.pdf").id;
  const b = e.open(makeSamplePdf(3, "New"), "b.pdf").id;
  e.replacePages(a, [1, 2], b, [0, 1, 2]);
  assert.deepEqual(first(e, a), ["Main page 1", "New page 1", "New page 2", "New page 3", "Main page 4", "Main page 5"]);
  e.undo(a);
  assert.equal(e.info(a).pageCount, 5);
  assert.equal(first(e, a)[1], "Main page 2");
});

test("page labels: a range keeps the pages after it numbered as before", () => {
  const e = new Engine();
  const a = e.open(makeSamplePdf(8), "a.pdf").id;
  assert.deepEqual(e.pageLabels(a), []);
  e.setPageLabels(a, 0, 2, "r");
  assert.deepEqual(e.pageLabels(a), ["i", "ii", "iii", "4", "5", "6", "7", "8"]);
  e.setPageLabels(a, 3, 7, "D", "A-", 1);
  assert.deepEqual(e.pageLabels(a), ["i", "ii", "iii", "A-1", "A-2", "A-3", "A-4", "A-5"]);
  e.setPageLabels(a, 5, 6, "", "Appendix");
  assert.deepEqual(e.pageLabels(a), ["i", "ii", "iii", "A-1", "A-2", "Appendix", "Appendix", "A-5"]);
  e.setPageLabels(a, 0, 0, null);
  assert.deepEqual(e.pageLabels(a), []);
  // Labels in the middle leave earlier pages as plain numbers.
  e.setPageLabels(a, 4, 5, "A");
  assert.deepEqual(e.pageLabels(a), ["1", "2", "3", "4", "A", "B", "7", "8"]);
});

test("inserting pages from another file doesn't invent page labels", () => {
  const e = new Engine();
  const o = e.open(makeSamplePdf(3, "O"), "o.pdf").id;
  const a = e.open(makeSamplePdf(5), "a.pdf").id;
  e.insertFrom(a, 2, o, [0, 1]);
  assert.deepEqual(e.pageLabels(a), []);
  e.setPageLabels(a, 0, 1, "r");
  e.setPageLabels(a, 2, 6, "D", "A-");
  e.insertFrom(a, 4, o, [0]);
  assert.deepEqual(e.pageLabels(a), ["i", "ii", "A-1", "A-2", "A-3", "A-4", "A-5", "A-6"]);
  e.insertFrom(a, 0, o, [0]);
  assert.deepEqual(e.pageLabels(a).slice(0, 3), ["i", "ii", "iii"]);
});

test("page labels survive reordering, deleting and replacing pages", () => {
  const e = new Engine();
  const o = e.open(makeSamplePdf(2, "O"), "o.pdf").id;
  const a = e.open(makeSamplePdf(6), "a.pdf").id;
  e.setPageLabels(a, 0, 1, "r");
  e.movePages(a, [5], 0);
  assert.deepEqual(e.pageLabels(a), ["i", "ii", "1", "2", "3", "4"].map((l, i) => (i < 2 ? l : String(i + 1))));
  e.deletePages(a, [3]);
  assert.deepEqual(e.pageLabels(a).slice(0, 2), ["i", "ii"]);
  e.replacePages(a, [1], o, [0]);
  assert.deepEqual(e.pageLabels(a).slice(0, 2), ["i", "ii"]);
});
