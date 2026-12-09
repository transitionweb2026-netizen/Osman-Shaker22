-- =============================================================================
-- RUN ONLY IN DR. OTHMAN SHAKER'S PROJECT (never run automatically):
--   https://supabase.com/dashboard/project/pbzdlhuhilmotmdnyzfk/sql/new
--
-- Static website on Hostinger (https://dr-osmanshaker.com): after every publish in
-- the CMS, ask GitHub to run the "Deploy static site" workflow
-- (.github/workflows/deploy-static.yml), which rebuilds the website from the
-- published content and uploads it.
--
-- Added NEXT TO the live refresh of the Vercel website
-- (20261119120000_cms_live_revalidate.sql: cms_request_site_build and its
-- trigger), which this file does not change. Both run after every publish, each
-- on its own; neither can block or undo a publish.
--
-- GitHub token: read from Supabase Vault each time it is needed. It is never
-- stored in this file or in a table, never returned by a function and never
-- written to a log.
--   Integrations → Vault → Secrets → Add new secret
--     name:  github_deploy_token
--     value: a fine-grained personal access token (starts with github_pat_)
--            Repository access: only transitionweb2026-netizen/Osman-Shaker22
--            Repository permissions: Actions → Read and write. Nothing else.
-- The repository, the workflow and the branch are fixed below: a Vault value can
-- never point a request elsewhere. Until the secret exists, nothing is requested
-- and publishing works exactly as before. (The older Vault secrets
-- github_dispatch_token / github_dispatch_repo of 20261118120000_cms_auto_publish.sql
-- are not read: delete them, and revoke that token on GitHub.)
--
-- Duplicates and bursts:
--   - concurrent publishes decide one at a time (transaction advisory lock);
--   - a publish less than 30 s after the last request that GitHub has not refused
--     joins that request: the workflow reads the CMS at least 60 s after its job
--     starts (scripts/deploy/settle.sh), so that run includes the later publish;
--   - at most 60 requests per hour, so a runaway loop cannot flood GitHub;
--   - GitHub runs one deployment at a time and keeps only the newest waiting one
--     (the workflow's concurrency group).
--
-- Status for the CMS: cms_static_deploy_status() (CMS members only) returns
-- whether the token is set, the latest request with GitHub's answer, and GitHub's
-- latest runs of the workflow. Whether the website shows the latest publish is
-- decided by the CMS from the website's own /cms-build.json, never from a request
-- or a run.
--
-- Safe to run more than once.
-- =============================================================================

begin;

-- Safety check: Dr. Othman Shaker's project only (other doctors' CMS projects
-- have the same tables).
do $$
begin
  if not exists (select 1 from public.cms_service_groups where slug = 'medical-specialties')
     or not exists (select 1 from public.cms_service_groups where slug = 'consultation-care') then
    raise exception 'Wrong project: this file is for Dr. Othman Shaker''s website (Supabase project pbzdlhuhilmotmdnyzfk). Nothing was changed.';
  end if;
end $$;

-- pg_net is already enabled by the earlier migrations; this only makes sure.
create extension if not exists pg_net with schema extensions;

-- -----------------------------------------------------------------------------
-- 1. What was asked of GitHub, and why (read only by the functions below)
-- -----------------------------------------------------------------------------

create table if not exists public.cms_static_deploy_requests (
  id bigint generated always as identity primary key,
  -- 'dispatch': run the workflow; 'runs': read its latest runs (for the status)
  kind text not null check (kind in ('dispatch', 'runs')),
  -- sent            handed to pg_net; GitHub's answer arrives in net._http_response
  -- joined          covered by the request in joined_id (sent less than 30 s earlier)
  -- not_configured  no github_deploy_token in Vault: nothing was sent
  -- invalid_token   the Vault value is not a fine-grained token: nothing was sent
  -- rate_limited    60 requests in the last hour: nothing was sent
  -- queue_failed    pg_net did not take the request
  outcome text not null check (outcome in ('sent', 'joined', 'not_configured', 'invalid_token', 'rate_limited', 'queue_failed')),
  -- cms_site_state.content_changed_at when the request was made
  content_version timestamptz,
  manual boolean not null default false,
  requested_by uuid,
  joined_id bigint references public.cms_static_deploy_requests (id) on delete set null,
  net_request_id bigint,
  detail text,
  requested_at timestamptz not null default clock_timestamp()
);

create index if not exists cms_static_deploy_requests_kind_time_idx
  on public.cms_static_deploy_requests (kind, requested_at desc);

comment on table public.cms_static_deploy_requests is
  'Requests to GitHub for the static website. Written and read only by the cms_static_deploy_* functions.';

-- No API access at all: no policies, no grants (Supabase grants new tables and
-- sequences to the API roles by default).
alter table public.cms_static_deploy_requests enable row level security;
revoke all on table public.cms_static_deploy_requests from public, anon, authenticated;
do $$
begin
  execute format('revoke all on sequence %s from public, anon, authenticated',
                 pg_get_serial_sequence('public.cms_static_deploy_requests', 'id'));
end $$;

-- -----------------------------------------------------------------------------
-- 2. Fixed target and settings
-- -----------------------------------------------------------------------------

create or replace function public.cms_static_deploy_target()
returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'repository', 'transitionweb2026-netizen/Osman-Shaker22',
    'workflow', 'deploy-static.yml',
    'branch', 'main',
    'joinSeconds', 30,
    'maxPerHour', 60
  )
$$;

-- The token, or null when it is missing or empty. Never returned to a caller.
create or replace function public.cms_static_deploy_token()
returns text
language sql stable security definer set search_path = ''
as $$
  select nullif(btrim(decrypted_secret, E' \t\r\n'), '')
  from vault.decrypted_secrets
  where name = 'github_deploy_token'
  limit 1
$$;

-- Fine-grained personal access tokens only (classic tokens cannot be limited to one repository).
create or replace function public.cms_static_deploy_token_is_valid(p_token text)
returns boolean
language sql immutable set search_path = ''
as $$ select coalesce(p_token ~ '^github_pat_[A-Za-z0-9_]{20,}$', false) $$;

create or replace function public.cms_static_deploy_headers(p_token text)
returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'Authorization', 'Bearer ' || p_token,
    'Accept', 'application/vnd.github+json',
    'X-GitHub-Api-Version', '2022-11-28',
    'User-Agent', 'osman-shaker-cms',
    'Content-Type', 'application/json'
  )
$$;

-- GitHub's answer to a request sent through pg_net, without the response body:
--   pending   no answer yet (pg_net sends after the publishing transaction commits)
--   accepted  2xx (for a dispatch: GitHub will start a run; NOT that the site is updated)
--   rejected  GitHub answered with an error status (message from GitHub, e.g. "Bad credentials")
--   failed    GitHub could not be reached (timeout, DNS, connection)
--   unknown   no answer recorded (pg_net keeps answers for 6 hours)
create or replace function public.cms_static_deploy_answer(p_net_request bigint, p_requested_at timestamptz)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  response record;
  message text;
begin
  if p_net_request is null then
    return null;
  end if;
  select status_code, error_msg, timed_out, content into response
  from net._http_response where id = p_net_request;
  if not found then
    return jsonb_build_object('state',
      case when p_requested_at > clock_timestamp() - interval '5 minutes' then 'pending' else 'unknown' end);
  end if;
  if response.status_code between 200 and 299 then
    return jsonb_build_object('state', 'accepted', 'status', response.status_code);
  end if;
  if response.status_code is null then
    return jsonb_build_object('state', 'failed', 'message', left(coalesce(
      response.error_msg, case when response.timed_out then 'Timed out' end, 'No answer'), 300));
  end if;
  begin
    message := (response.content::jsonb) ->> 'message';
  exception when others then
    message := null;
  end;
  return jsonb_build_object('state', 'rejected', 'status', response.status_code,
    'message', left(coalesce(message, 'GitHub answered ' || response.status_code), 300));
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Requesting a deployment
-- -----------------------------------------------------------------------------

create or replace function public.cms_static_deploy_queue(p_version timestamptz, p_manual boolean)
returns public.cms_static_deploy_requests
language plpgsql security definer set search_path = ''
as $$
declare
  target jsonb := public.cms_static_deploy_target();
  token text;
  last_sent public.cms_static_deploy_requests;
  sent_last_hour integer;
  request_id bigint;
  entry public.cms_static_deploy_requests;
begin
  -- Concurrent publishes decide one after the other (held until the transaction ends).
  perform pg_advisory_xact_lock(hashtextextended('cms_static_deploy', 0));

  delete from public.cms_static_deploy_requests
  where (kind = 'dispatch' and requested_at < clock_timestamp() - interval '30 days')
     or (kind = 'runs' and requested_at < clock_timestamp() - interval '1 day');

  token := public.cms_static_deploy_token();
  if token is null then
    insert into public.cms_static_deploy_requests (kind, outcome, content_version, manual, requested_by)
    values ('dispatch', 'not_configured', p_version, p_manual, auth.uid())
    returning * into entry;
    return entry;
  end if;
  if not public.cms_static_deploy_token_is_valid(token) then
    insert into public.cms_static_deploy_requests (kind, outcome, content_version, manual, requested_by, detail)
    values ('dispatch', 'invalid_token', p_version, p_manual, auth.uid(),
            'github_deploy_token is not a fine-grained personal access token (github_pat_...).')
    returning * into entry;
    return entry;
  end if;

  -- A request sent moments ago (and not refused) will read this change too.
  select * into last_sent
  from public.cms_static_deploy_requests
  where kind = 'dispatch' and outcome = 'sent'
  order by requested_at desc, id desc
  limit 1;
  if last_sent.id is not null
     and last_sent.requested_at > clock_timestamp() - make_interval(secs => (target ->> 'joinSeconds')::int)
     and public.cms_static_deploy_answer(last_sent.net_request_id, last_sent.requested_at) ->> 'state' in ('pending', 'accepted') then
    insert into public.cms_static_deploy_requests (kind, outcome, content_version, manual, requested_by, joined_id)
    values ('dispatch', 'joined', p_version, p_manual, auth.uid(), last_sent.id)
    returning * into entry;
    return entry;
  end if;

  select count(*) into sent_last_hour
  from public.cms_static_deploy_requests
  where kind = 'dispatch' and outcome = 'sent' and requested_at > clock_timestamp() - interval '1 hour';
  if sent_last_hour >= (target ->> 'maxPerHour')::int then
    insert into public.cms_static_deploy_requests (kind, outcome, content_version, manual, requested_by, detail)
    values ('dispatch', 'rate_limited', p_version, p_manual, auth.uid(),
            format('%s requests in the last hour (limit %s).', sent_last_hour, target ->> 'maxPerHour'))
    returning * into entry;
    return entry;
  end if;

  begin
    request_id := net.http_post(
      url := format('https://api.github.com/repos/%s/actions/workflows/%s/dispatches',
                    target ->> 'repository', target ->> 'workflow'),
      body := jsonb_build_object('ref', target ->> 'branch'),
      headers := public.cms_static_deploy_headers(token),
      timeout_milliseconds := 15000
    );
  exception when others then
    insert into public.cms_static_deploy_requests (kind, outcome, content_version, manual, requested_by, detail)
    values ('dispatch', 'queue_failed', p_version, p_manual, auth.uid(), left(replace(sqlerrm, token, '***'), 300))
    returning * into entry;
    return entry;
  end;

  insert into public.cms_static_deploy_requests (kind, outcome, content_version, manual, requested_by, net_request_id)
  values ('dispatch', 'sent', p_version, p_manual, auth.uid(), request_id)
  returning * into entry;
  return entry;
end;
$$;

-- After every publish (cms_site_state.content_changed_at moves, see cms_mark_site_changed).
create or replace function public.cms_static_deploy_on_publish()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.cms_static_deploy_queue(new.content_changed_at, false);
  return null;
exception when others then
  -- Never block or undo a publish.
  raise warning 'cms static deploy: the request could not be recorded (%)', sqlerrm;
  return null;
end;
$$;

drop trigger if exists cms_static_deploy_on_publish on public.cms_site_state;
create trigger cms_static_deploy_on_publish
after update of content_changed_at on public.cms_site_state
for each row
when (old.content_changed_at is distinct from new.content_changed_at)
execute function public.cms_static_deploy_on_publish();

-- "Update the website now" in the CMS (after a failure). Same rules as a publish.
create or replace function public.cms_static_deploy_request()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  entry public.cms_static_deploy_requests;
begin
  if not public.cms_is_editor() then
    raise exception 'Only CMS members can update the website.' using errcode = '42501';
  end if;
  entry := public.cms_static_deploy_queue((select content_changed_at from public.cms_site_state where id = 1), true);
  return jsonb_build_object(
    'id', entry.id, 'outcome', entry.outcome, 'requestedAt', entry.requested_at,
    'joinedId', entry.joined_id, 'detail', entry.detail);
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Status for the CMS
-- -----------------------------------------------------------------------------

-- GitHub's latest runs of the workflow, from the newest answered 'runs' request.
create or replace function public.cms_static_deploy_runs()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  latest public.cms_static_deploy_requests;
  answered public.cms_static_deploy_requests;
  answer jsonb;
  items jsonb;
begin
  select * into latest from public.cms_static_deploy_requests
  where kind = 'runs' order by requested_at desc, id desc limit 1;
  if latest.id is null then
    return null;
  end if;

  select q.* into answered
  from public.cms_static_deploy_requests q
  join net._http_response r on r.id = q.net_request_id
  where q.kind = 'runs' and q.outcome = 'sent'
  order by q.requested_at desc, q.id desc
  limit 1;
  if answered.id is null then
    return jsonb_build_object(
      'checkedAt', null,
      'answer', case when latest.outcome = 'sent' then jsonb_build_object('state', 'pending')
                     else jsonb_build_object('state', 'failed', 'message', latest.detail) end,
      'items', '[]'::jsonb);
  end if;

  answer := public.cms_static_deploy_answer(answered.net_request_id, answered.requested_at);
  items := '[]'::jsonb;
  if answer ->> 'state' = 'accepted' then
    begin
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', run -> 'id',
          'status', run ->> 'status',
          'conclusion', run ->> 'conclusion',
          'event', run ->> 'event',
          'createdAt', run ->> 'created_at',
          'updatedAt', run ->> 'updated_at',
          'url', case when run ->> 'html_url' like 'https://github.com/%' then run ->> 'html_url' end,
          'sha', left(run ->> 'head_sha', 7)
        ) order by ord), '[]'::jsonb)
      into items
      from net._http_response r,
           jsonb_array_elements((r.content::jsonb) -> 'workflow_runs') with ordinality as runs(run, ord)
      where r.id = answered.net_request_id;
    exception when others then
      answer := jsonb_build_object('state', 'rejected', 'status', answer -> 'status',
                                   'message', 'GitHub sent an answer that could not be read.');
      items := '[]'::jsonb;
    end;
  end if;

  return jsonb_build_object(
    'checkedAt', answered.requested_at,
    'refreshing', latest.id <> answered.id and latest.outcome = 'sent',
    'answer', answer,
    'items', items);
end;
$$;

-- Everything the CMS Publishing screen shows about the static website, without
-- any secret. With p_refresh, also asks GitHub for the latest runs (at most once
-- every 15 seconds for everyone); that answer is read by a later call.
create or replace function public.cms_static_deploy_status(p_refresh boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  target jsonb := public.cms_static_deploy_target();
  token text;
  token_valid boolean;
  last_runs public.cms_static_deploy_requests;
  request_id bigint;
begin
  if not public.cms_is_editor() then
    raise exception 'Only CMS members can see the website status.' using errcode = '42501';
  end if;

  token := public.cms_static_deploy_token();
  token_valid := public.cms_static_deploy_token_is_valid(token);

  if p_refresh and token_valid then
    perform pg_advisory_xact_lock(hashtextextended('cms_static_deploy', 0));
    select * into last_runs from public.cms_static_deploy_requests
    where kind = 'runs' order by requested_at desc, id desc limit 1;
    if last_runs.id is null or last_runs.requested_at < clock_timestamp() - interval '15 seconds' then
      begin
        request_id := net.http_get(
          url := format('https://api.github.com/repos/%s/actions/workflows/%s/runs',
                        target ->> 'repository', target ->> 'workflow'),
          params := jsonb_build_object('branch', target ->> 'branch', 'per_page', '10', 'exclude_pull_requests', 'true'),
          headers := public.cms_static_deploy_headers(token),
          timeout_milliseconds := 15000
        );
        insert into public.cms_static_deploy_requests (kind, outcome, requested_by, net_request_id)
        values ('runs', 'sent', auth.uid(), request_id);
      exception when others then
        insert into public.cms_static_deploy_requests (kind, outcome, requested_by, detail)
        values ('runs', 'queue_failed', auth.uid(), left(replace(sqlerrm, token, '***'), 300));
      end;
    end if;
  end if;

  return jsonb_build_object(
    'configured', token is not null,
    'tokenValid', token_valid,
    'repository', target ->> 'repository',
    'workflow', target ->> 'workflow',
    'branch', target ->> 'branch',
    'joinSeconds', (target ->> 'joinSeconds')::int,
    'maxPerHour', (target ->> 'maxPerHour')::int,
    'contentVersion', (select content_changed_at from public.cms_site_state where id = 1),
    'lastRequest', (
      select jsonb_build_object(
        'id', q.id, 'requestedAt', q.requested_at, 'contentVersion', q.content_version, 'manual', q.manual,
        'answer', public.cms_static_deploy_answer(q.net_request_id, q.requested_at))
      from public.cms_static_deploy_requests q
      where q.kind = 'dispatch' and q.outcome = 'sent'
      order by q.requested_at desc, q.id desc
      limit 1),
    'lastEvent', (
      select jsonb_build_object(
        'id', q.id, 'outcome', q.outcome, 'requestedAt', q.requested_at, 'contentVersion', q.content_version,
        'manual', q.manual, 'joinedId', q.joined_id, 'detail', q.detail)
      from public.cms_static_deploy_requests q
      where q.kind = 'dispatch'
      order by q.requested_at desc, q.id desc
      limit 1),
    'runs', public.cms_static_deploy_runs()
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Permissions
-- -----------------------------------------------------------------------------

-- Functions are executable by PUBLIC (and, on Supabase, by the API roles) by default.
revoke all on function
  public.cms_static_deploy_target(), public.cms_static_deploy_token(),
  public.cms_static_deploy_token_is_valid(text), public.cms_static_deploy_headers(text),
  public.cms_static_deploy_answer(bigint, timestamptz), public.cms_static_deploy_queue(timestamptz, boolean),
  public.cms_static_deploy_on_publish(), public.cms_static_deploy_runs(),
  public.cms_static_deploy_request(), public.cms_static_deploy_status(boolean)
from public, anon, authenticated;

-- Signed-in members (both functions check cms_is_editor() themselves).
grant execute on function public.cms_static_deploy_request(), public.cms_static_deploy_status(boolean)
to authenticated;

commit;
