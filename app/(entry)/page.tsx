import type { Metadata } from "next";
import { LanguageGate } from "@/components/layout/LanguageGate";
import { ogImages } from "@/content/media";
import { siteContent } from "@/content/site";
import { LOCALE_STORAGE_KEY, defaultLocale, localeSettings, locales } from "@/lib/i18n";
import { localeHref } from "@/lib/routes";

const title = `${siteContent.name.en} | ${siteContent.name.ar}`;
const description = `${siteContent.description.en} ${siteContent.description.ar}`;
// The bare domain is the address people share most. Without its own sharing card, WhatsApp and
// Facebook show the site icon as a small thumbnail instead of the large image of the homepages.
const shareImage = { url: ogImages[defaultLocale], alt: title };

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    type: "website",
    url: "/",
    siteName: title,
    title,
    description,
    locale: localeSettings[defaultLocale].ogLocale,
    alternateLocale: locales.filter((l) => l !== defaultLocale).map((l) => localeSettings[l].ogLocale),
    images: [{ url: shareImage.url, width: 1200, height: 630, type: "image/jpeg", alt: shareImage.alt }],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: [{ url: shareImage.url, alt: shareImage.alt }],
  },
  alternates: {
    canonical: "/",
    languages: {
      ...Object.fromEntries(locales.map((l) => [l, localeHref(l)])),
      // Same as the localized homepages (lib/seo.ts): this chooser itself is noindex.
      "x-default": localeHref("en"),
    },
  },
  // A redirecting language chooser — the localized homepages are the pages to index.
  robots: { index: false, follow: true },
};

/*
 * Static, server-free language selection: a saved choice wins, otherwise the
 * browser's first preferred language, otherwise the default. Runs before the
 * page paints. Without JavaScript the bilingual chooser below is shown.
 */
const redirectScript = `(function(){var s=${JSON.stringify(locales)},l;try{l=localStorage.getItem(${JSON.stringify(
  LOCALE_STORAGE_KEY,
)})}catch(e){}if(s.indexOf(l)<0){var p=((navigator.languages&&navigator.languages[0])||navigator.language||"").toLowerCase().slice(0,2);l=s.indexOf(p)<0?${JSON.stringify(
  defaultLocale,
)}:p}location.replace("/"+l+"/"+location.hash)})();`;

export default function EntryPage() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: redirectScript }} />
      <LanguageGate
        message={{
          en: "Please choose your language.",
          ar: "يُرجى اختيار اللغة.",
        }}
      />
    </>
  );
}
