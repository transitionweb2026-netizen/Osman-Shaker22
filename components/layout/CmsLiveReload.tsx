"use client";

import { useEffect } from "react";

const INTERVAL_MS = 4000;

/**
 * Development only (`npm run dev`): reloads the page when newer CMS content is published.
 * The local server reads the published content live (lib/cms/published.ts); nothing else
 * pulls it in the background.
 *
 * Next's hot reload usually refreshes open pages by itself, but its connection does not
 * always survive the computer sleeping, so an old tab would keep showing old content.
 * This asks /cms-build.json instead: every few seconds while the tab is visible, and as soon
 * as the tab is shown again.
 */
export function CmsLiveReload({ version }: { version: string | null }) {
  useEffect(() => {
    let active = true;

    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        // No `cache: "no-store"`: the browser would then send `Cache-Control: no-cache`, which makes
        // `next dev` skip its cache and read the whole published content from Supabase on every
        // check. `?ts=` alone keeps the browser from reusing an earlier answer.
        const response = await fetch(`/cms-build.json?ts=${Date.now()}`);
        if (!response.ok) return;
        const latest = ((await response.json()) as { contentVersion?: string | null }).contentVersion ?? null;
        if (!active || !latest || latest === version) return;
        // Reload once per new version, so a page that still differs after reloading cannot loop.
        const key = `cms-live-reload:${latest}`;
        try {
          if (sessionStorage.getItem(key)) return;
          sessionStorage.setItem(key, "1");
        } catch {
          // Storage unavailable: reloading once is still safe.
        }
        window.location.reload();
      } catch {
        // Dev server restarting or offline: try again at the next check.
      }
    };

    const timer = window.setInterval(check, INTERVAL_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [version]);

  return null;
}
