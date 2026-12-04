// File I/O that works both inside the Tauri desktop shell and in a plain browser (dev).
export const isTauri = "__TAURI_INTERNALS__" in window;

export interface OpenedFile {
  name: string;
  path: string | null;
  data: Uint8Array;
}

const DOC_EXT = ["pdf", "xps", "epub", "cbz", "png", "jpg", "jpeg"];

export async function pickFiles(multiple = true, extensions = DOC_EXT): Promise<OpenedFile[]> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const { readFile } = await import("@tauri-apps/plugin-fs");
    const sel = await open({ multiple, filters: extensions.length ? [{ name: extensions.includes("pdf") ? "Documents" : extensions.join(", ").toUpperCase(), extensions }] : [] });
    if (!sel) return [];
    const paths = Array.isArray(sel) ? sel : [sel];
    return Promise.all(paths.map(async (p) => ({ name: baseName(p), path: p, data: await readFile(p) })));
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = extensions.map((e) => "." + e).join(",");
    input.onchange = async () => resolve(await filesFromList(input.files));
    input.click();
  });
}

export async function filesFromList(list: FileList | null): Promise<OpenedFile[]> {
  return Promise.all(Array.from(list ?? []).map(async (f) => ({ name: f.name, path: null, data: new Uint8Array(await f.arrayBuffer()) })));
}

/** Ask where to save a PDF (Tauri). In a browser there is no path to pick: returns null and the save downloads. */
export async function pickSavePath(suggestedName: string): Promise<string | null> {
  if (!isTauri) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return (await save({ defaultPath: suggestedName, filters: [{ name: "PDF", extensions: ["pdf"] }] })) ?? null;
}

/** Save bytes. With a known path in Tauri, writes in place unless saveAs is set. Returns the path used. */
export async function saveFile(data: Uint8Array, suggestedName: string, path: string | null, saveAs: boolean): Promise<string | null> {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    let target = path;
    if (!target || saveAs) target = await save({ defaultPath: suggestedName, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!target) return null;
    await writeFile(target, data);
    return target;
  }
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: "application/pdf" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: suggestedName });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return null;
}

export function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

/** Save several files at once: into a chosen folder in Tauri, or as downloads in a browser. */
export async function saveMany(files: { name: string; data: Uint8Array }[]): Promise<string | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    const dir = await open({ directory: true, title: "Choose a folder for the output files" });
    if (!dir || Array.isArray(dir)) return null;
    for (const f of files) await writeFile(`${dir}/${f.name}`, f.data);
    return dir;
  }
  for (const f of files) await saveFile(f.data, f.name, null, true);
  return null;
}

/** Save a text file (e.g. XFDF export). */
export async function saveText(name: string, text: string): Promise<string | null> {
  return saveBytes(name, new TextEncoder().encode(text));
}

/** Save any file with a Save dialog filtered to its extension. */
export async function saveBytes(name: string, data: Uint8Array): Promise<string | null> {
  const ext = name.split(".").pop() ?? "txt";
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    const target = await save({ defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (!target) return null;
    await writeFile(target, data);
    return target;
  }
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: "application/octet-stream" }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return null;
}

/** POST an RFC 3161 timestamp request. Desktop: through the Rust side (TSAs don't allow browser requests). */
export async function tsaRequest(url: string, body: Uint8Array): Promise<Uint8Array> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return new Uint8Array(await invoke<number[]>("tsa_request", { url, body: Array.from(body) }));
  }
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/timestamp-query" }, body: body as BodyInit });
  } catch {
    throw new Error("Could not reach the timestamp server (the browser preview may block it; the desktop app can reach it)");
  }
  if (!res.ok) throw new Error(`The timestamp server answered ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}


/** Open a web or email link in the user's browser / mail app. */
export async function openExternal(url: string) {
  if (!/^(https?:|mailto:)/i.test(url)) return;
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else window.open(url, "_blank", "noopener");
}

/** Files that run code when opened: never launched from a PDF, only saved. Mirrors RUNNABLE in src-tauri/src/lib.rs. */
const RUNNABLE = /\.(exe|com|bat|cmd|pif|scr|msi|msp|msc|cpl|dll|sys|lnk|url|reg|hta|js|jse|vbs|vbe|wsf|wsh|ws|ps1|psm1|psd1|jar|appref-ms|application|gadget|inf|scf|chm|settingcontent-ms|library-ms|search-ms|xll|iqy|sh|py|pyw|vb|mst)$/i;
export const canOpenExternally = (name: string) => isTauri && /\.[^.\\/]+$/.test(name) && !RUNNABLE.test(name.trim().replace(/[. ]+$/, ""));

/** Open a file embedded in a PDF in its default app (desktop only), via a temp copy. */
export async function openEmbeddedFile(name: string, data: Uint8Array): Promise<void> {
  if (!canOpenExternally(name)) throw new Error(`${name} can't be opened from here. Save a copy instead.`);
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_embedded_file", { name, data: Array.from(data) });
}

// ---------- Microsoft sign-in helpers (desktop app only) ----------
async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) throw new Error("Microsoft sign-in needs the HDS desktop app");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}
export const oauthListen = () => tauriInvoke<number>("oauth_listen");
export const oauthWait = (timeoutSecs: number) => tauriInvoke<string>("oauth_wait", { timeoutSecs });
export const httpPostForm = (url: string, body: string) => tauriInvoke<string>("http_post_form", { url, body });

/** Microsoft Graph / SharePoint request with raw bytes (desktop: through the app; browser: fetch). */
export async function graphFetch(method: string, url: string, o: { token?: string; contentType?: string; extra?: [string, string]; body?: Uint8Array } = {}): Promise<Uint8Array> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    const headers: Record<string, string> = { "x-method": method, "x-url": url };
    if (o.token) headers["x-token"] = o.token;
    if (o.contentType) headers["x-content-type"] = o.contentType;
    if (o.extra) headers["x-extra"] = `${o.extra[0]}: ${o.extra[1]}`;
    const r = await invoke<ArrayBuffer>("graph_fetch", o.body ?? new Uint8Array(0), { headers });
    return new Uint8Array(r);
  }
  const headers: Record<string, string> = {};
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.contentType) headers["Content-Type"] = o.contentType;
  if (o.extra) headers[o.extra[0]] = o.extra[1];
  const r = await fetch(url, { method, headers, body: o.body as BodyInit | undefined });
  const b = new Uint8Array(await r.arrayBuffer());
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${new TextDecoder().decode(b)}`);
  return b;
}
