/**
 * The part of `./types` that screens import. No zod here, so it stays out of browser bundles; `./types` re-exports
 * all of it, so server code is unchanged.
 */
export const REIMBURSEMENT_METHODS = ["bank_transfer", "payroll", "cash"] as const;
export const VEHICLE_TYPES = ["car", "motorcycle", "bicycle", "van", "electric_car"] as const;
export const DISTANCE_UNITS = ["km", "mi"] as const;
/** Reserved categories for computed lines. */
export const MILEAGE_CATEGORY = "mileage";
export const PER_DIEM_CATEGORY = "per_diem";
export const RECEIPT_ACCEPT = "application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp";
