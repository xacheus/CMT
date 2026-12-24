/**
 * CMT pricing engine for the four separate configuration groups:
 *   local_chama_boma, chama_matumbo, chama_lundazi, parcel_delivery.
 *
 * Pure functions only. Firestore rules mirror these calculations so a browser
 * cannot substitute its own fare. A quote is never produced without a real
 * road route (distance + duration from the routing provider): no straight-line
 * distance or invented journey time is ever turned into a price.
 */
import { DEFAULT_PRICING, haversineKm } from "./money.js";
import { PRICING_CONFIG_DEFAULTS } from "./locationData.js";

const money = (n) => +Number(n || 0).toFixed(2);
const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

export const RIDE_CATEGORIES = ["car", "moto", "bicycle"];
export const INTER_TOWN_CATEGORIES = ["car", "moto"];

/** Effective per-category rates from a pricing configuration document. */
export function configCategoryPrice(config, category) {
  const fallback = DEFAULT_PRICING[category] || DEFAULT_PRICING.car;
  const meta = config?.config || config || {};
  const multiplier = num(meta.vehicleCategoryRates?.[category], 1);
  // Saved category maps are authoritative (they are what the rules validate).
  const saved = config?.[category];
  if (saved && Number.isFinite(Number(saved.baseFare))) {
    return { ...fallback, ...saved };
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
  };
}

/** Convert editable configuration metadata into the Firestore pricing_rules
 *  document (per-category rate maps + metadata + promotions). */
export function buildPricingRuleDoc(config) {
  const meta = { ...PRICING_CONFIG_DEFAULTS[config.configId], ...config };
  const categories = {};
  for (const category of ["car", "moto", "bicycle", "delivery"]) {
    const multiplier = num(meta.vehicleCategoryRates?.[category], 1);
    const base = DEFAULT_PRICING[category] || DEFAULT_PRICING.car;
    categories[category] = {
      baseFare: money(num(meta.baseFare, base.baseFare) * multiplier),
      perKm: money(num(meta.perKm, base.perKm) * multiplier),
      perMinute: money(num(meta.perMinute, base.perMinute) * multiplier),
      minimumFare: money(num(meta.minimumFare, base.minimumFare) * multiplier),
      waitingPerMinute: money(num(meta.waitingPerMinute, base.waitingPerMinute)),
      freeWaitingMinutes: num(meta.freeWaitingMinutes, base.freeWaitingMinutes),
      cancellationFee: money(num(meta.cancellationFee, base.cancellationFee) * multiplier),
      commissionRate: num(meta.commissionRate, base.commissionRate),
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

export function applyPromotion(amount, promotion) {
  if (!promotion || promotion.active === false) return 0;
  const value = Math.max(0, num(promotion.value, 0));
  const discount = promotion.type === "fixed" ? value : promotion.type === "percent" ? money(amount * Math.min(100, value) / 100) : 0;
  return money(Math.min(amount, Math.max(0, discount)));
}

/**
 * Fare estimate / final quote from approved pricing rules and a real road route.
 * Returns null when no calculated road route exists, so the UI cannot show a
 * made-up price or let the passenger confirm a booking without one.
 */
export function quoteJourney({ from, to, route, category, pricingRule, fixedFare = null, averageKmh = 30 }) {
  if (!from || !to || !route || route.routeUnavailable
    || !Number.isFinite(Number(route.distanceKm)) || !Number.isFinite(Number(route.durationMinutes))) return null;
  const direct = haversineKm(from, to);
  const km = money(Math.max(Number(route.distanceKm), direct));
  const mins = Math.max(5, Math.round(Number(route.durationMinutes)), Math.ceil(km * 0.5));
  const price = configCategoryPrice(pricingRule, category);
  const metered = money(Math.max(price.minimumFare, price.baseFare + price.perKm * km + price.perMinute * mins));
  const fixed = fixedFare && Number(fixedFare.amount) > 0 ? money(fixedFare.amount) : null;
  const beforeDiscount = fixed ?? metered;
  const promo = pricingRule?.promotions?.active ? pricingRule.promotions : null;
  const discountAmount = applyPromotion(beforeDiscount, promo);
  const amount = money(Math.max(0, beforeDiscount - discountAmount));
  const commission = money(amount * price.commissionRate);
  return {
    km,
    mins,
    amount,
    commission,
    metered,
    fixedFareAmount: fixed,
    discountAmount,
    pricingRuleId: pricingRule?.configId || "default",
    promotionLabel: promo?.label || (promo ? `${promo.value}${promo.type === "fixed" ? " ZMW" : "%"} discount` : ""),
    fees: {
      waitingPerMinute: price.waitingPerMinute,
      freeWaitingMinutes: price.freeWaitingMinutes,
      cancellation: price.cancellationFee,
    },
    estimated: true,
  };
}
