import type { MessageKey } from "@/lib/i18n";
import type { AccountKey, AccountSubtype, AccountType } from "./types";

/**
 * Default chart of accounts (pure). Names are i18n keys so the chart is seeded
 * in the org's language; the tax accounts are named after the org's tax
 * regime (GST for India, VAT for EU/UK, sales tax for the US).
 */

export interface ChartAccount {
  key: AccountKey;
  code: string;
  nameKey: MessageKey;
  type: AccountType;
  subtype: AccountSubtype;
}

export type TaxFlavour = "gst" | "vat" | "sales";

export function taxFlavour(regime: string | null | undefined): TaxFlavour {
  if (regime === "india_gst") return "gst";
  if (regime === "us_sales") return "sales";
  return "vat";
}

const TAX_PAYABLE: Record<TaxFlavour, MessageKey> = { gst: "books.acct.tax_payable_gst", vat: "books.acct.tax_payable_vat", sales: "books.acct.tax_payable_sales" };
const TAX_RECEIVABLE: Record<TaxFlavour, MessageKey> = { gst: "books.acct.tax_receivable_gst", vat: "books.acct.tax_receivable_vat", sales: "books.acct.tax_receivable_sales" };

export function defaultChart(regime?: string | null): ChartAccount[] {
  const f = taxFlavour(regime);
  return [
    { key: "bank", code: "1000", nameKey: "books.acct.bank", type: "asset", subtype: "bank" },
    { key: "clearing", code: "1010", nameKey: "books.acct.clearing", type: "asset", subtype: "bank" },
    { key: "cash_drawer", code: "1020", nameKey: "books.acct.cash_drawer", type: "asset", subtype: "bank" },
    { key: "ar", code: "1100", nameKey: "books.acct.ar", type: "asset", subtype: "receivable" },
    { key: "inventory", code: "1200", nameKey: "books.acct.inventory", type: "asset", subtype: "inventory" },
    { key: "tax_receivable", code: "1300", nameKey: TAX_RECEIVABLE[f], type: "asset", subtype: "tax_receivable" },
    { key: "accumulated_depreciation", code: "1590", nameKey: "books.acct.accumulated_depreciation", type: "asset", subtype: "other" },
    { key: "ap", code: "2000", nameKey: "books.acct.ap", type: "liability", subtype: "payable" },
    { key: "grni", code: "2050", nameKey: "books.acct.grni", type: "liability", subtype: "other" },
    { key: "tax_payable", code: "2100", nameKey: TAX_PAYABLE[f], type: "liability", subtype: "tax_payable" },
    { key: "gift_card_liability", code: "2200", nameKey: "books.acct.gift_card_liability", type: "liability", subtype: "gift_card_liability" },
    { key: "loyalty_liability", code: "2210", nameKey: "books.acct.loyalty_liability", type: "liability", subtype: "loyalty_liability" },
    { key: "payroll_payable", code: "2300", nameKey: "books.acct.payroll_payable", type: "liability", subtype: "payroll" },
    { key: "employee_payable", code: "2320", nameKey: "books.acct.employee_payable", type: "liability", subtype: "other" },
    { key: "deferred_revenue", code: "2400", nameKey: "books.acct.deferred_revenue", type: "liability", subtype: "deferred_revenue" },
    { key: "customer_deposits", code: "2410", nameKey: "books.acct.customer_deposits", type: "liability", subtype: "other" },
    { key: "deposits_held", code: "2420", nameKey: "books.acct.deposits_held", type: "liability", subtype: "other" },
    { key: "owner_payable", code: "2430", nameKey: "books.acct.owner_payable", type: "liability", subtype: "other" },
    { key: "equity", code: "3000", nameKey: "books.acct.equity", type: "equity", subtype: "other" },
    { key: "retained_earnings", code: "3900", nameKey: "books.acct.retained_earnings", type: "equity", subtype: "retained_earnings" },
    { key: "revenue", code: "4000", nameKey: "books.acct.revenue", type: "income", subtype: "revenue" },
    { key: "owner_distributions", code: "4050", nameKey: "books.acct.owner_distributions", type: "income", subtype: "other" },
    { key: "other_income", code: "4100", nameKey: "books.acct.other_income", type: "income", subtype: "other" },
    { key: "discounts", code: "4900", nameKey: "books.acct.discounts", type: "income", subtype: "other" },
    { key: "cogs", code: "5000", nameKey: "books.acct.cogs", type: "expense", subtype: "cogs" },
    { key: "purchases", code: "5100", nameKey: "books.acct.purchases", type: "expense", subtype: "other" },
    { key: "inventory_adjustment", code: "5200", nameKey: "books.acct.inventory_adjustment", type: "expense", subtype: "other" },
    { key: "exp_general", code: "6000", nameKey: "books.acct.exp_general", type: "expense", subtype: "other" },
    { key: "exp_materials", code: "6100", nameKey: "books.acct.exp_materials", type: "expense", subtype: "other" },
    { key: "exp_subcontractor", code: "6110", nameKey: "books.acct.exp_subcontractor", type: "expense", subtype: "other" },
    { key: "exp_travel", code: "6200", nameKey: "books.acct.exp_travel", type: "expense", subtype: "other" },
    { key: "exp_fuel", code: "6210", nameKey: "books.acct.exp_fuel", type: "expense", subtype: "other" },
    { key: "exp_equipment", code: "6300", nameKey: "books.acct.exp_equipment", type: "expense", subtype: "other" },
    { key: "exp_software", code: "6400", nameKey: "books.acct.exp_software", type: "expense", subtype: "other" },
    { key: "exp_marketing", code: "6500", nameKey: "books.acct.exp_marketing", type: "expense", subtype: "other" },
    { key: "exp_meals", code: "6600", nameKey: "books.acct.exp_meals", type: "expense", subtype: "other" },
    { key: "exp_fees", code: "6700", nameKey: "books.acct.exp_fees", type: "expense", subtype: "other" },
    { key: "payroll_expense", code: "6800", nameKey: "books.acct.payroll_expense", type: "expense", subtype: "payroll" },
    { key: "exp_depreciation", code: "6850", nameKey: "books.acct.exp_depreciation", type: "expense", subtype: "other" },
    { key: "promotions", code: "6900", nameKey: "books.acct.promotions", type: "expense", subtype: "other" },
    { key: "cash_over_short", code: "6950", nameKey: "books.acct.cash_over_short", type: "expense", subtype: "other" },
    { key: "fx_gain_loss", code: "7000", nameKey: "books.acct.fx_gain_loss", type: "expense", subtype: "fx_gain_loss" },
    { key: "rounding", code: "7100", nameKey: "books.acct.rounding", type: "expense", subtype: "rounding" },
  ];
}

/** Expense category (src/lib/finance/expenses.ts) → account role. Unknown categories land in general expenses. */
export function expenseAccountKey(category: string | null | undefined): AccountKey {
  switch ((category ?? "").toLowerCase()) {
    case "materials": return "exp_materials";
    case "subcontractor": return "exp_subcontractor";
    case "travel": return "exp_travel";
    case "fuel": return "exp_fuel";
    case "equipment": return "exp_equipment";
    case "software": return "exp_software";
    case "marketing": return "exp_marketing";
    case "meals": return "exp_meals";
    case "fees": return "exp_fees";
    case "purchases": return "purchases";
    default: return "exp_general";
  }
}
