/**
 * Tests for the boxes that cover personal data on certificate photos (scripts/media-redactions.mjs),
 * used by scripts/cms-sync.mjs (before any responsive file is made) and
 * scripts/verify-static-export.mjs (every exported width). Part of `npm run test:deploy`.
 *
 * The photos here are synthetic (dark "text" strokes on paper); no real upload is read.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { MEDIA_REDACTIONS, REDACTION_FILL, checkRedacted, redactImage, redactionFingerprint } from "../media-redactions.mjs";

const IDS = Object.keys(MEDIA_REDACTIONS);
const WIDTHS = [320, 480, 640, 960];

/** A paper-coloured image of the listed size with dark strokes inside every box and elsewhere. */
async function syntheticUpload(id, format = "jpeg") {
  const { width, height, boxes } = MEDIA_REDACTIONS[id];
  const strokes = [...boxes.map(({ box }) => box), [10, 10, 200, 40]]
    .map(([l, t, r, b]) =>
      Array.from({ length: Math.max(1, Math.floor((r - l) / 12)) }, (_, i) => `<rect x="${l + 2 + i * 12}" y="${t + 3}" width="5" height="${Math.max(2, b - t - 6)}" fill="#111"/>`).join(""),
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f6f3ea"/>${strokes}</svg>`;
  const image = sharp(Buffer.from(svg)).flatten({ background: "#ffffff" });
  return format === "jpeg" ? image.jpeg({ quality: 90 }).toBuffer() : image.png().toBuffer();
}

const webp = (input, width) => sharp(input).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 72, effort: 5 }).toBuffer();

test("every box lies inside its photo, and each set of boxes has its own fingerprint", () => {
  assert.ok(IDS.length >= 1);
  for (const id of IDS) {
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const { width, height, boxes } = MEDIA_REDACTIONS[id];
    assert.ok(boxes.length >= 1);
    for (const { field, box: [l, t, r, b] } of boxes) {
      assert.ok(field && l >= 0 && t >= 0 && l < r && t < b && r < width && b < height, `${id} ${field}`);
    }
    assert.match(redactionFingerprint(id), /^[0-9a-f]{16}$/);
  }
  // A redacted copy uploaded again (a new id) shares its original's boxes, and so its fingerprint;
  // different boxes always give different fingerprints.
  const boxSet = (id) => JSON.stringify([MEDIA_REDACTIONS[id].width, MEDIA_REDACTIONS[id].height, MEDIA_REDACTIONS[id].boxes.map(({ box }) => box)]);
  assert.equal(new Set(IDS.map(redactionFingerprint)).size, new Set(IDS.map(boxSet)).size);
  for (const a of IDS) for (const b of IDS) assert.equal(redactionFingerprint(a) === redactionFingerprint(b), boxSet(a) === boxSet(b), `${a} / ${b}`);
  assert.equal(redactionFingerprint("00000000-0000-0000-0000-000000000000"), undefined, "photos without boxes have no fingerprint");
});

test("redactImage fills every box and leaves every other pixel exactly as decoded", async () => {
  for (const id of IDS) {
    const upload = await syntheticUpload(id);
    const decoded = await sharp(upload).rotate().raw().toBuffer({ resolveWithObject: true });
    const redacted = await sharp(await redactImage(sharp, upload, id)).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([redacted.info.width, redacted.info.height], [decoded.info.width, decoded.info.height]);
    const { width, boxes } = MEDIA_REDACTIONS[id];
    const inBox = (x, y) => boxes.some(({ box: [l, t, r, b] }) => x >= l && x <= r && y >= t && y <= b);
    let filled = 0;
    let outside = 0;
    for (let y = 0; y < decoded.info.height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * decoded.info.channels;
        const j = (y * width + x) * redacted.info.channels;
        if (inBox(x, y)) {
          assert.deepEqual([redacted.data[j], redacted.data[j + 1], redacted.data[j + 2]], [REDACTION_FILL.r, REDACTION_FILL.g, REDACTION_FILL.b]);
          filled++;
        } else if (redacted.data[j] !== decoded.data[i] || redacted.data[j + 1] !== decoded.data[i + 1] || redacted.data[j + 2] !== decoded.data[i + 2]) {
          outside++;
        }
      }
    }
    assert.ok(filled > 0);
    assert.equal(outside, 0, `${id}: pixels outside the boxes changed`);
  }
});

test("checkRedacted passes redacted files and fails unredacted ones at every width", async () => {
  for (const id of IDS) {
    const upload = await syntheticUpload(id);
    const redacted = await redactImage(sharp, upload, id);
    for (const w of WIDTHS) {
      assert.deepEqual(await checkRedacted(sharp, await webp(redacted, w), id), [], `${id} redacted at ${w}w`);
      const problems = await checkRedacted(sharp, await webp(upload, w), id);
      assert.equal(problems.length, MEDIA_REDACTIONS[id].boxes.length, `${id} unredacted at ${w}w: ${problems.join("; ")}`);
    }
  }
});

test("redactImage refuses an upload of another size (the boxes would miss the data)", async () => {
  const id = IDS[0];
  const other = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#ffffff" } }).png().toBuffer();
  await assert.rejects(redactImage(sharp, other, id), /measured on/);
});
