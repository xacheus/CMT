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
  makeni: "makeni",
  kalinku: "kalinku",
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
    name: "Matumbo Town — Great North Road",
    // The CMT-approved Matumbo destination is the town area ON the Great North
    // Road (T2), not the rural health centre and not the gazetteer village pin.
    // OSM node 309726252 is a vertex of the T2 through Matumbo town; OSRM
    // returns the road's own name ("Great North Road") for this point, and the
    // mapped buildings/shops line that street. Owner confirmation of the exact
    // pin (the Aaron Silomba MTN booth reference) is required in the admin map.
    category: "destination_town",
    scope: "inter_town",
    areaId: null,
    district: "Shiwa Ng'andu District",
    province: "Muchinga Province",
    lat: -10.9561586,
    lng: 32.0340567,
    source: "OSM node 309726252, a vertex of the T2 Great North Road through Matumbo town; OSRM nearest-road check returns 'Great North Road' 7 m from -10.95678, 32.03384; mapped buildings along the same street",
    sourceUrl: "https://www.openstreetmap.org/node/309726252",
    pinConfirmedByOwner: false,
    ownerConfirmationNote: "Owner reference: Matumbo town area around the Great North Road near the Aaron Silomba MTN booth (supplied screenshot). The booth is not in the public map data, so an administrator must confirm this pin visually (Admin → Map & operations → Confirm destination pin).",
    localNames: ["Matumbo Town", "Matumbo", "Matumbo Trading Centre", "Matumbo Town — Great North Road"],
  },
  {
    ...base,
    id: PLACE_IDS.lundazi,
    name: "Lundazi Town — Main Bus Station",
    // The official CMT Lundazi destination is the main bus station (OSM
    // "Lundazi Bus Terminal", a mapped public-transport platform), not the
    // town's arbitrary centre pin.
    category: "bus_station",
    scope: "inter_town",
    areaId: null,
    district: "Lundazi District",
    province: "Eastern Province",
    lat: -12.2977454,
    lng: 33.1693540,
    source: "OSM node 6026621602 'Lundazi Bus Terminal' (highway=bus_stop, public_transport=platform)",
    sourceUrl: "https://www.openstreetmap.org/node/6026621602",
    pinConfirmedByOwner: false,
    ownerConfirmationNote: "Mapped main bus terminal in Lundazi town. An administrator confirms the final pin visually in Admin → Map & operations → Confirm destination pin.",
    localNames: ["Lundazi Bus Station", "Lundazi Main Bus Station", "Lundazi Town", "Lundazi"],
  },
  {
    ...base,
    id: PLACE_IDS.makeni,
    name: "Makeni",
    category: "destination_town",
    scope: "inter_town",
    areaId: null,
    district: "Lusaka District",
    province: "Lusaka Province",
    lat: -15.4682764,
    lng: 28.2495649,
    source: "OSM node 1282600548 (place=suburb, Makeni, Lusaka)",
    sourceUrl: "https://www.openstreetmap.org/node/1282600548",
    localNames: ["Makeni", "Makeni Suburb"],
  },
  {
    ...base,
    id: PLACE_IDS.kalinku,
    name: "Kalinku",
    category: "destination_town",
    scope: "inter_town",
    areaId: null,
    district: "Chama District",
    province: "Muchinga Province",
    lat: -11.08596,
    lng: 33.09886,
    source: "Elevation Map topographic gazetteer, Kalinku, Chama, Zambia (-11.08596, 33.09886); field verification recommended",
    sourceUrl: "https://elevationmap.net/kalinku-chama-zm-1011166768",
    verifiedBy: "Public place listing",
    localNames: ["Kalinku", "Kalinku Village"],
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
  makeni: "chama-boma-makeni",
  kalinku: "chama-boma-kalinku",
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
    destination: { name: "Matumbo Town — Great North Road", lat: -10.9561586, lng: 32.0340567 },
    directions: ["chama_to_matumbo", "matumbo_to_chama"],
    bidirectional: true,
    pricingConfigId: "chama_matumbo",
    active: true,
    distanceKm: null,
    durationMinutes: null,
    routeSource: null,
    calculatedAt: null,
    lastError: null,
    note: "Matumbo Town — Great North Road, the owner-approved destination area on the T2. Road conditions can be difficult, especially in the rainy season. The K400 fare is fixed in both directions.",
  },
  {
    id: ROUTE_IDS.lundazi,
    name: "Chama Boma ↔ Lundazi",
    originPlaceId: PLACE_IDS.chamaBoma,
    destinationPlaceId: PLACE_IDS.lundazi,
    origin: { name: "Chama Boma Town Centre", lat: -11.2163888, lng: 33.1586173 },
    destination: { name: "Lundazi Town — Main Bus Station", lat: -12.2977454, lng: 33.1693540 },
    directions: ["chama_to_lundazi", "lundazi_to_chama"],
    bidirectional: true,
    pricingConfigId: "chama_lundazi",
    active: true,
    distanceKm: null,
    durationMinutes: null,
    routeSource: null,
    calculatedAt: null,
    lastError: null,
    note: "Lundazi Town — Main Bus Station is the official CMT pickup and destination point. The Chama–Lundazi road can be impassable after heavy rain. The K350 fare is fixed in both directions.",
  },
  {
    id: ROUTE_IDS.makeni,
    name: "Chama Boma ↔ Makeni",
    originPlaceId: PLACE_IDS.chamaBoma,
    destinationPlaceId: PLACE_IDS.makeni,
    origin: { name: "Chama Boma Town Centre", lat: -11.2163888, lng: 33.1586173 },
    destination: { name: "Makeni", lat: -15.4682764, lng: 28.2495649 },
    directions: ["chama_to_makeni", "makeni_to_chama"],
    bidirectional: true,
    pricingConfigId: "chama_makeni",
    active: true,
    distanceKm: null,
    durationMinutes: null,
    routeSource: null,
    calculatedAt: null,
    lastError: null,
    note: "Long-distance inter-town route. Route calculation must succeed before a fare is shown.",
  },
  {
    id: ROUTE_IDS.kalinku,
    name: "Chama Boma ↔ Kalinku",
    originPlaceId: PLACE_IDS.chamaBoma,
    destinationPlaceId: PLACE_IDS.kalinku,
    origin: { name: "Chama Boma Town Centre", lat: -11.2163888, lng: 33.1586173 },
    destination: { name: "Kalinku", lat: -11.08596, lng: 33.09886 },
    directions: ["chama_to_kalinku", "kalinku_to_chama"],
    bidirectional: true,
    pricingConfigId: "chama_kalinku",
    active: true,
    distanceKm: null,
    durationMinutes: null,
    routeSource: null,
    calculatedAt: null,
    lastError: null,
    note: "Short inter-town route within Chama District. Route calculation must succeed before a fare is shown.",
  },
];

/**
 * The owner-published fixed fares for the two inter-town routes, in both
 * directions (a direction is the same route reversed, never twice the price).
 * These are the baseline: an active `fixed_route_fares/{routeId}__{category}`
 * row in Firestore wins and an explicitly inactive row switches the fixed fare
 * off, but a deployment that has not been re-seeded must still charge the
 * published price instead of silently falling back to per-kilometre metering.
 */
export const DEFAULT_FIXED_FARES = [
  { routeId: ROUTE_IDS.matumbo, category: "car", amount: 400 },
  { routeId: ROUTE_IDS.matumbo, category: "moto", amount: 400 },
  { routeId: ROUTE_IDS.lundazi, category: "car", amount: 350 },
  { routeId: ROUTE_IDS.lundazi, category: "moto", amount: 350 },
];

export const PRICING_CONFIG_IDS = {
  local: "local_chama_boma",
  matumbo: "chama_matumbo",
  lundazi: "chama_lundazi",
  makeni: "chama_makeni",
  kalinku: "chama_kalinku",
  delivery: "parcel_delivery",
};

/**
 * Separately stored pricing configurations (one Firestore document each in
 * `pricing_rules`). These are administrator-configurable starting defaults,
 * NOT confirmed passenger prices. Every document keeps the per-category rate
 * map that Firestore rules validate, plus editable configuration metadata.
 */
/** Parcel surcharges charged on top of the courier distance price. All are
 *  administrator-configurable in the parcel-delivery pricing configuration;
 *  these are the starting defaults (light/small parcels add nothing). */
export const DEFAULT_DELIVERY_CHARGES = {
  // The default selections (light parcel, medium size) add nothing, so a
  // standard delivery prices exactly as before until the admin sets fees.
  weightFees: { light: 0, medium: 10, heavy: 30 },
  sizeFees: { small: 0, medium: 0, large: 25 },
  additionalStopFee: 30,
  remoteAreaSurcharge: 60,
  specialHandlingFee: 40,
};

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
  [PRICING_CONFIG_IDS.makeni]: {
    configId: PRICING_CONFIG_IDS.makeni,
    name: "Chama Boma ↔ Makeni",
    scope: "route",
    routeId: ROUTE_IDS.makeni,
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
  [PRICING_CONFIG_IDS.kalinku]: {
    configId: PRICING_CONFIG_IDS.kalinku,
    name: "Chama Boma ↔ Kalinku",
    scope: "route",
    routeId: ROUTE_IDS.kalinku,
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
    baseFare: DEFAULT_PRICING.delivery_moto.baseFare,
    minimumFare: DEFAULT_PRICING.delivery_moto.minimumFare,
    perKm: DEFAULT_PRICING.delivery_moto.perKm,
    perMinute: DEFAULT_PRICING.delivery_moto.perMinute,
    vehicleCategoryRates: { delivery: 1 },
    waitingPerMinute: DEFAULT_PRICING.delivery.waitingPerMinute,
    freeWaitingMinutes: DEFAULT_PRICING.delivery.freeWaitingMinutes,
    cancellationFee: DEFAULT_PRICING.delivery.cancellationFee,
    commissionRate: DEFAULT_PRICING.delivery.commissionRate,
    // Separate courier rates per vehicle — never the passenger ride prices.
    deliveryRates: {
      moto: { baseFee: DEFAULT_PRICING.delivery_moto.baseFare, perKm: DEFAULT_PRICING.delivery_moto.perKm, perMinute: DEFAULT_PRICING.delivery_moto.perMinute, minimumFee: DEFAULT_PRICING.delivery_moto.minimumFee },
      bicycle: { baseFee: DEFAULT_PRICING.delivery_bicycle.baseFare, perKm: DEFAULT_PRICING.delivery_bicycle.perKm, perMinute: DEFAULT_PRICING.delivery_bicycle.perMinute, minimumFee: DEFAULT_PRICING.delivery_bicycle.minimumFee },
    },
    deliveryCharges: { ...DEFAULT_DELIVERY_CHARGES },
    promotions: { active: false, type: "percent", value: 0, label: "" },
    active: true,
    currency: "ZMW",
  },
};
