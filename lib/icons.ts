import type { Metadata } from "next";
import { siteUrl } from "@/lib/site-url";

/**
 * The site's icons, declared once for every root layout (pages, language chooser, not-found page,
 * CMS) so every page names the same files. Absolute URLs on the public address; the files are in
 * public/ (made by `npm run brand` from assets-src/brand/), so their addresses never change.
 *   favicon.ico         16, 32 and 48 px in one file (browsers, Google Search)
 *   favicon-96x96.png   PNG favicon, a multiple of 48 px (Google Search)
 *   icon-192.png        app / browser icon
 *   apple-touch-icon    180 px for iOS home screens
 */
export const siteIcons: NonNullable<Metadata["icons"]> = {
  icon: [
    { url: `${siteUrl}/favicon.ico`, sizes: "16x16 32x32 48x48", type: "image/x-icon" },
    { url: `${siteUrl}/favicon-96x96.png`, sizes: "96x96", type: "image/png" },
    { url: `${siteUrl}/icon-192.png`, sizes: "192x192", type: "image/png" },
  ],
  apple: [{ url: `${siteUrl}/apple-touch-icon.png`, sizes: "180x180", type: "image/png" }],
};
