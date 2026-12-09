/**
 * The logo's mark (public/images/logo-mark.webp, made by `npm run brand` from
 * assets-src/brand/logo.webp). Decorative: the link around it carries the name.
 * `idPrefix` is accepted for older call sites and no longer needed.
 */
export function BrandMark({ size = 40 }: { idPrefix?: string; size?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a small static file, the same in the static export
    <img src="/images/logo-mark.webp" width={size} height={size} alt="" aria-hidden="true" decoding="async" />
  );
}
