import type { MetadataRoute } from "next";
import { locales, type Locale } from "./i18n";
import { localeHref, pageRoutes } from "./routes";

export type SitemapSources = {
  /** Public origin, without a final slash. */
  siteUrl: string;
  /** Pages (route keys) whose SEO settings hide them from search engines (`seo.noindex`). */
  noindex: ReadonlySet<string>;
  /** When the published CMS content last changed (`cms_site_state`); no `lastmod` when unknown. */
  lastModified: Date | null;
};

/**
 * Every built page in every language, with its hreflang alternates. x-default is the
 * English page, as in the pages' own tags (lib/seo.ts). A page hidden from search
 * engines in its SEO settings is left out, in both languages.
 */
export function sitemapEntries({ siteUrl, noindex, lastModified }: SitemapSources): MetadataRoute.Sitemap {
  return pageRoutes
    .filter((page) => !noindex.has(page.key))
    .flatMap(({ path }) => {
      const url = (locale: Locale) => `${siteUrl}${localeHref(locale, path)}`;
      const languages = { ...Object.fromEntries(locales.map((locale) => [locale, url(locale)])), "x-default": url("en") };
      return locales.map((locale) => ({
        url: url(locale),
        ...(lastModified ? { lastModified } : {}),
        alternates: { languages },
        changeFrequency: "monthly" as const,
        priority: path ? 0.8 : 1,
      }));
    });
}
