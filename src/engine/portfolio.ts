// PDF portfolios (collections): a cover page plus embedded files that Acrobat shows as a file list.
// Outlook's "Save as PDF" of an email thread makes these. Here we read the collection's columns,
// folders and per-file values so the app can show the files instead of the "open in Acrobat" cover.
import * as mupdf from "mupdf";
import { MIME } from "./navigation";

export interface PortfolioField {
  key: string;
  name: string;
  /** S text, D date, N number, F file name, Desc, ModDate, CreationDate, Size, CompressedSize. */
  type: string;
  order: number;
  visible: boolean;
}
export interface PortfolioFolder { id: number; name: string; parent: number | null }
export interface PortfolioValue { text: string; sort: string | number }
export interface PortfolioItem {
  /** Key in the EmbeddedFiles name tree (what getAttachment takes). */
  key: string;
  /** File name to show and save as. */
  name: string;
  folder: number | null;
  size: number | null;
  modified: string | null;
  created: string | null;
  description: string;
  pdf: boolean;
  /** Collection field values by field key. */
  values: Record<string, PortfolioValue>;
}
export interface Portfolio {
  /** Acrobat's initial view: details, tile, hidden (cover only) or custom (Flash/navigator). */
  view: "details" | "tile" | "hidden" | "custom";
  /** Key of the file Acrobat opens first, if set. */
  initial: string | null;
  fields: PortfolioField[];
  folders: PortfolioFolder[];
  rootFolder: number | null;
  items: PortfolioItem[];
  sort: { key: string; ascending: boolean }[];
}

const str = (o: mupdf.PDFObject) => (o.isString() ? o.asString() : o.isName() ? o.asName() : "");

/** "D:20260514093000-03'00'" → "2026-05-14 09:30" (local time as written in the file). */
export function pdfDate(s: string): string | null {
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(s.trim());
  if (!m) return null;
  return `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"}${m[4] ? ` ${m[4]}:${m[5] ?? "00"}` : ""}`;
}

function valueOf(o: mupdf.PDFObject, type: string): PortfolioValue | null {
  // Collection subitem: { D: data, P: prefix }
  if (o.isDictionary()) {
    const v = valueOf(o.get("D"), type);
    const p = str(o.get("P"));
    return v ? { text: p + v.text, sort: v.sort } : p ? { text: p, sort: p } : null;
  }
  if (o.isNumber()) return { text: String(o.asNumber()), sort: o.asNumber() };
  const s = str(o);
  if (!s) return null;
  if (type === "D") {
    const d = pdfDate(s);
    if (d) return { text: d, sort: d };
  }
  return { text: s, sort: s.toLowerCase() };
}

/** Folder id prefix on a name-tree key ("<3>report.pdf" → 3). */
function folderOf(key: string): number | null {
  const m = /^<(\d+)>/.exec(key);
  return m ? Number(m[1]) : null;
}

export function isPortfolio(doc: mupdf.PDFDocument): boolean {
  return doc.getTrailer().get("Root").get("Collection").isDictionary();
}

export function readPortfolio(doc: mupdf.PDFDocument): Portfolio | null {
  const coll = doc.getTrailer().get("Root").get("Collection");
  if (!coll.isDictionary()) return null;

  const fields: PortfolioField[] = [];
  const schema = coll.get("Schema");
  if (schema.isDictionary()) {
    schema.forEach((f, key) => {
      if (!f.isDictionary()) return;
      const k = String(key);
      if (k === "Type") return;
      const order = f.get("O");
      const vis = f.get("V");
      fields.push({ key: k, name: str(f.get("N")) || k, type: str(f.get("Subtype")) || "S", order: order.isNumber() ? order.asNumber() : 999, visible: vis.isBoolean() ? vis.asBoolean() : true });
    });
  }
  fields.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  const folders: PortfolioFolder[] = [];
  let rootFolder: number | null = null;
  const root = coll.get("Folders");
  if (root.isDictionary()) {
    const seen = new Set<number>();
    const walk = (f: mupdf.PDFObject, parent: number | null, depth: number) => {
      for (let n = f, guard = 0; n.isDictionary() && guard < 10000; n = n.get("Next"), guard++) {
        const idObj = n.get("ID");
        if (!idObj.isNumber()) continue;
        const id = idObj.asNumber();
        if (seen.has(id)) break; // loops in broken files
        seen.add(id);
        folders.push({ id, name: str(n.get("Name")) || `Folder ${id}`, parent });
        if (depth < 64) walk(n.get("Child"), id, depth + 1);
        if (parent === null) break; // the root folder has no siblings
      }
    };
    walk(root, null, 0);
    rootFolder = folders[0]?.id ?? null;
  }

  const files = doc.getEmbeddedFiles();
  const items = readAttachments(doc, fields, rootFolder);

  const sort: Portfolio["sort"] = [];
  const s = coll.get("Sort");
  if (s.isDictionary()) {
    const keys = s.get("S"), asc = s.get("A");
    const ks = keys.isArray() ? [...Array(keys.length).keys()].map((i) => str(keys.get(i))) : [str(keys)];
    ks.filter(Boolean).forEach((key, i) => {
      const a = asc.isArray() ? asc.get(i) : asc;
      sort.push({ key, ascending: a.isBoolean() ? a.asBoolean() : true });
    });
  }

  const v = str(coll.get("View"));
  const view = v === "T" ? "tile" : v === "H" ? "hidden" : v === "C" ? "custom" : "details";
  const d = str(coll.get("D"));
  return { view, initial: d && d in files ? d : null, fields, folders, rootFolder, items, sort };
}

/** Every embedded file with its display name, folder and collection values. */
export function readAttachments(doc: mupdf.PDFDocument, fields: PortfolioField[] = [], rootFolder: number | null = null): PortfolioItem[] {
  return Object.entries(doc.getEmbeddedFiles()).map(([key, spec]) => {
    const ef = spec.get("EF");
    const stream = ef.get("UF").isStream() ? ef.get("UF") : ef.get("F");
    const params = stream.get("Params");
    const sizeObj = params.get("Size");
    const dl = stream.get("DL");
    const size = sizeObj.isNumber() ? sizeObj.asNumber() : dl.isNumber() ? dl.asNumber() : null;
    const modified = pdfDate(str(params.get("ModDate")));
    const created = pdfDate(str(params.get("CreationDate")));
    const description = str(spec.get("Desc"));
    const stripped = key.replace(/^<\d+>/, "");
    const name = (str(spec.get("UF")) || str(spec.get("F")) || stripped).split(/[\\/]/).pop() || stripped || "file";
    const mime = str(stream.get("Subtype"));
    const pdf = /\.pdf$/i.test(name) || mime === "application/pdf" || mime === "application#2Fpdf";
    const prefixed = folderOf(key);
    const folder = prefixed ?? rootFolder;

    const values: Record<string, PortfolioValue> = {};
    const ci = spec.get("CI");
    const len = stream.isStream() ? stream.get("Length") : null;
    for (const f of fields) {
      let v: PortfolioValue | null = null;
      switch (f.type) {
        case "F": v = { text: name, sort: name.toLowerCase() }; break;
        case "Desc": v = description ? { text: description, sort: description.toLowerCase() } : null; break;
        case "ModDate": v = modified ? { text: modified, sort: modified } : null; break;
        case "CreationDate": v = created ? { text: created, sort: created } : null; break;
        case "Size": v = size !== null ? { text: String(size), sort: size } : null; break;
        case "CompressedSize": v = len?.isNumber() ? { text: String(len.asNumber()), sort: len.asNumber() } : null; break;
        default: v = ci.isDictionary() ? valueOf(ci.get(f.key), f.type) : null;
      }
      if (v) values[f.key] = v;
    }
    return { key, name, folder, size, modified, created, description, pdf, values };
  });
}

// ---------- Creating a portfolio ----------

export interface PortfolioInput {
  name: string;
  data: Uint8Array;
  /** Folder path inside the portfolio ("Drawings/Structural"), or "" for the top level. */
  folder?: string;
  description?: string;
  /** Last-modified time of the original file (ms since 1970), if known. */
  modified?: number;
}
export interface CreatePortfolioOptions {
  title: string;
  /** A PDF whose pages become the cover. Without one, a cover page listing the files is made. */
  cover?: Uint8Array | null;
}

const pdfDateOf = (t: Date) =>
  `D:${t.getUTCFullYear()}${[t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()].map((n) => String(n).padStart(2, "0")).join("")}Z`;

/** Text for a WinAnsi literal string: escape, and swap characters Helvetica can't show. */
const lit = (s: string) =>
  "(" + s.normalize("NFC").replace(/[^\x20-\x7e\xa0-\xff]/g, "?").replace(/[\\()]/g, "\\$&") + ")";

function coverPage(doc: mupdf.PDFDocument, title: string, files: PortfolioInput[]) {
  const W = 612, H = 792;
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const bold = doc.addSimpleFont(new mupdf.Font("Helvetica-Bold"), "Latin");
  const fit = (s: string, max: number) => (s.length > max ? s.slice(0, max - 3) + "..." : s);
  const ops: string[] = [];
  // Title band
  ops.push("0.02 0.78 0.95 rg 0 742 612 50 re f");
  ops.push(`BT /F2 20 Tf 0.05 0.05 0.05 rg 54 760 Td ${lit(fit(title, 48))} Tj ET`);
  ops.push(`BT /F1 11 Tf 0.35 0.35 0.35 rg 54 712 Td ${lit(`PDF portfolio of ${files.length} file${files.length === 1 ? "" : "s"}`)} Tj ET`);
  ops.push(`BT /F1 9 Tf 0.45 0.45 0.45 rg 54 696 Td ${lit("Open the attached files in the file list (HDS or Adobe Acrobat), or the Attachments panel of other viewers.")} Tj ET`);
  let y = 664;
  const max = 44;
  let lastFolder: string | null = null;
  let shown = 0;
  for (const f of files) {
    if (shown >= max || y < 70) break;
    const folder = f.folder?.trim() ?? "";
    if (folder !== lastFolder && folder) {
      ops.push(`BT /F2 10 Tf 0.1 0.1 0.1 rg 54 ${y} Td ${lit(fit(folder, 80))} Tj ET`);
      y -= 15;
    }
    lastFolder = folder;
    ops.push(`BT /F1 10 Tf 0.1 0.1 0.1 rg ${folder ? 70 : 54} ${y} Td ${lit(fit(f.name, folder ? 78 : 82))} Tj ET`);
    ops.push(`BT /F1 9 Tf 0.45 0.45 0.45 rg 500 ${y} Td ${lit(sizeText(f.data.length))} Tj ET`);
    y -= 14;
    shown++;
  }
  if (shown < files.length) ops.push(`BT /F1 10 Tf 0.45 0.45 0.45 rg 54 ${y - 4} Td ${lit(`... and ${files.length - shown} more`)} Tj ET`);
  doc.insertPage(-1, doc.addPage([0, 0, W, H], 0, { Font: { F1: font, F2: bold } }, ops.join("\n")));
}
const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/**
 * Build a PDF portfolio (collection) that Acrobat and HDS open as a file list: a cover page, the files embedded
 * in order, optional folders (Acrobat 9+ folder structure), and Name/Description/Modified/Size columns.
 */
export function createPortfolio(files: PortfolioInput[], o: CreatePortfolioOptions): Uint8Array {
  if (!files.length) throw new Error("Add at least one file");
  let doc: mupdf.PDFDocument;
  if (o.cover) {
    const d = mupdf.Document.openDocument(o.cover, "application/pdf").asPDF();
    if (!d || d.needsPassword()) throw new Error("The cover must be a PDF without a password");
    doc = d;
    doc.getTrailer().get("Root").delete("Collection");
    const names = doc.getTrailer().get("Root").get("Names");
    if (names.isDictionary()) names.delete("EmbeddedFiles"); // start the file list clean
  } else {
    doc = new mupdf.PDFDocument();
    coverPage(doc, o.title, files);
  }
  const root = doc.getTrailer().get("Root");
  const now = new Date();

  // Folders: one per distinct path, children linked by Child/Next.
  type F = { id: number; obj: mupdf.PDFObject; kids: Map<string, F>; last: mupdf.PDFObject | null };
  const usesFolders = files.some((f) => f.folder?.trim());
  let nextId = 1;
  const mkFolder = (name: string, parent: F | null): F => {
    const obj = doc.addObject(doc.newDictionary());
    obj.put("Type", doc.newName("Folder"));
    obj.put("ID", doc.newInteger(parent ? nextId++ : 0));
    obj.put("Name", doc.newString(name));
    obj.put("CreationDate", doc.newString(pdfDateOf(now)));
    obj.put("ModDate", doc.newString(pdfDateOf(now)));
    const f: F = { id: obj.get("ID").asNumber(), obj, kids: new Map(), last: null };
    if (parent) {
      obj.put("Parent", parent.obj);
      if (parent.last) parent.last.put("Next", obj);
      else parent.obj.put("Child", obj);
      parent.last = obj;
    }
    return f;
  };
  const top = usesFolders ? mkFolder(o.title || "Portfolio", null) : null;
  const folderFor = (path: string): F | null => {
    if (!top) return null;
    let cur = top;
    for (const part of path.split(/[\\/]/).map((s) => s.trim()).filter(Boolean)) {
      const key = part.toLowerCase();
      let k = cur.kids.get(key);
      if (!k) cur.kids.set(key, (k = mkFolder(part, cur)));
      cur = k;
    }
    return cur;
  };

  const used = new Set<string>();
  files.forEach((f, i) => {
    const folder = folderFor(f.folder ?? "");
    const prefix = folder && folder !== top ? `<${folder.id}>` : "";
    let name = f.name.split(/[\\/]/).pop() || `File ${i + 1}`;
    for (let n = 2; used.has((prefix + name).toLowerCase()); n++) name = f.name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
    used.add((prefix + name).toLowerCase());
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    const mod = new Date(f.modified ?? now.getTime());

    const params = doc.newDictionary();
    params.put("Size", doc.newInteger(f.data.length));
    params.put("CreationDate", doc.newString(pdfDateOf(now)));
    params.put("ModDate", doc.newString(pdfDateOf(mod)));
    const sd = doc.newDictionary();
    sd.put("Type", doc.newName("EmbeddedFile"));
    sd.put("Subtype", doc.newName(MIME[ext] ?? "application/octet-stream"));
    sd.put("Params", params);
    const ef = doc.newDictionary();
    const stream = doc.addStream(f.data, sd);
    ef.put("F", stream);
    ef.put("UF", stream);
    const spec = doc.newDictionary();
    spec.put("Type", doc.newName("Filespec"));
    spec.put("F", doc.newString(name));
    spec.put("UF", doc.newString(name));
    spec.put("EF", ef);
    if (f.description) spec.put("Desc", doc.newString(f.description));
    const ci = doc.newDictionary();
    ci.put("Type", doc.newName("CollectionItem"));
    ci.put("Order", doc.newInteger(i + 1));
    spec.put("CI", ci);
    doc.insertEmbeddedFile(prefix + name, doc.addObject(spec));
  });

  const field = (name: string, sub: string, order: number, visible = true) => {
    const fd = doc.newDictionary();
    fd.put("Type", doc.newName("CollectionField"));
    fd.put("Subtype", doc.newName(sub));
    fd.put("N", doc.newString(name));
    fd.put("O", doc.newInteger(order));
    fd.put("V", doc.newBoolean(visible));
    return fd;
  };
  const schema = doc.newDictionary();
  schema.put("Type", doc.newName("CollectionSchema"));
  schema.put("FileName", field("Name", "F", 0));
  schema.put("Description", field("Description", "Desc", 1));
  schema.put("Modified", field("Modified", "ModDate", 2));
  schema.put("Size", field("Size", "Size", 3));
  schema.put("Order", field("Order", "N", 4, false));
  const sort = doc.newDictionary();
  sort.put("Type", doc.newName("CollectionSort"));
  sort.put("S", doc.newName("Order"));
  sort.put("A", doc.newBoolean(true));
  const coll = doc.newDictionary();
  coll.put("Type", doc.newName("Collection"));
  coll.put("Schema", schema);
  coll.put("Sort", sort);
  coll.put("View", doc.newName("D"));
  if (top) {
    const free = doc.newArray();
    free.push(doc.newInteger(nextId));
    free.push(doc.newInteger(2147483647));
    top.obj.put("Free", free);
    coll.put("Folders", top.obj);
    // Folders are an Adobe extension to PDF 1.7 (Acrobat 9 and later).
    const adbe = doc.newDictionary();
    adbe.put("BaseVersion", doc.newName("1.7"));
    adbe.put("ExtensionLevel", doc.newInteger(3));
    const ext = doc.newDictionary();
    ext.put("ADBE", adbe);
    root.put("Extensions", ext);
  }
  root.put("Collection", coll);
  root.put("PageMode", doc.newName("UseAttachments")); // other viewers open their attachments panel
  if (o.title) doc.setMetaData("info:Title", o.title);
  return new Uint8Array(doc.saveToBuffer("garbage,compress").asUint8Array());
}
