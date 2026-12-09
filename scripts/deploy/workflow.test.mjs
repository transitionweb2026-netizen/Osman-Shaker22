/**
 * Checks the static deployment workflow (.github/workflows/deploy-static.yml) as configuration:
 * what triggers it, that runs never overlap, which steps can see which secrets, and that every
 * check runs before anything is uploaded. Part of `npm run test:deploy`.
 *
 * js-yaml comes with the development dependencies (eslint), which `npm ci` installs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = readFileSync(path.join(root, ".github", "workflows", "deploy-static.yml"), "utf8");
const workflow = load(source);
const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
const job = workflow.jobs.deploy;
const steps = job.steps;
const DEPLOY_ONLY = "steps.mode.outputs.mode == 'deploy'";

/** Index of the single step matching `predicate` (fails when there is none or several). */
function stepIndex(description, predicate) {
  const found = steps.map((step, index) => (predicate(step) ? index : -1)).filter((index) => index >= 0);
  assert.equal(found.length, 1, `exactly one step should ${description}`);
  return found[0];
}
const runs = (command) => (step) => typeof step.run === "string" && step.run.trim() === command;

test("triggers: pushes to main and manual runs (with an optional dry run) only", () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(workflow.on.push, { branches: ["main"] });
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.dry_run, {
    description: workflow.on.workflow_dispatch.inputs.dry_run.description,
    type: "boolean",
    default: false,
  });
  assert.doesNotMatch(source, /pull_request/, "pull request events must never reach the deployment secrets");
});

test("one run at a time, a running upload is never cancelled", () => {
  assert.deepEqual(workflow.concurrency, { group: "deploy-static", "cancel-in-progress": false });
});

test("the token can only read the repository", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(Object.keys(workflow.jobs).length, 1);
  assert.equal(job.permissions, undefined);
  assert.ok(Number.isInteger(job["timeout-minutes"]) && job["timeout-minutes"] <= 60);
});

test("the site stays out of search engines (indexing is not enabled here)", () => {
  assert.equal(job.env.NEXT_PUBLIC_ALLOW_INDEXING, "false");
  assert.doesNotMatch(source, /NEXT_PUBLIC_ALLOW_INDEXING:\s*["']?true/);
});

test("third-party actions are pinned to full commit hashes; the checkout keeps no token", () => {
  const used = steps.filter((step) => step.uses);
  assert.ok(used.length >= 3);
  for (const step of used) assert.match(step.uses, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, step.uses);
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["persist-credentials"], false);
});

test("every check runs before anything is uploaded, in order", () => {
  const order = [
    stepIndex("record the start time", (step) => /JOB_STARTED_AT=\$\(date \+%s\)" >> "\$GITHUB_ENV"/.test(step.run ?? "")),
    stepIndex("check out the code", (step) => step.uses?.startsWith("actions/checkout@")),
    stepIndex("decide the mode", (step) => step.id === "mode"),
    stepIndex("install dependencies", runs("npm ci")),
    stepIndex("test the deployment scripts", runs("npm run test:deploy")),
    stepIndex("type check", runs("npm run typecheck")),
    stepIndex("let CMS publishing settle", runs("bash scripts/deploy/settle.sh")),
    stepIndex("build the static export", runs("npm run build:export")),
    stepIndex("check the export", runs("npm run verify:export")),
    stepIndex("show the upload plan", runs("bash scripts/deploy/deploy-release.sh --plan out")),
    stepIndex("validate the document root", runs("bash scripts/deploy/validate-document-root.sh")),
    stepIndex("deploy", runs("bash scripts/deploy/deploy-release.sh out")),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "steps are out of order");
  for (const script of ["test:deploy", "typecheck", "build:export", "verify:export"]) assert.ok(scripts[script], `package.json has no ${script} script`);

  // The start time is recorded first, and the CMS is read (by the build) right after the wait.
  assert.equal(order[0], 0);
  assert.equal(order[7], order[6] + 1, "the build must come right after the settle wait");

  // No check may be skipped or allowed to fail.
  for (const index of order.slice(0, -2)) {
    assert.equal(steps[index].if, undefined, `${steps[index].name} must always run`);
    assert.equal(steps[index]["continue-on-error"], undefined, `${steps[index].name} must not be allowed to fail`);
  }
  // A cache problem must not stop the run, but nothing else may be ignored.
  for (const step of steps.filter((s) => s["continue-on-error"])) assert.match(step.uses ?? "", /^actions\/cache\/save@/);
});

test("only deploy mode validates the document root and uploads", () => {
  const validate = steps[stepIndex("validate the document root", runs("bash scripts/deploy/validate-document-root.sh"))];
  const deploy = steps.find((step) => step.id === "deploy");
  assert.equal(validate.if, DEPLOY_ONLY);
  assert.equal(deploy.if, DEPLOY_ONLY);
  assert.equal(deploy.run.trim(), "bash scripts/deploy/deploy-release.sh out");
  assert.equal(deploy.env.DEPLOY_DRY_RUN, "${{ github.event_name == 'workflow_dispatch' && inputs.dry_run && '1' || '0' }}");
  for (const step of steps) {
    const text = JSON.stringify(step);
    if (/deploy-release\.sh out\b|validate-document-root|ssh |rsync /.test(step.run ?? "") && !/--plan/.test(step.run)) {
      assert.equal(step.if, DEPLOY_ONLY, `${step.name} must only run in deploy mode`);
    }
    assert.ok(!/HOSTINGER_SSH_KEY/.test(text) || step.id === "deploy" || step.id === "mode", `${step.name} must not receive the SSH key`);
  }
});

test("secrets reach only the deploy step; the mode step sees only whether they exist", () => {
  assert.doesNotMatch(JSON.stringify(job.env), /secrets\./, "no secret in the job environment");
  for (const step of steps) {
    const text = JSON.stringify(step);
    if (!/secrets\./.test(text)) continue;
    if (step.id === "mode") {
      for (const [name, value] of Object.entries(step.env)) {
        if (/secrets\.|vars\.HOSTINGER/.test(value)) {
          assert.match(value, /^\$\{\{ (secrets|vars)\.HOSTINGER_[A-Z_]+ != '' \}\}$/, `${name} must only say whether the setting exists`);
        }
      }
      continue;
    }
    assert.equal(step.id, "deploy", `${step.name} must not receive secrets`);
    assert.deepEqual(
      Object.entries(step.env).filter(([, value]) => /secrets\./.test(value)).map(([name]) => name).sort(),
      ["HOSTINGER_SSH_HOST", "HOSTINGER_SSH_KEY", "HOSTINGER_SSH_PORT", "HOSTINGER_SSH_USER"],
    );
  }
});

test("scripts receive values through the environment, never pasted into the command", () => {
  for (const step of steps) assert.ok(!(step.run ?? "").includes("${{"), `${step.name}: no \${{ }} inside run`);
});

test("the test-only pins override is never used by the workflow", () => {
  assert.doesNotMatch(source, /DEPLOY_PINS_FILE|SSH_BIN|RSYNC_BIN|SSH_KEYSCAN_BIN|SSH_KEYGEN_BIN/);
});
