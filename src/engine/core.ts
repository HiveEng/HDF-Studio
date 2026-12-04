// Engine core: thin, UI-agnostic wrapper over MuPDF (mupdf.js, AGPL-3.0).
// Runs in a Web Worker in the app and directly in Node for the CLI and tests.
import { readPortfolio, createPortfolio, type Portfolio, type PortfolioInput, type CreatePortfolioOptions } from "./portfolio";
import * as scale from "./scale";
import * as overlay from "./overlay";
import * as nav from "./navigation";
import * as snap from "./snap";
import * as office from "./officeexport";
import * as mlist from "./markuplist";
import type { Scale } from "./measure";
import type { Xf } from "./xform";
import * as mupdf from "mupdf";
import { runRecipe, type Recipe } from "./recipes";
import { safeName } from "./util";
import * as annots from "./annotations";
import type { AnnotSpec, AnnotInfo, Pt, RGB } from "./annotations";
import * as redact from "./redact";
import * as forms from "./forms";
import * as design from "./formdesign";
import * as digisign from "./digisign";
import * as tsa from "./tsa";
import * as autotag from "./autotag";
import * as edit from "./edit";
import * as ocr from "./ocr";
import * as scanclean from "./scanclean";
import * as imageexport from "./imageexport";
import * as cmp from "./compare";
import * as check from "./check";
import { srgbIcc } from "./icc";
import * as convert from "./convert";
import * as compress from "./compress";
export { safeName };

export interface OutlineNode {
  title: string;
  page: number | null;
  children: OutlineNode[];
}

export interface DocInfo {
  id: number;
  pageCount: number;
  /** Page sizes in PDF points (unscaled), [width, height]. */
  pageSizes: [number, number][];
  title: string | null;
  outline: OutlineNode[];
  needsPassword: boolean;
}

export interface RenderResult {
  width: number;
  height: number;
  /** RGBA pixels. */
  pixels: Uint8ClampedArray;
}

/** A hit is a list of quads (one per line the match spans), in PDF points. */
export type SearchHit = { page: number; quads: number[][]; snippet: string };

export class Engine {
  private docs = new Map<number, mupdf.Document>();
  /** Bytes as opened, for signature validation (signatures cover the file as it was signed). */
  private originals = new Map<number, Uint8Array>();
  private passwords = new Map<number, string>();
  private nextId = 1;

  open(data: Uint8Array, nameHint = "file.pdf"): DocInfo {
    const magic = nameHint.toLowerCase().split(".").pop() || "pdf";
    const doc = mupdf.Document.openDocument(data, magic);
    try {
      doc.asPDF()?.enableJournal(); // MuPDF's own undo/redo history
    } catch { /* non-PDF documents have no journal */ }
    const id = this.nextId++;
    this.docs.set(id, doc);
    this.originals.set(id, data);
    this.segmentStart.set(id, data);
    if (doc.needsPassword()) {
      return { id, pageCount: 0, pageSizes: [], title: null, outline: [], needsPassword: true };
    }
    return this.info(id);
  }

  unlock(id: number, password: string): DocInfo | null {
    const doc = this.get(id);
    if (!doc.authenticatePassword(password)) return null;
    this.passwords.set(id, password);
    return this.info(id);
  }

  info(id: number): DocInfo {
    this.dropTextCache(id); // info() is called after every structural change
    const doc = this.get(id);
    const pageCount = doc.countPages();
    const pageSizes: [number, number][] = [];
    for (let i = 0; i < pageCount; i++) {
      const page = doc.loadPage(i);
      const [x0, y0, x1, y1] = page.getBounds();
      pageSizes.push([x1 - x0, y1 - y0]);
      page.destroy();
    }
    let outline: OutlineNode[] = [];
    try {
      outline = convertOutline(doc.loadOutline() ?? []);
    } catch {
      /* some files have broken outlines; ignore */
    }
    return {
      id,
      pageCount,
      pageSizes,
      title: doc.getMetaData("info:Title") || null,
      outline,
      needsPassword: false,
    };
  }

  render(id: number, pageIndex: number, scale: number): RenderResult {
    const page = this.get(id).loadPage(pageIndex);
    try {
      // Render onto opaque white paper, as Adobe does. A transparent pixmap comes back
      // premultiplied, but canvas ImageData expects straight alpha, so every
      // anti-aliased edge (table cell shading, text) showed up as a dark seam.
      const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
      try {
        return { width: pix.getWidth(), height: pix.getHeight(), pixels: rgbToRgba(pix.getPixels()) };
      } finally {
        pix.destroy();
      }
    } finally {
      page.destroy();
    }
  }

  /** Drawing scale of a page (set here, or by CAD / another PDF app), if any. */
  pageScale(id: number, pageIndex: number) {
    return scale.getPageScale(this.pdf(id), pageIndex);
  }

  setPageScale(id: number, pages: number[], s: Scale | null) {
    this.op(id, s ? "Set scale" : "Clear scale", () => scale.setPageScale(this.pdf(id), pages, s));
  }

  /** A page as PNG for printing. `markups` false leaves out comments and form fields. Large sheets are capped near 60 megapixels. */
  printImage(id: number, pageIndex: number, dpi: number, markups = true): { png: Uint8Array; dpi: number } {
    const page = this.get(id).loadPage(pageIndex);
    try {
      const [, , w, h] = page.getBounds();
      const want = dpi / 72;
      const scale = Math.min(want, Math.sqrt(60e6 / Math.max(1, w * h)));
      const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, markups);
      try {
        return { png: new Uint8Array(pix.asPNG()), dpi: Math.round(scale * 72) };
      } finally {
        pix.destroy();
      }
    } finally {
      page.destroy();
    }
  }

  /** Full-document search. Case-insensitive (MuPDF default). */
  search(id: number, needle: string): SearchHit[] {
    if (!needle) return [];
    const doc = this.get(id);
    const hits: SearchHit[] = [];
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      const page = doc.loadPage(i);
      try {
        const found = page.search(needle, "ignore-case,ignore-diacritics");
        if (!found.length) continue;
        const snippets = snippetsFor(page, needle);
        found.forEach((hit, k) => hits.push({ page: i, quads: hit.map((q) => Array.from(q)), snippet: snippets[k] ?? "" }));
      } finally {
        page.destroy();
      }
    }
    return hits;
  }

  pageText(id: number, pageIndex: number): string {
    const page = this.get(id).loadPage(pageIndex);
    try {
      const st = page.toStructuredText("preserve-whitespace");
      try {
        return st.asText();
      } finally {
        st.destroy();
      }
    } finally {
      page.destroy();
    }
  }

  /**
   * Serialize the document. MuPDF's undo journal can't roll back across a save, so the live document
   * is swapped for a fresh copy of the saved state; earlier history is kept as a whole-state checkpoint.
   */
  save(id: number, options = "garbage,compress"): Uint8Array {
    const doc = this.get(id).asPDF();
    if (!doc) throw new Error("Only PDF documents can be saved");
    const write = (d: mupdf.PDFDocument, o: string) => {
      const buf = d.saveToBuffer(o);
      try {
        return new Uint8Array(buf.asUint8Array());
      } finally {
        buf.destroy();
      }
    };
    const incremental = /incremental/.test(options);
    const changed = doc.canUndo() || doc.canRedo();
    // Plain write keeps object numbers stable, so open comments/fields keep their identities.
    const raw = write(doc, incremental ? "incremental" : "");
    if (changed) {
      this.pushCheckpoint(id, this.segmentStart.get(id) ?? raw, "undo");
      this.checkpoints.redo.delete(id);
      this.swapIn(id, raw);
    }
    if (incremental || options === "") return raw;
    const tmp = this.reopen(id, raw);
    try {
      return write(tmp, options);
    } finally {
      tmp.destroy();
    }
  }

  private checkpoints = { undo: new Map<number, Uint8Array[]>(), redo: new Map<number, Uint8Array[]>() };
  private segmentStart = new Map<number, Uint8Array>();

  private pushCheckpoint(id: number, data: Uint8Array, which: "undo" | "redo") {
    const m = this.checkpoints[which];
    const list = m.get(id) ?? [];
    list.push(data);
    if (list.length > 20) list.shift();
    m.set(id, list);
  }

  private reopen(id: number, data: Uint8Array): mupdf.PDFDocument {
    const d = mupdf.Document.openDocument(data, "pdf").asPDF()!;
    const pw = this.passwords.get(id);
    if (d.needsPassword() && pw) d.authenticatePassword(pw);
    return d;
  }

  /** Make `data` the live document for `id`, with a fresh undo journal. */
  private swapIn(id: number, data: Uint8Array) {
    const fresh = this.reopen(id, data);
    fresh.enableJournal();
    this.get(id).destroy();
    this.docs.set(id, fresh);
    this.segmentStart.set(id, data);
    this.dropTextCache(id);
  }



  // ---------- Organize & combine (mutating ops return fresh DocInfo) ----------

  /** Keep/reorder/duplicate pages: `order` lists 0-based source pages in their new order. */
  rearrange(id: number, order: number[]): DocInfo {
    return this.op(id, "Reorder pages", () => {
      if (!order.length) throw new Error("A document needs at least one page");
      const labels = this.labelEntries(id);
      const doc = this.pdf(id);
      doc.rearrangePages(order);
      // Rearranging drops the page labels; keep the numbering scheme by position (like Acrobat).
      if (labels.length) {
        doc.getTrailer().get("Root").delete("PageLabels");
        for (const e of labels) if (e.index < order.length) doc.setPageLabels(e.index, e.style, e.prefix, e.start);
      }
      return this.info(id);
    });
  }

  deletePages(id: number, pages: number[]): DocInfo {
    return this.op(id, "Delete pages", () => {
      const drop = new Set(pages);
      const n = this.get(id).countPages();
      return this.rearrange(id, [...Array(n).keys()].filter((i) => !drop.has(i)));
    });
  }

  /** Move `pages` (in their current order) so they start at position `to` of the result. */
  movePages(id: number, pages: number[], to: number): DocInfo {
    return this.op(id, "Move pages", () => {
      const moving = new Set(pages);
      const n = this.get(id).countPages();
      const rest = [...Array(n).keys()].filter((i) => !moving.has(i));
      const sorted = [...moving].sort((a, b) => a - b);
      const before = [...Array(Math.min(to, n)).keys()].filter((i) => !moving.has(i)).length;
      rest.splice(before, 0, ...sorted);
      return this.rearrange(id, rest);
    });
  }

  reversePages(id: number): DocInfo {
    return this.op(id, "Reverse pages", () => {
      const n = this.get(id).countPages();
      return this.rearrange(id, [...Array(n).keys()].reverse());
    });
  }

  /** Rotate pages by a multiple of 90 degrees (clockwise). */
  rotatePages(id: number, pages: number[], degrees: number): DocInfo {
    return this.op(id, "Rotate pages", () => {
      const doc = this.pdf(id);
      for (const i of pages) {
        const obj = doc.findPage(i);
        const cur = obj.getInheritable("Rotate");
        const now = cur.isNull() ? 0 : cur.asNumber();
        obj.put("Rotate", (((now + degrees) % 360) + 360) % 360);
      }
      return this.info(id);
    });
  }

  /** Insert a blank page at `at` (0-based), sized like page `likePage` or US Letter. */
  insertBlank(id: number, at: number, likePage?: number): DocInfo {
    return this.op(id, "Insert blank page", () => {
      const doc = this.pdf(id);
      let box: [number, number, number, number] = [0, 0, 612, 792];
      if (likePage !== undefined && likePage < doc.countPages()) {
        const p = doc.loadPage(likePage);
        box = p.getBounds() as typeof box;
        p.destroy();
      }
      doc.insertPage(at, doc.addPage(box, 0, {}, ""));
      return this.info(id);
    });
  }

  /** Copy pages from another open document into this one at position `at` (-1 = end). */
  insertFrom(id: number, at: number, srcId: number, pages?: number[]): DocInfo {
    return this.op(id, "Insert pages", () => {
      const dst = this.pdf(id);
      const src = this.pdf(srcId);
      const list = pages ?? [...Array(src.countPages()).keys()];
      const labels = this.labelEntries(id);
      const map = dst.newGraftMap();
      const start = at < 0 ? dst.countPages() : at;
      let pos = start;
      for (const p of list) map.graftPage(pos++, src, p);
      // Grafting adds page-label entries of its own (restarting the numbering at the new pages).
      // Put the labels back as they were, shifted past the inserted pages.
      const root = dst.getTrailer().get("Root");
      if (root.get("PageLabels").isDictionary() || labels.length) {
        root.delete("PageLabels");
        for (const e of labels) dst.setPageLabels(e.index >= start && e.index > 0 ? e.index + list.length : e.index, e.style, e.prefix, e.start);
      }
      return this.info(id);
    });
  }

  /** Replace `pages` (sorted) with pages copied from another open document, as one undo step. */
  replacePages(id: number, pages: number[], srcId: number, srcPages?: number[]): DocInfo {
    return this.op(id, "Replace pages", () => {
      const sorted = [...pages].sort((a, b) => a - b);
      const list = srcPages ?? [...Array(this.get(srcId).countPages()).keys()];
      this.insertFrom(id, sorted[0], srcId, list);
      return this.deletePages(id, sorted.map((p) => p + list.length));
    });
  }

  /** Page labels ("i", "A-1"…) when the document defines any, else an empty list (plain numbers). */
  pageLabels(id: number): string[] {
    if (!this.labelEntries(id).length) return [];
    const doc = this.get(id);
    return Array.from({ length: doc.countPages() }, (_, i) => {
      const p = doc.loadPage(i);
      const l = p.getLabel();
      p.destroy();
      return l;
    });
  }

  /**
   * Label pages from..to (0-based, inclusive): style D (1, 2, 3), r / R (roman), a / A (letters) or ""
   * (prefix only), with a prefix and a starting number. Pages before and after keep their labels.
   * `style: null` removes every label from the document.
   */
  setPageLabels(id: number, from: number, to: number, style: string | null, prefix = "", start = 1): DocInfo {
    return this.op(id, "Page labels", () => {
      const doc = this.pdf(id);
      const n = doc.countPages();
      const old = this.labelEntries(id);
      let next = style === null ? [] : [...old];
      if (style !== null) {
        const governing = (i: number) => [...next].reverse().find((e) => e.index <= i);
        if (to + 1 < n && !next.some((e) => e.index === to + 1)) {
          const g = governing(to + 1);
          next.push(g ? { ...g, index: to + 1, start: g.start + (to + 1 - g.index) } : { index: to + 1, style: "D", prefix: "", start: to + 2 });
        }
        if (from > 0 && !governing(from - 1)) next.push({ index: 0, style: "D", prefix: "", start: 1 });
        next = next.filter((e) => e.index < from || e.index > to);
        next.push({ index: from, style, prefix, start: Math.max(1, Math.round(start)) });
        next.sort((a, b) => a.index - b.index);
      }
      if (old.length) doc.getTrailer().get("Root").delete("PageLabels");
      for (const e of next) doc.setPageLabels(e.index, e.style, e.prefix, e.start);
      return this.info(id);
    });
  }

  private labelEntries(id: number): { index: number; style: string; prefix: string; start: number }[] {
    const doc = this.get(id).asPDF();
    if (!doc) return [];
    const nums = doc.getTrailer().get("Root", "PageLabels", "Nums");
    if (!nums.isArray()) return [];
    const out: { index: number; style: string; prefix: string; start: number }[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const d = nums.get(i + 1).resolve();
      const S = d.get("S"), P = d.get("P"), St = d.get("St");
      out.push({ index: nums.get(i).asNumber(), style: S.isName() ? S.asName() : "", prefix: P.isString() ? P.asString() : "", start: St.isNumber() ? St.asNumber() : 1 });
    }
    return out.sort((a, b) => a.index - b.index);
  }

  /** Build a new PDF from page selections across open documents. Adds a bookmark per part. */
  combine(parts: { id: number; pages?: number[]; title?: string }[]): Uint8Array {
    const out = new mupdf.PDFDocument();
    const bookmarks: { title: string; page: number }[] = [];
    for (const part of parts) {
      const src = this.pdf(part.id);
      const list = part.pages ?? [...Array(src.countPages()).keys()];
      const map = out.newGraftMap();
      if (part.title) bookmarks.push({ title: part.title, page: out.countPages() });
      for (const p of list) map.graftPage(-1, src, p);
    }
    if (bookmarks.length > 1) {
      const it = out.outlineIterator();
      for (const b of bookmarks) {
        it.insert({ title: b.title, uri: out.formatLinkURI({ page: b.page, type: "Fit" } as never), open: true });
      }
    }
    return saveAndDestroy(out);
  }

  /** New PDF containing just the given pages. */
  extract(id: number, pages: number[]): Uint8Array {
    return this.combine([{ id, pages }]);
  }

  /**
   * Split into several PDFs. Modes: every N pages, explicit groups of ranges, or by top-level bookmarks.
   * Returns parts with a suggested name suffix.
   */
  split(id: number, mode: { every: number } | { groups: number[][] } | { bookmarks: true }): { suffix: string; data: Uint8Array }[] {
    const n = this.get(id).countPages();
    let groups: { suffix: string; pages: number[] }[] = [];
    if ("every" in mode) {
      const k = Math.max(1, Math.floor(mode.every));
      for (let a = 0; a < n; a += k) {
        const pages = [...Array(Math.min(k, n - a)).keys()].map((i) => i + a);
        groups.push({ suffix: pages.length > 1 ? `p${a + 1}-${a + pages.length}` : `p${a + 1}`, pages });
      }
    } else if ("groups" in mode) {
      groups = mode.groups.map((pages, i) => ({ suffix: `part${i + 1}`, pages }));
    } else {
      const top = this.info(id).outline.filter((o) => o.page !== null);
      if (!top.length) throw new Error("This document has no bookmarks to split by");
      top.sort((a, b) => a.page! - b.page!);
      if (top[0].page! > 0) top.unshift({ title: "Front matter", page: 0, children: [] });
      top.forEach((o, i) => {
        const end = i + 1 < top.length ? top[i + 1].page! : n;
        if (end > o.page!) groups.push({ suffix: safeName(o.title) || `part${i + 1}`, pages: [...Array(end - o.page!).keys()].map((k) => k + o.page!) });
      });
    }
    return groups.map((g) => ({ suffix: g.suffix, data: this.extract(id, g.pages) }));
  }

  /** Small rendered preview of a page, sized to fit `maxPx` on its longest side. */
  thumbnail(id: number, pageIndex: number, maxPx = 160): RenderResult {
    const [w, h] = this.info(id).pageSizes[pageIndex];
    return this.render(id, pageIndex, maxPx / Math.max(w, h));
  }

  /** Replace an open document's contents in place (used by undo/redo). */
  replace(id: number, data: Uint8Array): DocInfo {
    this.swapIn(id, data);
    this.originals.set(id, data);
    return this.info(id);
  }


  /** Fast full copy of the current state for undo (no garbage collection or compression). */
  snapshot(id: number): Uint8Array {
    return this.save(id, "");
  }

  /** Run a batch recipe on raw file bytes (no open document needed). */
  runRecipe(data: Uint8Array, fileName: string, recipe: Recipe, ctx?: { batesOffset?: number; password?: string }) {
    return runRecipe(data, fileName, recipe, ctx);
  }

  // ---------- Comments & markup ----------
  private stext = new Map<string, mupdf.StructuredText>();

  private pageText_(id: number, pageIndex: number): mupdf.StructuredText {
    const k = `${id}:${pageIndex}`;
    let st = this.stext.get(k);
    if (!st) {
      const page = this.get(id).loadPage(pageIndex);
      st = page.toStructuredText("preserve-whitespace");
      page.destroy();
      this.stext.set(k, st);
    }
    return st;
  }

  private dropTextCache(id: number) {
    for (const [k, st] of this.stext) if (k.startsWith(`${id}:`)) (st.destroy(), this.stext.delete(k));
  }

  /** Text selection between two points: quads to draw and the selected text. */
  selectText(id: number, pageIndex: number, a: Pt, b: Pt, mode: "chars" | "words" | "lines" = "chars"): { quads: number[][]; text: string } {
    const st = this.pageText_(id, pageIndex);
    if (mode !== "chars") {
      const q = st.snap(a, b, mode);
      a = [q[0], (q[1] + q[5]) / 2];
      b = [q[6], (q[3] + q[7]) / 2];
    }
    return { quads: st.highlight(a, b).map((q) => Array.from(q)), text: st.copy(a, b) };
  }

  annotations(id: number, pageIndex: number): AnnotInfo[] {
    return annots.listAnnotations(this.pdf(id), pageIndex);
  }

  allAnnotations(id: number): AnnotInfo[] {
    const doc = this.pdf(id);
    const out: AnnotInfo[] = [];
    for (let i = 0; i < doc.countPages(); i++) out.push(...annots.listAnnotations(doc, i));
    return out;
  }

  addAnnotation(id: number, pageIndex: number, spec: AnnotSpec, author: string): number {
    return this.op(id, "Add comment", () => {
      return annots.addAnnotation(this.pdf(id), pageIndex, spec, author);
    });
  }

  addLeader(id: number, pageIndex: number, parentKey: number, target: Pt, author: string): number {
    return this.op(id, "Add leader", () => annots.addLeader(this.pdf(id), pageIndex, parentKey, target, author));
  }

  updateAnnotation(id: number, pageIndex: number, key: number, patch: annots.AnnotPatch): void {
    return this.op(id, "Edit comment", () => {
      annots.updateAnnotation(this.pdf(id), pageIndex, key, patch);
    });
  }

  deleteAnnotation(id: number, pageIndex: number, key: number): void {
    return this.op(id, "Delete comment", () => {
      annots.deleteAnnotation(this.pdf(id), pageIndex, key);
    });
  }

  /** Delete several markups on a page as one undo step (ones already gone with their group are skipped). */
  deleteAnnotations(id: number, pageIndex: number, keys: number[]): number {
    return this.op(id, `Delete ${keys.length} markups`, () => {
      let n = 0;
      for (const k of keys) {
        try {
          annots.deleteAnnotation(this.pdf(id), pageIndex, k);
          n++;
        } catch { /* deleted with its parent */ }
      }
      return n;
    });
  }

  /** Apply one change to several markups on a page as one undo step. */
  updateAnnotations(id: number, pageIndex: number, keys: number[], patch: annots.AnnotPatch): void {
    return this.op(id, `Edit ${keys.length} markups`, () => {
      for (const k of keys) {
        try {
          annots.updateAnnotation(this.pdf(id), pageIndex, k, patch);
        } catch { /* gone */ }
      }
    });
  }

  annotationAt(id: number, pageIndex: number, p: Pt): AnnotInfo | null {
    return annots.annotationAt(this.pdf(id), pageIndex, p);
  }

  addReply(id: number, pageIndex: number, parentKey: number, text: string, author: string, state?: string): number {
    return this.op(id, state ? `Set status: ${state}` : "Reply to comment", () => annots.addReply(this.pdf(id), pageIndex, parentKey, text, author, state));
  }

  /** Bring in comments from a reviewer's copy of this PDF (skips ones already here). */
  mergeComments(id: number, data: Uint8Array): { added: number; authors: Record<string, number> } {
    const src = mupdf.Document.openDocument(data, "application/pdf") as mupdf.PDFDocument;
    try {
      if (src.needsPassword()) throw new Error("That copy is password protected. Open and unlock it first.");
      return this.op(id, "Merge comments", () => {
        annots.ensureNames(this.pdf(id));
        return annots.mergeAnnotations(this.pdf(id), src);
      });
    } finally {
      src.destroy();
    }
  }

  importXfdf(id: number, xml: string): { added: number; skipped: number; authors: Record<string, number> } {
    return this.op(id, "Import comments", () => annots.importXfdf(this.pdf(id), xml));
  }

  // Shared review
  /** Comments as individual XFDF items (gives unnamed comments a name first). */
  commentItems(id: number): annots.CommentItem[] {
    const doc = this.pdf(id);
    if (annots.needsNames(doc)) this.op(id, "Name comments", () => annots.ensureNames(doc));
    return annots.commentItems(doc);
  }

  applyCommentChanges(id: number, upserts: string[], deletes: string[]) {
    return this.op(id, "Sync review comments", () => annots.applyCommentChanges(this.pdf(id), upserts, deletes));
  }

  /** Shared review this file belongs to ("server-url#review-id"), stored in the document info. */
  reviewLink(id: number): string | null {
    const info = this.pdf(id).getTrailer().get("Info");
    const v = info.isDictionary() ? info.get("HDFStudioReview") : null;
    return v?.isString() ? v.asString() : null;
  }

  setReviewLink(id: number, link: string | null): void {
    this.op(id, link ? "Join shared review" : "Leave shared review", () => {
      const doc = this.pdf(id);
      let info = doc.getTrailer().get("Info");
      if (!info.isDictionary()) {
        info = doc.addObject(doc.newDictionary());
        doc.getTrailer().put("Info", info);
      }
      if (link) info.put("HDFStudioReview", doc.newString(link));
      else info.delete("HDFStudioReview");
    });
  }

  exportXfdf(id: number, fileName: string): string {
    return annots.exportXfdf(this.pdf(id), fileName);
  }

  commentSummary(id: number): string {
    return annots.summarizeComments(this.pdf(id));
  }

  // ---------- Redaction & security ----------

  markRedactions(id: number, o: redact.FindRedactOptions): { count: number; textless: number[] } {
    return this.op(id, "Mark for redaction", () => redact.findAndMark(this.pdf(id), o));
  }

  redactionCount(id: number): number {
    return redact.countMarks(this.pdf(id));
  }

  applyRedactions(id: number, o?: redact.ApplyOptions): DocInfo & { pagesChanged: number } {
    return this.op(id, "Apply redactions", () => {
      const pagesChanged = redact.applyRedactions(this.pdf(id), o);
      return { ...this.info(id), pagesChanged };
    });
  }

  sanitize(id: number, opts?: { removeComments?: boolean }): redact.SanitizeReport {
    return this.op(id, "Sanitize", () => redact.sanitize(this.pdf(id), opts));
  }

  /** Is the open document encrypted (so saving should keep or remove protection)? */
  isEncrypted(id: number): boolean {
    const t = this.pdf(id).getTrailer();
    return !t.get("Encrypt").isNull();
  }

  // ---------- Forms & signatures ----------

  // Form designer
  addField(id: number, pageIndex: number, spec: design.FieldSpec): number {
    return this.op(id, `Add ${spec.type} field`, () => design.addField(this.pdf(id), pageIndex, spec));
  }

  /** Add many fields at once (e.g. accepted detections) as one undo step. Returns their keys. */
  addFields(id: number, specs: (design.FieldSpec & { page: number })[]): number[] {
    return this.op(id, `Add ${specs.length} form field${specs.length === 1 ? "" : "s"}`, () => specs.map((s) => design.addField(this.pdf(id), s.page, s)));
  }

  fieldProps(id: number, pageIndex: number, key: number): design.FieldProps {
    return design.fieldProps(this.pdf(id), pageIndex, key);
  }

  updateField(id: number, pageIndex: number, key: number, patch: design.FieldPatch): void {
    this.op(id, "Edit field", () => design.updateField(this.pdf(id), pageIndex, key, patch));
  }

  deleteField(id: number, pageIndex: number, key: number): void {
    this.op(id, "Delete field", () => design.deleteField(this.pdf(id), pageIndex, key));
  }

  detectFields(id: number, pages?: number[]): design.DetectedField[] {
    return design.detectFields(this.pdf(id), pages);
  }

  suggestFieldName(id: number, pageIndex: number, rect: number[], type: design.NewFieldType) {
    return design.suggestName(this.pdf(id), pageIndex, rect, type);
  }

  /** Copy fields (duplicate, paste, grid of copies, other pages) as one undo step. */
  cloneFields(id: number, jobs: { src: design.FieldRef; targets: { page: number; rect: number[] }[] }[]): design.FieldRef[] {
    const n = jobs.reduce((s, j) => s + j.targets.length, 0);
    return this.op(id, `Copy ${n} field${n === 1 ? "" : "s"}`, () => jobs.flatMap((j) => design.cloneField(this.pdf(id), j.src, j.targets)));
  }

  setFieldRects(id: number, items: (design.FieldRef & { rect: number[] })[]): void {
    this.op(id, `Arrange ${items.length} field${items.length === 1 ? "" : "s"}`, () => design.setFieldRects(this.pdf(id), items));
  }

  updateFields(id: number, items: design.FieldRef[], patch: design.FieldPatch): void {
    this.op(id, `Edit ${items.length} field${items.length === 1 ? "" : "s"}`, () => design.updateFields(this.pdf(id), items, patch));
  }

  deleteFields(id: number, items: design.FieldRef[]): void {
    this.op(id, `Delete ${items.length} field${items.length === 1 ? "" : "s"}`, () => design.deleteFields(this.pdf(id), items));
  }

  tabOrder(id: number, pageIndex: number) {
    return design.tabOrder(this.pdf(id), pageIndex);
  }

  setTabOrder(id: number, pageIndex: number, keys: number[]): void {
    this.op(id, "Set tab order", () => design.setTabOrder(this.pdf(id), pageIndex, keys));
  }

  autoTabOrder(id: number, pages: number[], by: "rows" | "columns"): void {
    this.op(id, `Order tabs by ${by}`, () => pages.forEach((p) => design.autoTabOrder(this.pdf(id), p, by)));
  }

  fieldNames(id: number): string[] {
    return [...design.fieldNames(this.pdf(id))];
  }

  // Accessibility tagging
  autoTag(id: number, o?: autotag.TagOptions): autotag.TagReport {
    if (this.hasSignatures(id)) throw new Error("Tagging rewrites page content, which would break the digital signatures in this file. Tag the document before signing it.");
    const r = this.op(id, "Tag for accessibility", () => autotag.autoTag(this.pdf(id), o));
    this.dropTextCache(id);
    return r;
  }

  isTagged(id: number): boolean {
    return autotag.isTagged(this.pdf(id));
  }

  figures(id: number): autotag.FigureInfo[] {
    return autotag.listFigures(this.pdf(id));
  }

  setFigureAlt(id: number, key: number, alt: string | null): void {
    this.op(id, alt === null ? "Mark image decorative" : "Set alt text", () => autotag.setFigureAlt(this.pdf(id), key, alt));
  }

  tagOutline(id: number) {
    return autotag.tagOutline(this.pdf(id));
  }

  fields(id: number): forms.FieldInfo[] {
    const doc = this.get(id).asPDF();
    return doc ? forms.listFields(doc) : [];
  }

  setField(id: number, pageIndex: number, key: number, value: string): forms.FieldInfo[] {
    return this.op(id, "Fill field", () => {
      forms.setField(this.pdf(id), pageIndex, key, value);
      return forms.listFields(this.pdf(id));
    });
  }

  fillForm(id: number, data: Record<string, string>) {
    return this.op(id, "Fill form", () => forms.fillByName(this.pdf(id), data));
  }

  formData(id: number): Record<string, string> {
    return forms.formData(this.pdf(id));
  }

  clearForm(id: number): void {
    this.op(id, "Clear form", () => forms.clearForm(this.pdf(id)));
  }

  /** Burn comments and/or form fields into the page content so they can't be changed. */
  flatten(id: number, comments = true, fields = true): DocInfo {
    return this.op(id, "Flatten", () => {
      this.pdf(id).bake(comments, fields);
      return this.info(id);
    });
  }

  mailMerge(template: Uint8Array, csv: string, o?: { name?: string; flatten?: boolean }) {
    return forms.mailMerge(template, forms.parseCsv(csv), o);
  }

  placeImage(id: number, pageIndex: number, rect: number[], png: Uint8Array, label?: string, field?: { name: string; rect: number[] }): number {
    return this.op(id, "Place signature", () => forms.placeImage(this.pdf(id), pageIndex, rect, png, label, field));
  }

  clearFieldSignature(id: number, pageIndex: number, field: string, rect: number[]): number {
    return this.op(id, "Remove signature", () => forms.clearFieldSignature(this.pdf(id), pageIndex, field, rect));
  }

  // ---------- Reduce file size ----------

  /**
   * Optimized copy of the document's current state. `before` is the file as opened when nothing has
   * changed since, otherwise what a normal save would write. The open document is left as it is.
   */
  compress(id: number, o: compress.CompressOptions): compress.CompressReport & { data: Uint8Array; signed: boolean } {
    const doc = this.pdf(id);
    const untouched = !doc.canUndo() && !doc.canRedo() && !this.checkpoints.undo.get(id)?.length;
    const raw = this.save(id, "");
    const before = untouched ? this.originals.get(id)!.length : this.save(id, "garbage,compress").length;
    const { data, report } = compress.compressPdf(raw, o, this.passwords.get(id));
    return { ...report, before, after: data.length, data, signed: this.hasSignatures(id) };
  }

  /** Make an optimized copy (from compress) the open document; Undo brings the original back. */
  applyCompressed(id: number, data: Uint8Array): DocInfo {
    const raw = this.save(id, "");
    this.pushCheckpoint(id, raw, "undo");
    this.checkpoints.redo.delete(id);
    this.swapIn(id, data);
    return this.info(id);
  }

  // ---------- Digital signatures ----------

  hasSignatures(id: number): boolean {
    const o = this.originals.get(id);
    if (!o) return false;
    // Asked on every save: scan the bytes once per opened file, without decoding them into a string.
    let found = this.signedCache.get(o);
    if (found === undefined) this.signedCache.set(o, (found = hasByteRange(o)));
    return found;
  }
  private signedCache = new WeakMap<Uint8Array, boolean>();

  verifySignatures(id: number): digisign.SignatureCheck[] {
    const o = this.originals.get(id);
    return o ? digisign.verifySignatures(o) : [];
  }

  /** Sign the document's current state; returns the signed file bytes (write them as-is) and reloads it. */
  /** Sign. With o.timestamp, also returns the timestamp request to send to a TSA (see addTimestamp). */
  signDigital(id: number, o: digisign.SignOptions): { data: Uint8Array; info: DocInfo; tsq?: Uint8Array } {
    const current = this.save(id, this.hasSignatures(id) ? "incremental" : "garbage,compress");
    const data = digisign.signPdf(current, o);
    const tsq = o.timestamp ? tsa.timestampRequest(data) : undefined;
    return { data: data.slice(), info: this.replace(id, data), tsq };
  }

  /** Embed a TSA's response into the signature just made (signedPdf is the exact signed bytes). */
  addTimestamp(id: number, signedPdf: Uint8Array, response: Uint8Array): { data: Uint8Array; info: DocInfo } {
    const data = tsa.embedTimestamp(signedPdf, response);
    return { data: data.slice(), info: this.replace(id, data) };
  }

  certificateInfo(p12: Uint8Array, password: string): digisign.Signer {
    return digisign.readP12(p12, password).signer;
  }

  makeCertificate(name: string, password: string, email?: string): Uint8Array {
    return digisign.makeSelfSignedP12(name, password, email);
  }

  // ---------- Edit text & images ----------

  textBlocks(id: number, pageIndex: number): edit.TextBlock[] {
    const page = this.get(id).loadPage(pageIndex);
    try {
      return edit.textBlocks(page);
    } finally {
      page.destroy();
    }
  }

  replaceText(id: number, pageIndex: number, bbox: number[], text: string, style: edit.TextStyle): void {
    this.op(id, "Edit text", () => edit.replaceText(this.pdf(id), pageIndex, bbox, text, style));
    this.dropTextCache(id);
  }

  /** Find text across pages, by paragraph (so matches across wrapped lines are found). */
  findText(id: number, find: string, o: edit.FindOptions = {}, pages?: number[]): edit.TextMatch[] {
    if (!find) return [];
    const doc = this.get(id);
    const re = edit.findPattern(find, o);
    const out: edit.TextMatch[] = [];
    for (const i of pages ?? [...Array(doc.countPages()).keys()]) {
      const page = doc.loadPage(i);
      try {
        out.push(...edit.findInPage(page, i, re));
      } finally {
        page.destroy();
      }
    }
    return out;
  }

  /** Replace one match (`only`) or every match in the page text. Returns the count. */
  replaceTextAll(id: number, find: string, replacement: string, o: edit.FindOptions = {}, only?: { page: number; block: number; start: number }): number {
    if (!find) return 0;
    const re = edit.findPattern(find, o);
    const doc = this.pdf(id);
    // Only touch pages that match, so an empty Replace all leaves no undo step.
    const pages = only ? [only.page] : [...new Set(this.findText(id, find, o).map((m) => m.page))];
    if (!pages.length) return 0;
    const n = this.op(id, only ? "Replace text" : "Replace all", () => pages.reduce((sum, p) => sum + edit.replaceInPage(doc, p, re, replacement, only), 0));
    this.dropTextCache(id);
    return n;
  }

  /** Replace text in comments, text boxes and callouts. Returns the count. */
  replaceInComments(id: number, find: string, replacement: string, o: edit.FindOptions = {}): number {
    if (!find) return 0;
    const re = edit.findPattern(find, o);
    const hits = this.allAnnotations(id).filter((a) => a.contents && new RegExp(re.source, re.flags).test(a.contents) && !a.groupOf);
    if (!hits.length) return 0;
    return this.op(id, "Replace in comments", () => {
      let n = 0;
      for (const a of hits) {
        const text = a.contents.replace(new RegExp(re.source, re.flags), () => (n++, replacement));
        annots.updateAnnotation(this.pdf(id), a.page, a.key, { contents: text });
      }
      return n;
    });
  }

  addText(id: number, pageIndex: number, at: [number, number], text: string, style: edit.TextStyle): number[] {
    const r = this.op(id, "Add text", () => edit.addText(this.pdf(id), pageIndex, at, text, style));
    this.dropTextCache(id);
    return r;
  }

  // ---------- Document check & PDF/A ----------
  checkDocument(id: number): check.CheckReport {
    return check.checkDocument(this.pdf(id), this.isEncrypted(id));
  }

  /** Title, language, title display and tab order fixes, as one undo step. */
  applyFixes(id: number, f: { title?: string; lang?: string; displayTitle?: boolean; tabs?: boolean }): DocInfo {
    this.op(id, "Fix document properties", () => check.applyFixes(this.pdf(id), f));
    return this.info(id);
  }

  /** Complete a Ghostscript PDF/A file (output intent, language…), copying properties from the original. */
  finishPdfa(converted: Uint8Array, originalId?: number): Uint8Array {
    const doc = mupdf.Document.openDocument(converted, "pdf").asPDF();
    if (!doc) throw new Error("Ghostscript did not produce a PDF");
    try {
      check.finishPdfa(doc, originalId === undefined ? null : this.pdf(originalId), srgbIcc());
      return doc.saveToBuffer("garbage").asUint8Array();
    } finally {
      doc.destroy();
    }
  }

  // ---------- Compare ----------
  /** Compare two open documents (old first). */
  compare(oldId: number, newId: number, o?: { visual?: boolean }): cmp.CompareResult {
    return cmp.compare(this.get(oldId), this.get(newId), o);
  }

  /** A copy of the newer document with every change marked as a comment. */
  compareReport(oldId: number, newId: number, oldName: string, o?: { visual?: boolean }): { data: Uint8Array; result: cmp.CompareResult } {
    const result = this.compare(oldId, newId, o);
    const doc = mupdf.Document.openDocument(this.get(newId).asPDF()!.saveToBuffer("").asUint8Array(), "pdf").asPDF()!;
    try {
      cmp.annotateChanges(doc, result, oldName);
      return { data: doc.saveToBuffer("garbage,compress").asUint8Array(), result };
    } finally {
      doc.destroy();
    }
  }

  // ---------- Markup list ----------
  /** Line work of a page for snapping (display space). */
  vectorSegments(id: number, pageIndex: number): Float32Array {
    const page = this.get(id).loadPage(pageIndex);
    try {
      return snap.pageSegments(page);
    } finally {
      page.destroy();
    }
  }

  markupRows(id: number): mlist.MarkupRow[] {
    return mlist.markupRows(this.pdf(id));
  }
  exportMarkups(id: number, format: "csv" | "xlsx", title?: string): Uint8Array {
    const rows = mlist.markupRows(this.pdf(id));
    return format === "csv" ? new TextEncoder().encode(mlist.toCsv(rows)) : mlist.toXlsx(rows, title);
  }

  // ---------- Bookmarks, links, attachments, layers ----------
  bookmarks(id: number): nav.Bookmark[] {
    return nav.getBookmarks(this.pdf(id));
  }
  setBookmarks(id: number, list: nav.Bookmark[]): DocInfo {
    return this.op(id, "Edit bookmarks", () => (nav.setBookmarks(this.pdf(id), list), this.info(id)));
  }
  links(id: number, pageIndex: number): nav.PageLink[] {
    return nav.getLinks(this.pdf(id), pageIndex);
  }
  addLink(id: number, pageIndex: number, rect: number[], target: nav.LinkTarget): void {
    this.op(id, "Add link", () => nav.addLink(this.pdf(id), pageIndex, rect, target));
  }
  updateLink(id: number, pageIndex: number, index: number, target: nav.LinkTarget): void {
    this.op(id, "Edit link", () => nav.updateLink(this.pdf(id), pageIndex, index, target));
  }
  deleteLink(id: number, pageIndex: number, index: number): void {
    this.op(id, "Delete link", () => nav.deleteLink(this.pdf(id), pageIndex, index));
  }
  attachments(id: number): nav.Attachment[] {
    return nav.listAttachments(this.pdf(id));
  }
  addAttachment(id: number, name: string, data: Uint8Array, description?: string): void {
    this.op(id, "Attach file", () => nav.addAttachment(this.pdf(id), name, data, description));
  }
  getAttachment(id: number, name: string): Uint8Array {
    return nav.getAttachment(this.pdf(id), name);
  }
  deleteAttachment(id: number, name: string): void {
    this.op(id, "Remove attachment", () => nav.deleteAttachment(this.pdf(id), name));
  }
  /** Build a new PDF portfolio from files (returns its bytes). */
  createPortfolio(files: PortfolioInput[], o: CreatePortfolioOptions): Uint8Array {
    return createPortfolio(files, o);
  }
  /** Collection (PDF portfolio) contents, or null for an ordinary PDF. */
  portfolio(id: number): Portfolio | null {
    const doc = this.get(id).asPDF();
    return doc ? readPortfolio(doc) : null;
  }
  layers(id: number): nav.Layer[] {
    return nav.listLayers(this.pdf(id));
  }
  setLayerVisible(id: number, index: number, visible: boolean): void {
    nav.setLayerVisible(this.pdf(id), index, visible);
  }

  /** Overlay two versions in two colours (vector), returns a new PDF. */
  overlayCompare(oldId: number, newId: number, o: overlay.OverlayOptions = {}): { data: Uint8Array; shifts: [number, number][] } {
    return overlay.overlayPdf(this.pdf(oldId), this.pdf(newId), o);
  }

  /** Two versions side by side on one sheet per page pair, returns a new PDF. */
  sideBySide(oldId: number, newId: number, o: overlay.OverlayOptions = {}): Uint8Array {
    return overlay.sideBySidePdf(this.pdf(oldId), this.pdf(newId), o);
  }

  // ---------- OCR ----------
  /** Pages with no real text (scans, photos). */
  pagesWithoutText(id: number): number[] {
    return ocr.pagesWithoutText(this.get(id));
  }

  ocrImage(id: number, pageIndex: number, dpi = 300): { png: Uint8Array; scale: number } {
    return ocr.pageImage(this.get(id), pageIndex, dpi);
  }

  /** Straighten, despeckle and drop blank scanned pages. One undo step. */
  cleanScans(id: number, pages: number[], o: scanclean.CleanOptions): { info: DocInfo; report: scanclean.CleanReport } {
    return this.op(id, "Clean up scans", () => {
      const report = scanclean.cleanScans(this.pdf(id), pages, o);
      this.dropTextCache(id);
      return { info: this.info(id), report };
    });
  }

  /** Write recognised text as an invisible, searchable layer. One undo step per call. */
  addTextLayer(id: number, pages: { page: number; lines: ocr.OcrLine[] }[]): number {
    const n = this.op(id, "Recognize text", () => pages.reduce((s, p) => s + ocr.addTextLayer(this.pdf(id), p.page, p.lines), 0));
    this.dropTextCache(id);
    return n;
  }

  imageBlocks(id: number, pageIndex: number): edit.ImageBlock[] {
    const page = this.get(id).loadPage(pageIndex);
    try {
      return edit.imageBlocks(page);
    } finally {
      page.destroy();
    }
  }

  insertImage(id: number, pageIndex: number, rect: number[], data: Uint8Array): void {
    this.op(id, "Insert image", () => edit.insertImage(this.pdf(id), pageIndex, rect, data));
  }

  deleteImage(id: number, pageIndex: number, bbox: number[]): void {
    this.op(id, "Delete image", () => edit.deleteImage(this.pdf(id), pageIndex, bbox));
  }

  transformImage(id: number, pageIndex: number, index: number, to: Xf): void {
    this.op(id, "Move image", () => edit.transformImage(this.pdf(id), pageIndex, index, to));
  }

  transformTextBox(id: number, pageIndex: number, key: number, to: Xf): void {
    this.op(id, "Move text box", () => annots.transformTextBox(this.pdf(id), pageIndex, key, to));
  }

  transformImageStamp(id: number, pageIndex: number, key: number, to: Xf): void {
    this.op(id, "Move image", () => annots.transformImageStamp(this.pdf(id), pageIndex, key, to));
  }

  moveImage(id: number, pageIndex: number, index: number, to: number[], replacement?: Uint8Array): void {
    this.op(id, replacement ? "Replace image" : "Move image", () => edit.moveImage(this.pdf(id), pageIndex, index, to, replacement));
  }

  /** A part of a page (display space) as a PNG, with markup, at `dpi`. */
  renderArea(id: number, pageIndex: number, rect: number[], dpi = 300): Uint8Array {
    const page = this.get(id).loadPage(pageIndex);
    try {
      return imageexport.renderArea(page, rect, dpi);
    } finally {
      page.destroy();
    }
  }

  extractImage(id: number, pageIndex: number, index: number): Uint8Array {
    const page = this.get(id).loadPage(pageIndex);
    try {
      return edit.extractImage(page, index);
    } finally {
      page.destroy();
    }
  }

  // ---------- Create & convert ----------

  toPdf(files: { name: string; data: Uint8Array }[], o?: convert.ToPdfOptions): Uint8Array {
    return convert.toPdf(files, o);
  }

  blankPdf(pages?: number, size?: keyof typeof convert.PAGE_SIZES, landscape?: boolean): Uint8Array {
    return convert.blankPdf(pages, size, landscape);
  }

  /** Pages as image files for CAD and other apps (PNG, JPEG, TIFF, BMP), with world files at the drawing scale. */
  rasterPages(id: number, pages: number[], o: imageexport.RasterOptions) {
    const pdf = this.get(id).asPDF();
    return imageexport.rasterPages(this.get(id), pages, o, pdf ? (i) => scale.getPageScale(pdf, i) : undefined);
  }

  toImages(id: number, pages: number[], dpi?: number, format?: convert.ImageFormat, quality?: number) {
    return convert.toImages(this.get(id), pages, dpi, format, quality);
  }

  exportAs(id: number, format: "html" | "xhtml" | "text" | "svg" | "docx" | "xlsx" | "pptx", o: { oneSheet?: boolean; editableText?: boolean } = {}): Uint8Array[] {
    if (format === "xlsx") return [office.toXlsx(this.get(id), o)];
    if (format === "pptx") return [office.toPptx(this.get(id), o)];
    return format === "docx" ? [convert.toDocx(this.get(id))] : convert.exportWith(this.get(id), format);
  }

  close(id: number): void {
    this.dropTextCache(id);
    this.docs.get(id)?.destroy();
    this.docs.delete(id);
    this.originals.delete(id);
    this.passwords.delete(id);
    this.segmentStart.delete(id);
    this.checkpoints.undo.delete(id);
    this.checkpoints.redo.delete(id);
  }

  private depth = 0;
  /** Group changes into one undoable step (nested calls join the outer step). */
  private op<T>(id: number, name: string, fn: () => T): T {
    const doc = this.pdf(id);
    if (this.depth++ === 0) doc.beginOperation(name);
    try {
      const r = fn();
      if (this.depth === 1) doc.endOperation();
      return r;
    } catch (e) {
      if (this.depth === 1) doc.abandonOperation();
      throw e;
    } finally {
      this.depth--;
    }
  }

  undo(id: number): DocInfo | null {
    const doc = this.pdf(id);
    if (doc.canUndo()) {
      doc.undo();
      return this.info(id);
    }
    const prev = this.checkpoints.undo.get(id)?.pop();
    if (!prev) return null;
    this.pushCheckpoint(id, this.segmentStart.get(id)!, "redo");
    this.swapIn(id, prev);
    return this.info(id);
  }


  redo(id: number): DocInfo | null {
    const doc = this.pdf(id);
    if (doc.canRedo()) {
      doc.redo();
      return this.info(id);
    }
    const next = this.checkpoints.redo.get(id)?.pop();
    if (!next) return null;
    this.pushCheckpoint(id, this.segmentStart.get(id)!, "undo");
    this.swapIn(id, next);
    return this.info(id);
  }


  history(id: number): { canUndo: boolean; canRedo: boolean; steps: string[]; position: number } {
    const doc = this.pdf(id);
    const j = doc.getJournal() as { position: number; steps: string[] };
    return {
      canUndo: doc.canUndo() || !!this.checkpoints.undo.get(id)?.length,
      canRedo: doc.canRedo() || !!this.checkpoints.redo.get(id)?.length,
      steps: j.steps,
      position: j.position,
    };
  }


  private pdf(id: number): mupdf.PDFDocument {
    const doc = this.get(id).asPDF();
    if (!doc) throw new Error("This operation needs a PDF (convert the document to PDF first)");
    return doc;
  }

  private get(id: number): mupdf.Document {
    const doc = this.docs.get(id);
    if (!doc) throw new Error(`No open document ${id}`);
    return doc;
  }
}

type RawOutline = { title?: string; page?: number; down?: RawOutline[] };

function convertOutline(items: RawOutline[]): OutlineNode[] {
  return items.map((it) => ({
    title: it.title ?? "",
    page: typeof it.page === "number" ? it.page : null,
    children: it.down ? convertOutline(it.down) : [],
  }));
}

/** Best-effort text context for each match on a page, in reading order. */
function snippetsFor(page: mupdf.Page, needle: string, radius = 40): string[] {
  const st = page.toStructuredText("");
  const text = st.asText().replace(/\s+/g, " ");
  st.destroy();
  const hay = text.toLowerCase(), n = needle.toLowerCase().replace(/\s+/g, " ");
  const out: string[] = [];
  for (let at = hay.indexOf(n); at >= 0; at = hay.indexOf(n, at + n.length)) {
    const a = Math.max(0, at - radius), b = Math.min(text.length, at + n.length + radius);
    out.push((a > 0 ? "…" : "") + text.slice(a, b).trim() + (b < text.length ? "…" : ""));
  }
  return out;
}

function saveAndDestroy(doc: mupdf.PDFDocument, options = "garbage,compress"): Uint8Array {
  const buf = doc.saveToBuffer(options);
  try {
    return new Uint8Array(buf.asUint8Array());
  } finally {
    buf.destroy();
    doc.destroy();
  }
}

/** Opaque RGB pixels to the RGBA layout canvas ImageData wants. */
export function rgbToRgba(rgb: Uint8ClampedArray | Uint8Array): Uint8ClampedArray {
  const n = rgb.length / 3;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, j = 0; i < n * 3; i += 3, j += 4) {
    out[j] = rgb[i];
    out[j + 1] = rgb[i + 1];
    out[j + 2] = rgb[i + 2];
    out[j + 3] = 255;
  }
  return out;
}

/** True if the file contains "/ByteRange" followed by "[" (a signature dictionary), scanning bytes directly. */
export function hasByteRange(b: Uint8Array): boolean {
  const key = [0x2f, 0x42, 0x79, 0x74, 0x65, 0x52, 0x61, 0x6e, 0x67, 0x65]; // "/ByteRange"
  for (let i = b.indexOf(0x2f); i >= 0 && i + key.length < b.length; i = b.indexOf(0x2f, i + 1)) {
    let k = 1;
    while (k < key.length && b[i + k] === key[k]) k++;
    if (k < key.length) continue;
    let j = i + k;
    while (j < b.length && (b[j] === 0x20 || b[j] === 0x0a || b[j] === 0x0d || b[j] === 0x09 || b[j] === 0x0c || b[j] === 0x00)) j++;
    if (b[j] === 0x5b) return true;
  }
  return false;
}
