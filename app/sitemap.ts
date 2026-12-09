import type { MetadataRoute } from "next";
import { getSitemapSources } from "@/lib/content";
import { siteUrl } from "@/lib/site-url";
import { sitemapEntries } from "@/lib/sitemap";

export const dynamic = "force-static";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return sitemapEntries({ siteUrl, ...(await getSitemapSources()) });
}
