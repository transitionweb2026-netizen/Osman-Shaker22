"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateTime, relativeTime, type AdminLocale, type MessageKey } from "@/lib/cms/admin-i18n";
import {
  fetchPublicBuild,
  STATIC_SITE_ORIGIN,
  summarizeStaticSite,
  type PublicBuildResult,
  type StaticSiteSummary,
} from "@/lib/cms/static-deploy";
import type { CmsStore } from "@/lib/cms/store/types";
import { useAdmin, useStore } from "../AdminProvider";
import { Button, Card, Notice, Skeleton, type Tone } from "../ui";
import { useAsync } from "../useAsync";
import styles from "./screens.module.css";

/** The public (static) website. Its /cms-build.json is the only proof that a publish is live. */
export const staticSiteOrigin = (process.env.NEXT_PUBLIC_STATIC_SITE_URL || STATIC_SITE_ORIGIN).replace(/\/+$/, "");

/** While an update is on its way, check again this often (only while the page is visible). */
const POLL_MS = 10_000;

export type StaticSiteState = { summary: StaticSiteSummary; live: PublicBuildResult };

/**
 * The public website's own build information and the deployment status from the database.
 * `refresh` also asks GitHub for its latest runs (the Publishing screen; not the dashboard).
 */
export async function loadStaticSite(store: CmsStore, refresh: boolean): Promise<StaticSiteState> {
  const [dbVersion, live, deploy] = await Promise.all([
    store.contentVersion(),
    fetchPublicBuild(staticSiteOrigin),
    store.staticDeployStatus({ refresh }).catch(() => "error" as const),
  ]);
  return { summary: summarizeStaticSite({ dbVersion, live, deploy }), live };
}

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function liveLine(state: StaticSiteState, t: Translate, locale: AdminLocale): string {
  const { live } = state;
  if (!live.ok) {
    const reason =
      live.reason === "http"
        ? t("staticReasonHttp", { status: live.status ?? "?" })
        : t(live.reason === "timeout" ? "staticReasonTimeout" : live.reason === "invalid" ? "staticReasonInvalid" : "staticReasonNetwork");
    return t("staticUnreachable", { reason });
  }
  return live.build.cmsContent && live.build.contentVersion
    ? t("staticShows", { time: formatDateTime(locale, live.build.contentVersion) })
    : t("staticNoCms");
}

export function describeStep(summary: StaticSiteSummary, t: Translate, locale: AdminLocale): { tone: Tone; text: string } {
  const message = summary.answer?.message ?? summary.detail ?? "";
  switch (summary.step) {
    case "done":
      return { tone: "success", text: t("staticDone") };
    case "not-installed":
      return { tone: "neutral", text: t("staticNotInstalled") };
    case "status-error":
      return { tone: "warning", text: t("staticStatusError") };
    case "not-configured":
      return { tone: "warning", text: t("staticNotConfigured") };
    case "invalid-token":
      return { tone: "danger", text: t("staticInvalidToken") };
    case "requested":
      return { tone: "info", text: t("staticRequested", { time: relativeTime(locale, summary.requestedAt) }) };
    case "no-run":
      return { tone: "warning", text: t("staticNoRun", { time: relativeTime(locale, summary.requestedAt) }) };
    case "rejected":
      return { tone: "danger", text: t("staticRejected", { status: summary.answer?.status ?? "?", message }) };
    case "github-unreachable":
      return { tone: "danger", text: t("staticGithubUnreachable", { message }) };
    case "queue-failed":
      return { tone: "danger", text: t("staticQueueFailed", { message }) };
    case "rate-limited":
      return { tone: "warning", text: t("staticRateLimited") };
    case "queued":
      return { tone: "info", text: t("staticQueued") };
    case "running":
      return { tone: "info", text: t("staticRunning") };
    case "run-failed":
      return { tone: "danger", text: t("staticRunFailed", { conclusion: summary.run?.conclusion ?? "failure" }) };
    case "run-succeeded":
      return {
        tone: "warning",
        text: t(summary.live === "unreachable" ? "staticRunSucceededUnchecked" : "staticRunSucceeded"),
      };
    case "not-requested":
      return summary.live === "unreachable"
        ? { tone: "neutral", text: t("staticUnknown") }
        : { tone: "warning", text: t("staticNotRequested") };
  }
}

/** Publishing screen: is the public website up to date, and if not, where is the update? */
export function StaticSiteCard({ contentVersion }: { contentVersion: string | null }) {
  const { t, locale, toast } = useAdmin();
  const store = useStore();
  const [busy, setBusy] = useState(false);

  // Loads again when the published content changes (e.g. after "Publish all").
  const load = useCallback(() => loadStaticSite(store, true), [store, contentVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, error, reload } = useAsync(load);

  useEffect(() => {
    if (!data?.summary.inProgress) return;
    const check = () => {
      if (document.visibilityState === "visible") reload();
      else document.addEventListener("visibilitychange", check, { once: true });
    };
    const timer = window.setTimeout(check, POLL_MS);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [data, reload]);

  const request = async () => {
    setBusy(true);
    try {
      const { outcome, detail } = await store.requestStaticDeploy();
      if (outcome === "sent") toast(t("staticRequestSent"), "success");
      else if (outcome === "joined") toast(t("staticRequestJoined"), "info");
      else {
        const reason =
          outcome === "not_configured"
            ? t("staticNotConfigured")
            : outcome === "invalid_token"
              ? t("staticInvalidToken")
              : outcome === "rate_limited"
                ? t("staticRateLimited")
                : (detail ?? outcome);
        toast(t("staticRequestRefused", { reason }), "warning");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : t("errorGeneric"), "danger");
    } finally {
      setBusy(false);
      reload();
    }
  };

  const host = new URL(staticSiteOrigin).host;
  const described = data ? describeStep(data.summary, t, locale) : null;

  return (
    <Card
      title={`${t("staticTitle")} · ${host}`}
      actions={
        <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>
          {t("retry")}
        </Button>
      }
    >
      {!data || !described ? (
        error ? <Notice tone="danger">{error}</Notice> : <Skeleton lines={3} />
      ) : (
        <div className={styles.stack}>
          <p className={styles.muted}>{liveLine(data, t, locale)}</p>
          <Notice tone={described.tone}>{described.text}</Notice>
          {data.summary.run?.url && (
            <p>
              <a href={data.summary.run.url} target="_blank" rel="noopener noreferrer">
                {t("staticViewRun")}
              </a>
            </p>
          )}
          {data.summary.canRequest && (
            <div>
              <Button variant="primary" icon="publish" onClick={request} busy={busy}>
                {t("staticRequest")}
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
