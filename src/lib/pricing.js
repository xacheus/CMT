/**
 * CMT pricing engine.
 *
 * Passenger fare (metered):
 *   Fare = Base fare
 *        + (billable road distance × price per km)
 *        + (journey time × price per minute, when configured)
 *        + demand adjustment (only when the configured multiplier ≠ 1)
 *        + additional-stop charges
 *   subject to the configured minimum fare, then any promotion.
 * Fixed route fares (e.g. Chama Boma ↔ Matumbo, Chama Boma ↔ Lundazi)
 * replace the metered calculation entirely — per-km, demand and stop
 * charges never alter a fixed fare.
 *
 * Parcel delivery is priced separately (quoteDelivery): courier base fee
 * for the chosen vehicle (motorcycle or bicycle) + road distance × that
 * vehicle's courier rate + parcel charges (weight/size/stops/remote/
 * special handling). Passenger ride rates are never reused for delivery.
 *
 * Pure functions only. Firestore rules mirror these calculations so a
 * browser cannot substitute its own fare; a quote is never produced
 * without a real road distance (provider-calculated or administrator-
 * verified) — no straight-line distance or invented journey time is ever
 * turned into a price. Quotes carry an expiry; booking re-quotes against
 * the approved prices stored server-side and refuses a changed price.
 */
import { DEFAULT_PRICING } from "./money.js";
import { DEFAULT_DELIVERY_CHARGES, DEFAULT_FIXED_FARES, PRICING_CONFIG_DEFAULTS } from "./locationData.js";

const money = (n) => +Number(n || 0).toFixed(2);
const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

export const RIDE_CATEGORIES = ["car", "moto", "bicycle"];
export const INTER_TOWN_CATEGORIES = ["car", "moto"];
export const DELIVERY_VEHICLES = ["moto", "bicycle"];
export const QUOTE_TTL_MS = 15 * 60 * 1000;

/** Effective per-category rates from a pricing configuration document. */
export function configCategoryPrice(config, category) {
  const fallback = DEFAULT_PRICING[category] || DEFAULT_PRICING.car;
  const meta = config?.config || config || {};
  const multiplier = num(meta.vehicleCategoryRates?.[category], 1);
  // Saved category maps are authoritative (they are what the rules validate).
  const saved = config?.[category];
  if (saved && Number.isFinite(Number(saved.baseFare))) {
    return {
      ...fallback,
      ...saved,
      additionalStopFee: num(saved.additionalStopFee, fallback.additionalStopFee || 0),
      demandMultiplier: num(saved.demandMultiplier, fallback.demandMultiplier ?? 1),
      avgSpeedKmh: num(saved.avgSpeedKmh, fallback.avgSpeedKmh || 30),
    };
  }
  // Courier vehicle rates live in the delivery configuration metadata and
  // are independent of every passenger ride rate.
  const courier = category === "delivery_moto" ? meta.deliveryRates?.moto
    : category === "delivery_bicycle" ? meta.deliveryRates?.bicycle : null;
  if (courier) {
    return {
      ...fallback,
      baseFare: money(num(courier.baseFee ?? courier.baseFare, fallback.baseFare)),
      perKm: money(num(courier.perKm, fallback.perKm)),
      perMinute: money(num(courier.perMinute, fallback.perMinute)),
      minimumFare: money(num(courier.minimumFee ?? courier.minimumFare, fallback.minimumFare)),
      additionalStopFee: num(meta.deliveryCharges?.additionalStopFee, fallback.additionalStopFee || 0),
      demandMultiplier: num(meta.demandMultiplier, fallback.demandMultiplier ?? 1),
      avgSpeedKmh: num(meta.avgSpeedKmh, fallback.avgSpeedKmh || 30),
    };
  }
  return {
    baseFare: money(num(meta.baseFare, fallback.baseFare) * multiplier),
    perKm: money(num(meta.perKm, fallback.perKm) * multiplier),
    perMinute: money(num(meta.perMinute, fallback.perMinute) * multiplier),
    minimumFare: money(num(meta.minimumFare, fallback.minimumFare) * multiplier),
    waitingPerMinute: money(num(meta.waitingPerMinute, fallback.waitingPerMinute)),
    freeWaitingMinutes: num(meta.freeWaitingMinutes, fallback.freeWaitingMinutes),
    cancellationFee: money(num(meta.cancellationFee, fallback.cancellationFee) * multiplier),
    commissionRate: num(meta.commissionRate, fallback.commissionRate),
    additionalStopFee: money(num(meta.additionalStopFee, fallback.additionalStopFee || 0) * multiplier),
    demandMultiplier: num(meta.demandMultiplier, fallback.demandMultiplier ?? 1),
    avgSpeedKmh: num(meta.avgSpeedKmh, fallback.avgSpeedKmh || 30),
  };
}

/** Administrator-configured parcel surcharges, merged over the defaults. */
export function deliveryChargesOf(pricingRule) {
  const saved = pricingRule?.config?.deliveryCharges || pricingRule?.deliveryCharges || {};
  return {
    weightFees: { ...DEFAULT_DELIVERY_CHARGES.weightFees, ...(saved.weightFees || {}) },
    sizeFees: { ...DEFAULT_DELIVERY_CHARGES.sizeFees, ...(saved.sizeFees || {}) },
    additionalStopFee: num(saved.additionalStopFee, DEFAULT_DELIVERY_CHARGES.additionalStopFee),
    remoteAreaSurcharge: num(saved.remoteAreaSurcharge, DEFAULT_DELIVERY_CHARGES.remoteAreaSurcharge),
    specialHandlingFee: num(saved.specialHandlingFee, DEFAULT_DELIVERY_CHARGES.specialHandlingFee),
  };
}

/** Convert editable configuration metadata into the Firestore pricing_rules
 *  document (per-category rate maps + metadata + promotions). The courier
 *  vehicle maps (delivery_moto / delivery_bicycle) are built from the
 *  deliveryRates metadata so rules can validate each vehicle separately. */
export function buildPricingRuleDoc(config) {
  const meta = { ...PRICING_CONFIG_DEFAULTS[config.configId], ...config };
  const categories = {};
  for (const category of ["car", "moto", "bicycle", "delivery", "delivery_moto", "delivery_bicycle"]) {
    const fallback = DEFAULT_PRICING[category] || DEFAULT_PRICING.car;
    const courierKey = category === "delivery_moto" ? "moto" : category === "delivery_bicycle" ? "bicycle" : null;
    const courier = courierKey ? meta.deliveryRates?.[courierKey] : null;
    const multiplier = courier ? 1 : num(meta.vehicleCategoryRates?.[category], 1);
    const base = courier ? {
      baseFare: num(courier.baseFee ?? courier.baseFare, fallback.baseFare),
      perKm: num(courier.perKm, fallback.perKm),
      perMinute: num(courier.perMinute, fallback.perMinute),
      minimumFare: num(courier.minimumFee ?? courier.minimumFare, fallback.minimumFare),
    } : {
      baseFare: num(meta.baseFare, fallback.baseFare) * multiplier,
      perKm: num(meta.perKm, fallback.perKm) * multiplier,
      perMinute: num(meta.perMinute, fallback.perMinute) * multiplier,
      minimumFare: num(meta.minimumFare, fallback.minimumFare) * multiplier,
    };
    categories[category] = {
      baseFare: money(base.baseFare),
      perKm: money(base.perKm),
      perMinute: money(base.perMinute),
      minimumFare: money(base.minimumFare),
      waitingPerMinute: money(num(meta.waitingPerMinute, fallback.waitingPerMinute)),
      freeWaitingMinutes: num(meta.freeWaitingMinutes, fallback.freeWaitingMinutes),
      cancellationFee: money(num(meta.cancellationFee, fallback.cancellationFee) * (courier ? 1 : multiplier)),
      commissionRate: num(meta.commissionRate, fallback.commissionRate),
      additionalStopFee: money(num(
        courier ? meta.deliveryCharges?.additionalStopFee : meta.additionalStopFee,
        fallback.additionalStopFee || 0) * (courier ? 1 : multiplier)),
      demandMultiplier: num(meta.demandMultiplier, fallback.demandMultiplier ?? 1),
      avgSpeedKmh: num(meta.avgSpeedKmh, fallback.avgSpeedKmh || 30),
    };
  }
  return {
    ...categories,
    config: meta,
    configId: meta.configId,
    name: meta.name,
    scope: meta.scope,
    routeId: meta.routeId || null,
    currency: meta.currency || "ZMW",
    active: meta.active !== false,
    promotions: meta.promotions || { active: false, type: "percent", value: 0, label: "" },
  };
}

export function activeFixedFare(fixedFares, routeId, category) {
  const row = (fixedFares || []).find((f) => f.routeId === routeId && f.category === category && f.active !== false && Number(f.amount) > 0);
  return row ? { ...row, amount: money(row.amount) } : null;
}

/** The owner-published fixed fare for a route/category, if one is defined. */
export function fixedFareBaseline(routeId, category) {
  const row = DEFAULT_FIXED_FARES.find((f) => f.routeId === routeId && f.category === category);
  return row ? { ...row, active: true, baseline: true, amount: money(row.amount) } : null;
}

/**
 * The fixed fare CMT must charge for this route and vehicle.
 *
 * - an active stored row wins — that is how an administrator edits the price;
 * - a stored row that is explicitly inactive or priced at zero means the
 *   administrator chose metered pricing, so no fallback is applied;
 * - when no row exists at all (a fresh deployment, or before the seed has been
 *   re-run) the owner-published baseline applies instead of per-kilometre
 *   metering, so a published fare is never silently replaced by a metered one.
 */
export function approvedFixedFare(fixedFares, routeId, category) {
  if (!routeId) return null;
  const rows = (fixedFares || []).filter((f) => f.routeId === routeId && f.category === category);
  const active = rows.find((f) => f.active !== false && Number(f.amount) > 0);
  if (active) return { ...active, amount: money(active.amount) };
  if (rows.length) return null;
  return fixedFareBaseline(routeId, category);
}

export function applyPromotion(amount, promotion) {
  if (!promotion || promotion.active === false) return 0;
  const value = Math.max(0, num(promotion.value, 0));
  const discount = promotion.type === "fixed" ? value : promotion.type === "percent" ? money(amount * Math.min(100, value) / 100) : 0;
  return money(Math.min(amount, Math.max(0, discount)));
}

/**
 * Resolve the billable kilometres and minutes for a quote. Kilometres are
 * always the route's own road distance. Minutes come from the provider for
 * automatic routes; for an administrator-verified distance without a
 * measured time they are transparently estimated from the configured
 * average speed and flagged (`durationEstimated`) — never presented as a
 * carrier-calculated journey time.
 */
function resolveDistanceTime(route, price) {
  if (!route || route.routeUnavailable || !Number.isFinite(Number(route.distanceKm)) || Number(route.distanceKm) <= 0) return null;
  const km = money(Number(route.distanceKm));
  if (Number.isFinite(Number(route.durationMinutes)) && Number(route.durationMinutes) > 0) {
    return {
      km,
      mins: Math.max(5, Math.round(Number(route.durationMinutes)), Math.ceil(km * 0.5)),
      durationEstimated: false,
    };
  }
  if (route.distanceSource === "admin_verified") {
    const speed = Math.max(5, num(price.avgSpeedKmh, 30));
    return { km, mins: Math.max(5, Math.ceil((km / speed) * 60)), durationEstimated: true };
  }
  return null;
}

function finishQuote({ km, mins, durationEstimated, price, pricingRule, fixed, extrasTotal, parcelCharges, deliveryVehicle, route, additionalStops, demandMultiplier, now }) {
  const distanceCharge = money(price.perKm * km);
  const timeCharge = money(price.perMinute * mins);
  const subtotal = money(price.baseFare + distanceCharge + timeCharge);
  const demandAdjustment = fixed ? 0 : money(subtotal * (demandMultiplier - 1));
  const meteredBeforeMinimum = money(subtotal + demandAdjustment);
  const metered = Math.max(price.minimumFare, meteredBeforeMinimum);
  const minimumAdjustment = fixed ? 0 : money(metered - meteredBeforeMinimum);
  const beforeDiscount = money((fixed ?? metered) + extrasTotal);
  const promo = pricingRule?.promotions?.active ? pricingRule.promotions : null;
  const discountAmount = applyPromotion(beforeDiscount, promo);
  const amount = money(Math.max(0, beforeDiscount - discountAmount));
  const commission = money(amount * price.commissionRate);
  return {
    km,
    mins,
    amount,
    commission,
    metered: money(metered + extrasTotal),
    fixedFareAmount: fixed,
    discountAmount,
    pricingRuleId: pricingRule?.configId || "default",
    promotionLabel: promo?.label || (promo ? `${promo.value}${promo.type === "fixed" ? " ZMW" : "%"} discount` : ""),
    fees: {
      waitingPerMinute: price.waitingPerMinute,
      freeWaitingMinutes: price.freeWaitingMinutes,
      cancellation: price.cancellationFee,
    },
    breakdown: {
      baseFare: money(price.baseFare),
      distanceKm: km,
      perKm: money(price.perKm),
      distanceCharge,
      durationMinutes: mins,
      durationEstimated: Boolean(durationEstimated),
      perMinute: money(price.perMinute),
      timeCharge,
      subtotal,
      demandMultiplier,
      demandAdjustment,
      minimumFare: money(price.minimumFare),
      minimumAdjustment,
      additionalStops: additionalStops || 0,
      extraCharges: money(extrasTotal),
      ...(parcelCharges ? { parcelCharges } : {}),
      ...(deliveryVehicle ? { deliveryVehicle } : {}),
      fixedFareAmount: fixed,
      discountAmount,
      total: amount,
    },
    distanceSource: route?.distanceSource || "automatic",
    provider: route?.provider || null,
    routeProfile: route?.profile || null,
    verifiedRouteId: route?.verifiedRouteId || null,
    quotedAt: now,
    quoteExpiresAt: now + QUOTE_TTL_MS,
    estimated: true,
  };
}

/**
 * Passenger fare estimate / final quote from approved pricing rules and a
 * real road route (automatic or administrator-verified). Returns null when
 * no usable road distance exists, so the UI cannot show a made-up price.
 * Fixed fares bypass the metered formula entirely, including demand and
 * additional-stop charges.
 */
export function quoteJourney({ from, to, route, category, pricingRule, fixedFare = null, additionalStops = 0, demandMultiplier = null, now = Date.now() }) {
  if (!from || !to || !route) return null;
  const price = configCategoryPrice(pricingRule, category);
  const resolved = resolveDistanceTime(route, price);
  if (!resolved) return null;
  const fixed = fixedFare && Number(fixedFare.amount) > 0 ? money(fixedFare.amount) : null;
  const stops = fixed ? 0 : Math.max(0, Math.floor(num(additionalStops, 0)));
  const demand = fixed ? 1 : Math.max(0, demandMultiplier == null ? num(price.demandMultiplier, 1) : num(demandMultiplier, 1));
  return finishQuote({
    ...resolved,
    price, pricingRule, fixed,
    extrasTotal: stops * num(price.additionalStopFee, 0),
    additionalStops: stops,
    demandMultiplier: demand,
    route, now,
  });
}

/**
 * Motorcycle/bicycle parcel-delivery price, quoted before the customer
 * confirms. Uses only the courier rates and parcel charges configured in
 * the parcel-delivery pricing configuration — never passenger ride prices.
 */
export function quoteDelivery({ from, to, route, pricingRule, vehicle = "moto", parcel = {}, now = Date.now() }) {
  if (!from || !to || !route) return null;
  const vehicleKey = vehicle === "bicycle" ? "delivery_bicycle" : "delivery_moto";
  const price = configCategoryPrice(pricingRule, vehicleKey);
  const resolved = resolveDistanceTime(route, price);
  if (!resolved) return null;
  const charges = deliveryChargesOf(pricingRule);
  const weightCategory = ["light", "medium", "heavy"].includes(parcel.weightCategory) ? parcel.weightCategory : "light";
  const sizeCategory = ["small", "medium", "large"].includes(parcel.size) ? parcel.size : "medium";
  const stops = Math.max(0, Math.floor(num(parcel.additionalStops, 0)));
  const parcelCharges = {
    weightCategory,
    weightFee: money(num(charges.weightFees?.[weightCategory], 0)),
    sizeCategory,
    sizeFee: money(num(charges.sizeFees?.[sizeCategory], 0)),
    additionalStops: stops,
    stopFees: money(stops * charges.additionalStopFee),
    remoteArea: Boolean(parcel.remoteArea),
    remoteAreaSurcharge: parcel.remoteArea ? money(charges.remoteAreaSurcharge) : 0,
    specialHandling: Boolean(parcel.specialHandling),
    specialHandlingFee: parcel.specialHandling ? money(charges.specialHandlingFee) : 0,
  };
  parcelCharges.total = money(parcelCharges.weightFee + parcelCharges.sizeFee + parcelCharges.stopFees
    + parcelCharges.remoteAreaSurcharge + parcelCharges.specialHandlingFee);
  return {
    ...finishQuote({
      ...resolved,
      price, pricingRule, fixed: null,
      extrasTotal: parcelCharges.total,
      parcelCharges,
      deliveryVehicle: vehicle === "bicycle" ? "bicycle" : "moto",
      additionalStops: stops,
      demandMultiplier: Math.max(0, num(price.demandMultiplier, 1)),
      route, now,
    }),
    deliveryVehicle: vehicle === "bicycle" ? "bicycle" : "moto",
    parcelCharges,
  };
}
