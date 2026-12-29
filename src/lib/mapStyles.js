/**
 * CMT map presentation: one MapLibre renderer, three view modes.
 *
 *   road      — OpenFreeMap vector tiles (OpenStreetMap data, OpenMapTiles
 *               schema): the road map with road names, settlements, buildings
 *               and landmarks. This is the existing CMT map style and it is
 *               unchanged.
 *   satellite — real satellite/aerial raster imagery only.
 *   hybrid    — the same satellite raster *with* OpenStreetMap road names,
 *               settlement labels, boundaries and road lines drawn on top.
 *
 * How hybrid works without a second renderer: the satellite raster is inserted
 * underneath the existing OpenFreeMap vector style, then the vector layers that
 * would hide the imagery (background, land/water fills, land use, building
 * footprints, extrusions) are switched off while line + symbol layers (roads,
 * road names, place labels, boundaries) stay visible. Nothing is a screenshot
 * and nothing is drawn or guessed by CMT: imagery comes from a tile provider
 * and labels come from the same OpenStreetMap data as the road map.
 *
 * Provider notes and licensing are documented in SATELLITE_PROVIDERS and in
 * docs/SATELLITE_IMAGERY.md. The provider can be switched entirely by build
 * configuration (VITE_SATELLITE_PROVIDER / VITE_SATELLITE_TILES) so a licensed
 * provider can be adopted without touching component code.
 */

const env = (typeof import.meta !== "undefined" && import.meta.env) || {};

const clean = (value) => String(value || "").trim().replace(/^["']|["']$/g, "");

/** The existing CMT road style (OpenFreeMap / OpenMapTiles / OpenStreetMap). */
export const ROAD_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/**
 * Satellite imagery providers that can be served as raster tiles to MapLibre.
 *
 * Each entry carries its attribution and the licence position in plain words,
 * because the two things that must never happen here are a fake satellite map
 * and an unlicensed one. `requiresCommercialLicence` marks providers whose
 * public endpoints are intended for development/attribution use and whose
 * production commercial use must be covered by the owner's own agreement.
 */
export const SATELLITE_PROVIDERS = {
  esri_world_imagery: {
    id: "esri_world_imagery",
    label: "Esri World Imagery",
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    tileSize: 256,
    maxzoom: 19,
    attribution: 'Imagery © <a href="https://www.esri.com/" target="_blank" rel="noreferrer">Esri</a>, Vantor, Earthstar Geographics and the GIS User Community',
    licence: "Esri World Imagery via the public ArcGIS REST tile endpoint. Attribution is rendered on the map. Esri's terms require the owner to hold an Esri/ArcGIS licence for commercial production use of these tiles.",
    requiresCommercialLicence: true,
    notes: "Global aerial/satellite coverage with building-level detail in Zambia. Default provider so the satellite view works out of the box; the owner must confirm commercial licensing (see docs/SATELLITE_IMAGERY.md).",
  },
  eox_sentinel2_cloudless: {
    id: "eox_sentinel2_cloudless",
    label: "Sentinel-2 cloudless (EOX)",
    tiles: ["https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"],
    tileSize: 256,
    maxzoom: 14,
    attribution: 'Sentinel-2 cloudless by <a href="https://s2maps.eu" target="_blank" rel="noreferrer">EOX IT Services GmbH</a> (contains modified Copernicus Sentinel data 2020)',
    licence: "Openly published Copernicus Sentinel-2 mosaic (CC BY 4.0 attribution as published by EOX). Free to use with attribution, but its 10 m resolution is a regional view — it does not show individual buildings.",
    requiresCommercialLicence: false,
    notes: "Fully open fallback. Lower resolution than commercial imagery, so it is a regional satellite view rather than a street-level one.",
  },
};

/** Provider chosen at build time; defaults to the higher-resolution imagery. */
export const SATELLITE_PROVIDER_ID = clean(env.VITE_SATELLITE_PROVIDER) || "esri_world_imagery";

export function satelliteProvider(providerId = SATELLITE_PROVIDER_ID, overrides = {}) {
  const base = SATELLITE_PROVIDERS[providerId] || SATELLITE_PROVIDERS.esri_world_imagery;
  const customTiles = clean(env.VITE_SATELLITE_TILES) || overrides.tiles || "";
  const tiles = customTiles ? customTiles.split(",").map((t) => t.trim()).filter(Boolean) : base.tiles;
  return {
    ...base,
    tiles,
    attribution: clean(env.VITE_SATELLITE_ATTRIBUTION) || overrides.attribution || base.attribution,
    maxzoom: Number(clean(env.VITE_SATELLITE_MAXZOOM) || overrides.maxzoom || base.maxzoom) || base.maxzoom,
    custom: Boolean(customTiles),
  };
}

/** The raster source + layer MapLibre needs for the satellite underlay. */
export const SATELLITE_SOURCE_ID = "cmt-satellite";
export const SATELLITE_LAYER_ID = "cmt-satellite-imagery";

export function satelliteMapLibreObjects(provider = satelliteProvider()) {
  return {
    source: {
      type: "raster",
      tiles: provider.tiles,
      tileSize: provider.tileSize || 256,
      maxzoom: provider.maxzoom || 19,
      attribution: provider.attribution,
    },
    layer: {
      id: SATELLITE_LAYER_ID,
      type: "raster",
      source: SATELLITE_SOURCE_ID,
      paint: { "raster-opacity": 1, "raster-fade-duration": 220 },
      layout: { visibility: "none" },
    },
  };
}

/** Customer-facing view options. Nothing here is a provider name. */
export const MAP_MODES = [
  { id: "road", label: "Map", hint: "Road map with names" },
  { id: "satellite", label: "Satellite", hint: "Satellite imagery" },
  { id: "hybrid", label: "Hybrid", hint: "Satellite with road names" },
];

export const DEFAULT_MAP_MODE = "road";
export const MAP_MODE_STORAGE_KEY = "cmt.mapMode";

export const normalizeMapMode = (value) => (MAP_MODES.some((m) => m.id === value) ? value : DEFAULT_MAP_MODE);

const HIDDEN_IN_HYBRID = new Set(["background", "fill", "fill-extrusion", "raster", "hillshade", "heatmap", "circle"]);
const CMT_LAYER_PREFIX = "cmt-";

/**
 * Which style layers must be hidden for a mode.
 *
 * Only CMT's own layers (route line, satellite raster, etc.) are left alone;
 * every other layer comes from the loaded style, so this keeps working if the
 * road style itself is upgraded.
 */
export function layersToHide(mode, layers = []) {
  const normalized = normalizeMapMode(mode);
  const out = [];
  for (const layer of layers || []) {
    if (!layer || typeof layer.id !== "string") continue;
    if (layer.id.startsWith(CMT_LAYER_PREFIX)) continue;
    if (normalized === "road") continue;
    if (normalized === "satellite") { out.push(layer.id); continue; }
    // Hybrid: keep roads, boundaries and every label; hide what covers imagery.
    if (HIDDEN_IN_HYBRID.has(layer.type)) out.push(layer.id);
  }
  return out;
}

/** Amendment to the running map for a mode: which style layers show, and
 *  whether the satellite raster is on. Pure, so it is unit-tested. */
export function applyModePlan(mode, layers = []) {
  const normalized = normalizeMapMode(mode);
  return {
    mode: normalized,
    hiddenLayerIds: layersToHide(normalized, layers),
    satelliteVisible: normalized !== "road",
  };
}

/**
 * True when the configured satellite provider's public endpoint is known to
 * need a commercial licence. The admin UI shows this; the passenger UI only
 * shows the attribution MapLibre renders (provider policy) and no branding.
 */
export function satelliteLicenceNotice(provider = satelliteProvider()) {
  return provider.requiresCommercialLicence
    ? `${provider.label}: attribution is shown on the map. Commercial production use must be covered by the owner's provider licence — see docs/SATELLITE_IMAGERY.md.`
    : `${provider.label}: ${provider.licence}`;
}
