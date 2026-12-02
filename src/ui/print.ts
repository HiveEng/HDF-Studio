// Printing: render the chosen pages at print resolution and hand them to the system print dialog
// (printer, copies, duplex and colour are chosen there). "Actual size" keeps drawings to scale.
// The sheet layout (paper, orientation, scale, position) is computed here once, so the print
// preview and the printed sheet always agree.
import type { Progress } from "./progress";

export type Fit = "actual" | "fit" | "shrink";
export type Orientation = "auto" | "portrait" | "landscape";

/** Paper sizes in points (portrait). "printer" leaves the paper to the printer's default. */
export const PAPERS: Record<string, { label: string; size?: [number, number] }> = {
  printer: { label: "Printer default" },
  letter: { label: "Letter (8.5 × 11 in)", size: [612, 792] },
  legal: { label: "Legal (8.5 × 14 in)", size: [612, 1008] },
  tabloid: { label: "Tabloid / 11 × 17 in", size: [792, 1224] },
  archc: { label: "ARCH C (18 × 24 in)", size: [1296, 1728] },
  archd: { label: "ARCH D (24 × 36 in)", size: [1728, 2592] },
  a4: { label: "A4 (210 × 297 mm)", size: [595.28, 841.89] },
  a3: { label: "A3 (297 × 420 mm)", size: [841.89, 1190.55] },
};
/** The preview assumes Letter when the paper is left to the printer. */
const ASSUMED = PAPERS.letter.size!;
/** Margin kept clear on each side when scaling to the paper (8 mm). */
export const FIT_MARGIN = (8 / 25.4) * 72;

export interface PrintLayout {
  fit: Fit;
  paper: string;
  orientation: Orientation;
}

export interface Sheet {
  /** Sheet size in points. */
  w: number;
  h: number;
  /** Page image box on the sheet, in points from the top-left. */
  x: number;
  y: number;
  iw: number;
  ih: number;
  /** Print scale (1 = 100%). */
  scale: number;
  landscape: boolean;
  /** True when the paper size is a guess (printer default). */
  assumed: boolean;
  /** Actual size on paper smaller than the page: the edges will be cut off. */
  clipped: boolean;
}

/** Where a page of the given size lands on the printed sheet. */
export function sheetLayout(page: [number, number], o: PrintLayout): Sheet {
  const [pw, ph] = page;
  const paper = PAPERS[o.paper]?.size;
  if (o.fit === "actual" && (!paper || o.paper === "printer")) {
    // Each sheet is the page's own size: a drawing prints to scale on matching paper.
    return { w: pw, h: ph, x: 0, y: 0, iw: pw, ih: ph, scale: 1, landscape: pw > ph, assumed: false, clipped: false };
  }
  const base = paper ?? ASSUMED;
  const landscape = o.orientation === "auto" ? pw > ph : o.orientation === "landscape";
  const [w, h] = landscape ? [Math.max(...base), Math.min(...base)] : [Math.min(...base), Math.max(...base)];
  let scale = 1;
  if (o.fit !== "actual") {
    const fitScale = Math.min((w - 2 * FIT_MARGIN) / pw, (h - 2 * FIT_MARGIN) / ph);
    scale = o.fit === "shrink" ? Math.min(1, fitScale) : fitScale;
  }
  const iw = pw * scale, ih = ph * scale;
  return { w, h, x: (w - iw) / 2, y: (h - ih) / 2, iw, ih, scale, landscape, assumed: !paper, clipped: iw > w + 0.5 || ih > h + 0.5 };
}

export interface PrintJob extends Partial<Omit<PrintLayout, "fit">> {
  pages: number[];
  /** Page sizes in points, indexed by page number. */
  sizes: [number, number][];
  dpi: number;
  markups: boolean;
  fit: Fit;
  render(page: number, dpi: number, markups: boolean): Promise<{ png: Uint8Array; dpi: number }>;
  progress?: Progress;
}

/** Build the print document; returns false if cancelled. Exported for tests via buildPrintHtml. */
export async function printPages(job: PrintJob): Promise<boolean> {
  const urls: string[] = [];
  const layout: PrintLayout = { fit: job.fit, paper: job.paper ?? "printer", orientation: job.orientation ?? "auto" };
  try {
    for (let i = 0; i < job.pages.length; i++) {
      if (job.progress?.cancelled) return false;
      job.progress?.set(i / job.pages.length, `Preparing page ${i + 1} of ${job.pages.length}…`);
      const { png } = await job.render(job.pages[i], job.dpi, job.markups);
      urls.push(URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" })));
    }
    job.progress?.set(1, "Opening the print dialog…");
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    Object.assign(frame.style, { position: "fixed", width: "0", height: "0", border: "0", right: "0", bottom: "0" });
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(buildPrintHtml(job.pages.map((p, i) => ({ url: urls[i], size: job.sizes[p] })), layout));
    doc.close();
    await Promise.all([...doc.images].map((im) => im.decode().catch(() => {})));
    job.progress?.close();
    await new Promise<void>((resolve) => {
      const win = frame.contentWindow!;
      // print() blocks in most webviews; afterprint covers the ones where it doesn't.
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        setTimeout(() => frame.remove(), 500);
        resolve();
      };
      win.addEventListener("afterprint", finish);
      win.focus();
      win.print();
      setTimeout(finish, 1000);
    });
    return true;
  } finally {
    setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 60_000);
  }
}

/** One printed sheet per page, each placed exactly where sheetLayout (and so the preview) puts it. */
export function buildPrintHtml(pages: { url: string; size: [number, number] }[], layout: Fit | PrintLayout): string {
  const o: PrintLayout = typeof layout === "string" ? { fit: layout, paper: "printer", orientation: "auto" } : layout;
  const sheets = pages.map((p) => ({ url: p.url, s: sheetLayout(p.size, o) }));
  // Printer-default paper (when scaling): only the orientation is set; the image fills the printable area.
  const free = o.paper === "printer" && o.fit !== "actual";
  const key = (s: Sheet) => (free ? (s.landscape ? "landscape" : "portrait") : `${round(s.w)}pt ${round(s.h)}pt`);
  const names = [...new Set(sheets.map((x) => key(x.s)))];
  const rules = names.map((k, i) => `@page s${i} { size: ${k}; margin: ${free ? "8mm" : "0"}; }`);
  const body = sheets
    .map(({ url, s }) => {
      const page = `page: s${names.indexOf(key(s))}`;
      if (free) return `<div class="pg fit" style="${page}"><img src="${url}"></div>`;
      return `<div class="pg" style="${page}; width:${round(s.w)}pt; height:${round(s.h)}pt"><img src="${url}" style="left:${round(s.x)}pt; top:${round(s.y)}pt; width:${round(s.iw)}pt; height:${round(s.ih)}pt"></div>`;
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>
${rules.join("\n")}
html, body { margin: 0; padding: 0; background: #fff; }
.pg { break-after: page; overflow: hidden; position: relative; }
.pg:last-child { break-after: auto; }
.pg img { position: absolute; display: block; }
.pg.fit { width: 100%; height: 100vh; display: flex; align-items: center; justify-content: center; }
.pg.fit img { position: static; max-width: 100%; max-height: 100%; object-fit: contain; }
</style></head><body>${body}</body></html>`;
}
const round = (n: number) => Math.round(n * 100) / 100;
