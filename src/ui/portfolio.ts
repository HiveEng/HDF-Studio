// PDF portfolio view: lists a collection's files (with its columns and folders) in place of the
// "open this portfolio in Acrobat" cover page. PDFs open in new tabs; other files open in their app or save.
import type { Portfolio, PortfolioItem, PortfolioField } from "../engine/portfolio";
import { icon } from "./ribbon";
import { showMenu } from "./contextmenu";
import * as I from "lucide";

export interface PortfolioDeps {
  engine: {
    portfolio(id: number): Promise<Portfolio | null>;
    getAttachment(id: number, key: string): Promise<Uint8Array>;
  };
  /** Viewer element: the portfolio view is placed above the pages. */
  host: HTMLElement;
  pagesEl: HTMLElement;
  openPdf(name: string, data: Uint8Array): Promise<void>;
  canOpenExternally(name: string): boolean;
  openExternally(name: string, data: Uint8Array): Promise<void>;
  saveBytes(name: string, data: Uint8Array): Promise<void>;
  saveMany(files: { name: string; data: Uint8Array }[]): Promise<void>;
  status(msg: string): void;
}

interface State { p: Portfolio; cover: boolean; folder: number | null; sort: { key: string; ascending: boolean } | null }

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
};
const size = (n: number | null) => (n === null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fileIcon = (name: string) =>
  /\.pdf$/i.test(name) ? I.FileText
  : /\.(xlsx?|csv|ods)$/i.test(name) ? I.FileSpreadsheet
  : /\.(png|jpe?g|gif|bmp|tiff?|webp|heic)$/i.test(name) ? I.FileImage
  : /\.(zip|7z|rar)$/i.test(name) ? I.FileArchive
  : /\.(msg|eml)$/i.test(name) ? I.Mail
  : I.File;

/** Columns to show: the portfolio's own visible fields, or a sensible default when it has none. */
function columns(p: Portfolio): PortfolioField[] {
  const own = p.fields.filter((f) => f.visible);
  const cols = own.length ? own : [
    { key: "\0name", name: "Name", type: "F", order: 0, visible: true },
    { key: "\0desc", name: "Description", type: "Desc", order: 1, visible: true },
    { key: "\0mod", name: "Modified", type: "ModDate", order: 2, visible: true },
    { key: "\0size", name: "Size", type: "Size", order: 3, visible: true },
  ];
  // Always lead with the file name.
  return cols.some((c) => c.type === "F") ? cols : [{ key: "\0name", name: "Name", type: "F", order: -1, visible: true }, ...cols];
}
function cell(it: PortfolioItem, f: PortfolioField): { text: string; sort: string | number } {
  switch (f.type) {
    case "F": return { text: it.name, sort: it.name.toLowerCase() };
    case "Desc": return { text: it.description, sort: it.description.toLowerCase() };
    case "ModDate": return { text: it.modified ?? "", sort: it.modified ?? "" };
    case "CreationDate": return { text: it.created ?? "", sort: it.created ?? "" };
    case "Size": return { text: size(it.size), sort: it.size ?? -1 };
    case "CompressedSize": { const v = it.values[f.key]; return v ? { text: size(Number(v.sort)), sort: v.sort } : { text: "", sort: -1 }; }
    default: return it.values[f.key] ?? { text: "", sort: "" };
  }
}

export function setupPortfolio(d: PortfolioDeps) {
  const el = h("div", "portfolio hidden");
  el.id = "portfolio";
  d.host.insertBefore(el, d.pagesEl);
  const states = new Map<number, State>();
  let current: { id: number; name: string } | null = null;

  async function render(doc: { id: number; name: string } | null) {
    current = doc;
    if (!doc) return hide();
    // Re-read every time: attachments can be added or removed while the tab is open.
    const p = await d.engine.portfolio(doc.id).catch(() => null);
    if (current !== doc) return;
    if (!p || !p.items.length) return hide();
    let st = states.get(doc.id);
    if (!st) states.set(doc.id, (st = { p, cover: false, folder: p.rootFolder, sort: p.sort[0] ?? null }));
    st.p = p;
    if (st.folder !== null && !p.folders.some((f) => f.id === st!.folder)) st.folder = p.rootFolder;
    draw(doc, st);
  }
  function hide() {
    el.classList.add("hidden");
    el.replaceChildren();
    d.pagesEl.classList.remove("hidden");
  }

  function draw(doc: { id: number; name: string }, st: State) {
    const { p } = st;
    el.classList.remove("hidden");
    el.classList.toggle("as-notice", st.cover);
    d.pagesEl.classList.toggle("hidden", !st.cover);
    const count = `${p.items.length} file${p.items.length === 1 ? "" : "s"}`;
    if (st.cover) {
      const show = Object.assign(h("button", "primary", "Show files"), { type: "button", onclick: () => ((st.cover = false), draw(doc, st)) });
      el.replaceChildren(icon(I.FolderOpen, 16), h("span", "", `This PDF is a portfolio of ${count}. The page below is only its cover.`), show);
      return;
    }

    // Header
    const head = h("div", "pf-head");
    const title = h("div", "pf-title");
    const rootName = p.folders.find((f) => f.id === p.rootFolder)?.name;
    title.append(icon(I.FolderOpen, 20), h("b", "", rootName || doc.name.replace(/\.pdf$/i, "")), h("span", "muted", `PDF portfolio · ${count}`));
    const actions = h("div", "pf-actions");
    actions.append(
      Object.assign(h("button", "", "Save all files…"), { type: "button", title: "Save every file in this portfolio to a folder", onclick: () => void saveAll(doc, st) }),
      Object.assign(h("button", "", "Show cover page"), { type: "button", title: "Show the portfolio's cover page instead of its files", onclick: () => ((st.cover = true), draw(doc, st)) }),
    );
    head.append(title, actions);

    // Folder path
    const crumbs = h("div", "pf-crumbs");
    if (p.folders.length > 1 && st.folder !== null) {
      const chain: number[] = [];
      for (let f: number | null = st.folder, g = 0; f !== null && g < 64; g++) {
        chain.unshift(f);
        f = p.folders.find((x) => x.id === f)?.parent ?? null;
      }
      chain.forEach((id, i) => {
        if (i) crumbs.append(h("span", "muted", "›"));
        const name = p.folders.find((f) => f.id === id)?.name ?? "";
        const b = Object.assign(h("button", "link", i === 0 ? "All files" : name), { type: "button", onclick: () => ((st.folder = id), draw(doc, st)) });
        if (id === st.folder) b.disabled = true;
        crumbs.append(b);
      });
    }

    // Table
    const cols = columns(p);
    const table = h("table", "pf-table");
    const thead = h("thead");
    const hr = h("tr");
    for (const c of cols) {
      const th = h("th", c.type === "Size" || c.type === "CompressedSize" || c.type === "N" ? "num" : "", c.name);
      if (st.sort?.key === c.key) th.append(h("span", "pf-sort", st.sort.ascending ? " ▲" : " ▼"));
      th.onclick = () => {
        st.sort = st.sort?.key === c.key ? { key: c.key, ascending: !st.sort.ascending } : { key: c.key, ascending: true };
        draw(doc, st);
      };
      hr.append(th);
    }
    hr.append(h("th", "pf-act"));
    thead.append(hr);
    const tbody = h("tbody");

    const inFolder = (it: PortfolioItem) => p.folders.length <= 1 || st.folder === null || it.folder === st.folder || (it.folder === null && st.folder === p.rootFolder);
    const subfolders = p.folders.filter((f) => st.folder !== null && f.parent === st.folder);
    for (const f of subfolders) {
      const tr = h("tr", "pf-folder");
      tr.tabIndex = 0;
      const td = h("td", "pf-name");
      td.colSpan = cols.length + 1;
      const n = p.items.filter((i) => i.folder === f.id).length;
      const cellEl = h("div", "pf-cell");
      cellEl.append(icon(I.Folder, 16), h("span", "", f.name), h("span", "muted", `${n} file${n === 1 ? "" : "s"}`));
      td.append(cellEl);
      tr.append(td);
      const enter = () => ((st.folder = f.id), draw(doc, st));
      tr.ondblclick = enter;
      tr.onclick = enter;
      tr.onkeydown = (e) => e.key === "Enter" && enter();
      tbody.append(tr);
    }

    const sortCol = cols.find((c) => c.key === st.sort?.key) ?? p.fields.find((f) => f.key === st.sort?.key);
    const items = p.items.filter(inFolder);
    if (sortCol) {
      const dir = st.sort!.ascending ? 1 : -1;
      items.sort((a, b) => {
        const x = cell(a, sortCol).sort, y = cell(b, sortCol).sort;
        return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir || a.name.localeCompare(b.name);
      });
    } else items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    for (const it of items) {
      const tr = h("tr");
      tr.tabIndex = 0;
      tr.title = it.pdf ? "Double-click to open in a new tab" : d.canOpenExternally(it.name) ? "Double-click to open in its app" : "Double-click to save a copy";
      for (const c of cols) {
        const v = cell(it, c);
        const td = h("td", c.type === "F" ? "pf-name" : c.type === "Size" || c.type === "CompressedSize" || c.type === "N" ? "num" : "");
        if (c.type === "F") {
          const cellEl = h("div", "pf-cell");
          cellEl.append(icon(fileIcon(it.name), 16), h("span", "", v.text));
          td.append(cellEl);
        }
        else td.textContent = v.text;
        tr.append(td);
      }
      const act = h("td", "pf-act");
      const canOpen = it.pdf || d.canOpenExternally(it.name);
      if (canOpen) act.append(Object.assign(h("button", "", "Open"), { type: "button", title: it.pdf ? "Open in a new tab" : "Open in its app", onclick: (e: Event) => (e.stopPropagation(), void open(doc, it)) }));
      act.append(Object.assign(h("button", "", "Save"), { type: "button", title: "Save a copy", onclick: (e: Event) => (e.stopPropagation(), void save(doc, it)) }));
      tr.append(act);
      tr.ondblclick = () => void (canOpen ? open(doc, it) : save(doc, it));
      tr.onkeydown = (e) => e.key === "Enter" && void (canOpen ? open(doc, it) : save(doc, it));
      tr.oncontextmenu = (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          ...(canOpen ? [{ label: it.pdf ? "Open in a new tab" : "Open in its app", run: () => void open(doc, it) }] : []),
          { label: "Save a copy…", run: () => void save(doc, it) },
        ], it.name);
      };
      tbody.append(tr);
    }
    if (!items.length && !subfolders.length) {
      const tr = h("tr");
      const td = h("td", "muted", "This folder is empty.");
      td.colSpan = cols.length + 1;
      tr.append(td);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    el.replaceChildren(head, ...(crumbs.childElementCount ? [crumbs] : []), table);
  }

  async function bytes(doc: { id: number }, it: PortfolioItem) {
    return d.engine.getAttachment(doc.id, it.key);
  }
  async function open(doc: { id: number }, it: PortfolioItem) {
    try {
      const data = await bytes(doc, it);
      if (it.pdf) await d.openPdf(it.name, data);
      else if (d.canOpenExternally(it.name)) (await d.openExternally(it.name, data), d.status(`Opened ${it.name}`));
      else await d.saveBytes(it.name, data);
    } catch (e) {
      d.status(`Could not open ${it.name}: ${(e as Error).message}`);
    }
  }
  async function save(doc: { id: number }, it: PortfolioItem) {
    try {
      await d.saveBytes(it.name, await bytes(doc, it));
    } catch (e) {
      d.status(`Could not save ${it.name}: ${(e as Error).message}`);
    }
  }
  async function saveAll(doc: { id: number }, st: State) {
    // Names can repeat across folders: keep each one unique.
    const used = new Set<string>();
    const files: { name: string; data: Uint8Array }[] = [];
    for (const it of st.p.items) {
      let name = it.name;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = it.name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
      used.add(name.toLowerCase());
      files.push({ name, data: await bytes(doc, it) });
    }
    await d.saveMany(files);
    d.status(`Saved ${files.length} files`);
  }

  return {
    render,
    /** Forget a closed or reloaded document. */
    forget: (id: number) => states.delete(id),
  };
}
