/**
 * Status of the static public website (Hostinger) for the CMS: does it show the latest
 * publish, and if not, where is the update?
 *
 * "Updated" is decided only by the website's own /cms-build.json (written by every static
 * build). A request GitHub accepted, or even a finished run, never counts as updated.
 * The database (supabase/migrations/20261209120000_cms_static_deploy.sql) reports what was
 * asked of GitHub, GitHub's answers and the workflow's latest runs.
 *
 * No imports: the Node tests load this file directly (scripts/deploy/static-deploy-status.test.mjs).
 */

export const STATIC_SITE_ORIGIN = "https://dr-osmanshaker.com";

/**
 * A run created up to this long BEFORE a publish still includes it: the workflow reads the
 * CMS at least 60 s after its job starts (scripts/deploy/settle.sh), and the database joins
 * publishes made within 30 s of a request.
 */
export const RUN_INCLUDES_EARLIER_MS = 25_000;

/** GitHub accepted a request this long ago, the runs were checked since, and no run appeared. */
export const NO_RUN_AFTER_MS = 2 * 60_000;

// ---- What the database reports ------------------------------------------------------------

export type GithubAnswer = {
  /** pending: not answered yet · accepted: 2xx · rejected: error status · failed: unreachable · unknown: no record */
  state: "pending" | "accepted" | "rejected" | "failed" | "unknown";
  status?: number;
  message?: string;
};

export type DeployRun = {
  id: number;
  /** queued, waiting, requested, pending, in_progress, completed */
  status: string;
  /** when completed: success, failure, cancelled, timed_out, … */
  conclusion: string | null;
  event: string;
  createdAt: string;
  updatedAt: string | null;
  url: string | null;
  sha: string | null;
};

export type DeployEventOutcome = "sent" | "joined" | "not_configured" | "invalid_token" | "rate_limited" | "queue_failed";

export type StaticDeployStatus = {
  configured: boolean;
  tokenValid: boolean;
  repository: string;
  workflow: string;
  contentVersion: string | null;
  lastRequest: { id: number; requestedAt: string; contentVersion: string | null; manual: boolean; answer: GithubAnswer } | null;
  lastEvent: {
    id: number;
    outcome: DeployEventOutcome;
    requestedAt: string;
    contentVersion: string | null;
    manual: boolean;
    joinedId: number | null;
    detail: string | null;
  } | null;
  runs: { checkedAt: string | null; refreshing: boolean; answer: GithubAnswer; items: DeployRun[] } | null;
};

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const isTime = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const time = (value: string | null | undefined): number => (value ? Date.parse(value) : Number.NaN);

const ANSWER_STATES = new Set(["pending", "accepted", "rejected", "failed", "unknown"]);
const OUTCOMES = new Set(["sent", "joined", "not_configured", "invalid_token", "rate_limited", "queue_failed"]);

function parseAnswer(value: unknown): GithubAnswer | null {
  if (!isObj(value) || typeof value.state !== "string" || !ANSWER_STATES.has(value.state)) return null;
  const answer: GithubAnswer = { state: value.state as GithubAnswer["state"] };
  const status = num(value.status);
  if (status !== null) answer.status = status;
  const message = str(value.message);
  if (message) answer.message = message.slice(0, 300);
  return answer;
}

function parseRun(value: unknown): DeployRun | null {
  if (!isObj(value)) return null;
  const id = num(value.id);
  const status = str(value.status);
  if (id === null || !status || !isTime(value.createdAt)) return null;
  const url = str(value.url);
  return {
    id,
    status,
    conclusion: str(value.conclusion),
    event: str(value.event) ?? "",
    createdAt: value.createdAt,
    updatedAt: isTime(value.updatedAt) ? value.updatedAt : null,
    url: url && url.startsWith("https://github.com/") ? url : null,
    sha: str(value.sha),
  };
}

/** Checks the shape of `cms_static_deploy_status()`; null when it is not what this code expects. */
export function parseStaticDeployStatus(value: unknown): StaticDeployStatus | null {
  if (!isObj(value) || typeof value.configured !== "boolean" || typeof value.tokenValid !== "boolean") return null;

  let lastRequest: StaticDeployStatus["lastRequest"] = null;
  if (value.lastRequest !== null && value.lastRequest !== undefined) {
    const r = value.lastRequest;
    const answer = isObj(r) ? parseAnswer(r.answer) : null;
    if (!isObj(r) || num(r.id) === null || !isTime(r.requestedAt) || !answer) return null;
    lastRequest = {
      id: r.id as number,
      requestedAt: r.requestedAt,
      contentVersion: isTime(r.contentVersion) ? r.contentVersion : null,
      manual: r.manual === true,
      answer,
    };
  }

  let lastEvent: StaticDeployStatus["lastEvent"] = null;
  if (value.lastEvent !== null && value.lastEvent !== undefined) {
    const e = value.lastEvent;
    if (!isObj(e) || num(e.id) === null || typeof e.outcome !== "string" || !OUTCOMES.has(e.outcome) || !isTime(e.requestedAt)) return null;
    lastEvent = {
      id: e.id as number,
      outcome: e.outcome as DeployEventOutcome,
      requestedAt: e.requestedAt,
      contentVersion: isTime(e.contentVersion) ? e.contentVersion : null,
      manual: e.manual === true,
      joinedId: num(e.joinedId),
      detail: str(e.detail),
    };
  }

  let runs: StaticDeployStatus["runs"] = null;
  if (value.runs !== null && value.runs !== undefined) {
    const r = value.runs;
    const answer = isObj(r) ? parseAnswer(r.answer) : null;
    if (!isObj(r) || !answer || !Array.isArray(r.items)) return null;
    runs = {
      checkedAt: isTime(r.checkedAt) ? r.checkedAt : null,
      refreshing: r.refreshing === true,
      answer,
      items: r.items.map(parseRun).filter((run): run is DeployRun => run !== null),
    };
  }

  return {
    configured: value.configured,
    tokenValid: value.tokenValid,
    repository: str(value.repository) ?? "",
    workflow: str(value.workflow) ?? "",
    contentVersion: isTime(value.contentVersion) ? value.contentVersion : null,
    lastRequest,
    lastEvent,
    runs,
  };
}

// ---- What the public website says -----------------------------------------------------------

export type PublicBuild = { cmsContent: boolean; contentVersion: string | null; builtAt: string | null };

export type PublicBuildResult =
  | { ok: true; build: PublicBuild }
  /** network: unreachable or refused by CORS (browsers do not tell them apart) */
  | { ok: false; reason: "network" | "timeout" | "http" | "invalid"; status?: number };

export function parsePublicBuild(value: unknown): PublicBuild | null {
  if (!isObj(value) || typeof value.cmsContent !== "boolean") return null;
  if (value.contentVersion !== null && !isTime(value.contentVersion)) return null;
  return {
    cmsContent: value.cmsContent,
    contentVersion: value.contentVersion as string | null,
    builtAt: isTime(value.builtAt) ? value.builtAt : null,
  };
}

/** Reads /cms-build.json of the public website (cross-origin, no cookies, never cached). */
export async function fetchPublicBuild(
  origin: string = STATIC_SITE_ORIGIN,
  options: { fetch?: typeof fetch; timeoutMs?: number; now?: number } = {},
): Promise<PublicBuildResult> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    const response = await doFetch(`${origin.replace(/\/+$/, "")}/cms-build.json?ts=${options.now ?? Date.now()}`, {
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, reason: "http", status: response.status };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { ok: false, reason: controller.signal.aborted ? "timeout" : "invalid" };
    }
    const build = parsePublicBuild(body);
    return build ? { ok: true, build } : { ok: false, reason: "invalid" };
  } catch {
    return { ok: false, reason: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

// ---- Summary for the screens ------------------------------------------------------------------

export type LiveState = "current" | "behind" | "unreachable";

export type DeployStep =
  | "done" // the website shows the latest publish
  | "not-installed" // the database migration is not applied
  | "status-error" // the status could not be read
  | "not-configured" // no GitHub token in Vault
  | "invalid-token"
  | "requested" // sent; GitHub has not answered, or accepted and the run is not listed yet
  | "no-run" // GitHub accepted, but no run appeared
  | "rejected" // GitHub refused (status + message)
  | "github-unreachable"
  | "queue-failed"
  | "rate-limited"
  | "queued" // the run waits for a runner or for the previous deployment
  | "running"
  | "run-failed"
  | "run-succeeded" // the run finished, yet the website does not show the publish (or cannot be checked)
  | "not-requested"; // behind, and nothing is on its way

export type StaticSiteSummary = {
  live: LiveState;
  /** CMS version the website shows (null: unreachable, or no CMS content). */
  liveVersion: string | null;
  step: DeployStep;
  run: DeployRun | null;
  answer: GithubAnswer | null;
  detail: string | null;
  requestedAt: string | null;
  /** The state should change soon: worth checking again. */
  inProgress: boolean;
  /** Offer "Update the website now". */
  canRequest: boolean;
};

const WAITING_RUN = new Set(["queued", "waiting", "requested", "pending"]);

export function summarizeStaticSite(input: {
  /** cms_site_state.content_changed_at */
  dbVersion: string | null;
  live: PublicBuildResult;
  deploy: StaticDeployStatus | "not-installed" | "error";
  now?: number;
}): StaticSiteSummary {
  const now = input.now ?? Date.now();
  const db = time(input.dbVersion);
  const liveVersion = input.live.ok && input.live.build.cmsContent ? input.live.build.contentVersion : null;
  const live: LiveState = !input.live.ok
    ? "unreachable"
    : !Number.isFinite(db) || (liveVersion !== null && time(liveVersion) >= db)
      ? "current"
      : "behind";

  const base = { live, liveVersion, run: null, answer: null, detail: null, requestedAt: null, inProgress: false, canRequest: false };
  const result = (step: DeployStep, extra: Partial<StaticSiteSummary> = {}): StaticSiteSummary => ({ ...base, step, ...extra });

  if (live === "current") return result("done");
  const deploy = input.deploy;
  if (deploy === "not-installed") return result("not-installed");
  if (deploy === "error") return result("status-error");
  if (!deploy.configured) return result("not-configured");
  if (!deploy.tokenValid) return result("invalid-token");

  // The newest run that reads the CMS after the latest publish
  const runs = deploy.runs?.answer.state === "accepted" ? deploy.runs.items : [];
  const including = runs
    .filter((run) => Number.isFinite(db) && time(run.createdAt) >= db - RUN_INCLUDES_EARLIER_MS)
    .sort((a, b) => time(b.createdAt) - time(a.createdAt))[0];
  if (including) {
    if (including.status === "completed") {
      return including.conclusion === "success"
        ? result("run-succeeded", { run: including, canRequest: true })
        : result("run-failed", { run: including, canRequest: true });
    }
    return result(including.status === "in_progress" ? "running" : WAITING_RUN.has(including.status) ? "queued" : "running", {
      run: including,
      inProgress: true,
    });
  }

  // The latest request, if it was made for this publish (or a later manual one)
  const event = deploy.lastEvent;
  const forThisPublish =
    event !== null && Number.isFinite(db) && (time(event.contentVersion) >= db || time(event.requestedAt) >= db);
  if (!event || !forThisPublish) return result("not-requested", { canRequest: true });

  const extra = { requestedAt: event.requestedAt, detail: event.detail };
  switch (event.outcome) {
    case "sent":
    case "joined": {
      const requestId = event.outcome === "sent" ? event.id : event.joinedId;
      const request = deploy.lastRequest && deploy.lastRequest.id === requestId ? deploy.lastRequest : null;
      const answer: GithubAnswer = request?.answer ?? { state: "unknown" };
      const requestedAt = request?.requestedAt ?? event.requestedAt;
      if (answer.state === "rejected") return result("rejected", { ...extra, answer, requestedAt, canRequest: true });
      if (answer.state === "failed") return result("github-unreachable", { ...extra, answer, requestedAt, canRequest: true });
      const checkedAt = time(deploy.runs?.checkedAt);
      const noRun =
        deploy.runs?.answer.state === "accepted" &&
        checkedAt - time(requestedAt) >= NO_RUN_AFTER_MS &&
        now - time(requestedAt) >= NO_RUN_AFTER_MS;
      if (noRun) return result("no-run", { ...extra, answer, requestedAt, canRequest: true });
      // Without news for half an hour (e.g. GitHub's runs cannot be read), stop waiting and allow a new request.
      const recent = now - time(requestedAt) < 30 * 60_000;
      return result("requested", { ...extra, answer, requestedAt, inProgress: recent, canRequest: !recent });
    }
    case "rate_limited":
      return result("rate-limited", { ...extra, canRequest: true });
    case "queue_failed":
      return result("queue-failed", { ...extra, canRequest: true });
    default:
      // not_configured / invalid_token at the time, fixed since: nothing was sent for this publish
      return result("not-requested", { canRequest: true });
  }
}
