/**
 * Personal data on CMS photos (certificates) is covered with a solid box before any responsive
 * file is made from them, so no build can publish it:
 *   - scripts/cms-sync.mjs fills the boxes in the downloaded upload, then makes the WebP files;
 *   - scripts/verify-static-export.mjs checks every exported width of these photos and fails
 *     the export if a box is not filled.
 *
 * This does NOT change the uploads in Supabase Storage. On 2026-12-09 the three certificates
 * below were replaced in the CMS by redacted copies (new ids, listed too); the original uploads
 * are no longer published, so Storage and the CMS on Vercel no longer serve them publicly.
 *
 * Boxes are [left, top, right, bottom], inclusive, in the pixels of the upload after its EXIF
 * rotation (width × height below). They cover the values only, never the printed labels.
 */
import { createHash } from "node:crypto";

/** The colour of every box (dark grey, like a marker over paper). */
export const REDACTION_FILL = Object.freeze({ r: 47, g: 47, b: 47 });

const CERTIFICATE_2 = {
  label: "certificate-2 (Benha University M.D.)",
  width: 1149,
  height: 1600,
  boxes: [
    { field: "place of birth", box: [208, 473, 346, 501] },
    { field: "date of birth", box: [621, 484, 733, 512] },
    { field: "national ID number", box: [713, 526, 879, 554] },
  ],
};
const CERTIFICATE_1 = {
  label: "certificate-1 (Al-Azhar University master's degree)",
  width: 1600,
  height: 1152,
  boxes: [
    { field: "place of birth", box: [950, 592, 1076, 631] },
    { field: "year of birth", box: [796, 592, 851, 616] },
  ],
};
const CERTIFICATE_4 = {
  label: "certificate-4 (Mansoura University MBBCh)",
  width: 1153,
  height: 1600,
  boxes: [
    { field: "place of birth", box: [645, 480, 893, 522] },
    { field: "date of birth", box: [448, 480, 580, 522] },
  ],
};

export const MEDIA_REDACTIONS = Object.freeze({
  // The original uploads (no longer used by published content since 2026-12-09; kept so that
  // restoring an older revision from the CMS history can never publish them uncovered).
  "c3728345-f96b-4865-9438-fed9b0e501f7": CERTIFICATE_2,
  "4b905d65-a949-4bc4-af4d-143c203acee5": CERTIFICATE_1,
  "8c9557c5-a78c-4618-8a35-ec0343762508": CERTIFICATE_4,
  // The redacted copies that replaced them in the CMS on 2026-12-09 (same pixels, boxes already
  // filled): filling again changes nothing, and verify:export checks every exported width.
  "15b3e72f-ebef-4d10-8246-66c21f18bba9": CERTIFICATE_2,
  "3120f7a5-db4b-4d76-af91-f6ed935c9b6f": CERTIFICATE_1,
  "1f029cd3-2fa3-4edc-8ccd-b69110fc2311": CERTIFICATE_4,
});

/**
 * Identifies the boxes applied to an upload (kept in the sync record, so a change to the boxes
 * makes the next sync redo that photo). Undefined for photos without boxes.
 */
export function redactionFingerprint(id) {
  const entry = MEDIA_REDACTIONS[id];
  if (!entry) return undefined;
  const basis = JSON.stringify({ fill: REDACTION_FILL, size: [entry.width, entry.height], boxes: entry.boxes.map(({ box }) => box) });
  return createHash("sha256").update(basis).digest("hex").slice(0, 16);
}

/**
 * The upload with every box filled, as a lossless PNG (already rotated upright). Pixels outside
 * the boxes are exactly the decoded upload. Throws if the upload is not the image the boxes were
 * measured on.
 */
export async function redactImage(sharp, bytes, id) {
  const entry = MEDIA_REDACTIONS[id];
  if (!entry) throw new Error(`no redaction boxes for ${id}`);
  const { data, info } = await sharp(bytes).rotate().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== entry.width || info.height !== entry.height) {
    throw new Error(`${entry.label}: the upload is ${info.width}x${info.height}, but its redaction boxes were measured on ${entry.width}x${entry.height}`);
  }
  for (const { field, box } of entry.boxes) {
    const [l, t, r, b] = box;
    if (!(l >= 0 && t >= 0 && l <= r && t <= b && r < info.width && b < info.height)) throw new Error(`${entry.label}: the ${field} box is outside the image`);
    for (let y = t; y <= b; y++) {
      for (let x = l; x <= r; x++) {
        const i = (y * info.width + x) * info.channels;
        data[i] = REDACTION_FILL.r;
        data[i + 1] = REDACTION_FILL.g;
        data[i + 2] = REDACTION_FILL.b;
      }
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png({ compressionLevel: 9 }).toBuffer();
}

/** Largest allowed distance of a box's average from the fill colour, and largest spread inside it. */
const MAX_MEAN_OFFSET = 30;
const MAX_SPREAD = 20;

/**
 * Brightness of each box inside one responsive file (any width): the pixels entirely inside the
 * scaled box, one pixel in from each side (its edges blend with the paper when scaled down).
 */
export async function redactionStats(sharp, buffer, id) {
  const entry = MEDIA_REDACTIONS[id];
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const k = info.width / entry.width;
  return entry.boxes.map(({ field, box: [l, t, r, b] }) => {
    let x0 = Math.ceil(l * k) + 1;
    let x1 = Math.floor((r + 1) * k) - 2;
    let y0 = Math.ceil(t * k) + 1;
    let y1 = Math.floor((b + 1) * k) - 2;
    if (x1 < x0) x0 = x1 = Math.floor(((l + r + 1) / 2) * k);
    if (y1 < y0) y0 = y1 = Math.floor(((t + b + 1) / 2) * k);
    let n = 0;
    let sum = 0;
    let squares = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * info.width + x) * info.channels;
        const v = (data[i] + data[i + 1] + data[i + 2]) / 3;
        n++;
        sum += v;
        squares += v * v;
      }
    }
    const mean = sum / n;
    return { field, mean, spread: Math.sqrt(Math.max(0, squares / n - mean * mean)), pixels: n };
  });
}

/** Problems with one responsive file of a redacted photo; empty when every box is filled. */
export async function checkRedacted(sharp, buffer, id) {
  const fill = (REDACTION_FILL.r + REDACTION_FILL.g + REDACTION_FILL.b) / 3;
  return (await redactionStats(sharp, buffer, id))
    .filter(({ mean, spread }) => Math.abs(mean - fill) > MAX_MEAN_OFFSET || spread > MAX_SPREAD)
    .map(({ field, mean, spread }) => `the ${field} is not covered (average ${mean.toFixed(0)}, spread ${spread.toFixed(1)})`);
}
