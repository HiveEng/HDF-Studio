import { test } from "node:test";
import assert from "node:assert/strict";
import * as mupdf from "mupdf";
import { Engine } from "../src/engine/core";
import { makeSamplePdf } from "./fixtures";

// 1x1 red PNG
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

function stamps(data: Uint8Array) {
  const doc = mupdf.Document.openDocument(data, "pdf").asPDF()!;
  const page = doc.loadPage(0) as mupdf.PDFPage;
  return page.getAnnotations().filter((a) => a.getType() === "Stamp").map((a) => {
    const o = a.getObject();
    return { name: o.get("Name").isName() ? o.get("Name").asName() : "", field: o.get("HDSField").isString() ? o.get("HDSField").asString() : "", rect: Array.from(a.getRect()) };
  });
}

const signed = () => {
  const e = new Engine();
  const { id } = e.open(makeSamplePdf(1));
  e.addField(id, 0, { type: "signature", name: "Sig", rect: [100, 600, 300, 640] });
  const f = () => e.fields(id).find((x) => x.name === "Sig")!;
  return { e, id, f };
};

test("signature pictures are never named as a rubber stamp (no red DRAFT on redraw)", () => {
  const { e, id } = signed();
  e.placeImage(id, 0, [300, 600, 450, 650], PNG);
  const s = stamps(e.save(id));
  assert.equal(s.length, 1);
  assert.equal(s[0].name, "HDSImage");
});

test("signing a field marks it signed, replaces, and removes", () => {
  const { e, id, f } = signed();
  assert.equal(f().value, "");
  e.placeImage(id, 0, [140, 605, 260, 635], PNG, "Signed", { name: "Sig", rect: f().rect });
  assert.equal(f().value, "stamped");
  e.placeImage(id, 0, [140, 605, 260, 635], PNG, "Signed", { name: "Sig", rect: f().rect });
  assert.equal(stamps(e.save(id)).length, 1, "signing again replaces the old picture");
  assert.equal(stamps(e.save(id))[0].field, "Sig");
  assert.equal(e.clearFieldSignature(id, 0, "Sig", f().rect), 1);
  assert.equal(f().value, "");
  e.undo(id);
  assert.equal(f().value, "stamped");
});

test("moving or renaming a signature field carries its signature along", () => {
  const { e, id, f } = signed();
  e.placeImage(id, 0, [140, 605, 260, 635], PNG, "Signed", { name: "Sig", rect: f().rect });
  e.setFieldRects(id, [{ page: 0, key: f().key, rect: [100, 300, 300, 340] }]);
  const [s] = stamps(e.save(id));
  const cy = (s.rect[1] + s.rect[3]) / 2;
  assert.ok(Math.abs(cy - 320) < 2, `stamp centre y ${cy}`);
  assert.ok(Math.abs((s.rect[0] + s.rect[2]) / 2 - 200) < 2);
  e.updateField(id, 0, f().key, { name: "Owner" });
  assert.equal(stamps(e.save(id))[0].field, "Owner");
  assert.equal(e.fields(id)[0].value, "stamped");
});
