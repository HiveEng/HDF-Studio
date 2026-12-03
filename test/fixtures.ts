// Generates small sample PDFs for tests and manual QA.
import * as mupdf from "mupdf";

export function makeSamplePdf(pages = 3, label = "Sample"): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  for (let i = 0; i < pages; i++) {
    const resources = { Font: { F1: font } };
    const lines = [`${label} page ${i + 1}`, "The quick brown fox jumps over the lazy dog.", `Invoice number QX-${1000 + i}`];
    const body = lines.map((t, j) => `BT /F1 ${j ? 14 : 24} Tf 72 ${720 - j * 40} Td (${t}) Tj ET`).join("\n");
    const page = doc.addPage([0, 0, 612, 792], 0, resources, body);
    doc.insertPage(-1, page);
  }
  const outline = doc.outlineIterator();
  for (let i = 0; i < pages; i++) {
    outline.insert({ title: `Chapter ${i + 1}`, uri: doc.formatLinkURI({ page: i, type: "Fit" } as never), open: true });
  }
  const buf = doc.saveToBuffer("compress");
  return new Uint8Array(buf.asUint8Array());
}

/** A one-page form: text fields (name, email), a checkbox (agree), a combo box (country), a radio group (size). */
export function makeFormPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const content = [
    "BT /F1 12 Tf 72 720 Td (Name) Tj ET",
    "BT /F1 12 Tf 72 680 Td (Email) Tj ET",
    "BT /F1 12 Tf 72 640 Td (I agree) Tj ET",
    "BT /F1 12 Tf 72 600 Td (Country) Tj ET",
    "BT /F1 12 Tf 72 560 Td (Size: S / M / L) Tj ET",
  ].join("\n");
  const pageObj = doc.addPage([0, 0, 612, 792], 0, { Font: { F1: helv } }, content);
  doc.insertPage(-1, pageObj);
  const page = doc.findPage(0);
  const annots = doc.newArray();
  const fields = doc.newArray();
  const base = (rect: number[]) => {
    const d = doc.newDictionary();
    d.put("Type", doc.newName("Annot"));
    d.put("Subtype", doc.newName("Widget"));
    const r = doc.newArray();
    rect.forEach((v) => r.push(v));
    d.put("Rect", r);
    d.put("F", 4);
    d.put("P", page);
    d.put("DA", doc.newString("/Helv 11 Tf 0 g"));
    return d;
  };
  const onOff = (on: string) => {
    const n = doc.newDictionary();
    n.put(on, doc.addStream("q 0 0 1 rg 2 2 10 10 re f Q", { BBox: [0, 0, 14, 14], Subtype: doc.newName("Form") } as never));
    n.put("Off", doc.addStream("", { BBox: [0, 0, 14, 14], Subtype: doc.newName("Form") } as never));
    const ap = doc.newDictionary();
    ap.put("N", n);
    return ap;
  };
  const add = (d: mupdf.PDFObject, isField = true) => {
    const ref = doc.addObject(d);
    annots.push(ref);
    if (isField) fields.push(ref);
    return ref;
  };
  for (const [name, y] of [["name", 715], ["email", 675]] as const) {
    const d = base([160, y - 4, 400, y + 14]);
    d.put("FT", doc.newName("Tx"));
    d.put("T", doc.newString(name));
    add(d);
  }
  const cb = base([160, 636, 174, 650]);
  cb.put("FT", doc.newName("Btn"));
  cb.put("T", doc.newString("agree"));
  cb.put("V", doc.newName("Off"));
  cb.put("AS", doc.newName("Off"));
  cb.put("AP", onOff("Yes"));
  add(cb);
  const ch = base([160, 596, 300, 614]);
  ch.put("FT", doc.newName("Ch"));
  ch.put("T", doc.newString("country"));
  ch.put("Ff", 1 << 17);
  const opts = doc.newArray();
  for (const c of ["Canada", "Ireland", "United States"]) opts.push(doc.newString(c));
  ch.put("Opt", opts);
  add(ch);
  const radio = doc.newDictionary();
  radio.put("FT", doc.newName("Btn"));
  radio.put("T", doc.newString("size"));
  radio.put("Ff", (1 << 15) | (1 << 14));
  radio.put("V", doc.newName("Off"));
  const kids = doc.newArray();
  const radioRef = doc.addObject(radio);
  ["S", "M", "L"].forEach((s, i) => {
    const w = base([180 + i * 30, 556, 194 + i * 30, 570]);
    w.put("Parent", radioRef);
    w.put("AS", doc.newName("Off"));
    w.put("AP", onOff(s));
    kids.push(add(w, false));
  });
  radio.put("Kids", kids);
  fields.push(radioRef);
  page.put("Annots", annots);
  const form = doc.newDictionary();
  form.put("Fields", fields);
  form.put("DA", doc.newString("/Helv 11 Tf 0 g"));
  const dr = doc.newDictionary();
  const fonts = doc.newDictionary();
  fonts.put("Helv", helv);
  dr.put("Font", fonts);
  form.put("DR", dr);
  doc.getTrailer().get("Root").put("AcroForm", form);
  return new Uint8Array(doc.saveToBuffer("").asUint8Array());
}

/**
 * A Word-style table: a blue header row and pale-blue banded rows, each cell its own
 * filled rectangle meeting its neighbour on a fractional coordinate, with no borders.
 */
export function makeShadedTablePdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const cols = [72.35, 180.6, 360.85, 540.1];
  const rows: { y: number; h: number; fill?: string; text: string[] }[] = [
    { y: 700.4, h: 24.3, fill: "0 0.67 0.93", text: ["Date", "Grantor", "Grantee"] },
    { y: 676.1, h: 24.3, text: ["", "Site PID 25073602", ""] },
    { y: 651.8, h: 24.3, fill: "0.89 0.97 1", text: ["November 27, 1973", "William P. Beed", "Roy W. Smith"] },
    { y: 627.5, h: 24.3, text: ["September 24, 1980", "W. Roy Smith", "Peter Van de Wiel"] },
    { y: 603.2, h: 24.3, fill: "0.89 0.97 1", text: ["October 28, 1988", "Peter Van de Weil", "Donald R. Rogers"] },
  ];
  const ops: string[] = [];
  for (const r of rows) {
    if (r.fill) for (let c = 0; c < 3; c++) ops.push(`${r.fill} rg ${cols[c]} ${r.y} ${cols[c + 1] - cols[c]} ${r.h} re f`);
    r.text.forEach((t, c) => t && ops.push(`0 g BT /F1 9 Tf ${cols[c] + 8} ${r.y + 8} Td (${t}) Tj ET`));
  }
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { Font: { F1: font } }, ops.join("\n")));
  return new Uint8Array(doc.saveToBuffer("compress").asUint8Array());
}

/**
 * A PDF portfolio like Outlook's "Save as PDF" of an email: an "open in Acrobat" cover page, a /Collection
 * with From/Received columns, a sub-folder, two email PDFs and a spreadsheet attachment.
 */
export function makePortfolioPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const cover = "BT /F1 18 Tf 72 500 Td (For the best experience, open this PDF portfolio in Acrobat X or later.) Tj ET";
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { Font: { F1: font } }, cover));
  const add = (key: string, name: string, data: Uint8Array, ci: Record<string, string>, desc = "") => {
    const params = doc.newDictionary();
    params.put("Size", doc.newInteger(data.length));
    params.put("ModDate", doc.newString("D:20260514093000-04'00'"));
    const sd = doc.newDictionary();
    sd.put("Type", doc.newName("EmbeddedFile"));
    sd.put("Params", params);
    if (name.endsWith(".pdf")) sd.put("Subtype", doc.newName("application/pdf"));
    const ef = doc.newDictionary();
    ef.put("F", doc.addStream(data, sd));
    const spec = doc.newDictionary();
    spec.put("Type", doc.newName("Filespec"));
    spec.put("F", doc.newString(name));
    spec.put("UF", doc.newString(name));
    spec.put("EF", ef);
    if (desc) spec.put("Desc", doc.newString(desc));
    const cid = doc.newDictionary();
    for (const [k, v] of Object.entries(ci)) cid.put(k, doc.newString(v));
    spec.put("CI", cid);
    doc.insertEmbeddedFile(key, doc.addObject(spec));
  };
  add("<1>0001 Open Records Request.pdf", "0001 Open Records Request.pdf", makeSamplePdf(2, "Open records request"), { From: "City Clerk", Received: "D:20260512141500" }, "Email");
  add("<1>0002 RE Open Records Request.pdf", "0002 RE Open Records Request.pdf", makeSamplePdf(1, "Reply"), { From: "Sean O'Brien", Received: "D:20260513091000" }, "Email");
  add("<2>Fee schedule.csv", "Fee schedule.csv", new TextEncoder().encode("item,fee\ncopies,0.25\n"), { From: "City Clerk", Received: "D:20260512141500" }, "Attachment");
  const field = (name: string, sub: string, o: number) => {
    const f = doc.newDictionary();
    f.put("Type", doc.newName("CollectionField"));
    f.put("Subtype", doc.newName(sub));
    f.put("N", doc.newString(name));
    f.put("O", doc.newInteger(o));
    return f;
  };
  const schema = doc.newDictionary();
  schema.put("Type", doc.newName("CollectionSchema"));
  schema.put("File", field("Name", "F", 0));
  schema.put("From", field("From", "S", 1));
  schema.put("Received", field("Received", "D", 2));
  schema.put("Size", field("Size", "Size", 3));
  const rootF = doc.addObject(doc.newDictionary());
  rootF.put("Type", doc.newName("Folder"));
  rootF.put("ID", doc.newInteger(1));
  rootF.put("Name", doc.newString("Fw_ City Open Records Request"));
  const sub = doc.addObject(doc.newDictionary());
  sub.put("Type", doc.newName("Folder"));
  sub.put("ID", doc.newInteger(2));
  sub.put("Name", doc.newString("Attachments"));
  sub.put("Parent", rootF);
  rootF.put("Child", sub);
  const sort = doc.newDictionary();
  sort.put("S", doc.newName("Received"));
  sort.put("A", doc.newBoolean(true));
  const coll = doc.newDictionary();
  coll.put("Type", doc.newName("Collection"));
  coll.put("Schema", schema);
  coll.put("View", doc.newName("D"));
  coll.put("Folders", rootF);
  coll.put("Sort", sort);
  doc.getTrailer().get("Root").put("Collection", coll);
  return new Uint8Array(doc.saveToBuffer("compress").asUint8Array());
}
