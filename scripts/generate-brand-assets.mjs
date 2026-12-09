/**
 * Makes the website's icons, sharing image and logo mark from the approved brand files in
 * assets-src/brand/ (never edited here, only resized and converted):
 *
 *   favicon-source.webp   → public/favicon.ico            16, 32 and 48 px in one file (Google, browsers)
 *                           public/favicon-96x96.png      PNG favicon (a multiple of 48 px, for Google)
 *                           public/icon-192.png           app / browser icon
 *                           public/apple-touch-icon.png   180 px, on white (iOS shows no transparency)
 *   og-image-source.webp  → public/og-image.jpg           1200x630 JPEG for Open Graph / Twitter cards
 *   logo.webp             → public/images/logo-mark.webp  the logo's mark alone, square, for the header,
 *                                                         footer and language page (the site's own text
 *                                                         stays next to it)
 *
 * Usage: npm run brand (then commit the files in public/).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = (name) => path.join(root, "assets-src", "brand", name);
const output = (name) => path.join(root, "public", name);

/** The mark's place in logo.webp (2000x2000): the orange monogram left of the lettering. */
const LOGO_MARK = { left: 100, top: 796, width: 413, height: 414 };

/** A .ico file holding PNG images (supported by every current browser and by Google). */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const entry = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2); // no palette
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4); // colour planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

const square = (size) => sharp(source("favicon-source.webp")).resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } });

const favicons = [];
for (const size of [16, 32, 48]) favicons.push({ size, png: await square(size).png({ compressionLevel: 9 }).toBuffer() });
writeFileSync(output("favicon.ico"), ico(favicons));
writeFileSync(output("favicon-96x96.png"), await square(96).png({ compressionLevel: 9 }).toBuffer());
writeFileSync(output("icon-192.png"), await square(192).png({ compressionLevel: 9 }).toBuffer());
writeFileSync(output("apple-touch-icon.png"), await square(180).flatten({ background: "#ffffff" }).png({ compressionLevel: 9 }).toBuffer());

const og = sharp(source("og-image-source.webp"));
const { width, height } = await og.metadata();
if (width !== 1200 || height !== 630) throw new Error(`og-image-source.webp is ${width}x${height}; it must be exactly 1200x630 (no upscaling).`);
writeFileSync(output("og-image.jpg"), await og.flatten({ background: "#ffffff" }).jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer());

mkdirSync(output("images"), { recursive: true });
writeFileSync(
  output(path.join("images", "logo-mark.webp")),
  await sharp(source("logo.webp")).extract(LOGO_MARK).resize(256, 256, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 92, alphaQuality: 100, effort: 6 }).toBuffer(),
);

console.log("brand assets written: favicon.ico (16/32/48), favicon-96x96.png, icon-192.png, apple-touch-icon.png, og-image.jpg, images/logo-mark.webp");
