/**
 * Static asset manifest for Prismux native seasonal & festival HiDPI WebP textures.
 *
 * Every URL uses a static literal `new URL("./assets/...", import.meta.url).href`
 * so Vite/Rolldown statically bundles and hashes each WebP asset into `dist/assets/`.
 */

import type { SeasonalPropKind } from "@prismux/appearance";

export type SeasonalFrameAssetId =
  | "winter-frost-tr"
  | "winter-frost-bl"
  | "winter-snow-mounds"
  | "winter-icicles"
  | "autumn-maple-pile"
  | "autumn-maple-corner-tr"
  | "autumn-maple-corner-bl"
  | "spring-sakura-pile"
  | "spring-sakura-corner-tr"
  | "spring-qingming-willow-tr"
  | "summer-dew-corner-tr"
  | "festival-cny-corner-tr"
  | "festival-halloween-corner-tr";

export const SEASONAL_FRAME_ASSETS: Readonly<Record<SeasonalFrameAssetId, string>> = {
  "winter-frost-tr": new URL("./assets/frames/winter-frost-tr.webp", import.meta.url).href,
  "winter-frost-bl": new URL("./assets/frames/winter-frost-bl.webp", import.meta.url).href,
  "winter-snow-mounds": new URL("./assets/frames/winter-snow-mounds.webp", import.meta.url).href,
  "winter-icicles": new URL("./assets/frames/winter-icicles.webp", import.meta.url).href,
  "autumn-maple-pile": new URL("./assets/frames/autumn-maple-pile.webp", import.meta.url).href,
  "autumn-maple-corner-tr": new URL("./assets/frames/autumn-maple-corner-tr.webp", import.meta.url)
    .href,
  "autumn-maple-corner-bl": new URL("./assets/frames/autumn-maple-corner-bl.webp", import.meta.url)
    .href,
  "spring-sakura-pile": new URL("./assets/frames/spring-sakura-pile.webp", import.meta.url).href,
  "spring-sakura-corner-tr": new URL(
    "./assets/frames/spring-sakura-corner-tr.webp",
    import.meta.url,
  ).href,
  "spring-qingming-willow-tr": new URL(
    "./assets/frames/spring-qingming-willow-tr.webp",
    import.meta.url,
  ).href,
  "summer-dew-corner-tr": new URL("./assets/frames/summer-dew-corner-tr.webp", import.meta.url)
    .href,
  "festival-cny-corner-tr": new URL("./assets/frames/festival-cny-corner-tr.webp", import.meta.url)
    .href,
  "festival-halloween-corner-tr": new URL(
    "./assets/frames/festival-halloween-corner-tr.webp",
    import.meta.url,
  ).href,
};

export const ALL_SEASONAL_FRAME_ASSET_IDS: readonly SeasonalFrameAssetId[] = [
  "winter-frost-tr",
  "winter-frost-bl",
  "winter-snow-mounds",
  "winter-icicles",
  "autumn-maple-pile",
  "autumn-maple-corner-tr",
  "autumn-maple-corner-bl",
  "spring-sakura-pile",
  "spring-sakura-corner-tr",
  "spring-qingming-willow-tr",
  "summer-dew-corner-tr",
  "festival-cny-corner-tr",
  "festival-halloween-corner-tr",
];

export const SEASONAL_PROP_ASSETS: Readonly<Record<SeasonalPropKind, string>> = {
  "spring-chime": new URL("./assets/props/spring-chime.webp", import.meta.url).href,
  "summer-watermelon": new URL("./assets/props/summer-watermelon.webp", import.meta.url).href,
  "autumn-leaves-pile": new URL("./assets/props/autumn-leaves-pile.webp", import.meta.url).href,
  "winter-snowman": new URL("./assets/props/winter-snowman.webp", import.meta.url).href,
  "spring-lantern": new URL("./assets/props/spring-lantern.webp", import.meta.url).href,
  "riddle-lantern": new URL("./assets/props/riddle-lantern.webp", import.meta.url).href,
  "qingming-kite": new URL("./assets/props/qingming-kite.webp", import.meta.url).href,
  "dragon-boat": new URL("./assets/props/dragon-boat.webp", import.meta.url).href,
  "qixi-bridge": new URL("./assets/props/qixi-bridge.webp", import.meta.url).href,
  "mid-autumn-moon": new URL("./assets/props/mid-autumn-moon.webp", import.meta.url).href,
  "chongyang-chrysanthemum": new URL("./assets/props/chongyang-chrysanthemum.webp", import.meta.url)
    .href,
  "new-year-popper": new URL("./assets/props/new-year-popper.webp", import.meta.url).href,
  "valentine-letter": new URL("./assets/props/valentine-letter.webp", import.meta.url).href,
  "easter-basket": new URL("./assets/props/easter-basket.webp", import.meta.url).href,
  "halloween-pumpkin": new URL("./assets/props/halloween-pumpkin.webp", import.meta.url).href,
  "christmas-tree": new URL("./assets/props/christmas-tree.webp", import.meta.url).href,
};

export const ALL_SEASONAL_PROP_KINDS: readonly SeasonalPropKind[] = [
  "spring-chime",
  "summer-watermelon",
  "autumn-leaves-pile",
  "winter-snowman",
  "spring-lantern",
  "riddle-lantern",
  "qingming-kite",
  "dragon-boat",
  "qixi-bridge",
  "mid-autumn-moon",
  "chongyang-chrysanthemum",
  "new-year-popper",
  "valentine-letter",
  "easter-basket",
  "halloween-pumpkin",
  "christmas-tree",
];

export function getSeasonalFrameAssetUrl(id: SeasonalFrameAssetId): string {
  return SEASONAL_FRAME_ASSETS[id];
}

export function getSeasonalPropAssetUrl(kind: SeasonalPropKind): string {
  return SEASONAL_PROP_ASSETS[kind];
}

interface CachedImageEntry {
  readonly image: HTMLImageElement;
  status: "loading" | "loaded" | "error";
  readonly waiters: Set<() => void>;
}

const imageCache = new Map<string, CachedImageEntry>();

/**
 * Loads and caches a decoded `HTMLImageElement` for Canvas2D compositing.
 * Returns the ready image immediately when cached, or `null` while loading / in SSR,
 * invoking `onReady` once the asset finishes decoding.
 */
export function loadSeasonalCanvasImage(
  url: string,
  onReady?: () => void,
): HTMLImageElement | null {
  if (typeof Image === "undefined") return null;

  const existing = imageCache.get(url);
  if (existing) {
    if (
      existing.status === "loaded" &&
      existing.image.naturalWidth > 0 &&
      existing.image.naturalHeight > 0
    ) {
      return existing.image;
    }
    if (existing.status === "loading" && onReady) {
      existing.waiters.add(onReady);
    }
    return null;
  }

  const image = new Image();
  image.decoding = "async";
  const entry: CachedImageEntry = {
    image,
    status: "loading",
    waiters: new Set(onReady ? [onReady] : []),
  };
  imageCache.set(url, entry);

  const flush = (nextStatus: "loaded" | "error") => {
    entry.status = nextStatus;
    const callbacks = Array.from(entry.waiters);
    entry.waiters.clear();
    if (nextStatus === "loaded") {
      for (const cb of callbacks) {
        cb();
      }
    }
  };

  image.onload = () => flush("loaded");
  image.onerror = () => flush("error");
  image.src = url;

  if (image.complete && image.naturalWidth > 0 && image.naturalHeight > 0) {
    entry.status = "loaded";
    entry.waiters.clear();
    return image;
  }
  return null;
}
