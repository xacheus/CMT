/**
 * Pure CMT domain constants and formatting helpers.
 *
 * Deliberately free of any database import: the public landing page renders
 * service categories before any backend SDK is needed, so importing this
 * module must never pull the records SDK into the first paint.
 */

export const CATEGORIES = [
  { id: "car", label: "CMT Car", desc: "Cars & taxis", icon: "car" },
  { id: "moto", label: "CMT Moto", desc: "Motorbikes", icon: "bike" },
  { id: "bicycle", label: "CMT Bicycle", desc: "Bicycles", icon: "bicycle" },
  { id: "delivery", label: "CMT Delivery", desc: "Parcels & goods", icon: "package" },
];
export const BOOKING_STATUSES = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress", "completed", "cancelled"];
export const DELIVERY_STATUSES = ["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit", "delivered", "cancelled"];
export const PAYMENT_STATUSES = ["pending", "under_review", "approved", "rejected", "refunded", "cancelled"];
export const VERIFICATION_STATUSES = ["pending", "under_review", "approved", "rejected", "suspended", "deactivated"];
export const PAYMENT_METHODS = ["cash", "mtn_momo", "airtel_money", "zamtel_money", "bank_transfer", "cmt_wallet"];

export const DEFAULT_PAYMENT_SETTINGS = {
  currency: "ZMW", methods: ["cash", "mtn_momo", "airtel_money", "zamtel_money", "cmt_wallet"],
  instructions: { mtn_momo: "", airtel_money: "", zamtel_money: "", bank_transfer: "", cash: "Pay the driver in cash at the end of your trip. An administrator confirms the payment.", cmt_wallet: "Taken from your CMT wallet balance once an administrator approves the payment." },
  requireProof: false, requireReference: true,
};

export const fmtZMW = (n) => `K ${Number(n || 0).toFixed(2)}`;
