/**
 * Verified baseline directory for CMT's initial operating area and two
 * inter-town routes.
 *
 * Every coordinate below comes from an identified public geographic source
 * (OpenStreetMap / Nominatim / public place listing) with its source ID kept
 * alongside the record. NOTHING here is a guessed coordinate, road distance,
 * travel time or confirmed fare: distances and durations are always obtained
 * from a live road-routing provider, and prices from administrator-approved
 * Firestore pricing documents.
 *
 * Chama Boma is the town centre (OSM node 2700186407). The 24 wards of Chama
 * District are deliberately NOT loaded as town locations. Matumbo and Lundazi
 * are separate inter-town destinations, never neighbourhoods of Chama Boma.
 */
import { CHAMA_TOWN, DEFAULT_LOCAL_RADIUS_KM } from "./geo.js";
import { DEFAULT_PRICING } from "./money.js";

export const VERIFIED_AREA = {
  id: "chama-boma",
  name: "Chama Boma Town Centre",
  district: "Chama District",
  province: "Muchinga Province",
  country: "ZM",
  scope: "town_centre",
  lat: CHAMA_TOWN.lat,
  lng: CHAMA_TOWN.lng,
  radiusKm: DEFAULT_LOCAL_RADIUS_KM,
  active: true,
  source: "OSM node 2700186407 / GeoNames 920901",
  sourceUrl: "https://www.openstreetmap.org/node/2700186407",
  verificationStatus: "verified",
  note: "Local operating area only. District wards are not active town locations.",
};

export const PLACE_IDS = {
  chamaBoma: "chama-boma-town-centre",
  hospital: "chama-district-hospital",
  healthCentre: "chama-hospital-affiliated-health-centre",
  council: "chama-town-council",
  matumbo: "matumbo",
  lundazi: "lundazi",
};

const base = {
  country: "ZM",
  active: true,
  verificationStatus: "verified",
  verifiedBy: "OSM",
};

export const VERIFIED_PLACES = [
  {
    ...base,
    id: PLACE_IDS.chamaBoma,
    name: "Chama Boma Town Centre",
    category: "town_centre",
    scope: "local",
    areaId: VERIFIED_AREA.id,
    district: "Chama District",
    lat: -11.2163888,
    lng: 33.1586173,
    source: "OSM node 2700186407 (place=town, wikidata Q1060403); GeoNames 920901 (-11.21303, 33.15210) within 700 m",
    sourceUrl: "https://www.openstreetmap.org/node/2700186407",
    localNames: ["Chama", "Chama Boma", "Boma", "Chama Town"],
  },
  {
    ...base,
    id: PLACE_IDS.hospital,
    name: "Chama District Hospital",
    category: "hospital",
    scope: "local",
    areaId: VERIFIED_AREA.id,
    district: "Chama District",
    lat: -11.2270129,
    lng: 33.1746802,
    source: "OSM way 358555778 (amenity=hospital, map centre)",
    sourceUrl: "https://www.openstreetmap.org/way/358555778",
    localNames: ["Chama Hospital", "District Hospital", "Hospital"],
  },
  {
    ...base,
    id: PLACE_IDS.healthCentre,
    name: "Chama Hospital Affiliated Health Centre",
    category: "clinic",
    scope: "local",
    areaId: VERIFIED_AREA.id,
    district: "Chama District",
    lat: -11.2127786,
    lng: 33.1565944,
    source: "OSM way 1003425637 (amenity=clinic, feature centre)",
    sourceUrl: "https://www.openstreetmap.org/way/1003425637",
    localNames: ["Health Centre", "Clinic", "Affiliated Health Centre"],
  },
  {
    ...base,
    id: PLACE_IDS.council,
    name: "Chama Town Council",
    category: "council",
    scope: "local",
    areaId: VERIFIED_AREA.id,
    district: "Chama District",
    lat: -11.21491,
    lng: 33.15491,
    source: "WorldPlaces / public place listing GPS coordinates (field verification recommended)",
    sourceUrl: "https://zambia.worldplaces.me/view-place/75460014-chama-town-council-muchinga-province.html",
    verifiedBy: "Public place listing",
    localNames: ["Town Council", "Council", "Chama Council"],
  },
  {
    ...base,
    id: PLACE_IDS.matumbo,
    name: "Matumbo",
    category: "destination_town",
    scope: "inter_town",
    areaId: null,
    district: "Shiwa Ng'andu District",
    province: "Muchinga Province",
    lat: -10.9606913,
    lng: 32.0315301,
    source: "OSM node 2450575383 (place=village); NGA gazetteer -10.966667, 32.016667",
    sourceUrl: "https://www.openstreetmap.org/node/2450575383",
    localNames: ["Matumbo Village", "Matumbo Junction"],
  },
  {
    ...base,
    id: PLACE_IDS.lundazi,
    name: "Lundazi",
    category: "destination_town",
    scope: "inter_town",
    areaId: null,
    district: "Lundazi District",
    province: "Eastern Province",
    lat: -12.2926748,
    lng: 33.1741743,
    source: "OSM node 268995924 (place=town)",
    sourceUrl: "https://www.openstreetmap.org/node/268995924",
    localNames: ["Lundazi Town", "Lundazi Boma"],
  },
];

/** Verified Chama Boma landmarks (the local subset of places). */
export const VERIFIED_LANDMARKS = VERIFIED_PLACES
  .filter((p) => p.scope === "local" && p.id !== PLACE_IDS.chamaBoma)
  .map((p) => ({
    id: `landmark-${p.id}`,
    placeId: p.id,
    name: p.name,
    category: p.category,
    lat: p.lat,
    lng: p.lng,
    active: true,
    verificationStatus: p.verificationStatus,
    source: p.source,
    sourceUrl: p.sourceUrl,
    verifiedBy: p.verifiedBy,
    localNames: p.localNames,
  }));

export const VERIFIED_ALIASES = VERIFIED_PLACES.flatMap((place) =>
  place.localNames.map((alias, index) => ({
    id: `${place.id}__${index}`,
    placeId: place.id,
    alias,
    normalizedAlias: alias.toLowerCase().trim(),
    scope: place.scope,
    active: true,
    source: place.source,
    isPrimary: index === 0,
  })),
);

export const ROUTE_IDS = {
  matumbo: "chama-boma-matumbo",
  lundazi: "chama-boma-lundazi",
};

/** Two searchable, bidirectional inter-town routes. No distances or times are
 *  stored here: they must come from a live road-routing calculation. */
export const VERIFIED_ROUTES = [
  {
    id: ROUTE_IDS.matumbo,
    name: "Chama Boma ↔ Matumbo",
    originPlaceId: PLACE_IDS.chamaBoma,
    destinationPlaceId: PLACE_IDS.matumbo,
    origin: { name: "Chama Boma Town Centre", lat: -11.2163888, lng: 33.1586173 },
    destination: { name: "Matumbo", lat: -10.9606913, lng: 32.0315301 },
    directions: ["chama_to_matumbo", "matumbo_to_chama"],
    bidirectional: true,
    pricingConfigId: "chama_matumbo",
    active: true,
    distanceKm: null,
    durationMinutes: null,
    routeSource: null,
    calculatedAt: null,
    lastError: null,
    note: "Road conditions can be difficult, especially in the rainy season. Route calculation must succeed before a fare is shown.",
  },
  {
    id: ROUTE_IDS.lundazi,
    name: "Chama Boma ↔ Lundazi",
    originPlaceId: PLACE_IDS.chamaBoma,
    destinationPlaceId: PLACE_IDS.lundazi,
    origin: { name: "Chama Boma Town Centre", lat: -11.2163888, lng: 33.1586173 },
    destination: { name: "Lundazi", lat: -12.2926748, lng: 33.1741743 },
    directions: ["chama_to_lundazi", "lundazi_to_chama"],
    bidirectional: true,
    pricingConfigId: "chama_lundazi",
    active: true,
    distanceKm: null,
    durationMinutes: null,
    routeSource: null,
    calculatedAt: null,
    lastError: null,
    note: "The Chama–Lundazi road can be impassable after heavy rain. Route calculation must succeed before a fare is shown.",
  },
];

export const PRICING_CONFIG_IDS = {
  local: "local_chama_boma",
  matumbo: "chama_matumbo",
  lundazi: "chama_lundazi",
  delivery: "parcel_delivery",
};

/**
 * Separately stored pricing configurations (one Firestore document each in
 * `pricing_rules`). These are administrator-configurable starting defaults,
 * NOT confirmed passenger prices. Every document keeps the per-category rate
 * map that Firestore rules validate, plus editable configuration metadata.
 */
export const PRICING_CONFIG_DEFAULTS = {
  [PRICING_CONFIG_IDS.local]: {
    configId: PRICING_CONFIG_IDS.local,
    name: "Local Chama Boma rides",
    scope: "local",
    routeId: null,
    baseFare: DEFAULT_PRICING.car.baseFare,
    minimumFare: DEFAULT_PRICING.car.minimumFare,
    perKm: DEFAULT_PRICING.car.perKm,
    perMinute: DEFAULT_PRICING.car.perMinute,
    vehicleCategoryRates: { car: 1, moto: 0.6, bicycle: 0.375 },
    waitingPerMinute: DEFAULT_PRICING.car.waitingPerMinute,
    freeWaitingMinutes: DEFAULT_PRICING.car.freeWaitingMinutes,
    cancellationFee: DEFAULT_PRICING.car.cancellationFee,
    commissionRate: DEFAULT_PRICING.car.commissionRate,
    promotions: { active: false, type: "percent", value: 0, label: "" },
    active: true,
    currency: "ZMW",
  },
  [PRICING_CONFIG_IDS.matumbo]: {
    configId: PRICING_CONFIG_IDS.matumbo,
    name: "Chama Boma ↔ Matumbo",
    scope: "route",
    routeId: ROUTE_IDS.matumbo,
    baseFare: DEFAULT_PRICING.car.baseFare,
    minimumFare: DEFAULT_PRICING.car.minimumFare,
    perKm: DEFAULT_PRICING.car.perKm,
    perMinute: DEFAULT_PRICING.car.perMinute,
    vehicleCategoryRates: { car: 1, moto: 0.6, bicycle: 0.5 },
    waitingPerMinute: DEFAULT_PRICING.car.waitingPerMinute,
    freeWaitingMinutes: DEFAULT_PRICING.car.freeWaitingMinutes,
    cancellationFee: DEFAULT_PRICING.car.cancellationFee,
    commissionRate: DEFAULT_PRICING.car.commissionRate,
    promotions: { active: false, type: "percent", value: 0, label: "" },
    active: true,
    currency: "ZMW",
  },
  [PRICING_CONFIG_IDS.lundazi]: {
    configId: PRICING_CONFIG_IDS.lundazi,
    name: "Chama Boma ↔ Lundazi",
    scope: "route",
    routeId: ROUTE_IDS.lundazi,
    baseFare: DEFAULT_PRICING.car.baseFare,
    minimumFare: DEFAULT_PRICING.car.minimumFare,
    perKm: DEFAULT_PRICING.car.perKm,
    perMinute: DEFAULT_PRICING.car.perMinute,
    vehicleCategoryRates: { car: 1, moto: 0.6, bicycle: 0.5 },
    waitingPerMinute: DEFAULT_PRICING.car.waitingPerMinute,
    freeWaitingMinutes: DEFAULT_PRICING.car.freeWaitingMinutes,
    cancellationFee: DEFAULT_PRICING.car.cancellationFee,
    commissionRate: DEFAULT_PRICING.car.commissionRate,
    promotions: { active: false, type: "percent", value: 0, label: "" },
    active: true,
    currency: "ZMW",
  },
  [PRICING_CONFIG_IDS.delivery]: {
    configId: PRICING_CONFIG_IDS.delivery,
    name: "Parcel delivery",
    scope: "delivery",
    routeId: null,
    baseFare: DEFAULT_PRICING.delivery.baseFare,
    minimumFare: DEFAULT_PRICING.delivery.minimumFare,
    perKm: DEFAULT_PRICING.delivery.perKm,
    perMinute: DEFAULT_PRICING.delivery.perMinute,
    vehicleCategoryRates: { delivery: 1 },
    waitingPerMinute: DEFAULT_PRICING.delivery.waitingPerMinute,
    freeWaitingMinutes: DEFAULT_PRICING.delivery.freeWaitingMinutes,
    cancellationFee: DEFAULT_PRICING.delivery.cancellationFee,
    commissionRate: DEFAULT_PRICING.delivery.commissionRate,
    promotions: { active: false, type: "percent", value: 0, label: "" },
    active: true,
    currency: "ZMW",
  },
};
