import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine/core";
import { makeShadedTablePdf } from "./fixtures";

// Word-exported tables shade each cell with its own rectangle. HDS drew a dark line
// wherever two cells met (and around every shaded row) because the page was rendered
// transparent and its premultiplied pixels were shown as if they were straight alpha.
test("shaded table cells render without dark seams between them", () => {
  const e = new Engine();
  const { id } = e.open(makeShadedTablePdf());
  for (const scale of [1, 1.37, 1.5, 2.13]) {
    const r = e.render(id, 0, scale);
    const at = (x: number, y: number) => {
      const o = (Math.round(y) * r.width + Math.round(x)) * 4;
      assert.equal(r.pixels[o + 3], 255, "page pixels are opaque");
      return r.pixels[o] + r.pixels[o + 1] + r.pixels[o + 2];
    };
    // Walk a horizontal line through the header row and a banded row, away from text.
    for (const yPt of [700.4 + 2, 651.8 + 2]) {
      const y = (792 - yPt) * scale;
      const inside = at(100 * scale, y);
      for (let x = Math.ceil(80 * scale); x < 530 * scale; x++) {
        assert.ok(at(x, y) >= inside - 6, `seam at x=${x} (scale ${scale}): ${at(x, y)} vs ${inside}`);
      }
    }
    // The bottom edge of a banded row fades to white, never to grey.
    const x = 300 * scale;
    for (let y = Math.floor((792 - 651.8) * scale) - 1; y <= Math.ceil((792 - 651.8) * scale) + 1; y++) {
      assert.ok(at(x, y) >= Math.min(at(x, (792 - 660) * scale), 765) - 6, `grey edge at y=${y} (scale ${scale})`);
    }
  }
});
