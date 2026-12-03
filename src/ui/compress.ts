// Reduce file size dialog: pick a preset, see the size before and after straight away, then save a
// smaller copy or use it in place of the open document (Undo brings the original back).
import { PRESETS, formatBytes, type CompressPreset, type CompressOptions } from "../engine/compress";

export interface CompressResult { before: number; after: number; images: number; imagesSeen: number; signed: boolean }

export interface CompressDialogHooks {
  name: string;
  /** Work out the smaller copy for these options (keeps it for saveCopy/apply). */
  run(o: CompressOptions): Promise<CompressResult>;
  saveCopy(): Promise<boolean>;
  apply(): Promise<void>;
}

const PREF = "hdfstudio.compress";
const ORDER: CompressPreset[] = ["high", "balanced", "small", "lossless"];

export function openCompressDialog(h: CompressDialogHooks): void {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(PREF) ?? "{}") as { preset?: CompressPreset; removeMetadata?: boolean };
    } catch {
      return {};
    }
  })();
  let preset: CompressPreset = saved.preset && saved.preset in PRESETS ? saved.preset : "balanced";

  const back = Object.assign(document.createElement("div"), { className: "modal-back" });
  const box = Object.assign(document.createElement("div"), { className: "modal compress" });
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Reduce file size");
  const title = Object.assign(document.createElement("h2"), { textContent: "Reduce file size" });
  const sub = Object.assign(document.createElement("div"), { className: "muted cz-name", textContent: h.name });

  const list = Object.assign(document.createElement("div"), { className: "cz-presets" });
  list.setAttribute("role", "radiogroup");
  const radios = new Map<CompressPreset, HTMLLabelElement>();
  for (const p of ORDER) {
    const l = Object.assign(document.createElement("label"), { className: "cz-preset" });
    const r = Object.assign(document.createElement("input"), { type: "radio", name: "cz-preset", value: p, checked: p === preset });
    const text = document.createElement("span");
    text.append(Object.assign(document.createElement("b"), { textContent: PRESETS[p].label }), Object.assign(document.createElement("small"), { textContent: PRESETS[p].hint }));
    l.append(r, text);
    r.onchange = () => {
      preset = p;
      sync();
      estimate();
    };
    radios.set(p, l);
    list.append(l);
  }

  const meta = Object.assign(document.createElement("label"), { className: "cz-check" });
  const metaBox = Object.assign(document.createElement("input"), { type: "checkbox", checked: !!saved.removeMetadata });
  meta.append(metaBox, document.createTextNode("Also remove title, author and other metadata"));
  metaBox.onchange = () => estimate();

  const result = Object.assign(document.createElement("div"), { className: "cz-result" });
  result.setAttribute("aria-live", "polite");
  const warn = Object.assign(document.createElement("div"), { className: "cz-warn", hidden: true });

  const row = Object.assign(document.createElement("div"), { className: "modal-buttons" });
  const close = Object.assign(document.createElement("button"), { type: "button", textContent: "Close" });
  const apply = Object.assign(document.createElement("button"), { type: "button", textContent: "Use in this document", title: "Replace the open document with the smaller copy. Save (Ctrl+S) to overwrite the file; Ctrl+Z to undo." });
  const copy = Object.assign(document.createElement("button"), { type: "button", textContent: "Save as new file…", className: "primary" });
  row.append(close, apply, copy);
  box.append(title, sub, list, meta, result, warn, row);
  back.append(box);
  document.body.append(back);
  (radios.get(preset)!.querySelector("input") as HTMLInputElement).focus();

  const sync = () => radios.forEach((l, p) => l.classList.toggle("on", p === preset));
  sync();

  let seq = 0;
  let last: CompressResult | null = null;
  const setBusy = (busy: boolean) => {
    copy.disabled = apply.disabled = busy || !last || last.after >= last.before * 0.99;
    if (last?.signed) apply.disabled = true;
  };
  async function estimate() {
    const my = ++seq;
    last = null;
    setBusy(true);
    result.replaceChildren(Object.assign(document.createElement("div"), { className: "cz-working", textContent: "Working out the new size…" }));
    const o: CompressOptions = { preset, removeMetadata: metaBox.checked };
    localStorage.setItem(PREF, JSON.stringify(o));
    try {
      const r = await h.run(o);
      if (my !== seq) return;
      last = r;
      showResult(r);
    } catch (e) {
      if (my !== seq) return;
      result.replaceChildren(Object.assign(document.createElement("div"), { className: "cz-error", textContent: `Couldn't reduce this file: ${(e as Error).message ?? e}` }));
    }
    setBusy(false);
  }

  function showResult(r: CompressResult) {
    const saved = r.before - r.after;
    const pct = r.before ? Math.min(99, Math.floor((saved / r.before) * 100)) : 0;
    const sizes = Object.assign(document.createElement("div"), { className: "cz-sizes" });
    const cell = (label: string, value: string, cls = "") => {
      const d = Object.assign(document.createElement("div"), { className: `cz-size ${cls}` });
      d.append(Object.assign(document.createElement("small"), { textContent: label }), Object.assign(document.createElement("b"), { textContent: value }));
      return d;
    };
    sizes.append(cell("Now", formatBytes(r.before)), Object.assign(document.createElement("span"), { className: "cz-arrow", textContent: "→" }), cell("After", formatBytes(r.after), "after"));
    const bar = Object.assign(document.createElement("div"), { className: "cz-bar" });
    const fill = document.createElement("i");
    fill.style.width = `${r.before ? Math.max(2, Math.min(100, (r.after / r.before) * 100)) : 100}%`;
    bar.append(fill);
    const line = Object.assign(document.createElement("div"), { className: "cz-line" });
    if (saved <= 0 || pct < 1) {
      line.textContent = preset === "lossless"
        ? "This file is already tightly packed. Try Balanced or Smallest file to shrink its pictures."
        : r.imagesSeen ? "Already about as small as this setting can make it." : "Already about as small as it gets: there are no large pictures to shrink.";
    } else {
      const pics = r.images ? ` ${r.images} picture${r.images === 1 ? "" : "s"} made smaller.` : preset !== "lossless" && !r.imagesSeen ? " No large pictures, so the saving comes from cleanup." : "";
      line.textContent = `${pct}% smaller (saves ${formatBytes(saved)}).${pics}`;
    }
    result.replaceChildren(sizes, bar, line);
    warn.hidden = !r.signed;
    warn.textContent = r.signed ? "This file is digitally signed. A smaller copy is a new file, so its signatures will no longer be valid. Save it as a new file to keep the signed original." : "";
  }

  const done = () => {
    seq++;
    back.remove();
  };
  close.onclick = done;
  back.addEventListener("keydown", (e) => e.key === "Escape" && (e.stopPropagation(), done()));
  back.addEventListener("mousedown", (e) => e.target === back && done());
  copy.onclick = async () => {
    if (await h.saveCopy()) done();
  };
  apply.onclick = async () => {
    done();
    await h.apply();
  };
  void estimate();
}
