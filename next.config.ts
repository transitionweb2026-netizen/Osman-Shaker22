import type { NextConfig } from "next";

/**
 * Two builds come from this code:
 *
 * - `npm run build` (Vercel): a Next.js server. Pages are prerendered and cached,
 *   and re-rendered as soon as content is published in the CMS (lib/cms/published.ts,
 *   app/api/revalidate). It also serves the CMS at /admin.
 * - `npm run build:export` (scripts/build-static-export.mjs, the only place that sets
 *   STATIC_EXPORT=1): the public website as static files in out/, for Hostinger. That
 *   script takes the CMS and the server-only routes out of the build and pulls the
 *   published CMS content first.
 */
const staticExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = {
  ...(staticExport ? { output: "export" as const } : {}),
  turbopack: {
    // Pin the project root: a parent folder contains another package.json/lockfile,
    // which would otherwise be detected as the workspace root.
    root: __dirname,
  },
  // Keep the `/en/`, `/ar/` URL style of the original static site
  // (in the static export every page is a folder with an index.html).
  trailingSlash: true,
  images: {
    // Responsive variants come from `npm run images` (bundled photos), `npm run cms:sync`
    // (CMS uploads in the static export) and the `/cms-media` route (CMS uploads on the
    // server), rendered by `components/media/MediaImage.tsx`.
    unoptimized: true,
  },
  experimental: {
    // A single bilingual 404 page, since the app has two root layouts.
    globalNotFound: true,
  },
  // A static export has no server to send headers: on Hostinger the same headers come
  // from the .htaccess that scripts/build-static-export.mjs writes into out/.
  ...(staticExport
    ? {}
    : {
        async headers() {
          return [
            {
              source: "/:path*",
              headers: [
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                // Pages may only be framed by this site (the CMS preview); protects /admin/ from clickjacking.
                { key: "X-Frame-Options", value: "SAMEORIGIN" },
                // The server build (Vercel: CMS + preview copy of the pages) is never indexed, whatever
                // NEXT_PUBLIC_ALLOW_INDEXING says; only the static export is the public website (lib/site-url.ts).
                { key: "X-Robots-Tag", value: "noindex, nofollow" },
              ],
            },
          ];
        },
      }),
};

export default nextConfig;
