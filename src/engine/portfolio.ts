// PDF portfolios (collections): a cover page plus embedded files that Acrobat shows as a file list.
// Outlook's "Save as PDF" of an email thread makes these. Here we read the collection's columns,
// folders and per-file values so the app can show the files instead of the "open in Acrobat" cover.
import * as mupdf from "mupdf";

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
