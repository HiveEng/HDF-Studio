import { test } from "node:test";
import assert from "node:assert/strict";
import { sheetLayout, buildPrintHtml, FIT_MARGIN } from "../src/ui/print";

const letter: [number, number] = [612, 792];
const tabloidLand: [number, number] = [1224, 792];
const archD: [number, number] = [2592, 1728];

test("actual size on printer paper: the sheet is the page itself", () => {
  const s = sheetLayout(archD, { fit: "actual", paper: "printer", orientation: "auto" });
  assert.deepEqual([s.w, s.h, s.scale, s.landscape, s.clipped], [2592, 1728, 1, true, false]);
});

test("fit to Letter: a landscape drawing turns the paper and scales down with margins", () => {
  const s = sheetLayout(tabloidLand, { fit: "fit", paper: "letter", orientation: "auto" });
  assert.equal(s.landscape, true);
  assert.deepEqual([s.w, s.h], [792, 612]);
  assert.ok(s.iw <= 792 - 2 * FIT_MARGIN + 0.01 && s.ih <= 612 - 2 * FIT_MARGIN + 0.01);
  assert.ok(Math.abs(s.x - (792 - s.iw) / 2) < 0.01 && Math.abs(s.y - (612 - s.ih) / 2) < 0.01);
  assert.ok(s.scale < 0.62 && s.scale > 0.55);
});

test("forced portrait keeps the paper upright", () => {
  const s = sheetLayout(tabloidLand, { fit: "fit", paper: "letter", orientation: "portrait" });
  assert.deepEqual([s.w, s.h, s.landscape], [612, 792, false]);
});

test("shrink never enlarges a small page", () => {
  const s = sheetLayout(letter, { fit: "shrink", paper: "tabloid", orientation: "auto" });
  assert.equal(s.scale, 1);
  const big = sheetLayout(archD, { fit: "shrink", paper: "tabloid", orientation: "auto" });
  assert.ok(big.scale < 1);
});

test("actual size on smaller paper is flagged as clipped", () => {
  const s = sheetLayout(archD, { fit: "actual", paper: "letter", orientation: "auto" });
  assert.equal(s.clipped, true);
  assert.equal(s.scale, 1);
});

test("printer-default paper is assumed Letter for the preview", () => {
  const s = sheetLayout(letter, { fit: "fit", paper: "printer", orientation: "auto" });
  assert.equal(s.assumed, true);
});

test("print HTML places each page where the preview shows it", () => {
  const html = buildPrintHtml([{ url: "a.png", size: tabloidLand }, { url: "b.png", size: letter }], { fit: "fit", paper: "letter", orientation: "auto" });
  assert.match(html, /@page s0 \{ size: 792pt 612pt; margin: 0; \}/);
  assert.match(html, /@page s1 \{ size: 612pt 792pt; margin: 0; \}/);
  const s = sheetLayout(tabloidLand, { fit: "fit", paper: "letter", orientation: "auto" });
  assert.ok(html.includes(`width:${Math.round(s.iw * 100) / 100}pt`));
  // Older callers passing just the fit mode still work.
  assert.match(buildPrintHtml([{ url: "a.png", size: archD }], "actual"), /size: 2592pt 1728pt/);
  assert.match(buildPrintHtml([{ url: "a.png", size: archD }], "fit"), /size: landscape; margin: 8mm/);
});
