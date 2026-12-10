/**
 * Local development with the content published in the CMS.
 *
 * `npm run dev`:
 *   1. pulls the published content (`scripts/cms-sync.mjs`) if it changed since the last sync,
 *      so the fallback snapshot (content/cms-snapshot.json) is current when work starts;
 *   2. starts `next dev`.
 *
 * Pages read the published content live when they are rendered (lib/cms/published.ts), so a
 * publish needs no build and no second sync, and open pages reload by themselves
 * (components/layout/CmsLiveReload.tsx).
 *
 * Nothing here polls Supabase in the background. This script used to read the whole published
 * content every 5 seconds for as long as it ran, only to see whether its version had changed:
 * a server left running for days used most of the project's Supabase egress. Run
 * `npm run cms:sync` (or restart `npm run dev`) to refresh the snapshot during a session, and
 * stop the server when you are done.
 *
 * Without the Supabase settings it only starts `next dev` (bundled content, local demo).
 * `npm run dev:static` starts `next dev` alone. Extra arguments go to `next dev`,
 * e.g. `npm run dev -- -p 3001`. The default port is 3005 (not Next's 3000), so this site
 * keeps one address while other projects run on 3000.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { createClient } from "@supabase/supabase-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const snapshotPath = path.join(root, "content", "cms-snapshot.json");

nextEnv.loadEnvConfig(root, true, { info() {}, error: console.error });

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "").trim();
const tag = "[cms]";

// A fixed port of its own, so this site is not confused with other projects running on 3000.
const DEFAULT_PORT = "3005";

function startNext() {
  const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
  const args = process.argv.slice(2);
  const portIndex = args.findIndex((arg) => arg === "-p" || arg === "--port");
  const port =
    (portIndex >= 0 ? args[portIndex + 1] : args.find((arg) => arg.startsWith("--port="))?.slice(7)) ??
    process.env.PORT ??
    DEFAULT_PORT;
  if (portIndex < 0 && !args.some((arg) => arg.startsWith("--port=")) && !process.env.PORT) args.push("-p", DEFAULT_PORT);
  console.log(`${tag} Dr. Othman Shaker  ·  site: http://localhost:${port}/ar/  ·  dashboard: http://localhost:${port}/admin/`);
  const child = spawn(process.execPath, [nextBin, "dev", ...args], { cwd: root, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
}

if (!url || !key) {
  console.log(`${tag} Supabase is not configured: the site uses the bundled content.`);
  startNext();
} else {
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  /** Version of the content in the fallback snapshot (from the last sync). */
  const synced = await readFile(snapshotPath, "utf8")
    .then((text) => JSON.parse(text).version ?? null)
    .catch(() => null);

  const publishedVersion = async () => {
    const { data, error } = await supabase.rpc("cms_published_site");
    if (error) throw new Error(error.message);
    return data?.initialized ? (data.version ?? null) : null;
  };

  const sync = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(root, "scripts", "cms-sync.mjs")], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.on("exit", (code) => {
        // Keep the summary lines, drop the build reminder: no build is needed in development.
        const lines = output.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("Next:") && !line.startsWith(">"));
        for (const line of lines) console.log(`${tag} ${line.trim()}`);
        resolve(code === 0);
      });
    });

  /** Pulls the published content once, when it differs from the last sync. */
  const check = async () => {
    let version;
    try {
      version = await publishedVersion();
    } catch (error) {
      console.warn(`${tag} Could not reach Supabase (${error.message}): the fallback snapshot stays as it was.`);
      return;
    }
    if (!version || version === synced) return;
    console.log(`${tag} New content published in the CMS since the last sync, updating the snapshot…`);
    if (await sync()) console.log(`${tag} Done.`);
  };

  await check();
  startNext();
  console.log(`${tag} Pages read the published CMS content live. Nothing polls Supabase in the background: stop the server when you are done.`);
}
