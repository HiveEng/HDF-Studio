// Create PDF portfolio dialog: gather files of any type, put them in order and in folders, choose a cover,
// and build a portfolio that opens as a file list in HDS and Acrobat.
import type { PortfolioInput } from "../engine/portfolio";
import { icon } from "./ribbon";
import * as I from "lucide";

export interface PortfolioFile { name: string; data: Uint8Array }
export interface CreatePortfolioHooks {
  initial: PortfolioFile[];
  pickFiles(): Promise<PortfolioFile[]>;
  pickCover(): Promise<PortfolioFile | null>;
  filesFromDrop(list: FileList): Promise<PortfolioFile[]>;
  create(files: PortfolioInput[], title: string, cover: Uint8Array | null): Promise<void>;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
};
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function openCreatePortfolio(hk: CreatePortfolioHooks): void {
  type Row = PortfolioFile & { folder: string; description: string };
  const rows: Row[] = [];
  const add = (fs: PortfolioFile[]) => {
    for (const f of fs) rows.push({ ...f, folder: "", description: "" });
    draw();
  };
  let cover: PortfolioFile | null = null;

  const back = h("div", "modal-back");
  const box = h("div", "modal pfc");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Create PDF portfolio");
  const title = h("h2", "", "Create PDF portfolio");
  const intro = h("p", "muted pfc-intro", "Package files of any type in one PDF. It opens as a file list in HDS and Adobe Acrobat; other viewers show the files as attachments.");

  const nameLbl = h("label");
  const nameIn = Object.assign(h("input"), { value: "Portfolio", placeholder: "Portfolio name" });
  nameLbl.append(h("span", "", "Name"), nameIn);

  const listWrap = h("div", "pfc-list");
  const table = h("table", "pfc-table");
  const folderList = h("datalist");
  folderList.id = "pfc-folders";
  listWrap.append(table, folderList);

  const tools = h("div", "pfc-tools");
  const addBtn = Object.assign(h("button", ""), { type: "button", onclick: async () => add(await hk.pickFiles()) });
  addBtn.append(icon(I.Plus, 16), document.createTextNode(" Add files…"));
  const count = h("span", "muted");
  tools.append(addBtn, count);

  const coverLbl = h("label");
  const coverSel = h("select");
  coverSel.append(new Option("A page listing the files", "list"), new Option("Use a PDF as the cover…", "pdf"));
  const coverName = h("small");
  coverLbl.append(h("span", "", "Cover page"), coverSel, coverName);
  coverSel.onchange = async () => {
    if (coverSel.value === "pdf") {
      const c = await hk.pickCover();
      if (c) cover = c;
      if (!cover) coverSel.value = "list";
    } else cover = null;
    coverName.textContent = coverSel.value === "pdf" && cover ? cover.name : "Shown by viewers that can't list the files.";
  };
  coverName.textContent = "Shown by viewers that can't list the files.";

  const err = h("div", "pfc-err");
  const buttons = h("div", "modal-buttons");
  const cancel = Object.assign(h("button", "", "Cancel"), { type: "button" });
  const ok = Object.assign(h("button", "primary", "Create portfolio"), { type: "button" });
  buttons.append(cancel, ok);
  box.append(title, intro, nameLbl, tools, listWrap, coverLbl, err, buttons);
  back.append(box);
  document.body.append(back);

  const close = () => (back.remove(), document.removeEventListener("keydown", onKey, true));
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), close());
  document.addEventListener("keydown", onKey, true);
  cancel.onclick = close;
  back.onmousedown = (e) => e.target === back && close();

  // Drop files anywhere on the dialog.
  box.ondragover = (e) => (e.preventDefault(), e.stopPropagation(), box.classList.add("drop"));
  box.ondragleave = (e) => e.target === box && box.classList.remove("drop");
  box.ondrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    box.classList.remove("drop");
    if (e.dataTransfer?.files.length) add(await hk.filesFromDrop(e.dataTransfer.files));
  };

  ok.onclick = async () => {
    if (!rows.length) return void (err.textContent = "Add at least one file.");
    ok.disabled = true;
    err.textContent = "";
    try {
      await hk.create(rows.map((r) => ({ name: r.name, data: r.data, folder: r.folder.trim(), description: r.description.trim() })), nameIn.value.trim() || "Portfolio", coverSel.value === "pdf" ? cover?.data ?? null : null);
      close();
    } catch (e) {
      err.textContent = (e as Error).message;
      ok.disabled = false;
    }
  };

  function draw() {
    const folders = [...new Set(rows.map((r) => r.folder.trim()).filter(Boolean))].sort();
    folderList.replaceChildren(...folders.map((f) => new Option(f, f)));
    const total = rows.reduce((s, r) => s + r.data.length, 0);
    count.textContent = rows.length ? `${rows.length} file${rows.length === 1 ? "" : "s"} · ${size(total)}` : "";
    table.replaceChildren();
    if (!rows.length) {
      const tr = h("tr");
      const td = h("td", "pfc-empty", "Drop files here, or click Add files. Any type: PDFs, Word, Excel, CAD, photos, emails.");
      td.colSpan = 5;
      tr.append(td);
      table.append(tr);
      return;
    }
    const head = h("tr");
    head.append(h("th", "pfc-n", "#"), h("th", "", "File"), h("th", "", "Folder"), h("th", "", "Description"), h("th"));
    const thead = h("thead");
    thead.append(head);
    const tbody = h("tbody");
    rows.forEach((r, i) => {
      const tr = h("tr");
      tr.draggable = true;
      tr.ondragstart = (e) => (e.dataTransfer!.setData("text/x-pfc-row", String(i)), (e.dataTransfer!.effectAllowed = "move"));
      tr.ondragover = (e) => e.dataTransfer?.types.includes("text/x-pfc-row") && (e.preventDefault(), e.stopPropagation());
      tr.ondrop = (e) => {
        const from = Number(e.dataTransfer?.getData("text/x-pfc-row"));
        if (!e.dataTransfer?.types.includes("text/x-pfc-row") || Number.isNaN(from)) return;
        e.preventDefault();
        e.stopPropagation();
        const [moved] = rows.splice(from, 1);
        rows.splice(i, 0, moved);
        draw();
      };
      const name = h("td", "pfc-name");
      name.append(h("span", "pfc-grip", "⠿"), h("span", "", r.name), h("small", "muted", size(r.data.length)));
      name.title = "Drag to reorder";
      const fTd = h("td");
      const fIn = Object.assign(h("input"), { value: r.folder, placeholder: "(top level)", title: "Folder inside the portfolio. Use / for sub-folders, e.g. Drawings/Structural" });
      fIn.setAttribute("list", "pfc-folders");
      fIn.onchange = () => ((r.folder = fIn.value), draw());
      fTd.append(fIn);
      const dTd = h("td");
      const dIn = Object.assign(h("input"), { value: r.description, placeholder: "Optional" });
      dIn.oninput = () => (r.description = dIn.value);
      dTd.append(dIn);
      const act = h("td", "pfc-act");
      const mk = (ic: I.IconNode, t: string, run: () => void, disabled = false) => {
        const b = Object.assign(h("button", "icon-btn"), { type: "button", title: t, onclick: run, disabled });
        b.append(icon(ic, 15));
        return b;
      };
      act.append(
        mk(I.ChevronUp, "Move up", () => (rows.splice(i - 1, 0, rows.splice(i, 1)[0]), draw()), i === 0),
        mk(I.ChevronDown, "Move down", () => (rows.splice(i + 1, 0, rows.splice(i, 1)[0]), draw()), i === rows.length - 1),
        mk(I.X, "Remove", () => (rows.splice(i, 1), draw())),
      );
      tr.append(h("td", "pfc-n", String(i + 1)), name, fTd, dTd, act);
      tbody.append(tr);
    });
    table.append(thead, tbody);
  }

  add(hk.initial);
  nameIn.focus();
  nameIn.select();
}
