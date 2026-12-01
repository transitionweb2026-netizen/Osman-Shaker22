/**
 * Public origin of the website, used for canonical URLs, Open Graph and the sitemap.
 *
 * `NEXT_PUBLIC_SITE_URL` wins (set it to the final domain, e.g. on Hostinger).
 * On Vercel without it, the project's production address that Vercel provides
 * is used, so sharing previews work before the domain exists. Elsewhere the
 * reserved `example.com` domain is an obvious placeholder.
 */
const vercelProduction =
  process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;

export const siteUrl = (
  process.env.NEXT_PUBLIC_SITE_URL || (vercelProduction ? `https://${vercelProduction}` : "https://example.com")
).replace(/\/+$/, "");

/**
 * Search engines are asked not to index the site until launch, because it still
 * contains placeholder content. Set `NEXT_PUBLIC_ALLOW_INDEXING=true` for the
 * production build once real content and the domain are in place.
 */
export const allowIndexing = process.env.NEXT_PUBLIC_ALLOW_INDEXING === "true";
