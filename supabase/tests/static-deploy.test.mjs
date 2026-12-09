/**
 * Runs the real migrations on a local in-memory Postgres (PGlite) and tests the static website
 * deployment trigger (supabase/migrations/20261209120000_cms_static_deploy.sql): duplicates,
 * missing or invalid Vault token, GitHub errors, network failures, the hourly limit,
 * permissions, and that the Vercel refresh trigger (20261119120000) is left unchanged.
 *
 * Nothing here connects to Supabase or GitHub. Supabase's own pieces are replaced by small
 * stand-ins: auth.uid() (from a session setting), Vault (a plain table), pg_net (records each
 * request in net.http_request_queue; the tests write GitHub's answers into net._http_response),
 * storage tables and the API roles.
 *
 * PGlite is not a dependency of the project. Run with:
 *   npm install --no-save @electric-sql/pglite@0.6.3 && node --test "supabase/tests/*.test.mjs"
 * or point PGLITE_MODULE at an installed copy (…/@electric-sql/pglite/dist/index.js).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { summarizeStaticSite } from "../../lib/cms/static-deploy.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const migration = (name) => readFileSync(path.join(root, "supabase", "migrations", name), "utf8");

let PGlite = null;
try {
  const spec = process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite";
  ({ PGlite } = await import(spec));
} catch {
  PGlite = null;
}
const skip = PGlite ? false : "PGlite is not installed (see the header of this file)";

const TOKEN = `github_pat_${"A1b2C3d4".repeat(10)}`;
const DISPATCH_URL = "https://api.github.com/repos/transitionweb2026-netizen/Osman-Shaker22/actions/workflows/deploy-static.yml/dispatches";
const RUNS_URL = "https://api.github.com/repos/transitionweb2026-netizen/Osman-Shaker22/actions/workflows/deploy-static.yml/runs";
const REVALIDATE_URL = "https://osman-shaker22.vercel.app/api/revalidate/";
const EDITOR = "11111111-1111-1111-1111-111111111111";
const STRANGER = "22222222-2222-2222-2222-222222222222";
const NEW_MIGRATION = "20261209120000_cms_static_deploy.sql";

// What Supabase provides, reduced to what the migrations use.
const SUPABASE_STANDINS = `
  create role anon nologin;
  create role authenticated nologin;
  -- Like Supabase: new tables, sequences and functions in public are granted to the API roles,
  -- so every revoke in the migrations is really tested.
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create schema extensions;
  create schema vault;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text, created_at timestamptz default now());
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret, created_at from vault.secrets;
  create schema net;
  create table net.http_request_queue (id bigserial primary key, method text, url text, headers jsonb, body jsonb, params jsonb, timeout_milliseconds int);
  create table net._http_response (id bigint primary key, status_code int, content_type text, headers jsonb, content text,
                                   timed_out boolean, error_msg text, created timestamptz not null default now());
  create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
                                headers jsonb default '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds integer default 5000)
  returns bigint language plpgsql as $$
  declare request_id bigint;
  begin
    -- a failing queue whose error message even contains the Authorization header
    if coalesce(current_setting('test.net_down', true), '') = 'on' then
      raise exception 'pg_net could not queue the request (%)', headers ->> 'Authorization';
    end if;
    insert into net.http_request_queue (method, url, headers, body, params, timeout_milliseconds)
    values ('POST', url, headers, body, params, timeout_milliseconds) returning id into request_id;
    return request_id;
  end $$;
  create function net.http_get(url text, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
  returns bigint language plpgsql as $$
  declare request_id bigint;
  begin
    if coalesce(current_setting('test.net_down', true), '') = 'on' then
      raise exception 'pg_net could not queue the request (%)', headers ->> 'Authorization';
    end if;
    insert into net.http_request_queue (method, url, headers, params, timeout_milliseconds)
    values ('GET', url, headers, params, timeout_milliseconds) returning id into request_id;
    return request_id;
  end $$;
`;

/** pg_net is not available in PGlite: the stand-in above replaces it. */
function withoutPgNetExtension(sql) {
  const line = /^create extension if not exists pg_net with schema extensions;\s*$/m;
  assert.match(sql, line);
  return sql.replace(line, "-- (pg_net: stand-in)");
}

async function database({ osman = true } = {}) {
  const db = new PGlite();
  await db.exec(SUPABASE_STANDINS);
  await db.exec(migration("20261012120000_cms_foundation.sql"));
  await db.exec(withoutPgNetExtension(migration("20261118120000_cms_auto_publish.sql")));
  await db.exec(withoutPgNetExtension(migration("20261119120000_cms_live_revalidate.sql")));
  await db.exec(`
    insert into auth.users (id, email) values ('${EDITOR}', 'editor@example.test'), ('${STRANGER}', 'stranger@example.test');
    insert into public.cms_profiles (user_id, role) values ('${EDITOR}', 'editor');
    -- the Vercel refresh is configured, as in production
    insert into vault.secrets (name, secret) values ('site_revalidate_url', '${REVALIDATE_URL}'), ('site_revalidate_secret', 'revalidate-secret-for-tests');
  `);
  const groups = osman ? ["medical-specialties", "consultation-care"] : ["bariatric", "weight-loss"];
  for (const [i, slug] of groups.entries()) {
    await db.query(`insert into public.cms_service_groups (slug, sort_order, draft, published) values ($1, $2, '{"n": 0}', '{"n": 0}')`, [slug, i]);
  }
  await db.exec("delete from net.http_request_queue;");
  return db;
}

const install = (db) => db.exec(withoutPgNetExtension(migration(NEW_MIGRATION)));
const setToken = (db, value) =>
  db.query(
    "insert into vault.secrets (name, secret) values ('github_deploy_token', $1) on conflict (name) do update set secret = excluded.secret",
    [value],
  );

/** Runs `fn` as a signed-in user (role authenticated, auth.uid() = user), like a CMS request. */
async function as(db, user, fn) {
  await db.exec(`set role ${user ? "authenticated" : "anon"}; select set_config('request.jwt.claim.sub', '${user ?? ""}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);");
  }
}

let counter = 0;
/** One publish by the editor, in its own transaction (as the CMS does). */
async function publish(db) {
  counter++;
  await as(db, EDITOR, async () => {
    await db.query(`update public.cms_service_groups set draft = jsonb_build_object('n', ${counter}::int) where slug = 'medical-specialties'`);
    const { rows } = await db.query("select id from public.cms_service_groups where slug = 'medical-specialties'");
    await db.query("select public.cms_publish('cms_service_groups', $1)", [rows[0].id]);
  });
}

const queue = async (db, host) =>
  (await db.query("select * from net.http_request_queue order by id")).rows.filter((r) => !host || r.url.startsWith(host));
const github = (db) => queue(db, "https://api.github.com/");
const events = async (db) => (await db.query("select * from public.cms_static_deploy_requests where kind = 'dispatch' order by id")).rows;
const answer = (db, requestId, { status = null, content = "", error = null } = {}) =>
  db.query("insert into net._http_response (id, status_code, content, error_msg, timed_out) values ($1, $2, $3, $4, false)", [requestId, status, content, error]);
const backdate = (db, seconds) => db.exec(`update public.cms_static_deploy_requests set requested_at = requested_at - interval '${seconds} seconds';`);
const status = async (db, refresh = true) =>
  as(db, EDITOR, async () => (await db.query("select public.cms_static_deploy_status($1) as s", [refresh])).rows[0].s);

async function rejects(promise, pattern) {
  await assert.rejects(promise, (error) => {
    assert.match(String(error.message), pattern);
    return true;
  });
}

// ---- Installation --------------------------------------------------------------------------------

test("refuses to install in another doctor's project, and changes nothing there", { skip }, async () => {
  const db = await database({ osman: false });
  await rejects(install(db), /Wrong project/);
  await db.exec("rollback;").catch(() => {});
  const { rows } = await db.query("select to_regclass('public.cms_static_deploy_requests') as t, to_regproc('public.cms_static_deploy_status') as f");
  assert.deepEqual(rows[0], { t: null, f: null });
});

test("installs next to the Vercel refresh without changing it, and can run twice", { skip }, async () => {
  const db = await database();
  const definition = async () =>
    (await db.query(`
      select pg_get_functiondef('public.cms_request_site_build'::regproc) as fn,
             (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'cms_request_site_build') as trg`)).rows[0];
  const before = await definition();
  await install(db);
  await install(db);
  assert.deepEqual(await definition(), before);
  const { rows } = await db.query(
    "select tgname from pg_trigger where tgrelid = 'public.cms_site_state'::regclass and not tgisinternal order by tgname",
  );
  assert.deepEqual(rows.map((r) => r.tgname), ["cms_request_site_build", "cms_static_deploy_on_publish"]);
});

// ---- Vault token ----------------------------------------------------------------------------------------

test("without the Vault token: the publish and the Vercel refresh work, nothing goes to GitHub", { skip }, async () => {
  const db = await database();
  await install(db);
  await publish(db);
  assert.equal((await github(db)).length, 0);
  const vercel = await queue(db, REVALIDATE_URL);
  assert.equal(vercel.length, 1, "the Vercel refresh still runs");
  assert.equal(vercel[0].headers["x-cms-secret"], "revalidate-secret-for-tests");
  assert.deepEqual((await events(db)).map((e) => e.outcome), ["not_configured"]);
  const s = await status(db);
  assert.equal(s.configured, false);
  assert.equal(s.tokenValid, false);
  assert.equal(s.runs, null, "no GitHub call to read runs without a token");
  assert.equal((await queue(db, "https://api.github.com/")).length, 0);
});

test("a classic or malformed token is refused: nothing is sent", { skip }, async () => {
  const db = await database();
  await install(db);
  for (const bad of ["ghp_0123456789abcdefghij0123456789abcdef", "github_pat_short", "  "]) {
    await setToken(db, bad);
    await publish(db);
  }
  assert.equal((await github(db)).length, 0);
  assert.deepEqual((await events(db)).map((e) => e.outcome), ["invalid_token", "invalid_token", "not_configured"]);
  await setToken(db, "ghp_0123456789abcdefghij0123456789abcdef");
  const s = await status(db);
  assert.equal(s.configured, true);
  assert.equal(s.tokenValid, false);
});

// ---- Dispatch and duplicates ------------------------------------------------------------------------------------

test("a publish sends one workflow_dispatch to the fixed repository, workflow and branch", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, `  ${TOKEN}\n`); // pasted with spaces: trimmed
  await publish(db);
  const [request] = await github(db);
  assert.equal(request.method, "POST");
  assert.equal(request.url, DISPATCH_URL);
  assert.deepEqual(request.body, { ref: "main" });
  assert.equal(request.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(request.headers.Accept, "application/vnd.github+json");
  assert.equal(request.headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal((await queue(db, REVALIDATE_URL)).length, 1, "the Vercel refresh still runs");
  const [event] = await events(db);
  assert.equal(event.outcome, "sent");
  assert.equal(event.net_request_id, Number(request.id));
  assert.equal(event.requested_by, EDITOR);
  const { rows } = await db.query("select content_changed_at from public.cms_site_state");
  assert.equal(new Date(event.content_version).getTime(), new Date(rows[0].content_changed_at).getTime());
});

test("duplicates: publishes within 30 s join the request; one transaction makes one request", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await publish(db);
  await publish(db);
  await publish(db);
  // several changes in one transaction move content_changed_at once
  await as(db, EDITOR, () =>
    db.exec(`begin;
      update public.cms_service_groups set draft = '{"n": 100}', published = '{"n": 100}' where slug = 'medical-specialties';
      update public.cms_service_groups set draft = '{"n": 101}', published = '{"n": 101}' where slug = 'consultation-care';
      commit;`),
  );
  assert.equal((await github(db)).length, 1, "one request to GitHub");
  const all = await events(db);
  assert.deepEqual(all.map((e) => e.outcome), ["sent", "joined", "joined", "joined"]);
  assert.ok(all.slice(1).every((e) => e.joined_id === all[0].id));

  // GitHub accepted it; still within 30 s: still joined
  await answer(db, all[0].net_request_id, { status: 204 });
  await publish(db);
  assert.equal((await github(db)).length, 1);

  // more than 30 s later: a new request (the earlier run may already have read the CMS)
  await backdate(db, 31);
  await publish(db);
  assert.equal((await github(db)).length, 2);
  assert.equal((await events(db)).at(-1).outcome, "sent");
});

test("a refused request (401) is not joined, and its message is reported", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await publish(db);
  const [first] = await events(db);
  await answer(db, first.net_request_id, {
    status: 401,
    content: JSON.stringify({ message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" }),
  });
  const s = await status(db, false);
  assert.deepEqual(s.lastRequest.answer, { state: "rejected", status: 401, message: "Bad credentials" });
  await publish(db);
  assert.equal((await github(db)).length, 2, "asked again instead of joining a refused request");
});

test("GitHub unreachable (no status) or an unreadable error page is reported, not joined", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await publish(db);
  await answer(db, (await events(db))[0].net_request_id, { error: "Timeout of 15000 ms reached" });
  assert.deepEqual((await status(db, false)).lastRequest.answer, { state: "failed", message: "Timeout of 15000 ms reached" });
  await publish(db);
  assert.equal((await github(db)).length, 2);
  await answer(db, (await events(db))[1].net_request_id, { status: 502, content: "<html>Bad gateway</html>" });
  assert.deepEqual((await status(db, false)).lastRequest.answer, { state: "rejected", status: 502, message: "GitHub answered 502" });
});

test("GitHub accepting the request (204) is not reported as an updated website", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await publish(db);
  await answer(db, (await events(db))[0].net_request_id, { status: 204 });
  const s = await status(db, false);
  assert.deepEqual(s.lastRequest.answer, { state: "accepted", status: 204 });
  assert.deepEqual(Object.keys(s).sort(), [
    "branch", "configured", "contentVersion", "joinSeconds", "lastEvent", "lastRequest", "maxPerHour", "repository", "runs", "tokenValid", "workflow",
  ]);
  // The CMS decides from the website: with the previous build still online, it is NOT updated.
  const live = { ok: true, build: { cmsContent: true, contentVersion: "2026-01-01T00:00:00Z", builtAt: null } };
  const summary = summarizeStaticSite({ dbVersion: s.contentVersion, live, deploy: s });
  assert.equal(summary.step, "requested");
  assert.equal(summary.live, "behind");
});

test("at most 60 requests per hour", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await db.exec(`
    insert into public.cms_static_deploy_requests (kind, outcome, content_version, net_request_id, requested_at)
    select 'dispatch', 'sent', now(), 100000 + n, clock_timestamp() - interval '40 minutes' + n * interval '1 second'
    from generate_series(1, 60) as n;`);
  await publish(db);
  assert.equal((await github(db)).length, 0);
  const last = (await events(db)).at(-1);
  assert.equal(last.outcome, "rate_limited");
  assert.match(last.detail, /60 requests in the last hour/);
  await db.exec("update public.cms_static_deploy_requests set requested_at = requested_at - interval '30 minutes';");
  await publish(db);
  assert.equal((await github(db)).length, 1, "allowed again an hour later");
});

// ---- Failures never block a publish ---------------------------------------------------------------------------

test("pg_net failing never blocks a publish, and the token never reaches the log", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  const before = (await db.query("select content_changed_at from public.cms_site_state")).rows[0].content_changed_at;
  await db.exec("select set_config('test.net_down', 'on', false);");
  await publish(db);
  await db.exec("select set_config('test.net_down', 'off', false);");
  const after = (await db.query("select content_changed_at from public.cms_site_state")).rows[0].content_changed_at;
  assert.ok(new Date(after) > new Date(before), "the publish went through");
  const [event] = await events(db);
  assert.equal(event.outcome, "queue_failed");
  assert.match(event.detail, /pg_net could not queue the request \(Bearer \*\*\*\)/);
  const everything = JSON.stringify((await db.query("select * from public.cms_static_deploy_requests")).rows);
  assert.ok(!everything.includes(TOKEN));
  assert.ok(!JSON.stringify(await status(db, false)).includes(TOKEN));
});

test("an unexpected error in the trigger never blocks a publish", { skip }, async () => {
  const db = await database();
  await install(db);
  await db.exec(`create or replace function public.cms_static_deploy_token() returns text language plpgsql security definer set search_path = ''
                 as $$ begin raise exception 'vault is broken'; end $$;`);
  await publish(db);
  const { rows } = await db.query("select published from public.cms_service_groups where slug = 'medical-specialties'");
  assert.deepEqual(rows[0].published, { n: counter });
  assert.equal((await github(db)).length, 0);
});

test("concurrent publishes decide one at a time (transaction advisory lock)", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await db.exec("begin;");
  await db.query("update public.cms_site_state set content_changed_at = clock_timestamp()");
  const { rows } = await db.query("select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()");
  await db.exec("commit;");
  assert.equal(rows[0].n, 1);
  assert.equal((await db.query("select count(*)::int as n from pg_locks where locktype = 'advisory'")).rows[0].n, 0, "released at commit");
});

// ---- Manual request and status: permissions --------------------------------------------------------------------

test("the log and the internal functions are out of reach of the API roles", { skip }, async () => {
  const db = await database();
  await install(db);
  for (const user of [null, EDITOR]) {
    await as(db, user, async () => {
      await rejects(db.query("select * from public.cms_static_deploy_requests"), /permission denied/);
      await rejects(db.query("select public.cms_static_deploy_token()"), /permission denied/);
      await rejects(db.query("select public.cms_static_deploy_queue(now(), true)"), /permission denied/);
      await rejects(db.query("select nextval('public.cms_static_deploy_requests_id_seq')"), /permission denied/);
    });
  }
  await as(db, null, async () => {
    await rejects(db.query("select public.cms_static_deploy_status()"), /permission denied/);
    await rejects(db.query("select public.cms_static_deploy_request()"), /permission denied/);
  });
  await as(db, STRANGER, async () => {
    await rejects(db.query("select public.cms_static_deploy_status()"), /Only CMS members/);
    await rejects(db.query("select public.cms_static_deploy_request()"), /Only CMS members/);
  });
});

test("'Update the website now': members only, with the same limits as a publish", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  const request = () => as(db, EDITOR, async () => (await db.query("select public.cms_static_deploy_request() as r")).rows[0].r);
  const first = await request();
  assert.equal(first.outcome, "sent");
  const second = await request();
  assert.equal(second.outcome, "joined");
  assert.equal(second.joinedId, first.id);
  assert.equal((await github(db)).length, 1);
  const [event] = await events(db);
  assert.equal(event.manual, true);
});

test("status: asks GitHub for runs at most every 15 s, and reads its answer safely", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  const first = await status(db);
  assert.equal(first.runs.answer.state, "pending");
  await status(db);
  let gets = (await queue(db)).filter((r) => r.method === "GET");
  assert.equal(gets.length, 1, "one GitHub call for both");
  assert.equal(gets[0].url, RUNS_URL);
  assert.deepEqual(gets[0].params, { branch: "main", per_page: "10", exclude_pull_requests: "true" });
  assert.equal(gets[0].headers.Authorization, `Bearer ${TOKEN}`);

  await answer(db, Number(gets[0].id), {
    status: 200,
    content: JSON.stringify({
      total_count: 2,
      workflow_runs: [
        { id: 501, status: "in_progress", conclusion: null, event: "workflow_dispatch", created_at: "2026-12-09T10:00:05Z", updated_at: "2026-12-09T10:01:00Z", html_url: "https://github.com/transitionweb2026-netizen/Osman-Shaker22/actions/runs/501", head_sha: "0123456789abcdef", repository: { private: false } },
        { id: 500, status: "completed", conclusion: "failure", event: "push", created_at: "2026-12-09T09:00:00Z", updated_at: "2026-12-09T09:05:00Z", html_url: "https://evil.example/runs/500", head_sha: "fedcba9876543210" },
      ],
    }),
  });
  const s = await status(db);
  assert.equal(s.runs.answer.state, "accepted");
  assert.deepEqual(s.runs.items[0], {
    id: 501, status: "in_progress", conclusion: null, event: "workflow_dispatch", createdAt: "2026-12-09T10:00:05Z",
    updatedAt: "2026-12-09T10:01:00Z", url: "https://github.com/transitionweb2026-netizen/Osman-Shaker22/actions/runs/501", sha: "0123456",
  });
  assert.equal(s.runs.items[1].url, null, "links outside github.com are dropped");
  assert.ok(!JSON.stringify(s).includes(TOKEN));

  // 15 s later: asks again; an unreadable answer is reported, not shown as runs
  await db.exec("update public.cms_static_deploy_requests set requested_at = requested_at - interval '16 seconds' where kind = 'runs';");
  await status(db);
  gets = (await queue(db)).filter((r) => r.method === "GET");
  assert.equal(gets.length, 2);
  await answer(db, Number(gets[1].id), { status: 200, content: "not json" });
  const unreadable = await status(db, false);
  assert.equal(unreadable.runs.answer.state, "rejected");
  assert.deepEqual(unreadable.runs.items, []);
  // a refused runs request (e.g. the token lacks Actions: read) is reported with GitHub's message
  await db.exec("update public.cms_static_deploy_requests set requested_at = requested_at - interval '16 seconds' where kind = 'runs';");
  await status(db);
  gets = (await queue(db)).filter((r) => r.method === "GET");
  await answer(db, Number(gets[2].id), { status: 403, content: JSON.stringify({ message: "Resource not accessible by personal access token" }) });
  assert.deepEqual((await status(db, false)).runs.answer, { state: "rejected", status: 403, message: "Resource not accessible by personal access token" });
});

test("old log entries are removed (dispatch after 30 days, runs after a day)", { skip }, async () => {
  const db = await database();
  await install(db);
  await setToken(db, TOKEN);
  await db.exec(`
    insert into public.cms_static_deploy_requests (kind, outcome, requested_at) values
      ('dispatch', 'sent', clock_timestamp() - interval '31 days'),
      ('dispatch', 'sent', clock_timestamp() - interval '29 days'),
      ('runs', 'sent', clock_timestamp() - interval '25 hours'),
      ('runs', 'sent', clock_timestamp() - interval '23 hours');`);
  await publish(db);
  const { rows } = await db.query("select kind, count(*)::int as n from public.cms_static_deploy_requests group by kind order by kind");
  assert.deepEqual(rows, [{ kind: "dispatch", n: 2 }, { kind: "runs", n: 1 }]);
});
