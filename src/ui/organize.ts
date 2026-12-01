// Organize pages: a full-window grid of page thumbnails for assembling documents quickly.
// Drag pages to reorder them, and drag PDFs or images straight from Explorer / Finder (or a
// browser's downloads list) into the exact gap between pages where they belong.
import { gridDropTarget, fitBox, movedRange, type Box } from "./organizegrid";
import { icon } from "./ribbon";
import { RotateCcw, RotateCw, Trash2, FileInput, FilePlus2, FileOutput, Copy } from "lucide";

export interface OrganizeTab {
  info: { pageCount: number; pageSizes: [number, number][] };
  selected: Set<number>;
  anchor: number;
  page: number;
}

export interface OrganizeDeps {
  host: HTMLElement;
  tab(): OrganizeTab | null;
  /** Queue a thumbnail render into `el` (it receives a canvas) at the given scale. */
  render(el: HTMLElement, page: number, scale: number): void;
  move(pages: number[], at: number): Promise<void>;
  /** Insert dropped files at `at`; resolves to the number of pages added. */
  insert(files: FileList, at: number): Promise<number>;
  rotate(pages: number[], degrees: number): Promise<void>;
  remove(pages: number[]): Promise<void>;
  run(cmd: string): void;
  goToPage(i: number): void;
  status(msg: string): void;
}

const MIME = "application/x-hds-pages";
const SIZE_KEY = "hdfstudio.organizeSize";

export function setupOrganize(d: OrganizeDeps) {
  const root = document.createElement("section");
  root.id = "organize";
  root.className = "hidden";
  root.tabIndex = -1;
  root.innerHTML = `
    <div class="org-bar">
      <b class="org-title">Organize pages</b>
      <span class="org-count muted"></span>
      <span class="org-hint muted">Drag pages to reorder. Drag PDFs or images from Explorer between pages to insert them.</span>
      <span class="org-spacer"></span>
      <span class="org-tools"></span>
      <label class="org-size" title="Thumbnail size"><span class="muted">Size</span><input type="range" min="90" max="360" step="10" /></label>
      <button class="primary org-done" title="Back to the document (Esc)">Done</button>
    </div>
    <div class="org-grid" tabindex="0"></div>
    <div class="org-caret hidden"></div>`;
  d.host.append(root);
  const grid = root.querySelector<HTMLElement>(".org-grid")!;
  const caret = root.querySelector<HTMLElement>(".org-caret")!;
  const sizeInput = root.querySelector<HTMLInputElement>(".org-size input")!;
  let size = Number(localStorage.getItem(SIZE_KEY)) || 170;
  sizeInput.value = String(size);

  const tools = root.querySelector<HTMLElement>(".org-tools")!;
  const toolBtn = (cmd: string, title: string, node: Parameters<typeof icon>[0]) => {
    const b = document.createElement("button");
    b.className = "icon-btn";
    b.title = title;
    b.append(icon(node, 17));
    b.onclick = () => d.run(cmd);
    tools.append(b);
  };
  toolBtn("insertFile", "Insert pages from files (choose pages and position)…", FileInput);
  toolBtn("insertBlank", "Insert a blank page after the current page", FilePlus2);
  toolBtn("duplicateSelected", "Duplicate selected pages", Copy);
  toolBtn("rotateLeft", "Rotate selected pages left (Ctrl+[)", RotateCcw);
  toolBtn("rotateRight", "Rotate selected pages right (Ctrl+])", RotateCw);
  toolBtn("extractSelected", "Extract selected pages to a new tab", FileOutput);
  toolBtn("deleteSelected", "Delete selected pages (Delete)", Trash2);
  root.querySelector<HTMLButtonElement>(".org-done")!.onclick = () => close();

  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        el.dataset.visible = e.isIntersecting ? "1" : "0";
        if (e.isIntersecting) request(el);
        else if (el.querySelector("canvas")) {
          el.querySelector("canvas")!.remove();
          delete el.dataset.scale;
        }
      }
    },
    { root: grid, rootMargin: "60% 0px" },
  );
  function request(box: HTMLElement) {
    const t = d.tab();
    if (!t) return;
    const p = Number(box.dataset.page);
    const [bw] = fitBox(...t.info.pageSizes[p], size);
    d.render(box, p, +((bw / t.info.pageSizes[p][0]) * (window.devicePixelRatio || 1)).toFixed(3));
  }

  const cards = () => [...grid.querySelectorAll<HTMLElement>(".org-card")];
  const isOpen = () => !root.classList.contains("hidden");

  function render() {
    observer.disconnect();
    grid.replaceChildren();
    const t = d.tab();
    if (!t) return close();
    root.querySelector(".org-count")!.textContent = `${t.info.pageCount} page${t.info.pageCount === 1 ? "" : "s"}`;
    t.info.pageSizes.forEach(([w, h], i) => {
      const card = document.createElement("div");
      card.className = "org-card";
      card.dataset.page = String(i);
      card.draggable = true;
      if (t.selected.has(i)) card.classList.add("selected");
      if (i === t.page) card.classList.add("current");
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
      const act = (title: string, node: Parameters<typeof icon>[0], fn: () => void) => {
        const b = document.createElement("button");
        b.className = "icon-btn";
        b.title = title;
        b.append(icon(node, 15));
        b.onclick = (e) => (e.stopPropagation(), fn());
        b.ondblclick = (e) => e.stopPropagation();
        acts.append(b);
      };
      act("Rotate left", RotateCcw, () => void d.rotate(pagesFor(i), -90));
      act("Rotate right", RotateCw, () => void d.rotate(pagesFor(i), 90));
      act("Delete", Trash2, () => {
        const p = pagesFor(i);
        if (p.length >= t.info.pageCount) return d.status("Can't delete every page");
        void d.remove(p);
      });
      frame.append(acts);
      const label = document.createElement("span");
      label.textContent = String(i + 1);
      card.append(frame, label);
      card.onclick = (e) => select(i, e);
      card.ondblclick = () => (close(), d.goToPage(i));
      grid.append(card);
      observer.observe(box);
    });
  }
  /** Act on the whole selection when the clicked page is part of it, otherwise just that page. */
  function pagesFor(i: number) {
    const t = d.tab();
    return t && t.selected.has(i) && t.selected.size > 1 ? [...t.selected].sort((a, b) => a - b) : [i];
  }
  function paintSelection() {
    const t = d.tab();
    if (!t) return;
    cards().forEach((c, k) => {
      c.classList.toggle("selected", t.selected.has(k));
      c.classList.toggle("current", k === t.page);
    });
  }
  function select(i: number, e: MouseEvent | KeyboardEvent) {
    const t = d.tab();
    if (!t) return;
    if (e.shiftKey) {
      const [a, b] = [Math.min(t.anchor, i), Math.max(t.anchor, i)];
      if (!(e.ctrlKey || e.metaKey)) t.selected.clear();
      for (let k = a; k <= b; k++) t.selected.add(k);
    } else if (e.ctrlKey || e.metaKey) {
      t.selected.has(i) ? t.selected.delete(i) : t.selected.add(i);
      t.anchor = i;
    } else {
      t.selected = new Set([i]);
      t.anchor = i;
    }
    t.page = i;
    paintSelection();
    cards()[i]?.scrollIntoView({ block: "nearest" });
    d.status(t.selected.size > 1 ? `${t.selected.size} pages selected` : `Page ${i + 1}`);
  }

  // ---------- Drag and drop ----------
  let dragging: number[] | null = null;
  grid.addEventListener("dragstart", (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>(".org-card");
    const t = d.tab();
    if (!card || !t) return;
    const i = Number(card.dataset.page);
    if (!t.selected.has(i)) select(i, e);
    dragging = [...t.selected].sort((a, b) => a - b);
    e.dataTransfer!.effectAllowed = "move";
    e.dataTransfer!.setData(MIME, dragging.join(","));
    e.dataTransfer!.setData("text/plain", `${dragging.length} page(s)`);
    if (dragging.length > 1) {
      const badge = Object.assign(document.createElement("div"), { className: "org-dragbadge", textContent: `${dragging.length} pages` });
      document.body.append(badge);
      e.dataTransfer!.setDragImage(badge, 20, 20);
      setTimeout(() => badge.remove(), 0);
    }
    requestAnimationFrame(() => cards().forEach((c, k) => c.classList.toggle("dragging", dragging?.includes(k) ?? false)));
  });
  grid.addEventListener("dragend", () => {
    dragging = null;
    cards().forEach((c) => c.classList.remove("dragging"));
    hideCaret();
  });

  const kind = (e: DragEvent): "pages" | "files" | null => {
    const types = [...(e.dataTransfer?.types ?? [])];
    if (dragging || types.includes(MIME)) return "pages";
    if (types.includes("Files")) return "files";
    return null;
  };
  function target(e: DragEvent) {
    const boxes: Box[] = cards().map((c) => c.getBoundingClientRect());
    const t = d.tab();
    if (!boxes.length) return t ? { at: 0, card: -1, side: "left" as const } : null;
    return gridDropTarget(boxes, e.clientX, e.clientY);
  }
  function showCaret(card: number, side: "left" | "right") {
    const el = cards()[card];
    if (!el) return hideCaret();
    const r = el.getBoundingClientRect(), host = root.getBoundingClientRect();
    const gap = 8; // half the grid gap, so the caret sits between cards
    caret.style.left = `${(side === "left" ? r.left - gap : r.right + gap) - host.left - 2}px`;
    caret.style.top = `${r.top - host.top + 4}px`;
    caret.style.height = `${r.height - 8}px`;
    caret.classList.remove("hidden");
  }
  function hideCaret() {
    caret.classList.add("hidden");
    grid.classList.remove("dropping");
  }
  let scrollTimer = 0;
  function autoScroll(y: number) {
    const r = grid.getBoundingClientRect();
    const edge = 60;
    const v = y < r.top + edge ? -(r.top + edge - y) : y > r.bottom - edge ? y - (r.bottom - edge) : 0;
    clearInterval(scrollTimer);
    if (v) scrollTimer = window.setInterval(() => (grid.scrollTop += v / 3), 16);
  }

  grid.addEventListener("dragover", (e) => {
    const k = kind(e);
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = k === "pages" ? "move" : "copy";
    autoScroll(e.clientY);
    const tg = target(e);
    if (!tg) return;
    grid.classList.add("dropping");
    if (tg.card >= 0) showCaret(tg.card, tg.side);
    const n = k === "files" ? e.dataTransfer!.items.length : 0;
    const where = tg.at === 0 ? "at the start" : tg.at >= cards().length ? "at the end" : `between pages ${tg.at} and ${tg.at + 1}`;
    d.status(k === "files" ? `Drop to insert ${n > 1 ? `${n} files` : "the file"} ${where}` : `Drop to move ${dragging?.length ?? ""} page(s) ${where}`);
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
    const tg = target(e);
    const t = d.tab();
    if (!tg || !t) return;
    if (k === "pages" && dragging) {
      const pages = dragging;
      dragging = null;
      const after = movedRange(pages, tg.at);
      if (after.every((p, j) => p === pages[j])) return d.status("Pages are already there");
      await d.move(pages, tg.at);
      const now = d.tab();
      if (now) (now.selected = new Set(after)), (now.page = after[0]), paintSelection();
    } else if (k === "files" && e.dataTransfer?.files.length) {
      const added = await d.insert(e.dataTransfer.files, tg.at);
      const now = d.tab();
      if (now && added) {
        now.selected = new Set([...Array(added).keys()].map((j) => tg.at + j));
        now.anchor = tg.at;
        now.page = tg.at;
        paintSelection();
        cards()[tg.at]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
  });

  grid.addEventListener("keydown", (e) => {
    const t = d.tab();
    if (!t) return;
    const n = t.info.pageCount;
    const perRow = Math.max(1, cards().filter((c) => c.offsetTop === cards()[0]?.offsetTop).length);
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: perRow, ArrowUp: -perRow };
    if (e.key in step) {
      select(Math.max(0, Math.min(n - 1, t.page + step[e.key])), e);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (t.selected.size >= n) d.status("Can't delete every page");
      else d.run("deleteSelected");
    } else if (e.key === "Enter") (close(), d.goToPage(t.page));
    else if (e.key === "a" && (e.ctrlKey || e.metaKey)) {
      t.selected = new Set([...Array(n).keys()]);
      paintSelection();
    } else return;
    // Handled here: keep it from also reaching the page view's comment/image shortcuts.
    e.preventDefault();
    e.stopPropagation();
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") (e.stopPropagation(), close());
  });

  sizeInput.addEventListener("input", () => {
    size = Number(sizeInput.value);
    localStorage.setItem(SIZE_KEY, String(size));
    const t = d.tab();
    if (!t) return;
    for (const card of cards()) {
      const p = Number(card.dataset.page);
      const frame = card.querySelector<HTMLElement>(".org-frame")!;
      const box = card.querySelector<HTMLElement>(".page")!;
      const [bw, bh] = fitBox(...t.info.pageSizes[p], size);
      frame.style.width = frame.style.height = `${size}px`;
      box.style.width = `${bw}px`;
      box.style.height = `${bh}px`;
    }
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => grid.querySelectorAll<HTMLElement>('.page[data-visible="1"]').forEach(request), 150);
  });
  let resizeTimer = 0;
  // Ctrl+wheel resizes the thumbnails, like zoom in the page view.
  grid.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    sizeInput.value = String(Math.max(90, Math.min(360, size + (e.deltaY < 0 ? 20 : -20))));
    sizeInput.dispatchEvent(new Event("input"));
  }, { passive: false });

  function open() {
    if (!d.tab()) return d.status("Open a document first");
    root.classList.remove("hidden");
    document.body.classList.add("organizing");
    render();
    const t = d.tab();
    if (t) requestAnimationFrame(() => cards()[t.page]?.scrollIntoView({ block: "center" }));
    grid.focus();
    d.status("Drag pages to reorder, or drag PDFs and images from Explorer between pages to insert them. Esc to go back.");
  }
  function close() {
    if (!isOpen()) return;
    root.classList.add("hidden");
    document.body.classList.remove("organizing");
    observer.disconnect();
    grid.replaceChildren();
    hideCaret();
  }

  return {
    open,
    close,
    toggle: () => (isOpen() ? close() : open()),
    isOpen,
    /** Call after the document changes (or the tab switches) so the grid matches it. */
    refresh: () => isOpen() && render(),
  };
}
