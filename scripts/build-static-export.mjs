/**
 * Builds the public website as a static export for Hostinger: `npm run build:export` → out/.
 *
 * The normal `npm run build` (Vercel: the website server and the CMS at /admin) is not
 * affected. This script:
 *
 *   1. checks the public address (NEXT_PUBLIC_SITE_URL, default https://dr-osmanshaker.com),
 *      used for canonical URLs, hreflang, Open Graph and the sitemap;
 *   2. deletes any previous out/, so a failed run never leaves a deployable export behind;
 *   3. pulls the published CMS content with `cms-sync --strict` (mandatory: any failure stops
 *      the build) and checks that the snapshot and every file it uses are from this run;
 *   4. runs the usual pre-build checks (scripts/check-placeholders.mjs --build);
 *   5. takes the routes a static export cannot contain out of the build:
 *        app/admin      the CMS (served by the Vercel deployment)
 *        app/api        /api/revalidate (POST, needs a server)
 *        app/cms-media  resizes CMS uploads on request
 *      Every file that defines a route in those folders (page.tsx, route.ts, …) is renamed
 *      in place to `<name>.static-export-hidden`, which Next.js does not read; the folders
 *      themselves stay (on Windows an open editor or file watcher keeps folders from being
 *      renamed, not the files in them). Nothing is ever overwritten: the build stops if a
 *      target name already exists. The planned renames are written to
 *      `.static-export-hidden.json` first, and every file is renamed back in a `finally`
 *      block, also when the build fails or is interrupted;
 *   6. runs `next build` with STATIC_EXPORT=1 (next.config.ts → output: "export");
 *   7. writes the Apache/LiteSpeed rules (out/.htaccess, out/_next/static/.htaccess);
 *   8. checks the result (scripts/verify-static-export.mjs). Any failure deletes out/.
 *
 * `npm run dev` of this project must be stopped first (the script checks).
 * If the process was killed in the middle (power cut, kill -9), the next run refuses to
 * start until the files are back: `npm run build:export -- --restore`.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "out");
const journalPath = path.join(root, ".static-export-hidden.json");
const snapshotPath = path.join(root, "content", "cms-snapshot.json");
const variantsPath = path.join(root, "content", "media-variants.cms.generated.json");
const mediaDir = path.join(root, "public", "media");

/** The production address of the static website. NEXT_PUBLIC_SITE_URL overrides it (e.g. a staging copy). */
export const PRODUCTION_SITE_URL = "https://dr-osmanshaker.com";

/** Route folders a static export cannot contain (see the header). */
const EXCLUDED_ROUTES = ["app/admin", "app/api", "app/cms-media"];
/** Files that make a route in the app router: pages, route handlers, parallel-route defaults, metadata routes. */
const ROUTE_FILE = /^(page|route|default|sitemap|robots|manifest|icon\d*|apple-icon\d*|opengraph-image\d*|twitter-image\d*)\.[^.]+$/;
const HIDDEN_SUFFIX = ".static-export-hidden";

const log = (message) => console.log(`[build:export] ${message}`);
class StopError extends Error {}
const stop = (message) => {
  throw new StopError(message);
};

// ---- Hiding and restoring route files -----------------------------------------------------

/** Sleeps without the event loop (renames retry while Windows/OneDrive briefly lock a file). */
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 10 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      pause(300 * attempt);
    }
  }
}

/**
 * Renames every hidden file back. Never overwrites: if the original name exists again, the
 * hidden copy is left in place and reported. Returns the problems found; the journal is
 * deleted only when there are none.
 */
function restore(moves) {
  const problems = [];
  let restored = 0;
  for (const { from, to } of [...moves].reverse()) {
    const original = path.join(root, from);
    const hidden = path.join(root, to);
    if (!existsSync(hidden)) {
      if (!existsSync(original)) problems.push(`${from} and ${to} are both missing`);
      continue; // never renamed, or already back
    }
    if (existsSync(original)) {
      problems.push(`${from} exists again, so ${to} was left in place (nothing is overwritten); compare the two and keep the right one`);
      continue;
    }
    try {
      renameWithRetry(hidden, original);
      restored++;
    } catch (error) {
      problems.push(`could not rename ${to} back to ${from} (${error.code ?? error.message})`);
    }
  }
  if (restored) log(`restored ${restored} file(s) set aside for the build`);
  if (problems.length) {
    console.error(`[build:export] RESTORE INCOMPLETE — ${journalPath} is kept:\n  - ${problems.join("\n  - ")}`);
  } else {
    rmSync(journalPath, { force: true });
  }
  return problems;
}

/**
 * Route types written by `npm run dev`. `next build` is meant to leave them out of its type
 * check (they can name routes that are not part of this build), but on Windows its path
 * comparison misses them, so they are set aside the same way as the route files.
 */
const DEV_TYPES = ".next/dev/types";

/** The files to set aside, as renames relative to the project. Renames nothing. */
function planHiding() {
  const moves = [];
  const visit = (rel, include) => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) visit(child, include);
      else if (entry.name.endsWith(HIDDEN_SUFFIX)) stop(`${child} already exists (left by an earlier run?). Nothing was renamed; check it and remove or rename it first.`);
      else if (include(entry.name)) moves.push({ from: child, to: `${child}${HIDDEN_SUFFIX}` });
    }
  };
  for (const folder of EXCLUDED_ROUTES) {
    if (!existsSync(path.join(root, folder))) stop(`${folder} does not exist; this script expects the project layout it was written for.`);
    visit(folder, (name) => ROUTE_FILE.test(name));
  }
  if (!moves.length) stop(`no route files found in ${EXCLUDED_ROUTES.join(", ")}.`);
  if (existsSync(path.join(root, DEV_TYPES))) visit(DEV_TYPES, (name) => name.endsWith(".ts"));
  return moves;
}

function hide(moves) {
  // Written before the first rename, so an interrupted run can always be undone
  writeFileSync(journalPath, `${JSON.stringify({ startedAt: new Date().toISOString(), moves }, null, 2)}\n`);
  for (const { from, to } of moves) {
    if (existsSync(path.join(root, to))) stop(`${to} already exists (it is not overwritten).`);
    try {
      renameWithRetry(path.join(root, from), path.join(root, to));
    } catch (error) {
      stop(`could not rename ${from} (${error.code ?? error.message}): a program is using it. Close it and run again.`);
    }
  }
  log(`set aside ${moves.length} file(s) for this build (route files in ${EXCLUDED_ROUTES.join(", ")}${moves.some((m) => m.from.startsWith(DEV_TYPES)) ? `, and ${DEV_TYPES}` : ""})`);
}

/**
 * `npm run dev` of this project must not run during the export: it would rebuild routes
 * while their files are renamed, and its CMS sync rewrites the content being built.
 * Next.js records the running development server in .next/dev/lock.
 */
function checkNoDevServer() {
  const lock = path.join(root, ".next", "dev", "lock");
  if (!existsSync(lock)) return;
  let info;
  try {
    info = JSON.parse(readFileSync(lock, "utf8"));
  } catch {
    return;
  }
  if (!Number.isInteger(info?.pid)) return;
  try {
    process.kill(info.pid, 0);
  } catch {
    return; // not running any more
  }
  stop(`the development server of this project is running (process ${info.pid}${info.port ? `, port ${info.port}` : ""}). Stop \`npm run dev\` first, then run the export again.`);
}

// ---- Steps ------------------------------------------------------------------------------

let child = null;
let interrupted = false;

/** Runs a command with the terminal attached; resolves with its exit code. */
function run(command, args, env = process.env) {
  return new Promise((resolve) => {
    child = spawn(command, args, { cwd: root, stdio: "inherit", env });
    child.on("error", (error) => {
      console.error(`[build:export] could not start ${path.basename(args[0] ?? command)}: ${error.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      child = null;
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

const node = (script, args = [], env) => run(process.execPath, [path.join(root, "scripts", script), ...args], env);

function siteUrlFromEnv() {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim() || PRODUCTION_SITE_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    stop("NEXT_PUBLIC_SITE_URL is not a valid URL.");
  }
  if (url.protocol !== "https:") stop("NEXT_PUBLIC_SITE_URL must start with https:// for the public website.");
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) stop("NEXT_PUBLIC_SITE_URL must be an origin only, without a path.");
  if (/(^|\.)(localhost|example\.com|vercel\.app)$/i.test(url.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) {
    stop(`NEXT_PUBLIC_SITE_URL (${url.origin}) is not a public website address.`);
  }
  return url.origin;
}

/** The snapshot and the files it uses must come from the sync that just ran. */
async function checkSyncedContent(startedAt) {
  const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
  const variants = JSON.parse(await readFile(variantsPath, "utf8"));
  if (!snapshot.enabled) stop("the CMS snapshot is not enabled after the sync.");
  if (!snapshot.syncedAt || Date.parse(snapshot.syncedAt) < startedAt) stop("the CMS snapshot was not written by this run's sync (stale content).");
  if (!snapshot.version) stop("the CMS snapshot has no content version.");

  const problems = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    if (typeof value.src === "string" && value.src.startsWith("/media/")) {
      const name = value.src.slice("/media/".length);
      if (/\.(mp4|webm|jpe?g|png|webp|avif|svg)$/i.test(name)) {
        if (!existsSync(path.join(mediaDir, name))) problems.add(value.src);
      } else if (name.startsWith("cms-")) {
        const variant = variants[name];
        if (!variant) problems.add(`${value.src} (no responsive variants)`);
        else for (const w of variant.widths) if (!existsSync(path.join(mediaDir, `${name}-${w}.webp`))) problems.add(`/media/${name}-${w}.webp`);
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(snapshot.documents);
  visit(snapshot.catalogs);
  if (problems.size) stop(`files used by the published content are missing:\n  - ${[...problems].slice(0, 20).join("\n  - ")}`);
  return snapshot;
}

// ---- .htaccess ----------------------------------------------------------------------------

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** File names of the pages' client navigation data in the export (the same pattern in .htaccess). */
export const NAVIGATION_DATA_FILES = /^(index|__next\..+)\.txt$/;

/**
 * Rules for Hostinger (Apache-compatible LiteSpeed). With `trailingSlash: true` every page
 * is a folder with an index.html, which Apache serves natively: no rewrites to .html files
 * are needed (unlike the Waleed site, which exports `<page>.html` files).
 */
export function buildHtaccess(siteUrl) {
  const { hostname: host, origin } = new URL(siteUrl);
  const www = host.startsWith("www.");
  const other = www ? host.slice(4) : `www.${host}`;
  return [
    "# Generated by scripts/build-static-export.mjs for the static website. Do not edit on the",
    "# server: every deploy replaces it. Each page is a folder with an index.html",
    "# (/ar/about/ is ar/about/index.html).",
    "",
    "Options -Indexes",
    "DirectoryIndex index.html",
    "ErrorDocument 404 /404.html",
    "AddDefaultCharset UTF-8",
    "",
    "<IfModule mod_mime.c>",
    "  AddType image/webp .webp",
    "  AddType image/avif .avif",
    "  AddType image/svg+xml .svg",
    "  AddType image/x-icon .ico",
    "  AddType font/woff2 .woff2",
    "  AddType video/mp4 .mp4",
    "  AddType video/webm .webm",
    "  AddType application/manifest+json .webmanifest",
    "</IfModule>",
    "",
    "<IfModule mod_rewrite.c>",
    "  RewriteEngine On",
    "",
    `  # One host: ${other} → ${host}. HTTPS itself is forced by Hostinger's "Force HTTPS"`,
    "  # setting (as on the Waleed site), not here, to avoid a redirect loop behind a proxy.",
    `  RewriteCond %{HTTP_HOST} ^${escapeRegex(other)}$ [NC]`,
    `  RewriteRule ^ https://${host}%{REQUEST_URI} [R=301,L]`,
    "",
    "  # The not-found page exists only as the error page (404.html), not as /404/ or /_not-found/.",
    "  RewriteRule ^(404|_not-found)(/.*)?$ - [R=404,L]",
    "",
    "  # A page asked for by its file name → its canonical URL (/index.html → /, /en/index.html → /en/).",
    "  # THE_REQUEST is the address the browser asked for, so serving index.html for a folder never loops.",
    "  RewriteCond %{THE_REQUEST} /index\\.html[?\\s]",
    `  RewriteRule ^(.*/)?index\\.html$ ${origin}/$1 [R=301,L]`,
    "",
    "  # A page asked for without its final slash → its canonical URL (/ar/about → /ar/about/).",
    "  # The target is absolute (https), so a proxy in front of the server cannot turn it into http.",
    "  RewriteCond %{REQUEST_FILENAME} -d",
    "  RewriteCond %{REQUEST_FILENAME}/index.html -f",
    `  RewriteRule ^(.*[^/])$ ${origin}/$1/ [R=301,L]`,
    "",
    "  # Folders that are not pages (/_next/, /media/, …) answer 404 rather than 403.",
    "  RewriteCond %{REQUEST_FILENAME} -d",
    "  RewriteCond %{REQUEST_FILENAME}/index.html !-f",
    "  RewriteRule ^ - [R=404,L]",
    "</IfModule>",
    "",
    "<IfModule mod_headers.c>",
    "  # Pages, their navigation data (.txt), sitemap, robots and /cms-build.json change with every",
    "  # publish: browsers always check for a newer copy.",
    '  <FilesMatch "\\.(html|txt|xml|json|webmanifest)$">',
    '    Header set Cache-Control "public, max-age=0, must-revalidate"',
    "  </FilesMatch>",
    "  # Photos, videos and icons keep their names between builds: kept for a week.",
    "  # (Hashed files under /_next/static/ have their own, longer rule.)",
    '  <FilesMatch "\\.(webp|avif|jpe?g|png|gif|svg|ico|mp4|webm)$">',
    '    Header set Cache-Control "public, max-age=604800"',
    "  </FilesMatch>",
    "  # Which published CMS content this site contains. The CMS (on another domain) reads it to",
    "  # show whether a publish is live, so browsers may read it from any page; it is public",
    "  # anyway, and is read without cookies. Never cached. This file only.",
    '  <Files "cms-build.json">',
    '    Header always set Access-Control-Allow-Origin "*"',
    '    Header set Cache-Control "no-store"',
    '    Header set X-Robots-Tag "noindex"',
    "  </Files>",
    "  # The pages' navigation data (index.txt, __next.*.txt) repeats their content but is not a",
    "  # page: never in search results. robots.txt does not match this pattern.",
    `  <FilesMatch "${NAVIGATION_DATA_FILES.source}">`,
    '    Header set X-Robots-Tag "noindex"',
    "  </FilesMatch>",
    '  Header always set X-Content-Type-Options "nosniff"',
    '  Header always set Referrer-Policy "strict-origin-when-cross-origin"',
    '  Header always set X-Frame-Options "SAMEORIGIN"',
    "</IfModule>",
    "",
    "<IfModule mod_deflate.c>",
    "  AddOutputFilterByType DEFLATE text/html text/plain text/css text/javascript application/javascript application/json application/xml image/svg+xml",
    "</IfModule>",
    "",
  ].join("\n");
}

/** Files under /_next/static/ have a content hash in their name: cache them for a year. */
export const STATIC_ASSETS_HTACCESS = [
  "# Generated by scripts/build-static-export.mjs: every file here has a content hash in its name.",
  "<IfModule mod_headers.c>",
  '  Header set Cache-Control "public, max-age=31536000, immutable"',
  "</IfModule>",
  "",
].join("\n");

// ---- Main ---------------------------------------------------------------------------------

async function main() {
  if (process.argv.includes("--restore")) {
    if (!existsSync(journalPath)) {
      log("nothing to restore.");
      return 0;
    }
    const { moves } = JSON.parse(readFileSync(journalPath, "utf8"));
    return restore(moves).length ? 1 : 0;
  }

  if (existsSync(journalPath)) {
    stop(`a previous export did not finish and some route files may still be renamed. Run \`npm run build:export -- --restore\` first (see ${path.basename(journalPath)}).`);
  }

  checkNoDevServer();
  nextEnv.loadEnvConfig(root, false, { info() {}, error: console.error });
  const siteUrl = siteUrlFromEnv();
  const allowIndexing = process.env.NEXT_PUBLIC_ALLOW_INDEXING === "true";
  log(`public address: ${siteUrl} (indexing ${allowIndexing ? "allowed" : 'not allowed: NEXT_PUBLIC_ALLOW_INDEXING is not "true"'})`);
  const env = { ...process.env, STATIC_EXPORT: "1", NEXT_PUBLIC_SITE_URL: siteUrl };

  // No deployable export may survive a failed run
  rmSync(outDir, { recursive: true, force: true });

  const startedAt = Date.now() - 1000;
  log("pulling the published CMS content (mandatory for the static export)…");
  if ((await node("cms-sync.mjs", ["--strict"], env)) !== 0) stop("the CMS content could not be pulled, so nothing was built.");
  if (interrupted) stop("interrupted.");
  const snapshot = await checkSyncedContent(startedAt);
  log(`CMS content version ${snapshot.version}, synced ${snapshot.syncedAt}.`);

  if ((await node("check-placeholders.mjs", ["--build"], env)) !== 0) stop("the pre-build checks failed.");
  if (interrupted) stop("interrupted.");

  const moves = planHiding();
  let buildCode = 1;
  try {
    hide(moves);
    const nextBin = createRequire(path.join(root, "package.json")).resolve("next/dist/bin/next");
    buildCode = await run(process.execPath, [nextBin, "build"], env);
  } finally {
    const problems = existsSync(journalPath) ? restore(moves) : [];
    if (problems.length) process.exitCode = 1;
  }
  if (interrupted) stop("interrupted.");
  if (buildCode !== 0) stop("next build failed.");
  if (!existsSync(path.join(outDir, "index.html"))) stop("next build finished but out/index.html is missing.");

  // Windows only: prefetch files written as folders (no-op on the Linux CI)
  if ((await node("fix-export-segments.mjs", [], env)) !== 0) stop("fixing the prefetch file names failed.");

  writeFileSync(path.join(outDir, ".htaccess"), buildHtaccess(siteUrl));
  mkdirSync(path.join(outDir, "_next", "static"), { recursive: true });
  writeFileSync(path.join(outDir, "_next", "static", ".htaccess"), STATIC_ASSETS_HTACCESS);
  log("wrote out/.htaccess and out/_next/static/.htaccess");

  if ((await node("verify-static-export.mjs", [], env)) !== 0) stop("the export did not pass its checks.");
  log("done: the static website is in out/.");
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  // Ctrl+C / termination: let the running step end, then the `finally` above renames the route files back.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    try {
      process.on(signal, () => {
        interrupted = true;
        if (child && signal !== "SIGINT") child.kill("SIGTERM");
      });
    } catch {
      // signal not supported on this platform
    }
  }
  main()
    .then((code) => {
      if (code && !process.exitCode) process.exitCode = code;
    })
    .catch((error) => {
      rmSync(outDir, { recursive: true, force: true });
      console.error(`[build:export] stopped: ${error instanceof StopError ? error.message : (error?.stack ?? error)}`);
      console.error("[build:export] out/ was removed: there is nothing to deploy from this run.");
      process.exitCode = 1;
    });
}
