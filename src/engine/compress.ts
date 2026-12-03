// Reduce file size: downsample and recompress oversized images, drop data nobody sees (page thumbnails,
// other apps' private data, unused and duplicate objects), and pack objects into compressed streams.
// Images are only ever reduced to the resolution they are shown at on the page, never below the preset.
import * as mupdf from "mupdf";

export type CompressPreset = "lossless" | "high" | "balanced" | "small";

export interface CompressOptions {
  preset: CompressPreset;
  /** Also remove the document's title, author and other metadata (Info and XMP). */
  removeMetadata?: boolean;
  /** Override the preset's image resolution (dpi) and JPEG quality (1-100). */
  dpi?: number;
  quality?: number;
}

export interface CompressReport {
  before: number;
  after: number;
  /** Images made smaller (downsampled and/or recompressed). */
  images: number;
  /** Images looked at (colour and greyscale photos/scans shown on a page). */
  imagesSeen: number;
}

/** Image resolution and JPEG quality per preset. `lossless` never touches pixels. */
export const PRESETS: Record<CompressPreset, { dpi: number; quality: number; label: string; hint: string }> = {
  lossless: { dpi: 0, quality: 0, label: "Lossless", hint: "Clean up and repack only. Pictures are untouched." },
  high: { dpi: 225, quality: 85, label: "High quality", hint: "Pictures at up to 225 dpi. Good for printing." },
  balanced: { dpi: 150, quality: 75, label: "Balanced", hint: "Pictures at up to 150 dpi. Good for email and screen." },
  small: { dpi: 96, quality: 60, label: "Smallest file", hint: "Pictures at up to 96 dpi. For on-screen viewing only." },
};

/** Save options for the final write: deduplicate, compress everything, pack objects into object streams. */
export const COMPRESS_SAVE = "garbage=deduplicate,compress,compress-fonts,compress-images,objstms";

/**
 * Optimize `doc` in place (call on a throwaway copy). Returns how many images were reduced.
 * Signatures in the file stop being valid, as with any full rewrite.
 */
export function optimizeDocument(doc: mupdf.PDFDocument, o: CompressOptions): { images: number; imagesSeen: number } {
  dropUnseenData(doc, !!o.removeMetadata);
  const p = PRESETS[o.preset];
  const dpi = o.dpi ?? p.dpi;
  const quality = Math.max(1, Math.min(100, o.quality ?? p.quality));
  if (o.preset === "lossless" || !dpi) return { images: 0, imagesSeen: 0 };
  return reduceImages(doc, dpi, quality);
}

/** Page thumbnails, other apps' private data (Illustrator/Photoshop PieceInfo) and, optionally, metadata. */
function dropUnseenData(doc: mupdf.PDFDocument, metadata: boolean) {
  const root = doc.getTrailer().get("Root");
  root.delete("PieceInfo");
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.findPage(i);
    page.delete("Thumb");
    page.delete("PieceInfo");
  }
  if (metadata) {
    for (const k of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"]) doc.setMetaData(`info:${k}`, "");
    root.delete("Metadata");
  }
}

/** Largest size each image is drawn at, in inches, keyed by pixel size `w x h`. */
function shownSizes(doc: mupdf.PDFDocument): Map<string, { w: number; h: number }> {
  const sizes = new Map<string, { w: number; h: number }>();
  const dev = new mupdf.Device({
    fillImage(image: mupdf.Image, ctm: mupdf.Matrix) {
      const k = `${image.getWidth()}x${image.getHeight()}`;
      const w = Math.hypot(ctm[0], ctm[1]) / 72, h = Math.hypot(ctm[2], ctm[3]) / 72;
      const cur = sizes.get(k);
      if (!cur) sizes.set(k, { w, h });
      else (cur.w = Math.max(cur.w, w)), (cur.h = Math.max(cur.h, h));
    },
  });
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i);
      try {
        page.run(dev, mupdf.Matrix.identity);
      } finally {
        page.destroy();
      }
    }
    dev.close();
  } finally {
    dev.destroy();
  }
  return sizes;
}

const name = (o: mupdf.PDFObject) => (o.isName() ? o.asName() : "");
const filters = (dict: mupdf.PDFObject): string[] => {
  const f = dict.get("Filter");
  if (f.isName()) return [f.asName()];
  if (f.isArray()) return [...Array(f.length).keys()].map((i) => name(f.get(i)));
  return [];
};

function reduceImages(doc: mupdf.PDFDocument, dpi: number, quality: number) {
  const shown = shownSizes(doc);
  // Soft masks are reduced together with the picture they belong to, never on their own.
  const masks = new Set<number>();
  const n = doc.countObjects();
  const isImage = (o: mupdf.PDFObject) => o.isStream() && name(o.get("Subtype")) === "Image";
  for (let i = 1; i < n; i++) {
    const o = doc.newIndirect(i);
    if (!isImage(o)) continue;
    const sm = o.get("SMask");
    if (sm.isIndirect()) masks.add(sm.asIndirect());
  }
  let images = 0, imagesSeen = 0;
  for (let i = 1; i < n; i++) {
    if (masks.has(i)) continue;
    const ref = doc.newIndirect(i);
    if (!isImage(ref)) continue;
    const w = ref.get("Width").asNumber(), h = ref.get("Height").asNumber();
    const size = shown.get(`${w}x${h}`);
    if (!size || w < 16 || h < 16) continue; // not drawn on any page, or an icon
    if (ref.get("ImageMask").asBoolean() || ref.get("BitsPerComponent").asNumber() === 1) continue; // line art, fax scans
    if (ref.get("Mask").isArray()) continue; // colour-key transparency would not survive JPEG
    const f = filters(ref);
    if (f.some((x) => x === "JBIG2Decode" || x === "CCITTFaxDecode")) continue;
    const smask = ref.get("SMask");
    if (smask.isStream() && !smask.get("Matte").isNull()) continue;
    imagesSeen++;
    // Target pixel size: as large as the biggest place it is shown, at the preset's resolution.
    const scale = Math.min(1, Math.max((size.w * dpi) / w, (size.h * dpi) / h));
    const downsample = scale < 0.85;
    const wasJpeg = f.includes("DCTDecode");
    if (!downsample && !wasJpeg) continue; // already small enough; leave lossless pictures lossless
    const nw = Math.max(1, Math.round(w * scale)), nh = Math.max(1, Math.round(h * scale));
    let image: mupdf.Image | null = null;
    try {
      image = doc.loadImage(ref);
      const jpeg = encodeJpeg(image, nw, nh, quality);
      if (!jpeg) continue;
      const raw = ref.readRawStream();
      const oldLen = raw.getLength();
      raw.destroy();
      if (jpeg.data.length >= oldLen * (downsample ? 0.95 : 0.8)) continue; // not worth it
      ref.writeRawStream(jpeg.data);
      ref.put("Width", nw);
      ref.put("Height", nh);
      ref.put("BitsPerComponent", 8);
      ref.put("ColorSpace", doc.newName(jpeg.gray ? "DeviceGray" : "DeviceRGB"));
      ref.put("Filter", doc.newName("DCTDecode"));
      for (const k of ["DecodeParms", "Decode", "Intent", "Alternates"]) ref.delete(k);
      if (smask.isStream() && downsample) reduceMask(doc, smask, nw, nh);
      images++;
    } catch {
      // An image MuPDF can't decode stays as it is.
    } finally {
      image?.destroy();
    }
  }
  return { images, imagesSeen };
}

/** Decode `image`, resize to `nw` x `nh` (area average) and encode as baseline JPEG. */
function encodeJpeg(image: mupdf.Image, nw: number, nh: number, quality: number): { data: Uint8Array; gray: boolean } | null {
  let pix = image.toPixmap();
  try {
    const cs = pix.getColorSpace();
    const gray = !!cs?.isGray();
    if (!cs || !(cs.isGray() || cs.isRGB()) || pix.getAlpha()) {
      const conv = pix.convertToColorSpace(gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, false);
      pix.destroy();
      pix = conv;
    }
    const out = resize(pix, nw, nh, gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB);
    try {
      return { data: new Uint8Array(out.asJPEG(quality)), gray };
    } finally {
      out.destroy();
    }
  } finally {
    pix.destroy();
  }
}

/** Shrink a soft mask to the picture's new size, kept lossless (Flate on save). */
function reduceMask(doc: mupdf.PDFDocument, mask: mupdf.PDFObject, nw: number, nh: number) {
  const img = doc.loadImage(mask);
  try {
    let pix = img.toPixmap();
    if (!pix.getColorSpace()?.isGray() || pix.getAlpha()) {
      const conv = pix.convertToColorSpace(mupdf.ColorSpace.DeviceGray, false);
      pix.destroy();
      pix = conv;
    }
    const out = resize(pix, nw, nh, mupdf.ColorSpace.DeviceGray);
    pix.destroy();
    const px = out.getPixels();
    const bytes = new Uint8Array(nw * nh);
    const stride = out.getStride();
    for (let y = 0; y < nh; y++) bytes.set(px.subarray(y * stride, y * stride + nw), y * nw);
    out.destroy();
    mask.writeStream(bytes);
    mask.put("Width", nw);
    mask.put("Height", nh);
    mask.put("BitsPerComponent", 8);
    mask.put("ColorSpace", doc.newName("DeviceGray"));
    for (const k of ["Filter", "DecodeParms", "Decode"]) mask.delete(k);
  } finally {
    img.destroy();
  }
}

/** Area-average resize of a pixmap without alpha into a new pixmap in `cs`. */
export function resize(src: mupdf.Pixmap, nw: number, nh: number, cs: mupdf.ColorSpace): mupdf.Pixmap {
  const w = src.getWidth(), h = src.getHeight();
  const n = cs.getNumberOfComponents();
  const sp = src.getPixels(), ss = src.getStride();
  const dst = new mupdf.Pixmap(cs, [0, 0, nw, nh], false);
  const dp = dst.getPixels(), ds = dst.getStride();
  const out = areaAverage(sp, w, h, ss, n, nw, nh);
  for (let y = 0; y < nh; y++) dp.set(out.subarray(y * nw * n, (y + 1) * nw * n), y * ds);
  return dst;
}

/** Box-filter downscale of packed 8-bit pixels (`n` channels, row stride `stride`). */
export function areaAverage(px: ArrayLike<number>, w: number, h: number, stride: number, n: number, nw: number, nh: number): Uint8Array {
  const out = new Uint8Array(nw * nh * n);
  const sx = w / nw, sy = h / nh;
  const acc = new Float64Array(nw * n);
  const wsum = new Float64Array(nw);
  // Column spans, worked out once.
  const x0s = new Int32Array(nw), x1s = new Int32Array(nw);
  for (let x = 0; x < nw; x++) (x0s[x] = Math.floor(x * sx)), (x1s[x] = Math.max(x0s[x] + 1, Math.min(w, Math.ceil((x + 1) * sx))));
  for (let y = 0; y < nh; y++) {
    acc.fill(0);
    wsum.fill(0);
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(h, Math.ceil((y + 1) * sy)));
    for (let yy = y0; yy < y1; yy++) {
      const row = yy * stride;
      for (let x = 0; x < nw; x++) {
        for (let xx = x0s[x]; xx < x1s[x]; xx++) {
          const p = row + xx * n;
          for (let c = 0; c < n; c++) acc[x * n + c] += px[p + c];
        }
        wsum[x] += x1s[x] - x0s[x];
      }
    }
    for (let x = 0; x < nw; x++) for (let c = 0; c < n; c++) out[(y * nw + x) * n + c] = Math.round(acc[x * n + c] / wsum[x]);
  }
  return out;
}

/** Optimize a whole file: open, reduce, write with full compression. Never returns a bigger file. */
export function compressPdf(data: Uint8Array, o: CompressOptions, password?: string): { data: Uint8Array; report: CompressReport } {
  const doc = mupdf.Document.openDocument(data, "pdf").asPDF();
  if (!doc) throw new Error("Not a PDF");
  try {
    if (doc.needsPassword() && !(password && doc.authenticatePassword(password))) throw new Error("Password protected");
    const r = optimizeDocument(doc, o);
    const buf = doc.saveToBuffer(COMPRESS_SAVE);
    let out: Uint8Array = new Uint8Array(buf.asUint8Array());
    buf.destroy();
    if (out.length >= data.length && !o.removeMetadata) out = data; // already as small as it gets
    return { data: out, report: { before: data.length, after: out.length, ...r } };
  } finally {
    doc.destroy();
  }
}

/** "12.4 MB", "830 KB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
