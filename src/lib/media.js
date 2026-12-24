// Pure Cloudinary display-URL helpers (no Firebase/browser dependency).

/**
 * Display-sized Cloudinary URL. Idempotent: if the URL already carries a
 * width transformation, replace it instead of stacking a second chain (which
 * would make the browser fetch the original at full size and re-transform it).
 */
export const optimized = (url, w = 800) => {
  if (!url) return "";
  const transform = `w_${w},q_auto,f_auto`;
  return url.replace(/\/upload\/([^/]+)/, (_, segment) =>
    /^w_\d+(?:,[a-z]+_[^/]+)*$/.test(segment)
      ? `/upload/${transform}`
      : `/upload/${transform}/${segment}`);
};

/** Smaller images in low-data mode; normal displays stay crisp at 800px. */
export const imageWidth = (lowData) => (lowData ? 360 : 800);
