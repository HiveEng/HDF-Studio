// Print dialog with a live preview: every setting (pages, size, paper, orientation, markups)
// redraws the sheet as it will come out of the printer, using the same renderer and the same
// sheet layout as the print itself. Printer, copies, duplex and colour are chosen in the
// system dialog that follows.
import { PAPERS, sheetLayout, type Fit, type Orientation } from "./print";

export interface PrintSettings {
  pages: number[];
  fit: Fit;
  paper: string;
  orientation: Orientation;
  markups: boolean;
  dpi: number;
}

export interface PrintDialogOptions {
  title: string;
  pageCount: number;
  current: number;
  /** Pages selected in the Pages panel (more than one), if any. */
  selected?: number[];
  sizes: [number, number][];
  render(page: number, dpi: number, markups: boolean): Promise<{ png: Uint8Array; dpi: number }>;
  parseRanges(text: string, count: number): number[];
  formatRanges(pages: number[]): string;
}

const STORE = "hdfstudio.print";

function load(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e: HTMLElementTagNameMap[K] = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

function select(name: string, options: [string, string][], value: string) {
  const s = el("select", { name });
  for (const [v, t] of options) s.append(new Option(t, v, false, v === value));
  if (![...s.options].some((o) => o.selected)) s.selectedIndex = 0;
  return s;
}

const inches = (pt: number) => `${Math.round((pt / 72) * 100) / 100}`;

/** Opens the print dialog with its preview. Resolves with the settings, or null if cancelled. */
export function showPrintDialog(o: PrintDialogOptions): Promise<PrintSettings | null> {
  return new Promise((resolve) => {
    const saved = load();
    const back = el("div", { className: "modal-back" });
    const form = el("form", { className: "modal printpv" });
    form.setAttribute("aria-label", o.title);

    const which = select(
      "which",
      [
        ["all", `All pages (${o.pageCount})`],
        ["current", `Current page (${o.current + 1})`],
        ...(o.selected && o.selected.length > 1 ? [["selected", `Selected pages (${o.formatRanges(o.selected)})`] as [string, string]] : []),
        ["range", "Page range…"],
      ],
      o.selected && o.selected.length > 1 ? "selected" : "all",
    );
    const range = el("input", { name: "range", placeholder: 'e.g. "1-3, 7, 10-", "odd", "even"' });
    const fit = select("fit", [["actual", "Actual size (keeps drawings to scale)"], ["fit", "Fit to paper"], ["shrink", "Shrink oversized pages"]], saved.fit ?? "actual");
    const paper = select("paper", Object.entries(PAPERS).map(([k, p]) => [k, p.label]), saved.paper ?? "printer");
    const orient = select("orientation", [["auto", "Auto (match each page)"], ["portrait", "Portrait"], ["landscape", "Landscape"]], saved.orientation ?? "auto");
    const markups = select("markups", [["yes", "Document and markups"], ["no", "Document only (no comments or form fields)"]], saved.markups ?? "yes");
    const dpi = select("dpi", [["150", "Draft (150 dpi, faster)"], ["300", "Standard (300 dpi)"], ["600", "High (600 dpi, for fine drawing detail)"]], saved.dpi ?? "300");

    const row = (label: string, input: HTMLElement, hint?: string) => {
      const l = el("label", {}, el("span", { textContent: label }), input);
      if (hint) l.append(el("small", { textContent: hint }));
      return l;
    };
    const paperRow = row("Paper", paper);
    const orientRow = row("Orientation", orient);
    const fitHint = el("small");
    const fitRow = row("Size", fit);
    fitRow.append(fitHint);
    const controls = el(
      "div",
      { className: "pv-controls" },
      row("Pages", which),
      row("Or a page range", range),
      fitRow,
      paperRow,
      orientRow,
      row("Include", markups),
      row("Quality", dpi, "Choose the printer, copies and colour in the next window."),
    );

    // Preview: one sheet at a time, drawn to the paper's proportions.
    const sheetEl = el("div", { className: "pv-sheet" });
    const img = el("img", { alt: "" });
    const spinner = el("div", { className: "pv-loading", textContent: "Rendering…" });
    sheetEl.append(img, spinner);
    const stage = el("div", { className: "pv-stage" }, sheetEl);
    const prev = el("button", { type: "button", textContent: "‹", title: "Previous sheet (Page Up)" });
    const next = el("button", { type: "button", textContent: "›", title: "Next sheet (Page Down)" });
    const counter = el("span", { className: "pv-count" });
    const info = el("div", { className: "pv-info muted" });
    const nav = el("div", { className: "pv-nav" }, prev, counter, next);
    const preview = el("div", { className: "pv-preview" }, stage, nav, info);

    const h = el("h2", { textContent: o.title });
    const body = el("div", { className: "pv-body" }, controls, preview);
    const cancel = el("button", { type: "button", textContent: "Cancel" });
    const ok = el("button", { type: "submit", textContent: "Print…", className: "primary" });
    form.append(h, body, el("div", { className: "modal-buttons" }, cancel, ok));
    back.append(form);
    document.body.append(back);

    let pages: number[] = [];
    let at = 0;
    let token = 0;
    const cache = new Map<string, Promise<string>>();
    const urls: string[] = [];

    const settings = (): Omit<PrintSettings, "pages"> => ({
      fit: fit.value as Fit,
      paper: paper.value,
      orientation: orient.value as Orientation,
      markups: markups.value === "yes",
      dpi: +dpi.value,
    });

    const pageList = (): number[] => {
      const w = range.value.trim() && which.value === "all" ? "range" : which.value;
      if (w === "current") return [o.current];
      if (w === "selected" && o.selected) return o.selected;
      if (w === "range") return o.parseRanges(range.value, o.pageCount);
      return [...Array(o.pageCount).keys()];
    };

    const image = (page: number, withMarkups: boolean) => {
      const key = `${page}|${withMarkups}`;
      let p = cache.get(key);
      if (!p) {
        const [w, h] = o.sizes[page];
        // About 1000 px on the long side is plenty for an on-screen preview.
        const res = Math.max(12, Math.min(110, (1000 * 72) / Math.max(w, h, 1)));
        p = o.render(page, res, withMarkups).then(({ png }) => {
          const u = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
          urls.push(u);
          return u;
        });
        p.catch(() => cache.delete(key));
        cache.set(key, p);
      }
      return p;
    };

    const draw = async () => {
      const s = settings();
      const actual = s.fit === "actual";
      fitHint.textContent = actual
        ? s.paper === "printer"
          ? "Each page prints at its own size, so use paper that matches (e.g. 11x17 or ARCH D for drawings)."
          : "Pages print at 100%, centred on the paper. Larger pages are cut off at the edges."
        : s.fit === "shrink"
          ? "Pages larger than the paper are reduced to fit; smaller ones print at 100%."
          : "Pages are enlarged or reduced to fill the paper.";
      orient.disabled = actual && s.paper === "printer";
      ok.disabled = !pages.length;
      if (!pages.length) {
        counter.textContent = "No pages";
        sheetEl.hidden = true;
        return;
      }
      sheetEl.hidden = false;
      at = Math.max(0, Math.min(at, pages.length - 1));
      prev.disabled = at === 0;
      next.disabled = at === pages.length - 1;
      const page = pages[at];
      counter.textContent = `Sheet ${at + 1} of ${pages.length} · page ${page + 1}`;
      const sh = sheetLayout(o.sizes[page], { fit: s.fit, paper: s.paper, orientation: s.orientation });
      // Fit the sheet into the stage, keeping its proportions.
      const sw = stage.clientWidth - 24 || 360, shh = stage.clientHeight - 24 || 420;
      const k = Math.min(sw / sh.w, shh / sh.h);
      Object.assign(sheetEl.style, { width: `${sh.w * k}px`, height: `${sh.h * k}px` });
      Object.assign(img.style, { left: `${(sh.x / sh.w) * 100}%`, top: `${(sh.y / sh.h) * 100}%`, width: `${(sh.iw / sh.w) * 100}%`, height: `${(sh.ih / sh.h) * 100}%` });
      const paperName = sh.assumed ? "Printer default paper (shown as Letter)" : s.paper === "printer" ? "Paper matches the page" : PAPERS[s.paper].label.replace(/ \(.*\)$/, "");
      info.textContent = [
        `${paperName}, ${sh.landscape ? "landscape" : "portrait"}`,
        `${inches(sh.w)} × ${inches(sh.h)} in`,
        `Scale ${Math.round(sh.scale * 100)}%`,
        sh.clipped ? "Page is larger than the paper: edges will be cut off" : "",
      ].filter(Boolean).join(" · ");
      info.classList.toggle("warn", sh.clipped);
      const mine = ++token;
      spinner.hidden = false;
      try {
        const u = await image(page, s.markups);
        if (mine === token) img.src = u;
      } catch (e) {
        if (mine === token) info.textContent = `Preview failed: ${(e as Error).message}`;
      } finally {
        if (mine === token) spinner.hidden = true;
      }
    };

    const refreshPages = () => {
      range.disabled = which.value !== "range" && which.value !== "all";
      try {
        pages = pageList();
        range.setCustomValidity("");
      } catch (e) {
        pages = [];
        range.setCustomValidity((e as Error).message);
        info.textContent = (e as Error).message;
      }
      at = 0;
      void draw();
    };

    which.onchange = () => {
      if (which.value === "range") range.focus();
      refreshPages();
    };
    range.oninput = refreshPages;
    for (const s of [fit, paper, orient, markups, dpi]) s.onchange = () => void draw();
    prev.onclick = () => (at--, void draw());
    next.onclick = () => (at++, void draw());
    const ro = new ResizeObserver(() => void draw());
    ro.observe(stage);

    const done = (v: PrintSettings | null) => {
      ro.disconnect();
      back.remove();
      setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 1000);
      resolve(v);
    };
    cancel.onclick = () => done(null);
    back.addEventListener("keydown", (e) => {
      if (e.key === "Escape") e.stopPropagation(), done(null);
      else if (e.key === "PageDown" && at < pages.length - 1) e.preventDefault(), at++, void draw();
      else if (e.key === "PageUp" && at > 0) e.preventDefault(), at--, void draw();
    });
    back.addEventListener("mousedown", (e) => e.target === back && done(null));
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!pages.length) return;
      const s = settings();
      try {
        localStorage.setItem(STORE, JSON.stringify({ ...load(), fit: s.fit, paper: s.paper, orientation: s.orientation, markups: s.markups ? "yes" : "no", dpi: String(s.dpi) }));
      } catch {}
      done({ pages, ...s });
    };

    refreshPages();
    which.focus();
  });
}
