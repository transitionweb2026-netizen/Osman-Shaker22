/**
 * Tests for the CMS status of the static website (lib/cms/static-deploy.ts) and the CORS rule
 * that lets the CMS read the website's /cms-build.json. Part of `npm run test:deploy`.
 *
 * The rule under test: the website counts as updated ONLY when its own /cms-build.json shows the
 * latest published version. A request GitHub accepted, or a finished run, never does.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { buildHtaccess, NAVIGATION_DATA_FILES } from "../build-static-export.mjs";
import {
  fetchPublicBuild,
  parsePublicBuild,
  parseStaticDeployStatus,
  RUN_INCLUDES_EARLIER_MS,
  summarizeStaticSite,
} from "../../lib/cms/static-deploy.ts";

const PUBLISHED = "2026-12-09T10:00:00.000Z"; // cms_site_state.content_changed_at
const at = (offsetSeconds) => new Date(Date.parse(PUBLISHED) + offsetSeconds * 1000).toISOString();
const NOW = Date.parse(PUBLISHED) + 90_000;

const liveAt = (version) => ({ ok: true, build: { cmsContent: true, contentVersion: version, builtAt: at(0) } });
const LIVE_OLD = liveAt(at(-3600));
const LIVE_NEW = liveAt(PUBLISHED);
const UNREACHABLE = { ok: false, reason: "network" };

/** A database status after a publish that was sent to GitHub. */
function deploy({ answer = { state: "accepted", status: 204 }, runs = [], runsAnswer = { state: "accepted", status: 200 }, event = {}, ...rest } = {}) {
  return {
    configured: true,
    tokenValid: true,
    repository: "transitionweb2026-netizen/Osman-Shaker22",
    workflow: "deploy-static.yml",
    contentVersion: PUBLISHED,
    lastRequest: { id: 7, requestedAt: at(1), contentVersion: PUBLISHED, manual: false, answer },
    lastEvent: { id: 7, outcome: "sent", requestedAt: at(1), contentVersion: PUBLISHED, manual: false, joinedId: null, detail: null, ...event },
    runs: { checkedAt: at(60), refreshing: false, answer: runsAnswer, items: runs },
    ...rest,
  };
}
const run = (createdOffset, status, conclusion = null) => ({
  id: 1000 + createdOffset,
  status,
  conclusion,
  event: "workflow_dispatch",
  createdAt: at(createdOffset),
  updatedAt: at(createdOffset + 30),
  url: `https://github.com/transitionweb2026-netizen/Osman-Shaker22/actions/runs/${1000 + createdOffset}`,
  sha: "abc1234",
});
const summarize = (live, status, now = NOW) => summarizeStaticSite({ dbVersion: PUBLISHED, live, deploy: status, now });

// ---- "Updated" comes only from the website ----------------------------------------------------

test("updated only when the website's own build shows the latest publish", () => {
  const done = summarize(LIVE_NEW, deploy());
  assert.equal(done.step, "done");
  assert.equal(done.live, "current");
  assert.equal(done.inProgress, false);
  assert.equal(done.canRequest, false);
  // even with nothing configured (e.g. uploaded by hand)
  assert.equal(summarize(LIVE_NEW, "not-installed").step, "done");
  assert.equal(summarize(liveAt(at(5)), deploy()).step, "done", "a newer build is current too");
});

test("a request GitHub accepted is NOT an updated website", () => {
  const s = summarize(LIVE_OLD, deploy({ answer: { state: "accepted", status: 204 } }));
  assert.equal(s.step, "requested");
  assert.equal(s.live, "behind");
  assert.equal(s.inProgress, true);
  assert.equal(s.canRequest, false, "no second request while one is on its way");
});

test("a finished, successful run is NOT an updated website", () => {
  const s = summarize(LIVE_OLD, deploy({ runs: [run(5, "completed", "success")] }));
  assert.equal(s.step, "run-succeeded");
  assert.equal(s.live, "behind");
  assert.equal(s.canRequest, true);
});

test("an unreachable website is never reported as updated", () => {
  for (const status of [deploy(), deploy({ runs: [run(5, "completed", "success")] }), "not-installed", "error"]) {
    const s = summarize(UNREACHABLE, status);
    assert.notEqual(s.step, "done");
    assert.equal(s.live, "unreachable");
  }
  assert.equal(summarize(UNREACHABLE, deploy({ runs: [run(5, "completed", "success")] })).step, "run-succeeded");
});

test("a build without CMS content, or older than the publish, is behind", () => {
  const noCms = { ok: true, build: { cmsContent: false, contentVersion: null, builtAt: null } };
  assert.equal(summarize(noCms, deploy()).live, "behind");
  assert.equal(summarize(liveAt(at(-1)), deploy()).live, "behind");
});

// ---- Where the update is ---------------------------------------------------------------------------

test("GitHub's runs: queued, running, failed", () => {
  assert.equal(summarize(LIVE_OLD, deploy({ runs: [run(5, "queued")] })).step, "queued");
  assert.equal(summarize(LIVE_OLD, deploy({ runs: [run(5, "waiting")] })).step, "queued");
  const running = summarize(LIVE_OLD, deploy({ runs: [run(5, "in_progress")] }));
  assert.equal(running.step, "running");
  assert.equal(running.inProgress, true);
  assert.match(running.run.url, /^https:\/\/github\.com\//);
  for (const conclusion of ["failure", "cancelled", "timed_out", "startup_failure"]) {
    const failed = summarize(LIVE_OLD, deploy({ runs: [run(5, "completed", conclusion)] }));
    assert.equal(failed.step, "run-failed", conclusion);
    assert.equal(failed.canRequest, true);
    assert.equal(failed.inProgress, false);
  }
});

test("only runs that read the CMS after the publish count; the newest wins", () => {
  // created long before the publish: its success says nothing about this publish
  const old = summarize(LIVE_OLD, deploy({ runs: [run(-120, "completed", "success")] }));
  assert.equal(old.step, "requested");
  // created a little before the publish: still reads it (the workflow waits 60 s before reading)
  const justBefore = summarize(LIVE_OLD, deploy({ runs: [run(-RUN_INCLUDES_EARLIER_MS / 1000 + 1, "in_progress")] }));
  assert.equal(justBefore.step, "running");
  // a newer run replaces a cancelled older one
  const newest = summarize(LIVE_OLD, deploy({ runs: [run(40, "queued"), run(5, "completed", "cancelled")] }));
  assert.equal(newest.step, "queued");
  // runs that could not be read are ignored
  const unreadable = summarize(LIVE_OLD, deploy({ runs: [run(5, "completed", "success")], runsAnswer: { state: "rejected", status: 403 } }));
  assert.equal(unreadable.step, "requested");
});

test("GitHub refused the request, or could not be reached: reported with GitHub's message", () => {
  const refused = summarize(LIVE_OLD, deploy({ answer: { state: "rejected", status: 401, message: "Bad credentials" } }));
  assert.equal(refused.step, "rejected");
  assert.deepEqual(refused.answer, { state: "rejected", status: 401, message: "Bad credentials" });
  assert.equal(refused.canRequest, true);
  for (const [status, message] of [[403, "Resource not accessible by personal access token"], [404, "Not Found"], [422, "Workflow does not have 'workflow_dispatch' trigger"], [500, "Server Error"]]) {
    assert.equal(summarize(LIVE_OLD, deploy({ answer: { state: "rejected", status, message } })).step, "rejected");
  }
  const offline = summarize(LIVE_OLD, deploy({ answer: { state: "failed", message: "Timeout of 15000 ms reached" } }));
  assert.equal(offline.step, "github-unreachable");
  assert.equal(offline.canRequest, true);
});

test("a publish joined to an earlier request follows that request's answer", () => {
  const joined = (answer) =>
    deploy({
      answer,
      event: { id: 8, outcome: "joined", joinedId: 7, requestedAt: at(10), contentVersion: PUBLISHED },
      lastRequest: { id: 7, requestedAt: at(-5), contentVersion: at(-5), manual: false, answer },
    });
  assert.equal(summarize(LIVE_OLD, joined({ state: "pending" })).step, "requested");
  assert.equal(summarize(LIVE_OLD, joined({ state: "rejected", status: 401, message: "Bad credentials" })).step, "rejected");
});

test("nothing configured, not installed, unreadable status, invalid token", () => {
  assert.equal(summarize(LIVE_OLD, "not-installed").step, "not-installed");
  assert.equal(summarize(LIVE_OLD, "error").step, "status-error");
  assert.equal(summarize(LIVE_OLD, deploy({ configured: false, tokenValid: false })).step, "not-configured");
  assert.equal(summarize(LIVE_OLD, deploy({ tokenValid: false })).step, "invalid-token");
  for (const status of ["not-installed", "error", deploy({ configured: false, tokenValid: false }), deploy({ tokenValid: false })]) {
    const s = summarize(LIVE_OLD, status);
    assert.equal(s.canRequest, false, s.step);
    assert.equal(s.inProgress, false, s.step);
  }
});

test("rate limit, queue failure, and publishes with no request at all", () => {
  const limited = summarize(LIVE_OLD, deploy({ event: { outcome: "rate_limited", detail: "60 requests in the last hour (limit 60)." } }));
  assert.equal(limited.step, "rate-limited");
  assert.equal(limited.canRequest, true);
  const failed = summarize(LIVE_OLD, deploy({ event: { outcome: "queue_failed", detail: "pg_net queue is full" } }));
  assert.equal(failed.step, "queue-failed");
  assert.equal(failed.detail, "pg_net queue is full");
  // the token was added after this publish
  assert.equal(summarize(LIVE_OLD, deploy({ event: { outcome: "not_configured" } })).step, "not-requested");
  // the latest request is older than the publish (the trigger did not run)
  const missed = summarize(LIVE_OLD, deploy({ event: { requestedAt: at(-600), contentVersion: at(-600) } }));
  assert.equal(missed.step, "not-requested");
  assert.equal(missed.canRequest, true);
  assert.equal(summarize(LIVE_OLD, deploy({ lastEvent: null, lastRequest: null })).step, "not-requested");
});

test("accepted but no run appeared; no news for half an hour", () => {
  const checkedLater = deploy();
  checkedLater.runs = { checkedAt: at(200), refreshing: false, answer: { state: "accepted", status: 200 }, items: [] };
  const noRun = summarize(LIVE_OLD, checkedLater, Date.parse(at(240)));
  assert.equal(noRun.step, "no-run");
  assert.equal(noRun.canRequest, true);
  // runs checked too soon after the request: still waiting
  assert.equal(summarize(LIVE_OLD, deploy(), Date.parse(at(240))).step, "requested");
  const unknown = deploy();
  unknown.runs = null;
  const stale = summarize(LIVE_OLD, unknown, Date.parse(at(31 * 60)));
  assert.equal(stale.step, "requested");
  assert.equal(stale.inProgress, false);
  assert.equal(stale.canRequest, true);
});

// ---- Parsing what the database and the website send -------------------------------------------------

test("the database status is checked before use; GitHub links must be github.com", () => {
  const raw = deploy({ runs: [{ ...run(5, "queued"), url: "https://evil.example/run" }] });
  const parsed = parseStaticDeployStatus(JSON.parse(JSON.stringify(raw)));
  assert.equal(parsed.runs.items[0].url, null);
  assert.equal(parsed.lastRequest.answer.status, 204);
  for (const bad of [null, "x", {}, { configured: "yes", tokenValid: true }, { ...raw, lastEvent: { id: 1, outcome: "deployed", requestedAt: at(0) } }, { ...raw, runs: { answer: { state: "ok" }, items: [] } }]) {
    assert.equal(parseStaticDeployStatus(bad), null, JSON.stringify(bad));
  }
  assert.ok(parseStaticDeployStatus({ configured: false, tokenValid: false, lastRequest: null, lastEvent: null, runs: null }));
});

test("the website's build information is checked before use", () => {
  assert.deepEqual(parsePublicBuild({ cmsContent: true, contentVersion: PUBLISHED, builtAt: at(0), live: false }), {
    cmsContent: true,
    contentVersion: PUBLISHED,
    builtAt: at(0),
  });
  for (const bad of [null, [], { cmsContent: "true" }, { cmsContent: true, contentVersion: "yesterday" }, { cmsContent: true, contentVersion: 5 }]) {
    assert.equal(parsePublicBuild(bad), null, JSON.stringify(bad));
  }
});

// ---- Reading /cms-build.json over HTTP --------------------------------------------------------------------

const servers = [];
after(() => servers.forEach((server) => server.close()));
async function serve(handler) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("reads /cms-build.json without cookies or cache, cache-busted", async () => {
  const seen = [];
  const origin = await serve((req, res) => {
    seen.push(req);
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ cmsContent: true, contentVersion: PUBLISHED, builtAt: at(0) }));
  });
  const result = await fetchPublicBuild(`${origin}/`, { now: 123 });
  assert.deepEqual(result, { ok: true, build: { cmsContent: true, contentVersion: PUBLISHED, builtAt: at(0) } });
  assert.equal(seen[0].url, "/cms-build.json?ts=123");
  assert.equal(seen[0].headers.cookie, undefined);

  let options;
  await fetchPublicBuild("https://dr-osmanshaker.com", {
    fetch: async (url, init) => {
      options = { url, ...init };
      return new Response("{}", { status: 200 });
    },
  });
  assert.match(options.url, /^https:\/\/dr-osmanshaker\.com\/cms-build\.json\?ts=\d+$/);
  assert.equal(options.mode, "cors");
  assert.equal(options.credentials, "omit");
  assert.equal(options.cache, "no-store");
});

test("every way the website can fail is reported, never as updated", async () => {
  const origin = await serve((req, res) => {
    if (req.url.startsWith("/missing")) return res.writeHead(404).end("not found");
    if (req.url.startsWith("/broken")) return res.writeHead(500).end("error");
    if (req.url.startsWith("/html")) return res.writeHead(200, { "Content-Type": "text/html" }).end("<html>");
    if (req.url.startsWith("/shape")) return res.writeHead(200).end(JSON.stringify({ hello: "world" }));
    if (req.url.startsWith("/slow")) return setTimeout(() => res.writeHead(200).end("{}"), 2000);
    res.writeHead(200).end("{}");
  });
  assert.deepEqual(await fetchPublicBuild(`${origin}/missing`), { ok: false, reason: "http", status: 404 });
  assert.deepEqual(await fetchPublicBuild(`${origin}/broken`), { ok: false, reason: "http", status: 500 });
  assert.deepEqual(await fetchPublicBuild(`${origin}/html`), { ok: false, reason: "invalid" });
  assert.deepEqual(await fetchPublicBuild(`${origin}/shape`), { ok: false, reason: "invalid" });
  assert.deepEqual(await fetchPublicBuild(`${origin}/slow`, { timeoutMs: 200 }), { ok: false, reason: "timeout" });
  assert.deepEqual(await fetchPublicBuild("http://127.0.0.1:9"), { ok: false, reason: "network" });
  // What a browser does when CORS refuses the answer: fetch rejects with a TypeError
  const cors = await fetchPublicBuild("https://dr-osmanshaker.com", {
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.deepEqual(cors, { ok: false, reason: "network" });
  for (const live of [cors, { ok: false, reason: "http", status: 404 }, { ok: false, reason: "timeout" }]) {
    assert.notEqual(summarize(live, deploy({ runs: [run(5, "completed", "success")] })).step, "done");
  }
});

// ---- CORS on Hostinger ----------------------------------------------------------------------------------------

test("the .htaccess opens /cms-build.json (and nothing else) to other origins, never cached", () => {
  const htaccess = buildHtaccess("https://dr-osmanshaker.com");
  const block = /<Files "cms-build\.json">([\s\S]*?)<\/Files>/.exec(htaccess);
  assert.ok(block, "cms-build.json block missing");
  assert.match(block[1], /Header always set Access-Control-Allow-Origin "\*"/);
  assert.match(block[1], /Header set Cache-Control "no-store"/);
  assert.doesNotMatch(block[1], /Allow-Credentials/);
  assert.equal(htaccess.match(/Access-Control-Allow-Origin/g).length, 1, "CORS only for cms-build.json");
  // inside mod_headers, after the generic .json cache rule (so it wins)
  const headers = /<IfModule mod_headers\.c>([\s\S]*?)<\/IfModule>/.exec(htaccess)[1];
  assert.ok(headers.indexOf('<Files "cms-build.json">') > headers.indexOf("html|txt|xml|json"));
});

// ---- Search engines on Hostinger ----------------------------------------------------------------------------

test("the .htaccess redirects to absolute https canonical URLs (final slash, index.html)", () => {
  const htaccess = buildHtaccess("https://dr-osmanshaker.com");
  const rewrites = /<IfModule mod_rewrite\.c>([\s\S]*?)<\/IfModule>/.exec(htaccess)[1];
  // Every redirect names the https origin: none is relative (a proxy could turn it into http)
  for (const rule of rewrites.match(/^\s*RewriteRule .*\[R=301,L\]$/gm)) {
    assert.match(rule, / https:\/\/dr-osmanshaker\.com[/%]/, rule.trim());
  }
  assert.match(rewrites, /RewriteRule \^\(\.\*\[\^\/\]\)\$ https:\/\/dr-osmanshaker\.com\/\$1\/ \[R=301,L\]/);
  // /index.html and /en/index.html → / and /en/, only when the browser asked for index.html
  const index = /RewriteCond %\{THE_REQUEST\} (\S+)\n\s*RewriteRule (\S+) (\S+) \[R=301,L\]/.exec(rewrites);
  assert.ok(index, "index.html redirect missing");
  const [, request, pattern, target] = index;
  const asked = new RegExp(request);
  for (const [line, file, to] of [
    ["GET /index.html HTTP/1.1", "index.html", "https://dr-osmanshaker.com/"],
    ["GET /en/index.html HTTP/1.1", "en/index.html", "https://dr-osmanshaker.com/en/"],
    ["GET /ar/about/index.html?x=1 HTTP/1.1", "ar/about/index.html", "https://dr-osmanshaker.com/ar/about/"],
  ]) {
    assert.ok(asked.test(line), line);
    const match = new RegExp(pattern).exec(file);
    assert.equal(target.replace("$1", match[1] ?? ""), to);
  }
  // A folder served through DirectoryIndex is not a request for index.html: no loop
  for (const line of ["GET / HTTP/1.1", "GET /en/ HTTP/1.1", "GET /en/index.html.bak HTTP/1.1"]) assert.ok(!asked.test(line), line);
  // Before the final-slash rule, after the www rule
  assert.ok(rewrites.indexOf("THE_REQUEST") < rewrites.indexOf("^(.*[^/])$"));
  assert.ok(rewrites.indexOf("THE_REQUEST") > rewrites.indexOf("HTTP_HOST"));
});

test("the .htaccess keeps navigation data and /cms-build.json out of search results, not robots.txt", () => {
  const htaccess = buildHtaccess("https://dr-osmanshaker.com");
  const headers = /<IfModule mod_headers\.c>([\s\S]*?)<\/IfModule>/.exec(htaccess)[1];
  const block = /<Files "cms-build\.json">([\s\S]*?)<\/Files>/.exec(headers)[1];
  assert.match(block, /Header set X-Robots-Tag "noindex"/);
  const navigation = /<FilesMatch "([^"]+)">\s*Header set X-Robots-Tag "noindex"\s*<\/FilesMatch>/.exec(headers);
  assert.ok(navigation, "navigation data rule missing");
  const files = new RegExp(navigation[1]);
  for (const name of ["index.txt", "__next._full.txt", "__next._tree.txt", "__next.$d$locale.txt", "__next.$d$locale.about.__PAGE__.txt", "__next.!KGVudHJ5KQ.__PAGE__.txt"]) {
    assert.ok(files.test(name), name);
    assert.ok(NAVIGATION_DATA_FILES.test(name), name);
  }
  for (const name of ["robots.txt", "sitemap.xml", "index.html", "cms-build.json"]) assert.ok(!files.test(name), name);
  assert.equal(htaccess.match(/X-Robots-Tag/g).length, 2, "only these two rules");
});
