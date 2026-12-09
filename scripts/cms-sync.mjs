/**
 * Pulls the content published in the CMS into the static build.
 *
 * Calls the `cms_published_site()` database function with the publishable
 * key (it returns published content only), downloads the files that
 * published content uses, and writes:
 *   - content/cms-snapshot.json              applied over `content/*.ts` by `next build`
 *   - content/media-variants.cms.generated.json
 *   - public/media/cms-<id>-<width>.webp     responsive images
 *   - public/media/cms-<id>.<mp4|webm>       videos
 *
 * Nothing is written to Supabase. No secret key is needed or accepted.
 *
 * Files are cached between runs: `.cache/cms-sync-media.json` records what was made
 * for each published file (its storage path and the files written to public/media).
 * A file whose storage path is unchanged and whose outputs are all still in place is
 * not downloaded again (uploads are never overwritten in Storage: a new upload gets a
 * new id and path). The GitHub Actions deploy keeps public/media/cms-* and that record
 * between runs, so a publish downloads only new files instead of every video.
 *
 * Photos listed in scripts/media-redactions.mjs (personal data on certificates) have their boxes
 * filled before any responsive file is made, on every machine and in every build; the sync record
 * notes which boxes were applied, so changing them redoes that photo.
 *
 * Usage:
 *   npm run cms:sync                         then `npm run build`
 *   npm run cms:sync -- --strict             for the static export (scripts/build-static-export.mjs):
 *                                            an empty CMS or invalid content also stops the sync
 *   npm run cms:sync -- --from-file <json>   use a saved `cms_published_site()` result (offline / tests)
 *   npm run cms:sync -- --reset              back to the bundled content (`{ "enabled": false }`)
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { redactImage, redactionFingerprint } from "./media-redactions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const snapshotPath = path.join(root, "content", "cms-snapshot.json");
const variantsPath = path.join(root, "content", "media-variants.cms.generated.json");
const mediaDir = path.join(root, "public", "media");
const cachePath = path.join(root, ".cache", "cms-sync-media.json");
const BUCKET = "cms-media";
const WIDTHS = [320, 480, 640, 960, 1280, 1600, 1920, 2560];
const QUALITY = 72;
const EFFORT = 5;
/** Files made with other settings are not reused from the cache. */
const GENERATOR = JSON.stringify({ widths: WIDTHS, quality: QUALITY, effort: EFFORT, format: "webp" });
const CATALOGS = ["serviceGroups", "services", "videos", "reviews", "faqCategories", "faqs", "articles", "careerMilestones", "certificates"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STORAGE_PATH = /^(images\/[0-9a-f-]{36}\.(jpg|png|webp|avif)|videos\/[0-9a-f-]{36}\.(mp4|webm))$/;

const args = process.argv.slice(2);
const fromFile = args.includes("--from-file") ? args[args.indexOf("--from-file") + 1] : null;
const strict = args.includes("--strict");

nextEnv.loadEnvConfig(root, false, { info() {}, error: console.error });

/** Writes next to the target and renames, so an interrupted run never leaves a half-written file. */
async function writeAtomic(file, data) {
  const partial = `${file}.partial`;
  await writeFile(partial, data);
  await rename(partial, file);
}

const writeJson = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);

/** Removes previously synced CMS files (and leftover `.partial` files) from public/media. */
async function clearSyncedMedia(keep = new Set()) {
  await mkdir(mediaDir, { recursive: true });
  for (const file of await readdir(mediaDir)) {
    if (file.startsWith("cms-") && !keep.has(file)) await rm(path.join(mediaDir, file), { force: true });
  }
}

if (args.includes("--reset")) {
  await writeJson(snapshotPath, { enabled: false });
  await writeJson(variantsPath, {});
  await clearSyncedMedia();
  await rm(cachePath, { force: true });
  console.log("CMS content removed from the build: the site uses the bundled content again.");
  process.exit(0);
}

// ---- Configuration -----------------------------------------------------------------

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "").trim();

function jwtRole(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role ?? null;
  } catch {
    return null;
  }
}

function fail(message) {
  console.error(`\ncms:sync stopped: ${message}`);
  process.exit(1);
}

if (key.startsWith("sb_secret_") || jwtRole(key) === "service_role") {
  fail(
    "the configured key is a secret (service-role) key. Use the publishable key (Project Settings → API keys).\n" +
      "Remove the secret key from every NEXT_PUBLIC_ variable: those are embedded in the website.",
  );
}

let supabase = null;
if (!fromFile) {
  if (!url || !key) {
    fail(
      "NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY are not set (see .env.example and docs/CMS.md).\n" +
        "Nothing was changed; the build keeps using the current content.",
    );
  }
  supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// ---- Published content ---------------------------------------------------------------

let site;
if (fromFile) {
  site = JSON.parse(await readFile(path.resolve(fromFile), "utf8"));
  console.log(`Using ${fromFile} instead of Supabase.`);
} else {
  const { data, error } = await supabase.rpc("cms_published_site");
  if (error) fail(`could not read the published content (${error.message}). Was the migration applied?`);
  site = data;
}

if (!site?.initialized) {
  if (strict) fail("the CMS database has no published content yet, so there is nothing to build the website from.");
  console.log("The CMS database is still empty (nothing imported yet). The build keeps the bundled content.");
  process.exit(0);
}

if (strict) {
  // The static export must never be built from a partial or malformed response.
  const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  if (!isObject(site.documents) || !Object.keys(site.documents).length) fail("the published content has no sections.");
  const notLists = CATALOGS.filter((name) => site[name] !== undefined && !Array.isArray(site[name]));
  if (notLists.length) fail(`unexpected published content: ${notLists.join(", ")} is not a list.`);
  const badEntries = CATALOGS.flatMap((name) =>
    (site[name] ?? []).filter((entry) => !isObject(entry) || typeof entry.slug !== "string" || !entry.slug || !isObject(entry.content)).map(() => name),
  );
  if (badEntries.length) fail(`unexpected published content: ${badEntries.length} entr(y/ies) without a slug or content in ${[...new Set(badEntries)].join(", ")}.`);
  if (typeof site.version !== "string" || Number.isNaN(Date.parse(site.version))) fail("the published content has no version.");
  if (site.media !== undefined && !Array.isArray(site.media)) fail("unexpected published content: media is not a list.");
}

/** `true` anywhere in a value: content still marked as a placeholder. */
const hasPlaceholder = (value) =>
  Array.isArray(value)
    ? value.some(hasPlaceholder)
    : Boolean(value) && typeof value === "object" && (value.isPlaceholder === true || Object.values(value).some(hasPlaceholder));

const catalogs = {};
for (const name of CATALOGS) {
  catalogs[name] = (site[name] ?? []).map((entry) => {
    const parent = entry.group ?? entry.category;
    return parent ? { slug: entry.slug, content: entry.content, parent } : { slug: entry.slug, content: entry.content };
  });
}

const documents = site.documents ?? {};
const placeholders = [
  ...Object.entries(documents)
    .filter(([, value]) => hasPlaceholder(value))
    .map(([name]) => `section ${name}`),
  ...CATALOGS.flatMap((name) => catalogs[name].filter((entry) => hasPlaceholder(entry.content)).map((entry) => `${name} "${entry.slug}"`)),
];

// ---- Media ------------------------------------------------------------------------------

/** Asset ids referenced by published content (images and videos uploaded to the CMS). */
const used = new Set();
/** References whose `src` does not name the file in `assetId` (the page would point at a file that is never written). */
const mismatched = [];
const CMS_SRC = /^\/media\/cms-([0-9a-f-]{36})(\.(?:mp4|webm))?$/;
const collect = (value) => {
  if (Array.isArray(value)) return value.forEach(collect);
  if (!value || typeof value !== "object") return;
  if (typeof value.assetId === "string" && typeof value.src === "string" && value.src.startsWith("/media/cms-")) {
    used.add(value.assetId);
    const match = CMS_SRC.exec(value.src);
    if (!match || match[1] !== value.assetId) mismatched.push(value.src);
  }
  Object.values(value).forEach(collect);
};
collect(documents);
collect(catalogs);

const variants = {};
const keep = new Set();
const media = (site.media ?? []).filter((item) => used.has(item.id));
const missing = [...used].filter((id) => !media.some((item) => item.id === id));
if (missing.length) {
  fail(`published content uses ${missing.length} file(s) that are not available: ${missing.join(", ")}`);
}
if (strict && mismatched.length) {
  fail(`published content links ${mismatched.length} file(s) under another name than their upload: ${mismatched.slice(0, 5).join(", ")}`);
}

async function download(storagePath) {
  if (fromFile) {
    // Offline runs read files from a local folder next to the JSON (same layout as the bucket)
    return readFile(path.join(path.dirname(path.resolve(fromFile)), "storage", storagePath));
  }
  const { data, error } = await supabase.storage.from(BUCKET).download(storagePath);
  if (error) throw new Error(`${storagePath}: ${error.message}`);
  return Buffer.from(await data.arrayBuffer());
}

/** What earlier runs made, by media id: `{ path, kind, files: { <name>: <bytes> }, variant? }`. */
async function readCache() {
  try {
    const cached = JSON.parse(await readFile(cachePath, "utf8"));
    return cached?.generator === GENERATOR && cached.entries && typeof cached.entries === "object" ? cached.entries : {};
  } catch {
    return {};
  }
}

/** A cached entry can be reused when it describes the same upload and every file it made is still in place, unchanged in size. */
async function reusable(entry, item, name) {
  if (!entry || entry.path !== item.path || entry.kind !== item.kind) return false;
  // Made with exactly the redaction boxes listed now (none for most photos)
  if (entry.redaction !== redactionFingerprint(item.id)) return false;
  const files = Object.entries(entry.files ?? {});
  if (!files.length) return false;
  if (item.kind === "image") {
    const variant = entry.variant;
    if (!variant || !Array.isArray(variant.widths) || !variant.widths.length || !variant.width || !variant.height) return false;
    // Exactly the responsive files the components will ask for
    const expected = variant.widths.map((w) => `${name}-${w}.webp`).sort();
    if (JSON.stringify(expected) !== JSON.stringify(files.map(([file]) => file).sort())) return false;
  } else if (files.length !== 1 || !/^\.(mp4|webm)$/.test(path.extname(files[0][0])) || !files[0][0].startsWith(`${name}.`)) {
    return false;
  }
  for (const [file, size] of files) {
    try {
      if ((await stat(path.join(mediaDir, file))).size !== size) return false;
    } catch {
      return false;
    }
  }
  return true;
}

const cached = await readCache();
const cacheEntries = {};
let reused = 0;
let downloadedBytes = 0;

await mkdir(mediaDir, { recursive: true });
try {
  for (const item of media) {
    // Ids and paths come from the database; still never let them shape a path outside public/media
    if (!UUID.test(item.id) || !STORAGE_PATH.test(item.path ?? "")) fail(`unexpected media record ${JSON.stringify(item)}`);
    if (item.kind !== "image" && item.kind !== "video") fail(`unexpected media kind in ${JSON.stringify(item)}`);
    const name = `cms-${item.id}`;

    const previous = cached[item.id];
    if (await reusable(previous, item, name)) {
      Object.keys(previous.files).forEach((file) => keep.add(file));
      if (item.kind === "image") variants[name] = previous.variant;
      cacheEntries[item.id] = previous;
      reused++;
      console.log(`${name.padEnd(44)} unchanged (cached)`);
      continue;
    }

    const bytes = await download(item.path);
    downloadedBytes += bytes.length;

    if (item.kind === "video") {
      const extension = item.path.endsWith(".webm") ? "webm" : "mp4";
      await writeAtomic(path.join(mediaDir, `${name}.${extension}`), bytes);
      keep.add(`${name}.${extension}`);
      cacheEntries[item.id] = { path: item.path, kind: item.kind, files: { [`${name}.${extension}`]: bytes.length } };
      console.log(`${name.padEnd(44)} video (${(bytes.length / 1048576).toFixed(1)} MB)`);
      continue;
    }

    const { width, height } = await sharp(bytes).rotate().metadata();
    const { dominant } = await sharp(bytes).stats();
    // Personal data covered before any responsive file exists (scripts/media-redactions.mjs)
    const redaction = redactionFingerprint(item.id);
    const source = redaction ? await redactImage(sharp, bytes, item.id) : bytes;
    const maxWidth = Math.min(width, WIDTHS.at(-1));
    const widths = [...WIDTHS.filter((w) => w < maxWidth), maxWidth];
    const files = {};
    for (const w of widths) {
      const file = path.join(mediaDir, `${name}-${w}.webp`);
      const output = await sharp(source).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: QUALITY, effort: EFFORT }).toBuffer();
      await writeAtomic(file, output);
      keep.add(`${name}-${w}.webp`);
      files[`${name}-${w}.webp`] = output.length;
    }
    const color = `#${[dominant.r, dominant.g, dominant.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    variants[name] = { width, height, widths, color };
    cacheEntries[item.id] = { path: item.path, kind: item.kind, files, variant: variants[name], ...(redaction ? { redaction } : {}) };
    console.log(`${name.padEnd(44)} ${width}x${height} -> ${widths.join(", ")}${redaction ? " (personal data covered)" : ""}`);
  }
} catch (error) {
  fail(`a published file could not be prepared (${error instanceof Error ? error.message : error}). Nothing else was changed.`);
}

await clearSyncedMedia(keep);

// Every file the published content needs must now be in public/media
for (const file of keep) {
  try {
    await stat(path.join(mediaDir, file));
  } catch {
    fail(`${file} is missing from public/media after the sync.`);
  }
}

// ---- Snapshot ---------------------------------------------------------------------------

await writeJson(variantsPath, variants);
await writeJson(snapshotPath, {
  enabled: true,
  syncedAt: new Date().toISOString(),
  version: site.version ?? null,
  documents,
  catalogs,
  placeholders,
});
await mkdir(path.dirname(cachePath), { recursive: true });
await writeJson(cachePath, { generator: GENERATOR, entries: cacheEntries });

const count = (name) => catalogs[name].length;
console.log(
  `\nSynced ${Object.keys(documents).length} sections, ${count("services")} services, ${count("videos")} videos, ` +
    `${count("reviews")} reviews, ${count("faqs")} questions, ${count("articles")} articles and ${media.length} files ` +
    `(${reused} unchanged, ${media.length - reused} downloaded: ${(downloadedBytes / 1048576).toFixed(1)} MB).`,
);
if (placeholders.length) console.log(`${placeholders.length} published item(s) are still marked as placeholders (npm run check:content).`);
console.log("Next: npm run build, then upload out/ to the host.");
