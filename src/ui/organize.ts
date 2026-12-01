// Organize pages: a full-window grid of page thumbnails for assembling documents quickly, in the
// spirit of Acrobat's Organize Pages.
//
// - Drag pages to reorder; drag PDFs or images from Explorer into the exact gap between pages.
// - "+" between pages inserts a blank page or files at that spot, or marks a split there.
// - Split markers cut the document into several files in one go.
// - A second open document can sit alongside: drag pages between the two (copies).
// - Drag pages onto "New document" to pull them out into a new file.
// - Page labels (i, ii, A-1…) are shown under each page.
import { gridDropTarget, fitBox, movedRange, splitGroups, type Box } from "./organizegrid";
import { icon } from "./ribbon";
import { showMenu, type MenuItem } from "./contextmenu";
import { RotateCcw, RotateCw, Trash2, FileInput, FilePlus2, FileOutput, Copy, Plus, Scissors, Columns2, X, Replace, Tag, FilePlus } from "lucide";
import type { DocInfo } from "../engine/core";

export interface OrgDoc {
  info: DocInfo;
  name: string;
  selected: Set<number>;
  anchor: number;
  page: number;
}

export interface OrganizeEngine {
  render(id: number, page: number, scale: number): Promise<{ width: number; height: number; pixels: Uint8ClampedArray }>;
  pageLabels(id: number): Promise<string[]>;
  movePages(id: number, pages: number[], to: number): Promise<DocInfo>;
  insertFrom(id: number, at: number, srcId: number, pages?: number[]): Promise<DocInfo>;
  insertBlank(id: number, at: number, likePage?: number): Promise<DocInfo>;
  rotatePages(id: number, pages: number[], degrees: number): Promise<DocInfo>;
  deletePages(id: number, pages: number[]): Promise<DocInfo>;
  split(id: number, mode: { groups: number[][] }): Promise<{ suffix: string; data: Uint8Array }[]>;
}

export interface OrganizeDeps {
  host: HTMLElement;
  engine: OrganizeEngine;
  /** The document in the page view (the main grid). */
  active(): OrgDoc | null;
  /** Every open document, for the side-by-side pane. */
  docs(): OrgDoc[];
  /** Run a document change with undo, refreshing whatever shows that document. Resolves true on success. */
  mutate(doc: OrgDoc, label: string, op: (id: number) => Promise<DocInfo>): Promise<boolean>;
  /** Insert files into `doc` at `at` (dropped ones, or picked when `files` is null); resolves to pages added. */
  insertFiles(doc: OrgDoc, files: FileList | null, at: number): Promise<number>;
  /** Make a new open document from pages of `doc`, without switching to it. */
  newDocument(doc: OrgDoc, pages: number[]): Promise<OrgDoc | null>;
  /** Pick a file and open it without switching to it. */
  openInBackground(): Promise<OrgDoc | null>;
  saveParts(doc: OrgDoc, parts: { suffix: string; data: Uint8Array }[]): Promise<void>;
  run(cmd: string): void;
  goToPage(i: number): void;
  status(msg: string): void;
}

const SIZE_KEY = "hdfstudio.organizeSize";
type IconNode = Parameters<typeof icon>[0];
const plural = (n: number, w = "page") => `${n} ${w}${n === 1 ? "" : "s"}`;

export function setupOrganize(d: OrganizeDeps) {
  const root = document.createElement("section");
  root.id = "organize";
  root.className = "hidden";
  root.tabIndex = -1;
  root.innerHTML = `
    <div class="org-bar">
      <b class="org-title">Organize pages</b>
      <span class="org-count muted"></span>
      <span class="org-hint muted">Drag pages to reorder. Drag PDFs from Explorer between pages to insert them. Point between pages for + (insert or split).</span>
      <span class="org-newdoc hidden" title="Drop pages here to make a new document from them"></span>
      <span class="org-spacer"></span>
      <button class="org-split-go hidden" title="Save the document as separate files, cut at the split markers"></button>
      <span class="org-tools"></span>
      <label class="org-size" title="Thumbnail size (Ctrl+wheel)"><span class="muted">Size</span><input type="range" min="90" max="360" step="10" /></label>
      <button class="primary org-done" title="Back to the document (Esc)">Done</button>
    </div>
    <div class="org-body">
      <div class="org-pane org-main"><div class="org-grid" tabindex="0"></div></div>
      <div class="org-pane org-side hidden">
        <div class="org-side-head"><span class="org-side-name"></span><span class="org-spacer"></span>
          <button class="icon-btn org-side-close" title="Close the second document pane"></button></div>
        <div class="org-grid" tabindex="0"></div>
      </div>
    </div>
    <div class="org-caret hidden"></div>`;
  d.host.append(root);
  const caret = root.querySelector<HTMLElement>(".org-caret")!;
  const sizeInput = root.querySelector<HTMLInputElement>(".org-size input")!;
  const newDocZone = root.querySelector<HTMLElement>(".org-newdoc")!;
  const splitBtn = root.querySelector<HTMLButtonElement>(".org-split-go")!;
  const sidePane = root.querySelector<HTMLElement>(".org-side")!;
  let size = Number(localStorage.getItem(SIZE_KEY)) || 170;
  sizeInput.value = String(size);
  newDocZone.append(icon(FilePlus, 15), document.createTextNode(" Drop here: new document"));
  splitBtn.append(icon(Scissors, 15), document.createElement("span"));
  root.querySelector(".org-side-close")!.append(icon(X, 16));

  // ---------- Toolbar ----------
  const tools = root.querySelector<HTMLElement>(".org-tools")!;
  const toolBtn = (title: string, node: IconNode, fn: (e: MouseEvent) => void) => {
    const b = document.createElement("button");
    b.className = "icon-btn";
    b.title = title;
    b.append(icon(node, 17));
    b.onclick = fn;
    tools.append(b);
  };
  toolBtn("Insert pages from files (choose pages and position)…", FileInput, () => d.run("insertFile"));
  toolBtn("Insert a blank page after the current page", FilePlus2, () => d.run("insertBlank"));
  toolBtn("Duplicate selected pages", Copy, () => d.run("duplicateSelected"));
  toolBtn("Replace selected pages with pages from another file…", Replace, () => d.run("replacePages"));
  toolBtn("Rotate selected pages left (Ctrl+[)", RotateCcw, () => d.run("rotateLeft"));
  toolBtn("Rotate selected pages right (Ctrl+])", RotateCw, () => d.run("rotateRight"));
  toolBtn("Page labels: number pages i, ii, iii or A-1, A-2…", Tag, () => d.run("pageLabels"));
  toolBtn("Extract selected pages to a new tab", FileOutput, () => d.run("extractSelected"));
  toolBtn("Delete selected pages (Delete)", Trash2, () => d.run("deleteSelected"));
  toolBtn("Show another document alongside, to drag pages between them", Columns2, (e) => sideMenu(e));
  root.querySelector<HTMLButtonElement>(".org-done")!.onclick = () => close();

  // ---------- Thumbnail rendering (own queue: the side document isn't the page view's) ----------
  const jobs: { box: HTMLElement; id: number; page: number; scale: number }[] = [];
  let busy = false;
  async function pump() {
    if (busy) return;
    const j = jobs.shift();
    if (!j) return;
    busy = true;
    try {
      if (j.box.isConnected && j.box.dataset.visible === "1" && Number(j.box.dataset.scale) !== j.scale) {
        const r = await d.engine.render(j.id, j.page, j.scale);
        if (j.box.isConnected) {
          let c = j.box.querySelector("canvas");
          if (!c) j.box.prepend((c = document.createElement("canvas")));
          c.width = r.width;
          c.height = r.height;
          c.getContext("2d")!.putImageData(new ImageData(r.pixels as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
          j.box.dataset.scale = String(j.scale);
        }
      }
    } catch {
      /* the document changed under us; the next render pass redraws it */
    } finally {
      busy = false;
      void pump();
    }
  }

  // ---------- Shared state ----------
  let drag: { doc: OrgDoc; pages: number[] } | null = null;
  const splits = new Map<number, Set<number>>(); // doc id -> page indexes that a split falls before
  const splitsOf = (doc: OrgDoc) => {
    let s = splits.get(doc.info.id);
    if (!s) splits.set(doc.info.id, (s = new Set()));
    for (const k of s) if (k <= 0 || k >= doc.info.pageCount) s.delete(k);
    return s;
  };
  function hideCaret() {
    caret.classList.add("hidden");
    root.querySelectorAll(".org-grid.dropping").forEach((g) => g.classList.remove("dropping"));
  }

  // ---------- One grid of pages (the main document, or the side document) ----------
  function makeGrid(grid: HTMLElement, getDoc: () => OrgDoc | null, main: boolean) {
    const cards = () => [...grid.querySelectorAll<HTMLElement>(".org-card")];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const el = e.target as HTMLElement;
          el.dataset.visible = e.isIntersecting ? "1" : "0";
          if (e.isIntersecting) request(el);
          else if (el.querySelector("canvas")) (el.querySelector("canvas")!.remove(), delete el.dataset.scale);
        }
      },
      { root: grid, rootMargin: "60% 0px" },
    );
    function request(box: HTMLElement) {
      const doc = getDoc();
      if (!doc) return;
      const p = Number(box.dataset.page);
      const [bw] = fitBox(...doc.info.pageSizes[p], size);
      jobs.unshift({ box, id: doc.info.id, page: p, scale: +((bw / doc.info.pageSizes[p][0]) * (window.devicePixelRatio || 1)).toFixed(3) });
      void pump();
    }

    let renderSeq = 0;
    function render() {
      observer.disconnect();
      grid.replaceChildren();
      const doc = getDoc();
      if (!doc) return;
      const cuts = splitsOf(doc);
      doc.info.pageSizes.forEach(([w, h], i) => {
        const card = document.createElement("div");
        card.className = "org-card";
        card.dataset.page = String(i);
        card.draggable = true;
        card.classList.toggle("selected", doc.selected.has(i));
        card.classList.toggle("current", i === doc.page);
        card.classList.toggle("split-before", cuts.has(i));
        const frame = document.createElement("div");
        frame.className = "org-frame";
        const box = document.createElement("div");
        box.className = "page";
        box.dataset.page = String(i);
        const [bw, bh] = fitBox(w, h, size);
        box.style.width = `${bw}px`;
        box.style.height = `${bh}px`;
        frame.style.width = frame.style.height = `${size}px`;
        frame.append(box);
        const acts = document.createElement("div");
        acts.className = "org-acts";
        const act = (title: string, node: IconNode, fn: () => void) => {
          const b = document.createElement("button");
          b.className = "icon-btn";
          b.title = title;
          b.append(icon(node, 15));
          b.onclick = (e) => (e.stopPropagation(), fn());
          b.ondblclick = (e) => e.stopPropagation();
          acts.append(b);
        };
        act("Rotate left", RotateCcw, () => void rotate(pagesFor(i), -90));
        act("Rotate right", RotateCw, () => void rotate(pagesFor(i), 90));
        act("Delete", Trash2, () => void remove(pagesFor(i)));
        frame.append(acts);
        const label = document.createElement("span");
        label.className = "org-label";
        label.textContent = String(i + 1);
        card.append(frame, label);
        // "+" in the gap before this page (and after the last one): insert here, or split here.
        card.append(gapButton(i, "before"));
        if (i === doc.info.pageCount - 1) card.append(gapButton(i + 1, "after"));
        if (cuts.has(i)) {
          const cut = document.createElement("button");
          cut.className = "org-cut";
          cut.title = "Split here (click to remove)";
          cut.append(icon(Scissors, 13));
          cut.onclick = (e) => (e.stopPropagation(), toggleSplit(i));
          card.append(cut);
        }
        card.onclick = (e) => select(i, e);
        card.ondblclick = () => main && (close(), d.goToPage(i));
        card.oncontextmenu = (e) => {
          e.preventDefault();
          if (!doc.selected.has(i)) select(i, e);
          pageMenu(e, i);
        };
        grid.append(card);
        observer.observe(box);
      });
      // Page labels come from the engine; show "label (n)" where a label differs from the number.
      const seq = ++renderSeq;
      d.engine.pageLabels(doc.info.id).then((labels) => {
        if (seq !== renderSeq || !labels.length) return;
        cards().forEach((c, i) => {
          const l = labels[i];
          if (!l || l === String(i + 1)) return;
          const span = c.querySelector(".org-label")!;
          span.textContent = l;
          span.append(Object.assign(document.createElement("small"), { textContent: ` (${i + 1})` }));
        });
      }, () => {});
    }

    function gapButton(at: number, where: "before" | "after") {
      const b = document.createElement("button");
      b.className = `org-plus ${where}`;
      b.title = "Insert pages here, or split here";
      b.append(icon(Plus, 14));
      b.onclick = (e) => {
        e.stopPropagation();
        const doc = getDoc();
        if (!doc) return;
        const r = b.getBoundingClientRect();
        const items: MenuItem[] = [
          { label: "Insert blank page here", run: () => void blank(at, Math.max(0, Math.min(at, doc.info.pageCount - 1))) },
          { label: "Insert files here…", run: async () => selectRange(at, await d.insertFiles(doc, null, at)) },
        ];
        if (at > 0 && at < doc.info.pageCount) items.push({ sep: true }, { label: splitsOf(doc).has(at) ? "Remove split here" : "Split here", run: () => toggleSplit(at) });
        showMenu(r.left, r.bottom + 4, items, at === 0 ? "Before page 1" : at >= doc.info.pageCount ? `After page ${at}` : `Between pages ${at} and ${at + 1}`);
      };
      b.ondblclick = (e) => e.stopPropagation();
      b.draggable = false;
      return b;
    }

    function pageMenu(e: MouseEvent, i: number) {
      const doc = getDoc();
      if (!doc) return;
      const pages = pagesFor(i);
      const n = pages.length, first = pages[0], last = pages[n - 1];
      const items: MenuItem[] = [
        { label: "Insert blank page before", run: () => void blank(first, first) },
        { label: "Insert blank page after", run: () => void blank(last + 1, last) },
        { label: "Insert files before…", run: async () => selectRange(first, await d.insertFiles(doc, null, first)) },
        { label: "Insert files after…", run: async () => selectRange(last + 1, await d.insertFiles(doc, null, last + 1)) },
        { sep: true },
        { label: "Rotate left", keys: main ? "Ctrl+[" : undefined, run: () => void rotate(pages, -90) },
        { label: "Rotate right", keys: main ? "Ctrl+]" : undefined, run: () => void rotate(pages, 90) },
        { label: `Extract ${plural(n)} to a new document`, run: async () => { const nd = await d.newDocument(doc, pages); if (nd && main) showSide(nd); } },
      ];
      if (main) items.push({ label: `Replace ${plural(n)}…`, run: () => d.run("replacePages") }, { label: "Page labels…", run: () => d.run("pageLabels") });
      if (first > 0) items.push({ label: splitsOf(doc).has(first) ? "Remove split before this page" : "Split before this page", run: () => toggleSplit(first) });
      items.push({ sep: true }, { label: `Delete ${plural(n)}`, keys: "Del", danger: true, run: () => void remove(pages) });
      showMenu(e.clientX, e.clientY, items, n > 1 ? `${n} pages` : `Page ${i + 1}`);
    }

    async function blank(at: number, like: number) {
      const doc = getDoc();
      if (doc && (await d.mutate(doc, "Inserted blank page", (id) => d.engine.insertBlank(id, at, like)))) selectRange(at, 1);
    }
    function toggleSplit(at: number) {
      const doc = getDoc();
      if (!doc) return;
      const s = splitsOf(doc);
      s.has(at) ? s.delete(at) : s.add(at);
      render();
      updateSplitButton();
      if (s.size) d.status(`${plural(s.size, "split")} marked. Click "Split into ${s.size + 1} files" to save the parts.`);
    }

    /** Act on the whole selection when the page is part of it, otherwise just that page. */
    function pagesFor(i: number) {
      const doc = getDoc();
      return doc && doc.selected.has(i) && doc.selected.size > 1 ? [...doc.selected].sort((a, b) => a - b) : [i];
    }
    async function rotate(pages: number[], deg: number) {
      const doc = getDoc();
      if (doc) await d.mutate(doc, "Rotated", (id) => d.engine.rotatePages(id, pages, deg));
    }
    async function remove(pages: number[]) {
      const doc = getDoc();
      if (!doc || !pages.length) return;
      if (pages.length >= doc.info.pageCount) return d.status("Can't delete every page");
      doc.selected.clear();
      await d.mutate(doc, `Deleted ${plural(pages.length)}`, (id) => d.engine.deletePages(id, pages));
    }
    function paint() {
      const doc = getDoc();
      if (!doc) return;
      cards().forEach((c, k) => {
        c.classList.toggle("selected", doc.selected.has(k));
        c.classList.toggle("current", k === doc.page);
      });
    }
    function selectRange(at: number, count: number) {
      const doc = getDoc();
      if (!doc || !count) return;
      doc.selected = new Set([...Array(count).keys()].map((j) => at + j));
      doc.anchor = at;
      doc.page = at;
      paint();
      cards()[at]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    function select(i: number, e: MouseEvent | KeyboardEvent) {
      const doc = getDoc();
      if (!doc) return;
      if (e.shiftKey) {
        const [a, b] = [Math.min(doc.anchor, i), Math.max(doc.anchor, i)];
        if (!(e.ctrlKey || e.metaKey)) doc.selected.clear();
        for (let k = a; k <= b; k++) doc.selected.add(k);
      } else if (e.ctrlKey || e.metaKey) {
        doc.selected.has(i) ? doc.selected.delete(i) : doc.selected.add(i);
        doc.anchor = i;
      } else {
        doc.selected = new Set([i]);
        doc.anchor = i;
      }
      doc.page = i;
      paint();
      cards()[i]?.scrollIntoView({ block: "nearest" });
      d.status(doc.selected.size > 1 ? `${doc.selected.size} pages selected` : `Page ${i + 1}`);
    }

    // ---------- Drag and drop ----------
    grid.addEventListener("dragstart", (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>(".org-card");
      const doc = getDoc();
      if (!card || !doc) return;
      const i = Number(card.dataset.page);
      if (!doc.selected.has(i)) select(i, e);
      const pages = [...doc.selected].sort((a, b) => a - b);
      drag = { doc, pages };
      e.dataTransfer!.effectAllowed = "copyMove";
      e.dataTransfer!.setData("application/x-hds-pages", pages.join(","));
      e.dataTransfer!.setData("text/plain", plural(pages.length));
      if (pages.length > 1) {
        const badge = Object.assign(document.createElement("div"), { className: "org-dragbadge", textContent: plural(pages.length) });
        document.body.append(badge);
        e.dataTransfer!.setDragImage(badge, 20, 20);
        setTimeout(() => badge.remove(), 0);
      }
      newDocZone.classList.remove("hidden");
      requestAnimationFrame(() => cards().forEach((c, k) => c.classList.toggle("dragging", pages.includes(k))));
    });
    grid.addEventListener("dragend", () => {
      drag = null;
      cards().forEach((c) => c.classList.remove("dragging"));
      newDocZone.classList.add("hidden");
      newDocZone.classList.remove("over");
      hideCaret();
    });

    const kind = (e: DragEvent): "move" | "copy" | "files" | null => {
      if (drag) return drag.doc === getDoc() ? "move" : "copy";
      return [...(e.dataTransfer?.types ?? [])].includes("Files") ? "files" : null;
    };
    const target = (e: DragEvent) => {
      const boxes: Box[] = cards().map((c) => c.getBoundingClientRect());
      return boxes.length ? gridDropTarget(boxes, e.clientX, e.clientY) : null;
    };
    function showCaret(card: number, side: "left" | "right") {
      const el = cards()[card];
      if (!el) return hideCaret();
      const r = el.getBoundingClientRect(), host = root.getBoundingClientRect();
      caret.style.left = `${(side === "left" ? r.left - 8 : r.right + 8) - host.left - 2}px`;
      caret.style.top = `${r.top - host.top + 4}px`;
      caret.style.height = `${r.height - 8}px`;
      caret.classList.remove("hidden");
    }
    let scrollTimer = 0;
    function autoScroll(y: number) {
      const r = grid.getBoundingClientRect();
      const v = y < r.top + 60 ? -(r.top + 60 - y) : y > r.bottom - 60 ? y - (r.bottom - 60) : 0;
      clearInterval(scrollTimer);
      if (v) scrollTimer = window.setInterval(() => (grid.scrollTop += v / 3), 16);
    }
    grid.addEventListener("dragover", (e) => {
      const k = kind(e);
      if (!k) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = k === "move" ? "move" : "copy";
      autoScroll(e.clientY);
      const tg = target(e);
      const n = cards().length;
      grid.classList.add("dropping");
      if (tg) showCaret(tg.card, tg.side);
      const at = tg?.at ?? 0;
      const where = at === 0 ? "at the start" : at >= n ? "at the end" : `between pages ${at} and ${at + 1}`;
      const files = e.dataTransfer!.items.length;
      d.status(k === "files" ? `Drop to insert ${files > 1 ? `${files} files` : "the file"} ${where}` : k === "copy" ? `Drop to copy ${plural(drag!.pages.length)} from ${drag!.doc.name} ${where}` : `Drop to move ${plural(drag!.pages.length)} ${where}`);
    });
    grid.addEventListener("dragleave", (e) => {
      if (!grid.contains(e.relatedTarget as Node)) (hideCaret(), clearInterval(scrollTimer));
    });
    grid.addEventListener("drop", async (e) => {
      const k = kind(e);
      clearInterval(scrollTimer);
      hideCaret();
      if (!k) return;
      e.preventDefault();
      e.stopPropagation();
      const doc = getDoc();
      if (!doc) return;
      const at = target(e)?.at ?? 0;
      const src = drag;
      drag = null;
      if (k === "move" && src) {
        const after = movedRange(src.pages, at);
        if (after.every((p, j) => p === src.pages[j])) return d.status("Pages are already there");
        if (await d.mutate(doc, `Moved ${plural(src.pages.length)}`, (id) => d.engine.movePages(id, src.pages, at))) {
          doc.selected = new Set(after);
          doc.page = after[0];
          paint();
        }
      } else if (k === "copy" && src) {
        if (await d.mutate(doc, `Copied ${plural(src.pages.length)} from ${src.doc.name}`, (id) => d.engine.insertFrom(id, at, src.doc.info.id, src.pages))) selectRange(at, src.pages.length);
      } else if (k === "files" && e.dataTransfer?.files.length) {
        selectRange(at, await d.insertFiles(doc, e.dataTransfer.files, at));
      }
    });

    grid.addEventListener("keydown", (e) => {
      const doc = getDoc();
      if (!doc) return;
      const n = doc.info.pageCount;
      const all = cards();
      const perRow = Math.max(1, all.filter((c) => c.offsetTop === all[0]?.offsetTop).length);
      const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: perRow, ArrowUp: -perRow };
      if (e.key in step) select(Math.max(0, Math.min(n - 1, doc.page + step[e.key])), e);
      else if (e.key === "Delete" || e.key === "Backspace") void remove([...doc.selected].sort((a, b) => a - b));
      else if (e.key === "Enter" && main) (close(), d.goToPage(doc.page));
      else if (e.key === "a" && (e.ctrlKey || e.metaKey)) (doc.selected = new Set([...Array(n).keys()])), paint();
      else return;
      // Handled here: keep it from also reaching the page view's comment/image shortcuts.
      e.preventDefault();
      e.stopPropagation();
    });

    function resize() {
      const doc = getDoc();
      if (!doc) return;
      for (const card of cards()) {
        const [bw, bh] = fitBox(...doc.info.pageSizes[Number(card.dataset.page)], size);
        const frame = card.querySelector<HTMLElement>(".org-frame")!;
        const box = card.querySelector<HTMLElement>(".page")!;
        frame.style.width = frame.style.height = `${size}px`;
        box.style.width = `${bw}px`;
        box.style.height = `${bh}px`;
      }
    }
    return {
      render,
      resize,
      cards,
      request: () => grid.querySelectorAll<HTMLElement>('.page[data-visible="1"]').forEach(request),
      stop: () => (observer.disconnect(), grid.replaceChildren()),
    };
  }

  const [mainEl, sideEl] = root.querySelectorAll<HTMLElement>(".org-grid");
  let sideDoc: OrgDoc | null = null;
  const sideOf = () => (sideDoc && d.docs().includes(sideDoc) && sideDoc !== d.active() ? sideDoc : null);
  const mainGrid = makeGrid(mainEl, () => d.active(), true);
  const sideGrid = makeGrid(sideEl, sideOf, false);

  function sideMenu(e: MouseEvent) {
    const others = d.docs().filter((x) => x !== d.active());
    const items: MenuItem[] = others.map((o) => ({ label: o.name, run: () => showSide(o) }));
    if (items.length) items.push({ sep: true });
    items.push({ label: "Open a file alongside…", run: async () => { const o = await d.openInBackground(); if (o) showSide(o); } });
    if (sideOf()) items.push({ label: "Close the second pane", run: () => showSide(null) });
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, items, "Show alongside");
  }
  function showSide(doc: OrgDoc | null) {
    sideDoc = doc;
    renderSide();
    if (doc) d.status(`Drag pages between ${d.active()?.name} and ${doc.name} to copy them.`);
  }
  function renderSide() {
    const doc = sideOf();
    sidePane.classList.toggle("hidden", !doc);
    root.querySelector(".org-side-name")!.textContent = doc ? `${doc.name} · ${plural(doc.info.pageCount)}` : "";
    sideGrid.render();
  }
  root.querySelector<HTMLButtonElement>(".org-side-close")!.onclick = () => showSide(null);

  function updateSplitButton() {
    const doc = d.active();
    const n = doc ? splitsOf(doc).size : 0;
    splitBtn.classList.toggle("hidden", !n);
    splitBtn.querySelector("span")!.textContent = ` Split into ${n + 1} files`;
  }
  splitBtn.onclick = async () => {
    const doc = d.active();
    if (!doc) return;
    try {
      await d.saveParts(doc, await d.engine.split(doc.info.id, { groups: splitGroups([...splitsOf(doc)], doc.info.pageCount) }));
      splitsOf(doc).clear();
      render();
    } catch (e) {
      d.status(`Split failed: ${(e as Error).message}`);
    }
  };

  // Drop pages on "new document" to pull them out into a new file (shown alongside).
  newDocZone.addEventListener("dragover", (e) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
    newDocZone.classList.add("over");
    hideCaret();
    d.status(`Drop to make a new document from ${plural(drag.pages.length)}`);
  });
  newDocZone.addEventListener("dragleave", () => newDocZone.classList.remove("over"));
  newDocZone.addEventListener("drop", async (e) => {
    e.preventDefault();
    const src = drag;
    drag = null;
    if (!src) return;
    const nd = await d.newDocument(src.doc, src.pages);
    if (nd && src.doc === d.active()) showSide(nd);
  });

  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") (e.stopPropagation(), close());
  });

  let resizeTimer = 0;
  sizeInput.addEventListener("input", () => {
    size = Number(sizeInput.value);
    localStorage.setItem(SIZE_KEY, String(size));
    mainGrid.resize();
    sideGrid.resize();
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => (mainGrid.request(), sideGrid.request()), 150);
  });
  root.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    sizeInput.value = String(Math.max(90, Math.min(360, size + (e.deltaY < 0 ? 20 : -20))));
    sizeInput.dispatchEvent(new Event("input"));
  }, { passive: false });

  const isOpen = () => !root.classList.contains("hidden");
  function render() {
    const doc = d.active();
    if (!doc) return close();
    root.querySelector(".org-count")!.textContent = plural(doc.info.pageCount);
    mainGrid.render();
    renderSide();
    updateSplitButton();
  }
  function open() {
    if (!d.active()) return d.status("Open a document first");
    root.classList.remove("hidden");
    document.body.classList.add("organizing");
    render();
    const doc = d.active();
    if (doc) requestAnimationFrame(() => mainGrid.cards()[doc.page]?.scrollIntoView({ block: "center" }));
    mainEl.focus();
    d.status("Drag pages to reorder, or drag PDFs and images from Explorer between pages to insert them. Esc to go back.");
  }
  function close() {
    if (!isOpen()) return;
    root.classList.add("hidden");
    document.body.classList.remove("organizing");
    mainGrid.stop();
    sideGrid.stop();
    hideCaret();
  }

  return {
    open,
    close,
    toggle: () => (isOpen() ? close() : open()),
    isOpen,
    /** Call after a document changes (or the tab switches) so the grids match. */
    refresh: () => isOpen() && render(),
    showSide,
  };
}
