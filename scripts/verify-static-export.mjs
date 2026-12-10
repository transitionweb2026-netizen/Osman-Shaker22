/**
 * Checks the static export in out/ before it may be deployed. Runs at the end of
 * `npm run build:export`; on its own: `npm run verify:export`.
 *
 * Fails (exit code 1) when:
 *   - a server-only part is in the export (CMS /admin, /api, /cms-media);
 *   - a required file is missing (home, 404.html, robots.txt, sitemap.xml, /cms-build.json,
 *     .htaccess, icons, sharing images);
 *   - a page in the sitemap has no index.html, or a page exists in one language only;
 *   - a sitemap entry's x-default is not the English page, its lastmod is not the published
 *     CMS content version, or it lists a page hidden in its SEO settings (seo.noindex);
 *   - a page's canonical URL, hreflang alternates (x-default: the English page), Open Graph
 *     or Twitter tags are not absolute URLs on the public address, or its JSON-LD does not parse;
 *   - a page, the language chooser at / included, has no complete sharing card (Open Graph +
 *     Twitter summary_large_image with an image in out/; /og-image.jpg must declare 1200×630 JPEG);
 *   - a page, its navigation data or the published CMS content points at a local file
 *     (photo, responsive variant, video, script, style, page link) that is not in out/;
 *   - robots.txt or the indexing tags do not match NEXT_PUBLIC_ALLOW_INDEXING;
 *   - .htaccess does not let the CMS read /cms-build.json (CORS, no-store), or does not keep
 *     /cms-build.json and every navigation data file (.txt) out of search results (X-Robots-Tag);
 *   - a development or placeholder address (localhost, example.com, vercel.app) or the
 *     runtime media route appears in a page;
 *   - the value of a server-side secret from the environment appears in any file;
 *   - a file of a photo listed in scripts/media-redactions.mjs (personal data on certificates)
 *     is in the export with any of its boxes not covered, at any width.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import sharp from "sharp";
import { NAVIGATION_DATA_FILES, PRODUCTION_SITE_URL } from "./build-static-export.mjs";
import { MEDIA_REDACTIONS, checkRedacted } from "./media-redactions.mjs";

const escapeForRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "out");
nextEnv.loadEnvConfig(root, false, { info() {}, error: console.error });

const siteUrl = ((process.env.NEXT_PUBLIC_SITE_URL ?? "").trim() || PRODUCTION_SITE_URL).replace(/\/+$/, "");
const allowIndexing = process.env.NEXT_PUBLIC_ALLOW_INDEXING === "true";
const LOCALES = ["en", "ar"];

/** Icons, sharing image and logo mark (scripts/generate-brand-assets.mjs, lib/icons.ts). */
const BRAND_FILES = [
  { file: "favicon.ico", format: "ico" },
  { file: "favicon-96x96.png", format: "png", width: 96, height: 96 },
  { file: "icon-192.png", format: "png", width: 192, height: 192 },
  { file: "apple-touch-icon.png", format: "png", width: 180, height: 180 },
  { file: "og-image.jpg", format: "jpeg", width: 1200, height: 630 },
  { file: "images/logo-mark.webp", format: "webp", width: 256, height: 256 },
];
/** The icon links every page must have, exactly (lib/icons.ts). */
const ICON_LINKS = [
  ["icon", "/favicon.ico"],
  ["icon", "/favicon-96x96.png"],
  ["icon", "/icon-192.png"],
  ["apple-touch-icon", "/apple-touch-icon.png"],
];

const errors = [];
const warnings = [];
const error = (message) => errors.push(message);

if (!existsSync(outDir)) {
  console.error("verify:export: out/ does not exist. Run `npm run build:export` first.");
  process.exit(1);
}

// ---- Files ------------------------------------------------------------------------------

/** Every file in out/, as a `/`-separated path relative to out/. */
function walk(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(path.join(dir, entry.name), rel) : [rel];
  });
}
const files = walk(outDir);
const fileSet = new Set(files);
const read = (rel) => readFileSync(path.join(outDir, rel), "utf8");
const sizeOf = (rel) => statSync(path.join(outDir, rel)).size;

for (const rel of files) {
  if (/^_?(admin|api|cms-media)(\/|$)/.test(rel) || /__next\.(admin|api|cms-media)\b/.test(rel)) error(`server-only file in the export: ${rel}`);
}

for (const rel of [
  "index.html",
  "404.html",
  "robots.txt",
  "sitemap.xml",
  "cms-build.json",
  ".htaccess",
  "_next/static/.htaccess",
  ...BRAND_FILES.map(({ file }) => file),
]) {
  if (!fileSet.has(rel)) error(`missing ${rel}`);
}

// Brand files (npm run brand): exact formats and sizes. The favicon is never WebP.
for (const { file, format, width, height } of BRAND_FILES) {
  if (!fileSet.has(file)) continue;
  const bytes = readFileSync(path.join(outDir, file));
  if (format === "ico") {
    const sizes = bytes.readUInt16LE(0) === 0 && bytes.readUInt16LE(2) === 1 ? Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => bytes[6 + 16 * i] || 256) : [];
    if (JSON.stringify(sizes.sort((a, b) => a - b)) !== JSON.stringify([16, 32, 48])) error(`/${file} must be an .ico with 16, 32 and 48 px images (has ${sizes.join(", ") || "none"})`);
    continue;
  }
  const info = await sharp(bytes).metadata().catch(() => ({}));
  if (info.format !== format || info.width !== width || info.height !== height) {
    error(`/${file} is ${info.format ?? "unreadable"} ${info.width}x${info.height} (expected ${format} ${width}x${height})`);
  }
}

/** A local URL path → the file Apache serves for it, or null. */
function resolveLocal(urlPath) {
  let clean = urlPath.split(/[?#]/)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    return null;
  }
  const rel = clean.replace(/^\/+/, "");
  if (rel === "" || rel.endsWith("/")) return fileSet.has(`${rel}index.html`) ? `${rel}index.html` : null;
  if (fileSet.has(rel)) return rel;
  return fileSet.has(`${rel}/index.html`) ? `${rel}/index.html` : null;
}

// ---- HTML helpers -----------------------------------------------------------------------

const decode = (value) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

function attributes(source) {
  const result = {};
  for (const match of source.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    result[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return result;
}

function tags(html, name) {
  return [...html.matchAll(new RegExp(`<${name}\\b([^>]*)>`, "gi"))].map((match) => attributes(match[1]));
}

const meta = (html, key) =>
  tags(html, "meta")
    .filter((tag) => tag.property === key || tag.name === key)
    .map((tag) => tag.content);

/** Local paths referenced by a page: src, href, srcset, poster. */
function localReferences(html) {
  const refs = new Set();
  const add = (value) => {
    if (value && value.startsWith("/") && !value.startsWith("//")) refs.add(value);
  };
  for (const name of ["link", "script", "img", "source", "a", "video", "iframe"]) {
    for (const tag of tags(html, name)) {
      add(tag.src);
      add(tag.href);
      add(tag.poster);
      for (const set of [tag.srcset, tag.imagesrcset]) {
        if (set) set.split(",").forEach((candidate) => add(candidate.trim().split(/\s+/)[0]));
      }
    }
  }
  return refs;
}

const isOnSite = (value) => typeof value === "string" && (value === siteUrl || value.startsWith(`${siteUrl}/`));
const onSitePath = (value) => value.slice(siteUrl.length) || "/";

// ---- Sitemap ------------------------------------------------------------------------------

const sitemap = fileSet.has("sitemap.xml") ? read("sitemap.xml") : "";
const sitemapEntries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => ({
  loc: decode((/<loc>([^<]+)<\/loc>/.exec(match[1]) ?? [])[1] ?? ""),
  lastmod: (/<lastmod>([^<]+)<\/lastmod>/.exec(match[1]) ?? [])[1] ?? null,
  alternates: Object.fromEntries([...match[1].matchAll(/<xhtml:link\b([^>]*)>/g)].map((link) => attributes(link[1])).map((a) => [a.hreflang, a.href])),
}));
if (!sitemapEntries.length) error("sitemap.xml lists no pages");
const sitemapPaths = new Set();
for (const entry of sitemapEntries) {
  if (!isOnSite(entry.loc) || !entry.loc.endsWith("/")) {
    error(`sitemap: ${entry.loc} is not an address with a final slash on ${siteUrl}`);
    continue;
  }
  const urlPath = onSitePath(entry.loc);
  sitemapPaths.add(urlPath);
  if (!resolveLocal(urlPath)) error(`sitemap: ${entry.loc} has no page in the export`);
  for (const locale of LOCALES) {
    if (!isOnSite(entry.alternates[locale])) error(`sitemap: ${entry.loc} has no ${locale} alternate on ${siteUrl}`);
  }
  if (!entry.alternates.en || entry.alternates["x-default"] !== entry.alternates.en) {
    error(`sitemap: ${entry.loc} x-default is ${entry.alternates["x-default"] ?? "missing"} (expected the English page)`);
  }
}

// ---- Pages ----------------------------------------------------------------------------------

const pages = files.filter((rel) => LOCALES.some((locale) => rel.startsWith(`${locale}/`)) && rel.endsWith("/index.html"));
const pagePaths = pages.map((rel) => `/${rel.slice(0, -"index.html".length)}`);
const byLocale = Object.fromEntries(LOCALES.map((locale) => [locale, new Set(pagePaths.filter((p) => p.startsWith(`/${locale}/`)).map((p) => p.slice(locale.length + 1)))]));
for (const locale of LOCALES) {
  for (const other of LOCALES) {
    for (const rest of byLocale[locale]) if (!byLocale[other].has(rest)) error(`/${locale}${rest} has no ${other} version`);
  }
}
for (const p of pagePaths) if (!sitemapPaths.has(p)) warnings.push(`${p} is not in the sitemap`);

const missingRefs = new Map();
const noteMissing = (ref, where) => {
  if (!missingRefs.has(ref)) missingRefs.set(ref, where);
};

function checkPage(rel, urlPath, { locale, indexable }) {
  const html = read(rel);
  const where = urlPath;
  const canonicalUrl = `${siteUrl}${urlPath}`;

  const htmlTag = tags(html, "html")[0] ?? {};
  if (locale) {
    if (htmlTag.lang !== locale) error(`${where}: <html lang="${htmlTag.lang}"> (expected ${locale})`);
    if (htmlTag.dir !== (locale === "ar" ? "rtl" : "ltr")) error(`${where}: <html dir="${htmlTag.dir}">`);
  }
  if (!/<title>[^<]+<\/title>/.test(html)) error(`${where}: no <title>`);
  if (!meta(html, "description")[0]) error(`${where}: no meta description`);

  const links = tags(html, "link");

  // Icons: exactly the site's files, as absolute URLs on the public address, nothing else (no WebP)
  const iconLinks = links.filter((tag) => /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/.test(tag.rel ?? "")).map((tag) => `${tag.rel} ${tag.href}`);
  const expectedIcons = ICON_LINKS.map(([rel, file]) => `${rel} ${siteUrl}${file}`);
  if (JSON.stringify([...iconLinks].sort()) !== JSON.stringify([...expectedIcons].sort())) error(`${where}: icon links are [${iconLinks.join(", ")}] (expected ${expectedIcons.join(", ")})`);

  const canonical = links.find((tag) => tag.rel === "canonical")?.href;
  if (canonical !== canonicalUrl) error(`${where}: canonical is ${canonical ?? "missing"} (expected ${canonicalUrl})`);

  const robots = meta(html, "robots").join(",");
  if (indexable && allowIndexing && /noindex/.test(robots)) warnings.push(`${where}: marked noindex but listed in the sitemap`);
  if (!allowIndexing && !/noindex/.test(robots)) error(`${where}: indexable although NEXT_PUBLIC_ALLOW_INDEXING is not "true"`);

  if (locale) {
    const alternates = Object.fromEntries(links.filter((tag) => tag.rel === "alternate" && tag.hreflang).map((tag) => [tag.hreflang, tag.href]));
    const rest = urlPath.slice(locale.length + 1);
    for (const l of LOCALES) {
      if (alternates[l] !== `${siteUrl}/${l}${rest}`) error(`${where}: hreflang ${l} is ${alternates[l] ?? "missing"}`);
    }
    if (alternates["x-default"] !== `${siteUrl}/en${rest}`) error(`${where}: hreflang x-default is ${alternates["x-default"] ?? "missing"} (expected the English page)`);
  }

  // Sharing cards on every page, the language chooser at / included: the bare domain is the
  // address people share most, and without a card WhatsApp shows a small icon, not the image.
  const ogUrl = meta(html, "og:url")[0];
  if (ogUrl !== canonicalUrl) error(`${where}: og:url is ${ogUrl ?? "missing"}`);
  for (const key of ["og:title", "og:description", "og:locale", "og:site_name"]) if (!meta(html, key)[0]) error(`${where}: no ${key}`);
  if (meta(html, "twitter:card")[0] !== "summary_large_image") error(`${where}: twitter:card is ${meta(html, "twitter:card")[0] ?? "missing"}`);
  for (const key of ["og:image", "twitter:image"]) {
    const images = meta(html, key);
    if (!images.length) error(`${where}: no ${key}`);
    for (const image of images) {
      if (!isOnSite(image)) error(`${where}: ${key} ${image} is not on ${siteUrl}`);
      else if (!resolveLocal(onSitePath(image))) noteMissing(onSitePath(image), `${where} (${key})`);
    }
  }
  // The sharing image's alt text, the same for both cards (lib/seo.ts)
  const ogAlt = meta(html, "og:image:alt")[0];
  if (!ogAlt || meta(html, "twitter:image:alt")[0] !== ogAlt) error(`${where}: twitter:image:alt is not the og:image:alt`);
  // One large JPEG for both cards, with its real size and type
  const ogImage = meta(html, "og:image")[0];
  if (meta(html, "twitter:image")[0] !== ogImage) error(`${where}: twitter:image is not the og:image`);
  if (ogImage === `${siteUrl}/og-image.jpg`) {
    if (meta(html, "og:image:width")[0] !== "1200" || meta(html, "og:image:height")[0] !== "630" || meta(html, "og:image:type")[0] !== "image/jpeg") {
      error(`${where}: og:image ${ogImage} needs og:image:width 1200, og:image:height 630 and og:image:type image/jpeg`);
    }
  } else if (ogImage) {
    warnings.push(`${where}: shares ${ogImage} (a CMS sharing image) instead of /og-image.jpg`);
  }

  for (const match of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      JSON.parse(match[1]);
    } catch {
      error(`${where}: JSON-LD does not parse`);
    }
  }

  for (const ref of localReferences(html)) if (!resolveLocal(ref)) noteMissing(ref, where);
}

checkPage("index.html", "/", { locale: null, indexable: false });
for (const [i, rel] of pages.entries()) {
  const urlPath = pagePaths[i];
  checkPage(rel, urlPath, { locale: urlPath.split("/")[1], indexable: sitemapPaths.has(urlPath) });
}

// The 404 page
if (fileSet.has("404.html")) {
  const html = read("404.html");
  if (!/Page not found/.test(html) || !/الصفحة غير موجودة/.test(html)) error("404.html is not the bilingual not-found page");
  const iconLinks = tags(html, "link").filter((tag) => /(^|\s)(icon|apple-touch-icon)(\s|$)/.test(tag.rel ?? "")).map((tag) => `${tag.rel} ${tag.href}`).sort();
  if (JSON.stringify(iconLinks) !== JSON.stringify(ICON_LINKS.map(([rel, file]) => `${rel} ${siteUrl}${file}`).sort())) error(`404.html: icon links are [${iconLinks.join(", ")}]`);
  for (const ref of localReferences(html)) if (!resolveLocal(ref)) noteMissing(ref, "404.html");
}

// Client navigation data (.txt) also carries props such as video sources and srcsets
for (const rel of files.filter((f) => f.endsWith(".txt") && !f.startsWith("_next/"))) {
  for (const match of read(rel).matchAll(/"(\/(?:media|og|_next\/static)\/[^"\\]+)"/g)) {
    for (const candidate of match[1].split(",")) {
      const ref = candidate.trim().split(/\s+/)[0];
      // `/media/<name>` without an extension is a variant name passed as a prop, not a file
      if (!ref.startsWith("/") || !/\.[a-z0-9]+$/i.test(ref.split(/[?#]/)[0])) continue;
      if (!resolveLocal(ref)) noteMissing(ref, `/${rel}`);
    }
  }
}

// Every file the published CMS content uses (photos at every responsive width, videos)
const snapshot = JSON.parse(readFileSync(path.join(root, "content", "cms-snapshot.json"), "utf8"));
const variants = {
  ...JSON.parse(readFileSync(path.join(root, "content", "media-variants.generated.json"), "utf8")),
  ...JSON.parse(readFileSync(path.join(root, "content", "media-variants.cms.generated.json"), "utf8")),
};
let cmsMediaFiles = 0;
(function visit(value) {
  if (Array.isArray(value)) return value.forEach(visit);
  if (!value || typeof value !== "object") return;
  if (typeof value.src === "string" && value.src.startsWith("/media/")) {
    const name = value.src.slice("/media/".length);
    const expected = variants[name] ? variants[name].widths.map((w) => `/media/${name}-${w}.webp`) : [value.src];
    for (const ref of expected) {
      cmsMediaFiles++;
      if (!resolveLocal(ref)) noteMissing(ref, "published CMS content");
    }
  }
  Object.values(value).forEach(visit);
})([snapshot.documents, snapshot.catalogs]);

for (const [ref, where] of missingRefs) error(`missing file ${ref} (used by ${where})`);

// Personal data on certificates: every exported file of these photos, at every width, must have
// all of its boxes covered (scripts/media-redactions.mjs).
let redactedFiles = 0;
for (const id of Object.keys(MEDIA_REDACTIONS)) {
  for (const rel of files.filter((f) => f.startsWith(`media/cms-${id}`))) {
    redactedFiles++;
    let problems;
    try {
      problems = await checkRedacted(sharp, readFileSync(path.join(outDir, rel)), id);
    } catch (cause) {
      problems = [`it could not be checked (${cause instanceof Error ? cause.message : cause})`];
    }
    for (const problem of problems) error(`PERSONAL DATA in /${rel} (${MEDIA_REDACTIONS[id].label}): ${problem}`);
  }
}

// Sitemap against the published CMS content: lastmod is when it last changed (version),
// and a page hidden from search engines in its SEO settings (seo.noindex) is not listed.
const lastmod = snapshot.version && !Number.isNaN(Date.parse(snapshot.version)) ? new Date(snapshot.version).toISOString() : null;
for (const entry of sitemapEntries) {
  if (entry.lastmod !== lastmod) error(`sitemap: ${entry.loc} lastmod is ${entry.lastmod ?? "missing"} (expected ${lastmod ?? "none"}, the published content version)`);
}
for (const [key, document] of Object.entries(snapshot.documents ?? {})) {
  const page = /^(\w+)\.seo$/.exec(key)?.[1];
  if (!page || document?.noindex !== true) continue;
  const rest = page === "home" ? "/" : `/${page}/`;
  for (const locale of LOCALES) if (sitemapPaths.has(`/${locale}${rest}`)) error(`sitemap: /${locale}${rest} is listed although its SEO settings hide it (seo.noindex)`);
}

// ---- robots.txt, cms-build.json -------------------------------------------------------------

if (fileSet.has("robots.txt")) {
  const robots = read("robots.txt");
  if (allowIndexing) {
    if (!/Allow: \/\s/.test(robots) || !/Disallow: \/admin\//.test(robots)) error("robots.txt does not allow the site while keeping /admin/ out");
    if (!robots.includes(`Sitemap: ${siteUrl}/sitemap.xml`)) error(`robots.txt does not point at ${siteUrl}/sitemap.xml`);
  } else if (!/Disallow: \/\s/.test(robots)) {
    error('robots.txt allows crawling although NEXT_PUBLIC_ALLOW_INDEXING is not "true"');
  }
}

if (fileSet.has("cms-build.json")) {
  const build = JSON.parse(read("cms-build.json"));
  if (!build.cmsContent || build.contentVersion !== snapshot.version) error("cms-build.json does not describe the synced CMS content");
}

// The CMS (another domain) reads /cms-build.json to tell whether a publish is live.
if (fileSet.has(".htaccess")) {
  const htaccess = read(".htaccess");
  const block = /<Files "cms-build\.json">([\s\S]*?)<\/Files>/.exec(htaccess);
  if (!block || !/Header always set Access-Control-Allow-Origin "\*"/.test(block[1]) || !/Cache-Control "no-store"/.test(block[1])) {
    error(".htaccess does not let the CMS read /cms-build.json (CORS, no-store)");
  }
  if (!block || !/Header set X-Robots-Tag "noindex"/.test(block[1])) error(".htaccess does not keep /cms-build.json out of search results");
  const navigation = new RegExp(`<FilesMatch "${escapeForRegex(NAVIGATION_DATA_FILES.source)}">\\s*Header set X-Robots-Tag "noindex"`);
  if (!navigation.test(htaccess)) error(".htaccess does not keep the navigation data (.txt) out of search results");
}
// Every .txt except robots.txt is navigation data, covered by that .htaccess rule.
for (const rel of files.filter((f) => f.endsWith(".txt") && !f.startsWith("_next/") && f !== "robots.txt")) {
  if (!NAVIGATION_DATA_FILES.test(path.posix.basename(rel))) error(`/${rel} is not covered by the .htaccess noindex rule for navigation data`);
}

// ---- Addresses and secrets ----------------------------------------------------------------------

const textFiles = files.filter((rel) => /\.(html|txt|xml|json)$/.test(rel));
for (const rel of textFiles) {
  const text = read(rel);
  for (const [pattern, label] of [
    [/\/cms-media\//, "the runtime /cms-media/ route"],
    [/\bexample\.com\b/, "example.com"],
    [/[a-z0-9-]+\.vercel\.app\b/, "a vercel.app address"],
    [/\blocalhost\b|127\.0\.0\.1/, "localhost"],
  ]) {
    if (pattern.test(text)) error(`/${rel} contains ${label}`);
  }
}

const secretNames = Object.keys(process.env).filter(
  (name) => !name.startsWith("NEXT_PUBLIC_") && /SECRET|TOKEN|PASSWORD|PRIVATE|SERVICE_ROLE|_KEY$/i.test(name) && (process.env[name] ?? "").trim().length >= 16,
);
const searchable = files.filter((rel) => /\.(html|txt|xml|json|js|css|map|htaccess)$|(^|\/)\.htaccess$/.test(rel));
const leaks = new Set();
for (const rel of searchable) {
  const text = read(rel);
  if (/sb_secret_[A-Za-z0-9]/.test(text)) leaks.add(`a Supabase secret key in /${rel}`);
  for (const name of secretNames) if (text.includes(process.env[name].trim())) leaks.add(`the value of ${name} in /${rel}`);
}
for (const leak of leaks) error(`SECRET IN THE EXPORT: ${leak}`);

// ---- Report ---------------------------------------------------------------------------------------

const total = files.reduce((sum, rel) => sum + sizeOf(rel), 0);
const sum = (filter) => files.filter(filter).reduce((s, rel) => s + sizeOf(rel), 0);
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
console.log(
  [
    `verify:export: ${siteUrl}, indexing ${allowIndexing ? "allowed" : "off"}`,
    `  pages: ${pages.length} (${LOCALES.map((l) => `${byLocale[l].size} ${l}`).join(" + ")}) + language chooser + 404; sitemap: ${sitemapEntries.length} URLs`,
    `  files: ${files.length}, ${mb(total)} (media ${mb(sum((f) => f.startsWith("media/")))}, _next ${mb(sum((f) => f.startsWith("_next/")))}, pages and data ${mb(sum((f) => /\.(html|txt)$/.test(f) && !f.startsWith("_next/")))})`,
    `  CMS files checked: ${cmsMediaFiles}; server secrets checked: ${secretNames.length}; certificate files with personal data covered: ${redactedFiles}`,
  ].join("\n"),
);
for (const warning of warnings) console.warn(`  warning: ${warning}`);
if (errors.length) {
  console.error(`\nverify:export FAILED (${errors.length}):\n  - ${errors.slice(0, 60).join("\n  - ")}${errors.length > 60 ? `\n  … and ${errors.length - 60} more` : ""}`);
  process.exit(1);
}
console.log("verify:export: passed.");
