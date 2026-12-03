import { test } from "node:test";
import assert from "node:assert/strict";
import * as mupdf from "mupdf";
import { compressPdf, areaAverage, formatBytes } from "../src/engine/compress";
import { Engine } from "../src/engine/core";

/** A photo-like RGB pixmap: smooth gradients plus a little noise (what JPEG is made for). */
function photo(w: number, h: number, gray = false): mupdf.Pixmap {
  const cs = gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  const pix = new mupdf.Pixmap(cs, [0, 0, w, h], false);
  const px = pix.getPixels(), stride = pix.getStride(), n = gray ? 1 : 3;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * stride + x * n;
    const v = 128 + 100 * Math.sin(x / 90) * Math.cos(y / 70);
    for (let c = 0; c < n; c++) px[p + c] = Math.max(0, Math.min(255, v + c * 30 - 30 + (rnd() - 0.5) * 20));
  }
  return pix;
}

/** One letter page with a 2400x1800 picture shown 4x3 in (600 dpi), saved losslessly; plus a JPEG and a masked picture. */
function bigImagePdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const big = doc.addImage(new mupdf.Image(photo(2400, 1800)));
  const jpg = doc.addImage(new mupdf.Image(new mupdf.Buffer(photo(1600, 1200, true).asJPEG(95))));
  const alpha = photo(1200, 1200, true);
  const masked = doc.addImage(new mupdf.Image(photo(1200, 1200), new mupdf.Image(alpha)));
  const body = [
    "BT /F1 18 Tf 72 740 Td (Site photos) Tj ET",
    "q 288 0 0 216 72 480 cm /Im1 Do Q",
    "q 144 0 0 108 72 340 cm /Im2 Do Q",
    "q 144 0 0 144 300 300 cm /Im3 Do Q",
  ].join("\n");
  const page = doc.addPage([0, 0, 612, 792], 0, { Font: { F1: font }, XObject: { Im1: big, Im2: jpg, Im3: masked } }, body);
  doc.insertPage(-1, page);
  // A thumbnail nobody needs.
  doc.findPage(0).put("Thumb", doc.addImage(new mupdf.Image(photo(100, 130))));
  return new Uint8Array(doc.saveToBuffer("compress").asUint8Array());
}

const imageSizes = (data: Uint8Array) => {
  const doc = mupdf.Document.openDocument(data, "pdf").asPDF()!;
  const xo = doc.findPage(0).get("Resources").get("XObject");
  const r: Record<string, [number, number, string]> = {};
  xo.forEach((v, k) => (r[k as string] = [v.get("Width").asNumber(), v.get("Height").asNumber(), String(v.get("Filter"))]));
  return { r, thumb: !doc.findPage(0).get("Thumb").isNull() };
};

test("compress: downsamples pictures to the preset's resolution and keeps the page looking the same", () => {
  const src = bigImagePdf();
  const { data, report } = compressPdf(src, { preset: "balanced" });
  assert.ok(report.after < report.before / 4, `${formatBytes(report.before)} -> ${formatBytes(report.after)}`);
  assert.equal(report.images, 3);
  const { r, thumb } = imageSizes(data);
  assert.deepEqual(r.Im1.slice(0, 2), [600, 450]); // 4 x 3 in at 150 dpi
  assert.equal(r.Im1[2], "/DCTDecode");
  assert.deepEqual(r.Im2.slice(0, 2), [300, 225]); // 2 x 1.5 in
  assert.deepEqual(r.Im3.slice(0, 2), [300, 300]);
  assert.equal(thumb, false);
  // The soft mask shrank with its picture.
  const doc = mupdf.Document.openDocument(data, "pdf").asPDF()!;
  assert.equal(doc.findPage(0).get("Resources", "XObject", "Im3", "SMask", "Width").asNumber(), 300);
  // Renders without errors and still shows the picture where it was.
  const pix = doc.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
  const px = pix.getPixels();
  const at = (x: number, y: number) => px[(y * pix.getWidth() + x) * 3];
  assert.notEqual(at(200, 792 - 600), 255);
});

test("compress: presets order by size, lossless leaves pictures alone", () => {
  const src = bigImagePdf();
  const sizes = (["lossless", "high", "balanced", "small"] as const).map((preset) => compressPdf(src, { preset }).report.after);
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2] && sizes[2] > sizes[3], sizes.join(" > "));
  const { r } = imageSizes(compressPdf(src, { preset: "lossless" }).data);
  assert.deepEqual(r.Im1.slice(0, 2), [2400, 1800]);
});

test("compress: never makes a file bigger, and leaves small pictures as they are", () => {
  const doc = new mupdf.PDFDocument();
  const img = doc.addImage(new mupdf.Image(photo(150, 150)));
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { XObject: { Im1: img } }, "q 144 0 0 144 72 72 cm /Im1 Do Q"));
  const src = new Uint8Array(doc.saveToBuffer("garbage=deduplicate,compress,objstms").asUint8Array());
  const { data, report } = compressPdf(src, { preset: "small" });
  assert.ok(report.after <= report.before);
  assert.equal(report.images, 0);
  assert.ok(data.length <= src.length);
});

test("compress: metadata removal is optional", () => {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, {}, ""));
  doc.setMetaData("info:Author", "Jane Engineer");
  const src = new Uint8Array(doc.saveToBuffer("").asUint8Array());
  const kept = mupdf.Document.openDocument(compressPdf(src, { preset: "lossless" }).data, "pdf");
  assert.equal(kept.getMetaData("info:Author"), "Jane Engineer");
  const gone = mupdf.Document.openDocument(compressPdf(src, { preset: "lossless", removeMetadata: true }).data, "pdf");
  assert.ok(!gone.getMetaData("info:Author"));
});

test("areaAverage: averages blocks", () => {
  const px = [0, 100, 200, 0, 100, 200, 50, 150, 250, 50, 150, 250]; // 2x2 RGB
  assert.deepEqual([...areaAverage(px, 2, 2, 6, 3, 1, 1)], [25, 125, 225]);
});

test("engine.compress: reports before/after and can apply to the open document with undo", () => {
  const e = new Engine();
  const src = bigImagePdf();
  const info = e.open(src, "photos.pdf");
  const r = e.compress(info.id, { preset: "small" });
  assert.equal(r.before, src.length);
  assert.ok(r.after < src.length / 4);
  assert.ok(r.data.length === r.after);
  e.applyCompressed(info.id, r.data);
  assert.ok(e.save(info.id).length < src.length / 4);
  e.undo(info.id);
  assert.ok(e.save(info.id).length > src.length / 2);
});

test("recipe: compress preset=balanced shrinks pictures and works with protect", async () => {
  const { runRecipe, parseStep } = await import("../src/engine/recipes");
  const src = bigImagePdf();
  const { outputs } = runRecipe(src, "photos.pdf", { name: "t", steps: [parseStep("compress preset=balanced"), parseStep("protect ownerPassword=x userPassword=y")] });
  assert.ok(outputs[0].data.length < src.length / 4);
  const doc = mupdf.Document.openDocument(outputs[0].data, "pdf").asPDF()!;
  assert.ok(doc.needsPassword() && doc.authenticatePassword("y"));
  assert.equal(doc.findPage(0).get("Resources", "XObject", "Im1", "Width").asNumber(), 600);
  assert.throws(() => runRecipe(src, "p.pdf", { name: "t", steps: [parseStep("compress preset=tiny")] }), /Unknown compress preset/);
});
