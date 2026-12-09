/**
 * Tests for the Hostinger deployment scripts: `npm run test:deploy` (also run by the workflow
 * before anything is deployed).
 *
 * The real bash scripts run, with ssh, rsync and ssh-keyscan replaced by small fakes that only
 * record how they were called (SSH_BIN / RSYNC_BIN / SSH_KEYSCAN_BIN). The real ssh-keygen
 * computes fingerprints. Nothing connects anywhere and no key is created: the "server key" is
 * GitHub's published ed25519 host key (https://api.github.com/meta), used as public sample data,
 * and the "private key" is a placeholder text the fakes never use.
 *
 * Not covered here: rsync's own behaviour with --files-from on a real server (rsync is not
 * available on every development machine); the file lists it receives are checked instead.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const posix = (p) => p.replace(/\\/g, "/");

function findBash() {
  if (process.env.BASH_BIN) return process.env.BASH_BIN;
  if (process.platform === "win32") {
    for (const candidate of ["C:/Program Files/Git/bin/bash.exe", "C:/Program Files/Git/usr/bin/bash.exe"]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return "bash";
}
const BASH = findBash();
const hasKeygen = spawnSync(BASH, ["-c", "command -v ssh-keygen"], { encoding: "utf8" }).status === 0;

const SERVER_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
const SERVER_FINGERPRINT = "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU";
const OTHER_FINGERPRINT = `SHA256:${"A".repeat(43)}`;
const HOST = "ssh.example.test";
const PORT = "65002";
const USER = "u000000000";
const DOC_ROOT = "/home/u000000000/domains/dr-osmanshaker.com/public_html";
const FAKE_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nplaceholder-for-tests-not-a-key\n-----END OPENSSH PRIVATE KEY-----";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const withoutComments = (text) => text.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");

const realPins = readFileSync(path.join(here, "hostinger-pins.sh"), "utf8");
const sandboxes = [];
after(() => sandboxes.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A temporary folder with fake tools, test pins (the real file with both pins filled) and an export. */
function sandbox({ fingerprint = SERVER_FINGERPRINT, rootHash = sha256(DOC_ROOT), sitemapOrigin = "https://dr-osmanshaker.com", extraOut = {} } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "osman-deploy-test-"));
  sandboxes.push(dir);
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(dir, "tmp"));
  writeFileSync(path.join(dir, "log"), "");

  const pins = realPins
    .replace(/APPROVED_DOCUMENT_ROOT_SHA256="[^"]*"/, `APPROVED_DOCUMENT_ROOT_SHA256="${rootHash}"`)
    .replace(/TRUSTED_HOST_FINGERPRINT="[^"]*"/, `TRUSTED_HOST_FINGERPRINT="${fingerprint}"`);
  writeFileSync(path.join(dir, "pins.sh"), pins);

  const fake = (name, body) => writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  fake(
    "ssh-keyscan",
    [
      'echo "KEYSCAN|$*" >> "$FAKE_LOG"',
      // The first FAKE_KEYSCAN_EMPTY_CALLS scans get no key at all, like the real server sometimes.
      'if [ "$(grep -c "^KEYSCAN|" "$FAKE_LOG")" -le "${FAKE_KEYSCAN_EMPTY_CALLS:-0}" ]; then exit 0; fi',
      'printf "%b" "${FAKE_KEYSCAN_OUTPUT:-}"',
    ].join("\n"),
  );
  fake(
    "ssh",
    'echo "SSH|$*" >> "$FAKE_LOG"\nif [ -n "${FAKE_SSH_EXIT:-}" ]; then exit "$FAKE_SSH_EXIT"; fi\ncase "$*" in *"pwd -P"*) printf "%s\\n" "$FAKE_REMOTE_PATH" ;; esac',
  );
  fake(
    "rsync",
    [
      'n=$(( $(grep -c "^RSYNC|" "$FAKE_LOG") + 1 ))',
      'echo "RSYNC|$*" >> "$FAKE_LOG"',
      'for arg in "$@"; do case "$arg" in --files-from=*) cp "${arg#--files-from=}" "$FAKE_DIR/rsync-$n.list" ;; esac; done',
      'if [ "${FAKE_RSYNC_FAIL_CALL:-0}" = "$n" ]; then exit 23; fi',
    ].join("\n"),
  );

  // A small but complete export
  const out = path.join(dir, "out");
  const files = {
    "index.html": "<html></html>",
    "404.html": "<html>404</html>",
    ".htaccess": "# rules",
    "_next/static/.htaccess": "# cache",
    "_next/static/chunks/app.js": "js",
    "en/index.html": "<html>en</html>",
    "en/index.txt": "rsc",
    "ar/about/index.html": "<html>ar</html>",
    "media/cms-1-320.webp": "webp",
    "media/cms-2.mp4": "mp4",
    "og/og-ar.jpg": "jpg",
    "icon.svg": "<svg/>",
    "robots.txt": "User-Agent: *\nDisallow: /\n",
    "cms-build.json": "{}",
    "sitemap.xml": `<urlset><url><loc>${sitemapOrigin}/en/</loc></url></urlset>`,
    ...extraOut,
  };
  for (const [rel, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    writeFileSync(path.join(out, rel), content);
  }
  return { dir, out, pins: path.join(dir, "pins.sh"), log: () => readFileSync(path.join(dir, "log"), "utf8").split("\n").filter(Boolean) };
}

/** Runs one of the scripts. `pins: "real"` uses the committed hostinger-pins.sh. */
function run(script, args, box, env = {}, { pins = "test" } = {}) {
  const output = path.join(box.dir, "github-output");
  writeFileSync(output, "");
  const result = spawnSync(BASH, [posix(path.join(here, script)), ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_ACTIONS: "",
      GITHUB_OUTPUT: posix(output),
      TMPDIR: posix(path.join(box.dir, "tmp")),
      FAKE_LOG: posix(path.join(box.dir, "log")),
      FAKE_DIR: posix(box.dir),
      SSH_BIN: posix(path.join(box.dir, "bin", "ssh")),
      RSYNC_BIN: posix(path.join(box.dir, "bin", "rsync")),
      SSH_KEYSCAN_BIN: posix(path.join(box.dir, "bin", "ssh-keyscan")),
      DEPLOY_PINS_FILE: pins === "real" ? "" : posix(box.pins),
      KEYSCAN_RETRY_DELAY: "0",
      ...env,
    },
  });
  return { ...result, all: `${result.stdout}\n${result.stderr}`, githubOutput: readFileSync(output, "utf8") };
}

const deployEnv = (overrides = {}) => ({
  HOSTINGER_SSH_HOST: HOST,
  HOSTINGER_SSH_PORT: PORT,
  HOSTINGER_SSH_USER: USER,
  HOSTINGER_SSH_KEY: FAKE_KEY,
  HOSTINGER_DOCUMENT_ROOT: DOC_ROOT,
  FAKE_KEYSCAN_OUTPUT: `[${HOST}]:${PORT} ${SERVER_KEY}\\n`,
  FAKE_REMOTE_PATH: DOC_ROOT,
  ...overrides,
});
const allSettings = { HAS_SSH_HOST: "true", HAS_SSH_PORT: "true", HAS_SSH_USER: "true", HAS_SSH_KEY: "true", HAS_DOCUMENT_ROOT: "true" };
const network = (box) => box.log().filter((line) => /^(KEYSCAN|SSH|RSYNC)\|/.test(line));

// ---- Committed configuration -----------------------------------------------------------------------

test("the committed pins are either still empty (nothing can deploy) or well-formed", () => {
  const value = (name) => (new RegExp(`${name}="([^"]*)"`).exec(realPins) ?? [])[1];
  const hash = value("APPROVED_DOCUMENT_ROOT_SHA256");
  const fingerprint = value("TRUSTED_HOST_FINGERPRINT");
  assert.ok(hash === "" || /^[0-9a-f]{64}$/.test(hash));
  assert.ok(fingerprint === "" || /^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint));
  assert.match(realPins, /DEPLOY_SITE_ORIGIN="https:\/\/dr-osmanshaker\.com"/);
  // The header shows a made-up example; the real path (hosting account name) is never committed.
  assert.doesNotMatch(withoutComments(realPins), /\/home\/[a-z]+\d/, "the document root path itself must not be committed (public repository)");
});

test("no deployment file can delete files on the server", () => {
  const sources = [
    ...readdirSync(here).filter((f) => f.endsWith(".sh")).map((f) => path.join(here, f)),
    path.join(root, ".github", "workflows", "deploy-static.yml"),
  ];
  for (const file of sources) {
    // Comments may say that --delete is not used; the code must not use it.
    const text = withoutComments(readFileSync(file, "utf8"));
    assert.doesNotMatch(text, /--del(ete)?\b|--delete-|--remove-source-files|--prune-empty-dirs|\brm\s+-rf?\s+["']?\$\{?(ROOT|HOSTINGER_DOCUMENT_ROOT)/, `${path.basename(file)} must not delete on the server`);
  }
});

// ---- deploy-mode.sh ---------------------------------------------------------------------------------

test("mode: nothing configured → build-only", () => {
  const box = sandbox();
  const r = run("deploy-mode.sh", [], box, { DEPLOY_REF: "refs/heads/main" });
  assert.equal(r.status, 0, r.all);
  assert.equal(r.githubOutput.trim(), "mode=build-only");
});

test("mode: a partial configuration fails and names only what is missing", () => {
  const box = sandbox();
  const r = run("deploy-mode.sh", [], box, { HAS_SSH_HOST: "true", HAS_SSH_KEY: "true", DEPLOY_REF: "refs/heads/main" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /HOSTINGER_SSH_PORT/);
  assert.match(r.stderr, /HOSTINGER_DOCUMENT_ROOT/);
  assert.equal(r.githubOutput, "");
});

test("mode: everything configured but the committed pins still empty → fails", () => {
  const box = sandbox();
  const committedPinsEmpty = /APPROVED_DOCUMENT_ROOT_SHA256=""/.test(realPins) || /TRUSTED_HOST_FINGERPRINT=""/.test(realPins);
  const r = run("deploy-mode.sh", [], box, { ...allSettings, DEPLOY_REF: "refs/heads/main" }, { pins: "real" });
  if (committedPinsEmpty) {
    assert.equal(r.status, 1);
    assert.match(r.stderr, /pins are not set/);
  } else {
    assert.equal(r.status, 0, r.all);
  }
});

test("mode: everything configured with pins → deploy on main, build-only elsewhere", () => {
  const box = sandbox();
  const main = run("deploy-mode.sh", [], box, { ...allSettings, DEPLOY_REF: "refs/heads/main" });
  assert.equal(main.status, 0, main.all);
  assert.equal(main.githubOutput.trim(), "mode=deploy");
  const other = run("deploy-mode.sh", [], box, { ...allSettings, DEPLOY_REF: "refs/heads/feature" });
  assert.equal(other.status, 0, other.all);
  assert.equal(other.githubOutput.trim(), "mode=build-only");
});

// ---- validate-document-root.sh ------------------------------------------------------------------------

test("document root: only the exact pinned path is accepted, and it is never printed", () => {
  const box = sandbox();
  const ok = run("validate-document-root.sh", [], box, { HOSTINGER_DOCUMENT_ROOT: DOC_ROOT });
  assert.equal(ok.status, 0, ok.all);
  for (const bad of [
    "",
    `${DOC_ROOT}/`,
    `${DOC_ROOT}/sub`,
    "/home/u000000000/domains/other-site.com/public_html",
    "/home/u000000000/domains/dr-osmanshaker.com/public_html/../../other",
    "/home/u111111111/domains/dr-osmanshaker.com/public_html",
    "home/u000000000/domains/dr-osmanshaker.com/public_html",
    "/home/u000000000/public_html",
  ]) {
    const r = run("validate-document-root.sh", [], box, { HOSTINGER_DOCUMENT_ROOT: bad });
    assert.equal(r.status, 1, `accepted ${bad}`);
    if (bad) assert.ok(!r.all.includes(bad), "the rejected path must not be printed");
  }
});

test("document root: even a pinned hash cannot authorise a folder outside this domain's website folder", () => {
  for (const other of [
    "/home/u000000000/domains/other-site.com/public_html",
    "/home/u000000000/public_html",
    `${DOC_ROOT}/`,
    `${DOC_ROOT}/sub`,
    "/home/u000000000/domains/dr-osmanshaker.com/public_html/../../other-site.com/public_html",
    "/",
  ]) {
    const box = sandbox({ rootHash: sha256(other) });
    const r = run("validate-document-root.sh", [], box, { HOSTINGER_DOCUMENT_ROOT: other });
    assert.equal(r.status, 1, `accepted ${other}`);
    assert.match(r.stderr, /not the website folder of this domain/);
  }
});

test("document root: refused while the committed hash is empty", { skip: !/APPROVED_DOCUMENT_ROOT_SHA256=""/.test(realPins) }, () => {
  const box = sandbox();
  const r = run("validate-document-root.sh", [], box, { HOSTINGER_DOCUMENT_ROOT: DOC_ROOT }, { pins: "real" });
  assert.equal(r.status, 1);
});

// ---- verify-host-key.sh --------------------------------------------------------------------------------

test("host key: the pinned key is accepted and written alone to the dedicated known_hosts", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const box = sandbox();
  const knownHosts = path.join(box.dir, "known_hosts");
  const r = run("verify-host-key.sh", [], box, { ...deployEnv(), KNOWN_HOSTS_FILE: posix(knownHosts) });
  assert.equal(r.status, 0, r.all);
  assert.equal(readFileSync(knownHosts, "utf8"), `[${HOST}]:${PORT} ${SERVER_KEY}\n`);
  assert.match(box.log()[0], new RegExp(`^KEYSCAN\\|.*-t ed25519 -p ${PORT} ${HOST}`));
});

test("host key: a different key, no key or several keys are refused and nothing is trusted", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const cases = [
    { box: sandbox({ fingerprint: OTHER_FINGERPRINT }), output: `[${HOST}]:${PORT} ${SERVER_KEY}\\n`, message: /HOST KEY MISMATCH/ },
    { box: sandbox(), output: "", message: /exactly one/ },
    { box: sandbox(), output: `[${HOST}]:${PORT} ${SERVER_KEY}\\n[${HOST}]:${PORT} ${SERVER_KEY}\\n`, message: /exactly one/ },
    { box: sandbox(), output: "# comment only\\n", message: /exactly one/ },
  ];
  for (const { box, output, message } of cases) {
    const knownHosts = path.join(box.dir, "known_hosts");
    const r = run("verify-host-key.sh", [], box, { ...deployEnv({ FAKE_KEYSCAN_OUTPUT: output }), KNOWN_HOSTS_FILE: posix(knownHosts) });
    assert.equal(r.status, 1, r.all);
    assert.match(r.all, message);
    assert.ok(!existsSync(knownHosts), "known_hosts must not be written");
  }
});

test("host key: an empty scan is retried, and the key is still checked against the pin", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const box = sandbox();
  const knownHosts = path.join(box.dir, "known_hosts");
  const r = run("verify-host-key.sh", [], box, { ...deployEnv({ FAKE_KEYSCAN_EMPTY_CALLS: "2" }), KNOWN_HOSTS_FILE: posix(knownHosts) });
  assert.equal(r.status, 0, r.all);
  assert.equal(network(box).length, 3);
  assert.equal(readFileSync(knownHosts, "utf8"), `[${HOST}]:${PORT} ${SERVER_KEY}\n`);

  const late = sandbox({ fingerprint: OTHER_FINGERPRINT });
  const lateKnownHosts = path.join(late.dir, "known_hosts");
  const mismatch = run("verify-host-key.sh", [], late, { ...deployEnv({ FAKE_KEYSCAN_EMPTY_CALLS: "1" }), KNOWN_HOSTS_FILE: posix(lateKnownHosts) });
  assert.equal(mismatch.status, 1, mismatch.all);
  assert.match(mismatch.all, /HOST KEY MISMATCH/);
  assert.ok(!existsSync(lateKnownHosts));
});

test("host key: retries stop after KEYSCAN_ATTEMPTS, and a wrong key is never retried", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const box = sandbox();
  const r = run("verify-host-key.sh", [], box, { ...deployEnv({ FAKE_KEYSCAN_OUTPUT: "" }), KNOWN_HOSTS_FILE: posix(path.join(box.dir, "kh")) });
  assert.equal(r.status, 1, r.all);
  assert.match(r.all, /exactly one/);
  assert.equal(network(box).length, 3);

  const wrong = sandbox({ fingerprint: OTHER_FINGERPRINT });
  const m = run("verify-host-key.sh", [], wrong, { ...deployEnv(), KNOWN_HOSTS_FILE: posix(path.join(wrong.dir, "kh")) });
  assert.equal(m.status, 1, m.all);
  assert.match(m.all, /HOST KEY MISMATCH/);
  assert.equal(network(wrong).length, 1);
});

test("host key: refused before scanning while the committed fingerprint is empty", { skip: !/TRUSTED_HOST_FINGERPRINT=""/.test(realPins) }, () => {
  const box = sandbox();
  const r = run("verify-host-key.sh", [], box, { ...deployEnv(), KNOWN_HOSTS_FILE: posix(path.join(box.dir, "kh")) }, { pins: "real" });
  assert.equal(r.status, 1);
  assert.deepEqual(network(box), []);
});

// ---- deploy-release.sh ------------------------------------------------------------------------------------

test("plan: every file in exactly one phase, .htaccess alone and last, no network", () => {
  const box = sandbox();
  const r = run("deploy-release.sh", ["--plan", posix(box.out)], box);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /phase 1\/3 assets\s+6 files/);
  assert.match(r.stdout, /phase 2\/3 content\s+8 files/);
  assert.match(r.stdout, /phase 3\/3 \.htaccess\s+1 files/);
  assert.deepEqual(network(box), []);
});

test("plan: the real out/ (if built) splits into three complete phases", { skip: !existsSync(path.join(root, "out", "index.html")) && "out/ not built" }, () => {
  const box = sandbox();
  const r = run("deploy-release.sh", ["--plan", posix(path.join(root, "out"))], box);
  assert.equal(r.status, 0, r.all);
  const count = (dir) => readdirSync(dir).reduce((n, name) => n + (statSync(path.join(dir, name)).isDirectory() ? count(path.join(dir, name)) : 1), 0);
  const phases = [...r.stdout.matchAll(/phase (\d)\/3 \S+\s+(\d+) files/g)].map((m) => Number(m[2]));
  assert.equal(phases.length, 3);
  assert.equal(phases[2], 1);
  assert.equal(phases.reduce((a, b) => a + b, 0), count(path.join(root, "out")));
});

test("deploy: host key, then the remote folder check, then three rsync phases in order, never deleting", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const box = sandbox();
  const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv());
  assert.equal(r.status, 0, r.all);
  const calls = network(box);
  assert.deepEqual(calls.map((c) => c.split("|")[0]), ["KEYSCAN", "SSH", "RSYNC", "RSYNC", "RSYNC"]);
  assert.match(calls[1], new RegExp(`${USER}@${HOST} cd -- '${DOC_ROOT}' && test -w \\. && pwd -P$`));

  const list = (n) => readFileSync(path.join(box.dir, `rsync-${n}.list`), "utf8").trim().split("\n").sort();
  assert.deepEqual(list(1), ["_next/static/.htaccess", "_next/static/chunks/app.js", "icon.svg", "media/cms-1-320.webp", "media/cms-2.mp4", "og/og-ar.jpg"]);
  assert.deepEqual(list(2), ["404.html", "ar/about/index.html", "cms-build.json", "en/index.html", "en/index.txt", "index.html", "robots.txt", "sitemap.xml"].sort());
  assert.deepEqual(list(3), [".htaccess"]);

  for (const call of calls.filter((c) => c.startsWith("RSYNC|"))) {
    assert.doesNotMatch(call, /--del/);
    assert.match(call, /--checksum/);
    assert.match(call, /--files-from=/);
    assert.match(call, /StrictHostKeyChecking=yes/);
    assert.match(call, /UserKnownHostsFile=\S+known_hosts/);
    assert.match(call, /GlobalKnownHostsFile=\/dev\/null/);
    assert.match(call, /IdentitiesOnly=yes/);
    assert.match(call, /BatchMode=yes/);
    assert.ok(call.endsWith(`${USER}@${HOST}:${DOC_ROOT}/`), call);
    assert.doesNotMatch(call, /--dry-run/);
  }
  assert.deepEqual(readdirSync(path.join(box.dir, "tmp")), [], "the key and the work folder must be removed");
  assert.ok(!r.all.includes("placeholder-for-tests"), "the key must never be printed");
});

test("deploy: a failed phase stops the deployment (no later phase runs)", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  for (const failing of [1, 2, 3]) {
    const box = sandbox();
    const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv({ FAKE_RSYNC_FAIL_CALL: String(failing) }));
    assert.notEqual(r.status, 0);
    assert.equal(network(box).filter((c) => c.startsWith("RSYNC|")).length, failing);
    assert.deepEqual(readdirSync(path.join(box.dir, "tmp")), [], "the key must be removed after a failure too");
  }
});

test("deploy: nothing is uploaded when the server folder is wrong or unreachable", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  for (const env of [
    { FAKE_REMOTE_PATH: "/home/u000000000/domains/other-site.com/public_html" },
    { FAKE_REMOTE_PATH: "" },
    { FAKE_SSH_EXIT: "255" },
  ]) {
    const box = sandbox();
    const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv(env));
    assert.equal(r.status, 1, JSON.stringify(env));
    assert.equal(network(box).filter((c) => c.startsWith("RSYNC|")).length, 0);
  }
});

test("deploy: a host key mismatch stops before any connection", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const box = sandbox({ fingerprint: OTHER_FINGERPRINT });
  const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv());
  assert.equal(r.status, 1);
  assert.deepEqual(network(box).map((c) => c.split("|")[0]), ["KEYSCAN"]);
});

test("deploy: wrong settings stop it before any network access", () => {
  const cases = [
    deployEnv({ HOSTINGER_DOCUMENT_ROOT: "/home/u000000000/domains/other-site.com/public_html" }),
    deployEnv({ HOSTINGER_SSH_KEY: "" }),
    deployEnv({ HOSTINGER_SSH_KEY: "not a key" }),
    deployEnv({ HOSTINGER_SSH_PORT: "22; rm -rf /" }),
    deployEnv({ HOSTINGER_SSH_HOST: "host name" }),
    deployEnv({ HOSTINGER_SSH_USER: "" }),
  ];
  for (const env of cases) {
    const box = sandbox();
    const r = run("deploy-release.sh", [posix(box.out)], box, env);
    assert.equal(r.status, 1, r.all);
    assert.deepEqual(network(box), []);
  }
});

test("deploy: refused while the committed pins are empty", { skip: !/TRUSTED_HOST_FINGERPRINT=""/.test(realPins) }, () => {
  const box = sandbox();
  const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv(), { pins: "real" });
  assert.equal(r.status, 1);
  assert.deepEqual(network(box), []);
});

test("deploy: an export for another address, with server-only routes or incomplete, is refused", () => {
  for (const options of [
    { sitemapOrigin: "https://osman-shaker22.vercel.app" },
    { sitemapOrigin: "https://example.com" },
    { extraOut: { "admin/index.html": "x" } },
    { extraOut: { "api/revalidate/index.html": "x" } },
    { extraOut: { "404.html": null } },
  ]) {
    const box = sandbox(options);
    const plan = run("deploy-release.sh", ["--plan", posix(box.out)], box);
    assert.equal(plan.status, 1, JSON.stringify(options));
    const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv());
    assert.equal(r.status, 1);
    assert.deepEqual(network(box), []);
  }
});

// ---- settle.sh -----------------------------------------------------------------------------------------

test("settle: the CMS is read at least 60 s after the run started, waiting only what is missing", () => {
  const box = sandbox();
  const sleeps = path.join(box.dir, "sleeps");
  writeFileSync(path.join(box.dir, "bin", "sleep"), `#!/usr/bin/env bash\necho "$1" >> "${posix(sleeps)}"\n`, { mode: 0o755 });
  const NOW = 1_800_000_000;
  const cases = [
    [{ JOB_STARTED_AT: String(NOW - 10) }, "50"],
    [{ JOB_STARTED_AT: String(NOW - 59) }, "1"],
    [{ JOB_STARTED_AT: String(NOW - 60) }, null],
    [{ JOB_STARTED_AT: String(NOW - 600) }, null],
    [{ JOB_STARTED_AT: "" }, "60"], // unknown start: the full time
    [{ JOB_STARTED_AT: "soon" }, "60"],
    [{ JOB_STARTED_AT: String(NOW + 30) }, "60"], // clock oddity: the full time
    [{ JOB_STARTED_AT: String(NOW - 10), CMS_SETTLE_SECONDS: "90" }, "80"],
  ];
  for (const [env, expected] of cases) {
    rmSync(sleeps, { force: true });
    const r = run("settle.sh", [], box, { SETTLE_NOW: String(NOW), SLEEP_BIN: posix(path.join(box.dir, "bin", "sleep")), ...env });
    assert.equal(r.status, 0, r.all);
    assert.equal(existsSync(sleeps) ? readFileSync(sleeps, "utf8").trim() : null, expected, JSON.stringify(env));
  }
  const bad = run("settle.sh", [], box, { SETTLE_NOW: String(NOW), CMS_SETTLE_SECONDS: "1m" });
  assert.equal(bad.status, 1);
});

test("deploy: dry run passes --dry-run to every phase", { skip: !hasKeygen && "ssh-keygen not available" }, () => {
  const box = sandbox();
  const r = run("deploy-release.sh", [posix(box.out)], box, deployEnv({ DEPLOY_DRY_RUN: "1" }));
  assert.equal(r.status, 0, r.all);
  const rsync = network(box).filter((c) => c.startsWith("RSYNC|"));
  assert.equal(rsync.length, 3);
  for (const call of rsync) assert.match(call, /--dry-run/);
  assert.match(r.stdout, /nothing was written/);
});
