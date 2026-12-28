import type { Area } from "@/lib/auth/roles";
import type { FieldDef } from "@/lib/records/types";
import { creditedSql, outstandingSql } from "@/lib/money/credits";

/**
 * Report datasets: the only tables, columns and expressions the report
 * compiler may ever emit. Field keys are looked up here; user input never
 * becomes an identifier. Client-safe (no DB imports) so the builder UI can
 * render the catalogue from the same definitions.
 */

export type FieldKind = "dimension" | "measure" | "date";
export const AGGREGATIONS = ["count", "sum", "avg", "min", "max", "count_distinct"] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];
export const DATE_BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];

export interface DatasetField {
  key: string;
  label: string;
  kind: FieldKind;
  /** SQL expression (whitelisted literal). Omitted for JSON fields, which are built from `jsonKey`. */
  column?: string;
  /** records only: key inside `data` JSON (validated snake_case from the type definition). */
  jsonKey?: string;
  /** How to render numeric measures. */
  format?: "money" | "number" | "minutes" | "percent";
  /** Aggregations allowed on this field (dimensions default to count_distinct only). */
  aggregations?: readonly Aggregation[];
}

export interface Dataset {
  key: string;
  label: string;
  description: string;
  /** FROM clause (tables/aliases are literals from this file). */
  from: string;
  /** Table whose existence is probed before running. */
  table: string;
  /** Column holding the org data id. */
  scopeColumn: string;
  area: Area;
  fields: DatasetField[];
  /** Default date field key for relative-range filters and buckets. */
  defaultDate: string;
  /** Extra WHERE fragment (literal). */
  where?: string;
  /** Soft-delete column to exclude. */
  deletedColumn?: string;
  /** Currency column (for money formatting hints). */
  currencyColumn?: string;
}

const MEASURE: readonly Aggregation[] = ["sum", "avg", "min", "max", "count", "count_distinct"];
const money = (key: string, label: string, column = key): DatasetField => ({ key, label, kind: "measure", column, format: "money", aggregations: MEASURE });
const num = (key: string, label: string, column = key, format: DatasetField["format"] = "number"): DatasetField => ({ key, label, kind: "measure", column, format, aggregations: MEASURE });
const dim = (key: string, label: string, column = key): DatasetField => ({ key, label, kind: "dimension", column, aggregations: ["count", "count_distinct"] });
const date = (key: string, label: string, column = key): DatasetField => ({ key, label, kind: "date", column, aggregations: ["count", "count_distinct", "min", "max"] });

export const STATIC_DATASETS: Record<string, Dataset> = {
  contacts: {
    key: "contacts", label: "Contacts", description: "CRM contacts by lifecycle, company and owner.", from: "crm_contacts", table: "crm_contacts", scopeColumn: "user_id", area: "crm",
    deletedColumn: "deleted_at", defaultDate: "created_at",
    fields: [dim("id", "Contact"), dim("full_name", "Name"), dim("email", "Email"), dim("company", "Company"), dim("role", "Role"), dim("lifecycle", "Lifecycle"), money("deal_value", "Deal value"), date("created_at", "Created"), date("last_contact", "Last contact"), date("updated_at", "Updated")],
  },
  leads: {
    key: "leads", label: "Leads", description: "Captured site leads and their follow-up status.", from: "site_leads", table: "site_leads", scopeColumn: "user_id", area: "leads", defaultDate: "created_at",
    fields: [dim("id", "Lead"), dim("site_id", "Site"), dim("status", "Status", "COALESCE(status, 'new')"), date("created_at", "Captured"), date("sent_at", "Replied"), date("enriched_at", "Enriched"), date("follow_up_at", "Follow-up")],
  },
  quotes: {
    key: "quotes", label: "Quotes", description: "Quotes by status, contact and value.", from: "quotes", table: "quotes", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Quote"), dim("number", "Number"), dim("status", "Status"), dim("contact_id", "Contact"), dim("currency", "Currency"), money("subtotal_minor", "Subtotal"), money("tax_minor", "Tax"), money("total_minor", "Total"), date("created_at", "Created"), date("sent_at", "Sent"), date("accepted_at", "Accepted"), date("valid_until", "Valid until")],
  },
  invoices: {
    key: "invoices", label: "Invoices", description: "Invoices issued, paid and outstanding.", from: "invoices", table: "invoices", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Invoice"), dim("number", "Number"), dim("status", "Status"), dim("contact_id", "Contact"), dim("currency", "Currency"), money("subtotal_minor", "Subtotal"), money("tax_minor", "Tax"), money("total_minor", "Total"), money("paid_minor", "Paid"), money("credited_minor", "Credited", creditedSql()), money("outstanding_minor", "Outstanding", outstandingSql()), date("created_at", "Created"), date("sent_at", "Sent"), date("due_at", "Due"), date("paid_at", "Paid at")],
  },
  orders: {
    key: "orders", label: "Orders", description: "Storefront orders by status, customer and value.", from: "orders", table: "orders", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Order"), dim("number", "Number"), dim("status", "Status"), dim("customer_email", "Customer email"), dim("customer_name", "Customer"), dim("contact_id", "Contact"), dim("invoice_id", "Invoice"), dim("currency", "Currency"), money("subtotal_minor", "Subtotal"), money("tax_minor", "Tax"), money("shipping_minor", "Shipping"), money("total_minor", "Total"), date("created_at", "Created"), date("paid_at", "Paid at"), date("fulfilled_at", "Fulfilled at"), date("cancelled_at", "Cancelled at")],
  },
  shipments: {
    key: "shipments", label: "Shipments", description: "Shipments by carrier, service and delivery status.", from: "shipments", table: "shipments", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Shipment"), dim("order_id", "Order"), dim("status", "Status"), dim("carrier", "Carrier"), dim("service", "Service"), dim("tracking_number", "Tracking number"), dim("currency", "Currency"), money("rate_minor", "Label cost"), num("weight_grams", "Weight (g)"), date("created_at", "Created"), date("purchased_at", "Label purchased"), date("delivered_at", "Delivered")],
  },
  return_requests: {
    key: "return_requests", label: "Returns", description: "Customer return requests by status, resolution and refund value.", from: "return_requests", table: "return_requests", scopeColumn: "user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "Return"), dim("order_id", "Order"), dim("contact_id", "Contact"), dim("status", "Status"), dim("resolution", "Resolution"), money("refund_minor", "Refund"), date("created_at", "Requested"), date("updated_at", "Updated")],
  },
  membership_plans: {
    key: "membership_plans", label: "Membership plans", description: "Recurring plans by price, interval and visibility.", from: "membership_plans", table: "membership_plans", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Plan"), dim("slug", "Link name"), dim("name", "Name"), dim("interval", "Interval"), dim("visibility", "Visibility"), dim("active", "Active", "active::text"), dim("currency", "Currency"), money("amount_minor", "Price"), money("setup_fee_minor", "Setup fee"), num("trial_days", "Trial days", "trial_days", "number"), num("max_members", "Max members", "max_members", "number"), date("created_at", "Created")],
  },
  customer_subscriptions: {
    key: "customer_subscriptions", label: "Customer subscriptions", description: "Memberships by plan, status and renewal date.", from: "customer_subscriptions", table: "customer_subscriptions", scopeColumn: "user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "Subscription"), dim("plan_id", "Plan"), dim("contact_id", "Contact"), dim("status", "Status"), dim("cancel_at_period_end", "Ending", "cancel_at_period_end::text"), num("quantity", "Quantity", "quantity", "number"), num("failed_attempts", "Failed attempts", "failed_attempts", "number"), date("created_at", "Joined"), date("start_at", "Started"), date("trial_ends_at", "Trial ends"), date("next_charge_at", "Next charge"), date("current_period_end", "Period ends"), date("cancelled_at", "Ended")],
  },
  reputation_reviews: {
    key: "reputation_reviews", label: "Reviews", description: "Customer reviews by source, rating and reply status.", from: "reputation_reviews", table: "reputation_reviews", scopeColumn: "user_id", area: "crm", defaultDate: "reviewed_at",
    fields: [dim("id", "Review"), dim("source_id", "Source"), dim("source_kind", "Source kind"), dim("state", "State"), dim("reply_status", "Reply"), dim("contact_id", "Contact"), num("rating", "Rating"), date("reviewed_at", "Reviewed"), date("reply_posted_at", "Answered"), date("created_at", "Collected")],
  },
  deposits: {
    key: "deposits", label: "Deposits", description: "Customer deposits by status: held, applied, refunded and kept.", from: "deposits", table: "deposits", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Deposit"), dim("contact_id", "Contact"), dim("source_kind", "Source"), dim("status", "Status"), dim("currency", "Currency"), dim("refundable", "Refundable", "refundable::text"), money("amount_minor", "Amount"), money("applied_minor", "Applied"), money("refunded_minor", "Refunded"), money("forfeited_minor", "Kept"), date("paid_at", "Paid"), date("created_at", "Requested")],
  },
  payment_refunds: {
    key: "payment_refunds", label: "Refunds", description: "Refunds sent through payment accounts, by status and where they were made.", from: "payment_refunds", table: "payment_refunds", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Refund"), dim("provider", "Provider"), dim("source_kind", "For"), dim("invoice_id", "Invoice"), dim("origin", "Made in"), dim("status", "Status"), dim("currency", "Currency"), money("amount_minor", "Amount"), date("created_at", "Date")],
  },
  payment_disputes: {
    key: "payment_disputes", label: "Payment disputes", description: "Disputed customer payments by status and reason.", from: "payment_disputes", table: "payment_disputes", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Dispute"), dim("provider", "Provider"), dim("target_kind", "For"), dim("invoice_id", "Invoice"), dim("reason", "Reason"), dim("status", "Status"), dim("currency", "Currency"), money("amount_minor", "Amount"), date("due_at", "Answer by"), date("created_at", "Opened")],
  },
  payment_plans: {
    key: "payment_plans", label: "Payment plans", description: "Instalment plans by status, size and schedule.", from: "payment_plans", table: "payment_plans", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Plan"), dim("invoice_id", "Invoice"), dim("contact_id", "Contact"), dim("status", "Status"), dim("interval_unit", "Interval"), dim("autopay", "Saved card", "autopay::text"), dim("currency", "Currency"), num("instalment_count", "Payments"), money("total_minor", "Total"), date("created_at", "Created"), date("completed_at", "Completed"), date("cancelled_at", "Cancelled")],
  },
  payment_plan_instalments: {
    key: "payment_plan_instalments", label: "Plan instalments", description: "Instalments by due date and status.", from: "payment_plan_instalments", table: "payment_plan_instalments", scopeColumn: "user_id", area: "billing", defaultDate: "due_at", currencyColumn: "currency",
    fields: [dim("id", "Instalment"), dim("plan_id", "Plan"), dim("status", "Status"), dim("currency", "Currency"), money("amount_minor", "Amount"), num("attempts", "Attempts"), date("due_at", "Due"), date("paid_at", "Paid")],
  },
  fund_donations: {
    key: "fund_donations", label: "Donations", description: "Fundraising gifts by campaign, fund, method and status (amount, fees, net).", from: "fund_donations", table: "fund_donations", scopeColumn: "user_id", area: "billing", defaultDate: "received_at", currencyColumn: "currency",
    fields: [dim("id", "Donation"), dim("campaign_id", "Campaign"), dim("fund_id", "Fund"), dim("page_id", "Supporter page"), dim("contact_id", "Donor"), dim("status", "Status"), dim("method", "Method"), dim("source", "Source"), dim("currency", "Currency"), dim("recurring", "Recurring", "(recurring_gift_id IS NOT NULL)::text"), dim("fee_covered", "Fee covered", "fee_covered::text"), dim("gift_aid", "Gift Aid", "gift_aid::text"), money("amount_minor", "Gift"), money("fee_minor", "Fee"), money("total_minor", "Charged"), money("net_minor", "Net"), date("received_at", "Received"), date("created_at", "Created")],
  },
  survey_responses: {
    key: "survey_responses", label: "Survey responses", description: "NPS / CSAT scores and comments by survey and contact.", from: "survey_responses", table: "survey_responses", scopeColumn: "user_id", area: "crm", defaultDate: "created_at",
    fields: [dim("id", "Response"), dim("survey_id", "Survey"), dim("contact_id", "Contact"), dim("public", "Public OK", "public::text"), num("score", "Score"), date("created_at", "Received")],
  },
  loyalty_accounts: {
    key: "loyalty_accounts", label: "Loyalty accounts", description: "Points balance, lifetime points and tier per member.", from: "loyalty_accounts", table: "loyalty_accounts", scopeColumn: "user_id", area: "crm", defaultDate: "created_at",
    fields: [dim("id", "Account"), dim("contact_id", "Contact"), dim("tier", "Tier"), num("balance", "Balance (points)"), num("lifetime_points", "Lifetime points"), date("created_at", "Joined"), date("updated_at", "Updated")],
  },
  gift_cards: {
    key: "gift_cards", label: "Gift cards", description: "Gift cards issued, outstanding balance and status (codes are never included).", from: "gift_cards", table: "gift_cards", scopeColumn: "user_id", area: "billing", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Card"), dim("code_last4", "Last 4"), dim("status", "Status"), dim("issued_via", "Issued via"), dim("currency", "Currency"), money("initial_minor", "Initial value"), money("balance_minor", "Balance"), date("created_at", "Issued"), date("expires_at", "Expires")],
  },
  vouchers: {
    key: "vouchers", label: "Vouchers", description: "Discount codes with usage counts.", from: "vouchers", table: "vouchers", scopeColumn: "user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "Voucher"), dim("code_upper", "Code"), dim("name", "Name"), dim("kind", "Type"), dim("active", "Active", "active::text"), num("value", "Value"), num("used_count", "Times used"), num("max_uses", "Max uses"), date("created_at", "Created"), date("ends_at", "Ends")],
  },
  journal_lines: {
    key: "journal_lines", label: "Journal lines", description: "Posted general-ledger lines by account, period and source (base currency).", from: "journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id LEFT JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id", table: "journal_lines", scopeColumn: "l.user_id", area: "books", defaultDate: "entry_date", where: "e.status IN ('posted', 'reversed')",
    fields: [dim("entry_id", "Entry", "l.entry_id"), dim("number", "Entry number", "e.number::text"), dim("account_code", "Account code", "a.code"), dim("account_name", "Account", "a.name"), dim("account_type", "Account type", "a.type"), dim("account_subtype", "Account subtype", "a.subtype"), dim("source_kind", "Source", "e.source_kind"), dim("period_key", "Period", "e.period_key"), dim("currency", "Currency", "l.currency"), dim("contact_id", "Contact", "l.contact_id"), money("debit_minor", "Debit", "l.base_debit_minor"), money("credit_minor", "Credit", "l.base_credit_minor"), money("net_minor", "Net (debit - credit)", "(l.base_debit_minor - l.base_credit_minor)"), date("entry_date", "Entry date", "e.entry_date")],
  },
  account_balances: {
    key: "account_balances", label: "Account balances", description: "Chart of accounts with posted balances (base currency); filter by entry date for a period view.", from: "ledger_accounts a JOIN journal_lines l ON l.account_id = a.id AND l.user_id = a.user_id JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id", table: "ledger_accounts", scopeColumn: "a.user_id", area: "books", defaultDate: "entry_date", where: "e.status IN ('posted', 'reversed')",
    fields: [dim("account_id", "Account id", "a.id"), dim("code", "Code", "a.code"), dim("name", "Account", "a.name"), dim("type", "Type", "a.type"), dim("subtype", "Subtype", "a.subtype"), money("balance_minor", "Balance (debit - credit)", "(l.base_debit_minor - l.base_credit_minor)"), money("debit_minor", "Debits", "l.base_debit_minor"), money("credit_minor", "Credits", "l.base_credit_minor"), date("entry_date", "Entry date", "e.entry_date")],
  },
  payments: {
    key: "payments", label: "Payments", description: "Payments received against invoices.", from: "invoice_payments p JOIN invoices i ON i.id = p.invoice_id", table: "invoice_payments", scopeColumn: "i.user_id", area: "billing", defaultDate: "created_at", currencyColumn: "p.currency",
    fields: [dim("id", "Payment", "p.id"), dim("invoice_id", "Invoice", "p.invoice_id"), dim("invoice_number", "Invoice number", "i.number"), dim("contact_id", "Contact", "i.contact_id"), dim("provider", "Provider", "p.provider"), dim("status", "Status", "p.status"), dim("currency", "Currency", "p.currency"), money("amount_minor", "Amount", "p.amount_minor"), money("refunded_minor", "Refunded", "COALESCE(p.refunded_minor, 0)"), money("net_minor", "Net", "(p.amount_minor - COALESCE(p.refunded_minor, 0))"), date("created_at", "Received", "p.created_at"), date("refunded_at", "Refunded at", "p.refunded_at")],
  },
  expenses: {
    key: "expenses", label: "Expenses", description: "Cash out by category, vendor and job.", from: "expenses", table: "expenses", scopeColumn: "user_id", area: "billing", defaultDate: "spent_at", currencyColumn: "currency",
    fields: [dim("id", "Expense"), dim("category", "Category"), dim("vendor", "Vendor"), dim("ref_kind", "Job kind"), dim("ref_id", "Job"), dim("billable", "Billable", "billable::text"), dim("currency", "Currency"), money("amount_minor", "Amount"), money("tax_minor", "Tax"), date("spent_at", "Spent"), date("created_at", "Logged")],
  },
  tax_filings: {
    key: "tax_filings", label: "Tax filings", description: "Prepared and filed tax periods by regime and status.", from: "tax_filings", table: "tax_filings", scopeColumn: "user_id", area: "billing", defaultDate: "period_start",
    where: "(notes IS NULL OR notes NOT LIKE 'reminder:%')",
    fields: [dim("id", "Filing"), dim("regime", "Regime"), dim("status", "Status"), dim("filed_ref", "Filing reference"), date("period_start", "Period start"), date("period_end", "Period end"), date("filed_at", "Filed"), date("created_at", "Prepared")],
  },
  e_invoices: {
    key: "e_invoices", label: "E-invoices", description: "Generated e-invoices by format and status.", from: "e_invoices", table: "e_invoices", scopeColumn: "user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "E-invoice"), dim("invoice_id", "Invoice"), dim("format", "Format"), dim("status", "Status"), dim("provider_ref", "Provider reference"), date("created_at", "Generated"), date("updated_at", "Updated")],
  },
  time_entries: {
    key: "time_entries", label: "Time entries", description: "Logged time by member and job.", from: "time_entries", table: "time_entries", scopeColumn: "user_id", area: "billing", defaultDate: "started_at", currencyColumn: "currency",
    fields: [dim("id", "Entry"), dim("member_id", "Member"), dim("ref_kind", "Job kind"), dim("ref_id", "Job"), dim("billable", "Billable", "billable::text"), num("minutes", "Minutes", "minutes", "minutes"), money("rate_minor", "Rate"), money("value_minor", "Value", "(COALESCE(minutes, 0) * COALESCE(rate_minor, 0) / 60)"), date("started_at", "Started"), date("ended_at", "Ended"), date("created_at", "Logged")],
  },
  bookings: {
    key: "bookings", label: "Bookings", description: "Appointments by type, status and source.", from: "bookings", table: "bookings", scopeColumn: "user_id", area: "calendar", defaultDate: "starts_at",
    fields: [dim("id", "Booking"), dim("booking_type_id", "Booking type"), dim("calendar_id", "Calendar"), dim("contact_id", "Contact"), dim("status", "Status"), dim("source", "Source"), num("duration_minutes", "Duration", "(EXTRACT(EPOCH FROM (ends_at - starts_at)) / 60)", "minutes"), date("starts_at", "Starts"), date("created_at", "Booked")],
  },
  tickets: {
    key: "tickets", label: "Tickets", description: "Helpdesk tickets, SLA and response times.", from: "tickets", table: "tickets", scopeColumn: "user_id", area: "helpdesk", defaultDate: "created_at",
    fields: [dim("id", "Ticket"), dim("number", "Number", "number::text"), dim("status", "Status"), dim("priority", "Priority"), dim("source", "Source"), dim("assigned_to", "Assignee"), dim("contact_id", "Contact"), dim("breached_first_response", "Breached first response", "breached_first_response::text"), dim("breached_resolution", "Breached resolution", "breached_resolution::text"), num("first_response_minutes", "First response (min)", "(EXTRACT(EPOCH FROM (first_responded_at - created_at)) / 60)", "minutes"), num("resolution_minutes", "Resolution (min)", "(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 60)", "minutes"), date("created_at", "Opened"), date("first_responded_at", "First response"), date("resolved_at", "Resolved")],
  },
  portal_messages: {
    key: "portal_messages", label: "Portal messages", description: "Customer portal conversations by direction and read state.", from: "portal_messages", table: "portal_messages", scopeColumn: "user_id", area: "crm", defaultDate: "created_at",
    fields: [dim("id", "Message"), dim("contact_id", "Contact"), dim("direction", "Direction"), dim("author_member_id", "Staff member"), dim("read", "Read", "(read_at IS NOT NULL)::text"), num("length", "Length (chars)", "length(body)"), date("created_at", "Sent"), date("read_at", "Read at")],
  },
  products: {
    key: "products", label: "Products", description: "Pricebook and stock on hand.", from: "products", table: "products", scopeColumn: "user_id", area: "billing", deletedColumn: "deleted_at", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Product"), dim("sku", "SKU"), dim("name", "Name"), dim("kind", "Kind"), dim("unit", "Unit"), dim("active", "Active", "active::text"), dim("currency", "Currency"), money("unit_price_minor", "Unit price"), money("cost_minor", "Cost"), num("stock_on_hand", "Stock on hand"), num("stock_reserved", "Reserved"), num("reorder_point", "Reorder point"), date("created_at", "Created"), date("updated_at", "Updated")],
  },
  stock_movements: {
    key: "stock_movements", label: "Stock movements", description: "Stock in/out by product and reason.", from: "stock_movements", table: "stock_movements", scopeColumn: "user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "Movement"), dim("product_id", "Product"), dim("kind", "Kind"), dim("ref_kind", "Reference kind"), dim("ref_id", "Reference"), num("qty", "Quantity"), date("created_at", "Recorded")],
  },
  stock_levels: {
    key: "stock_levels", label: "Stock levels by location", description: "On hand, reserved and reorder point per product and location.", from: "stock_levels s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id", table: "stock_levels", scopeColumn: "s.user_id", area: "billing", defaultDate: "updated_at",
    fields: [dim("product_id", "Product", "s.product_id"), dim("product_name", "Product name", "p.name"), dim("sku", "SKU", "p.sku"), dim("location_id", "Location", "s.location_id"), dim("location_name", "Location name", "l.name"), dim("location_kind", "Location kind", "l.kind"), num("on_hand", "On hand", "s.on_hand"), num("reserved", "Reserved", "s.reserved"), num("available", "Available", "(s.on_hand - s.reserved)"), num("reorder_point", "Reorder point", "s.reorder_point"), date("updated_at", "Updated", "s.updated_at")],
  },
  pos_sales: {
    key: "pos_sales", label: "POS sales", description: "In-person sales by register, cashier and status.", from: "pos_sales", table: "pos_sales", scopeColumn: "user_id", area: "billing", defaultDate: "completed_at", currencyColumn: "currency",
    fields: [dim("id", "Sale"), dim("number", "Number"), dim("status", "Status"), dim("register_id", "Register"), dim("session_id", "Session"), dim("staff_id", "Cashier"), dim("contact_id", "Customer"), dim("order_id", "Order"), dim("currency", "Currency"), money("subtotal_minor", "Subtotal"), money("discount_minor", "Discounts"), money("tax_minor", "Tax"), money("tip_minor", "Tips"), money("rounding_minor", "Cash rounding"), money("total_minor", "Total"), money("refunded_minor", "Refunded"), date("created_at", "Created"), date("completed_at", "Completed")],
  },
  pos_payments: {
    key: "pos_payments", label: "POS payments", description: "POS tenders by method (cash, card, gift card, external terminal) with change and refunds.", from: "pos_payments pp JOIN pos_sales ps ON ps.id = pp.sale_id AND ps.user_id = pp.user_id", table: "pos_payments", scopeColumn: "pp.user_id", area: "billing", defaultDate: "created_at", currencyColumn: "ps.currency",
    fields: [dim("id", "Payment", "pp.id"), dim("sale_id", "Sale", "pp.sale_id"), dim("sale_number", "Sale number", "ps.number"), dim("method", "Method", "pp.method"), dim("status", "Status", "pp.status"), dim("register_id", "Register", "ps.register_id"), dim("session_id", "Session", "pp.session_id"), dim("staff_id", "Cashier", "ps.staff_id"), dim("currency", "Currency", "ps.currency"), money("amount_minor", "Amount", "pp.amount_minor"), money("tendered_minor", "Tendered", "pp.tendered_minor"), money("change_minor", "Change", "pp.change_minor"), money("refunded_minor", "Refunded", "pp.refunded_minor"), date("created_at", "Taken", "pp.created_at")],
  },
  rest_tabs: {
    key: "rest_tabs", label: "Restaurant tabs", description: "Table tabs, takeaway and delivery orders: guests, times and what their bills took.", from: "rest_tabs t LEFT JOIN rest_bills b ON b.tab_id = t.id AND b.user_id = t.user_id AND b.status = 'paid'", table: "rest_tabs", scopeColumn: "t.user_id", area: "billing", defaultDate: "opened_at", currencyColumn: "t.currency",
    fields: [dim("id", "Tab", "t.id"), dim("number", "Number", "t.number"), dim("kind", "Kind", "t.kind"), dim("status", "Status", "t.status"), dim("bill_id", "Bill", "b.id"), num("covers", "Guests", "t.covers"), dim("currency", "Currency", "t.currency"), money("total_minor", "Bill total", "b.total_minor"), money("tip_minor", "Tip", "b.tip_minor"), num("minutes", "Minutes at table", "(EXTRACT(EPOCH FROM (t.closed_at - t.opened_at)) / 60)", "minutes"), date("opened_at", "Opened", "t.opened_at"), date("closed_at", "Closed", "t.closed_at")],
  },
  rest_item_sales: {
    key: "rest_item_sales", label: "Restaurant items", description: "Ordered menu items by course, source and state (cancelled items included).", from: "rest_tab_items i JOIN rest_tabs t ON t.id = i.tab_id AND t.user_id = i.user_id", table: "rest_tab_items", scopeColumn: "i.user_id", area: "billing", defaultDate: "created_at", currencyColumn: "t.currency",
    fields: [dim("id", "Line", "i.id"), dim("item_id", "Menu item", "i.item_id"), dim("name", "Name", "i.name"), dim("status", "Status", "i.status"), dim("source", "Source", "i.source"), dim("kind", "Order kind", "t.kind"), num("course", "Course", "i.course"), num("qty", "Quantity", "i.qty"), dim("currency", "Currency", "t.currency"), money("unit_minor", "Unit price", "i.unit_minor"), money("value_minor", "Value", "(i.qty * i.unit_minor)"), dim("void_reason", "Cancel reason", "i.void_reason"), date("created_at", "Ordered", "i.created_at"), date("fired_at", "Sent to kitchen", "i.fired_at")],
  },
  rest_reservations: {
    key: "rest_reservations", label: "Table reservations", description: "Reservations by status, source and party size (no guest details).", from: "rest_reservations", table: "rest_reservations", scopeColumn: "user_id", area: "billing", defaultDate: "starts_at", currencyColumn: "currency",
    fields: [dim("id", "Reservation"), dim("status", "Status"), dim("source", "Source"), dim("deposit_status", "Deposit"), dim("contact_id", "Contact"), num("party", "Guests"), dim("currency", "Currency"), money("deposit_minor", "Deposit amount"), date("starts_at", "Starts"), date("created_at", "Booked")],
  },
  stock_transfers: {
    key: "stock_transfers", label: "Stock transfers", description: "Transfers between locations by status and quantity.", from: "stock_transfers t JOIN stock_transfer_lines tl ON tl.transfer_id = t.id", table: "stock_transfers", scopeColumn: "t.user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "Transfer", "t.id"), dim("number", "Number", "t.number"), dim("status", "Status", "t.status"), dim("from_location_id", "From location", "t.from_location_id"), dim("to_location_id", "To location", "t.to_location_id"), dim("product_id", "Product", "tl.product_id"), num("qty", "Quantity", "tl.qty"), num("received_qty", "Received", "tl.received_qty"), date("created_at", "Created", "t.created_at"), date("shipped_at", "Shipped", "t.shipped_at"), date("received_at", "Received at", "t.received_at")],
  },
  locations: {
    key: "locations", label: "Locations", description: "Stock locations by kind.", from: "locations", table: "locations", scopeColumn: "user_id", area: "billing", defaultDate: "created_at",
    fields: [dim("id", "Location"), dim("name", "Name"), dim("code", "Code"), dim("kind", "Kind"), dim("active", "Active", "active::text"), dim("is_default", "Default", "is_default::text"), date("created_at", "Created")],
  },
  agent_runs: {
    key: "agent_runs", label: "Agent runs", description: "Agent executions, status and token spend.", from: "agent_runs", table: "agent_runs", scopeColumn: "user_id", area: "agents", defaultDate: "created_at",
    fields: [dim("id", "Run", "id::text"), dim("agent_id", "Agent", "agent_id::text"), dim("workflow_name", "Workflow"), dim("status", "Status"), dim("trigger_kind", "Trigger"), num("tokens_in", "Tokens in"), num("tokens_out", "Tokens out"), num("cost_micros", "Cost (µ)"), num("duration_seconds", "Duration (s)", "EXTRACT(EPOCH FROM (finished_at - started_at))"), date("created_at", "Started")],
  },
  ai_usage: {
    key: "ai_usage", label: "AI usage", description: "Model calls by feature, provider and cost.", from: "ai_usage", table: "ai_usage", scopeColumn: "user_id", area: "agents", defaultDate: "created_at",
    fields: [dim("id", "Call"), dim("feature", "Feature"), dim("provider", "Provider"), dim("model", "Model"), num("prompt_tokens", "Prompt tokens"), num("completion_tokens", "Completion tokens"), num("cost_micros", "Cost (µ)"), date("created_at", "At")],
  },
  webchat_sessions: {
    key: "webchat_sessions", label: "Web chat sessions", description: "Website chat sessions by site and outcome.", from: "chat_sessions", table: "chat_sessions", scopeColumn: "user_id", area: "messaging", defaultDate: "started_at",
    fields: [dim("id", "Session"), dim("site_id", "Site"), dim("status", "Status"), dim("contact_id", "Contact"), dim("lead_id", "Lead"), num("duration_minutes", "Duration", "(EXTRACT(EPOCH FROM (COALESCE(closed_at, last_seen_at) - started_at)) / 60)", "minutes"), date("started_at", "Started"), date("closed_at", "Closed")],
  },
  voice_targets: {
    key: "voice_targets", label: "Voice campaign targets", description: "Dial outcomes per campaign.", from: "voice_campaign_targets", table: "voice_campaign_targets", scopeColumn: "user_id", area: "messaging", defaultDate: "created_at",
    fields: [dim("id", "Target"), dim("campaign_id", "Campaign"), dim("status", "Status"), dim("contact_id", "Contact"), num("attempts", "Attempts"), date("created_at", "Added"), date("last_attempt_at", "Last attempt")],
  },
  shifts: {
    key: "shifts", label: "Shifts", description: "Rostered shifts by staff, role and location.", from: "shifts", table: "shifts", scopeColumn: "user_id", area: "team", defaultDate: "starts_at",
    fields: [dim("id", "Shift"), dim("staff_id", "Staff"), dim("role_title", "Role"), dim("location", "Location"), dim("status", "Status"), num("break_minutes", "Break (min)", "break_minutes", "minutes"), num("hours", "Hours", "(EXTRACT(EPOCH FROM (ends_at - starts_at)) / 3600)"), date("starts_at", "Starts"), date("ends_at", "Ends"), date("published_at", "Published")],
  },
  job_applications: {
    key: "job_applications", label: "Job applications", description: "Hiring funnel: applications by posting, stage, status, source and rejection reason (no candidate details).", from: "job_applications a LEFT JOIN job_postings p ON p.id = a.posting_id AND p.user_id = a.user_id", table: "job_applications", scopeColumn: "a.user_id", area: "team", defaultDate: "created_at",
    fields: [dim("id", "Application", "a.id"), dim("posting_id", "Posting", "a.posting_id"), dim("posting_title", "Job", "p.title"), dim("department", "Department", "p.department"), dim("stage", "Stage", "a.stage"), dim("status", "Status", "a.status"), dim("source", "Source", "a.source"), dim("rejection_reason", "Rejection reason", "a.rejection_reason"), num("days_in_stage", "Days in stage", "(EXTRACT(EPOCH FROM (NOW() - a.stage_changed_at)) / 86400)"), date("created_at", "Applied", "a.created_at"), date("stage_changed_at", "Stage changed", "a.stage_changed_at")],
  },
  campaigns: {
    key: "campaigns", label: "Marketing campaigns", description: "Email / SMS campaigns with funnel counters.", from: "campaigns", table: "campaigns", scopeColumn: "user_id", area: "crm", defaultDate: "created_at",
    fields: [dim("id", "Campaign"), dim("name", "Name"), dim("channel", "Channel"), dim("status", "Status"), dim("audience_id", "Audience"), dim("template_id", "Template"), num("sent_count", "Sent"), num("delivered_count", "Delivered"), num("opened_count", "Opened"), num("clicked_count", "Clicked"), num("bounced_count", "Bounced"), num("unsubscribed_count", "Unsubscribed"), num("skipped_count", "Skipped (no consent)"), date("created_at", "Created"), date("started_at", "Started"), date("finished_at", "Finished")],
  },
  campaign_recipients: {
    key: "campaign_recipients", label: "Campaign recipients", description: "Per-recipient delivery, open and click outcomes.", from: "campaign_recipients", table: "campaign_recipients", scopeColumn: "user_id", area: "crm", defaultDate: "created_at",
    fields: [dim("id", "Recipient"), dim("campaign_id", "Campaign"), dim("contact_id", "Contact"), dim("status", "Status"), dim("opened", "Opened", "(opened_at IS NOT NULL)::text"), dim("clicked", "Clicked", "(clicked_at IS NOT NULL)::text"), date("created_at", "Added"), date("sent_at", "Sent"), date("opened_at", "Opened at"), date("clicked_at", "Clicked at")],
  },
  projects: {
    key: "projects", label: "Projects", description: "Projects by status, owner and client with budget.", from: "projects", table: "projects", scopeColumn: "user_id", area: "tasks", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Project"), dim("name", "Name"), dim("code", "Code"), dim("status", "Status"), dim("billing_mode", "Billing mode"), dim("contact_id", "Client"), dim("owner_member_id", "Owner"), dim("currency", "Currency"), money("budget_minor", "Budget"), money("hourly_rate_minor", "Hourly rate"), date("starts_on", "Starts"), date("due_on", "Due"), date("archived_at", "Archived"), date("created_at", "Created"), date("updated_at", "Updated")],
  },
  project_milestones: {
    key: "project_milestones", label: "Project milestones", description: "Milestones by project and status with due and completion dates.", from: "project_milestones", table: "project_milestones", scopeColumn: "user_id", area: "tasks", defaultDate: "due_on",
    fields: [dim("id", "Milestone"), dim("project_id", "Project"), dim("name", "Name"), dim("status", "Status"), num("sort", "Order"), date("due_on", "Due"), date("completed_at", "Completed"), date("created_at", "Created")],
  },
  production_orders: {
    key: "production_orders", label: "Production orders", description: "Manufacturing orders: planned vs completed, scrap and actual cost.", from: "production_orders o LEFT JOIN products p ON p.id = o.product_id AND p.user_id = o.user_id", table: "production_orders", scopeColumn: "o.user_id", area: "billing", defaultDate: "created_at", currencyColumn: "o.currency",
    fields: [dim("id", "Production order", "o.id"), dim("number", "Number", "o.number"), dim("status", "Status", "o.status"), dim("product_id", "Product", "o.product_id"), dim("product_name", "Product name", "p.name"), dim("source_kind", "Source", "o.source_kind"), dim("location_id", "Location", "o.location_id"), dim("currency", "Currency", "o.currency"), num("qty_planned", "Planned qty", "o.qty_planned"), num("qty_completed", "Completed qty", "o.qty_completed"), num("qty_scrapped", "Scrapped qty", "o.qty_scrapped"), money("material_cost_minor", "Material cost", "o.material_cost_minor"), money("labour_cost_minor", "Labour cost", "o.labour_cost_minor"), money("overhead_cost_minor", "Overhead", "o.overhead_cost_minor"), money("cost_absorbed_minor", "Cost to stock", "o.cost_absorbed_minor"), date("created_at", "Created", "o.created_at"), date("due_at", "Due", "o.due_at"), date("completed_at", "Completed", "o.completed_at")],
  },
  stock_lots: {
    key: "stock_lots", label: "Stock lots", description: "Lots and serials on hand by product, location and expiry.", from: "stock_lots l LEFT JOIN products p ON p.id = l.product_id AND p.user_id = l.user_id", table: "stock_lots", scopeColumn: "l.user_id", area: "billing", defaultDate: "received_at",
    fields: [dim("id", "Lot", "l.id"), dim("lot_code", "Lot code", "l.lot_code"), dim("product_id", "Product", "l.product_id"), dim("product_name", "Product name", "p.name"), dim("location_id", "Location", "l.location_id"), dim("source_kind", "Source", "l.source_kind"), num("qty_on_hand", "On hand", "l.qty_on_hand"), num("qty_initial", "Received qty", "l.qty_initial"), money("cost_minor", "Unit cost", "l.cost_minor"), date("received_at", "Received", "l.received_at"), date("expires_at", "Expires", "l.expires_at")],
  },
  assets: {
    key: "assets", label: "Assets", description: "Fixed-asset register: cost, category, status and disposal.", from: "assets", table: "assets", scopeColumn: "user_id", area: "billing", defaultDate: "purchase_date", currencyColumn: "currency",
    fields: [dim("id", "Asset"), dim("code", "Code"), dim("name", "Name"), dim("category", "Category"), dim("status", "Status"), dim("method", "Depreciation method"), dim("location_id", "Location"), dim("assigned_staff_id", "Assigned to"), dim("currency", "Currency"), money("cost_minor", "Cost"), money("salvage_minor", "Salvage value"), money("disposal_proceeds_minor", "Disposal proceeds"), num("useful_life_months", "Useful life (months)"), date("purchase_date", "Purchased"), date("disposed_at", "Disposed"), date("created_at", "Created")],
  },
  asset_depreciation: {
    key: "asset_depreciation", label: "Asset depreciation", description: "Depreciation posted per asset and month.", from: "asset_depreciation d LEFT JOIN assets a ON a.id = d.asset_id AND a.user_id = d.user_id", table: "asset_depreciation", scopeColumn: "d.user_id", area: "billing", defaultDate: "created_at", currencyColumn: "d.currency",
    fields: [dim("asset_id", "Asset", "d.asset_id"), dim("asset_name", "Asset name", "a.name"), dim("category", "Category", "a.category"), dim("period_key", "Period", "d.period_key"), dim("currency", "Currency", "d.currency"), money("amount_minor", "Depreciation", "d.amount_minor"), money("accumulated_minor", "Accumulated", "d.accumulated_minor"), date("created_at", "Posted", "d.created_at")],
  },
  contracts: {
    key: "contracts", label: "Contracts", description: "Contract repository by type, status, counterparty and term dates.", from: "contracts", table: "contracts", scopeColumn: "user_id", area: "crm", defaultDate: "created_at", currencyColumn: "currency",
    fields: [dim("id", "Contract"), dim("number", "Number"), dim("title", "Title"), dim("contract_type", "Type"), dim("status", "Status"), dim("approval_status", "Approval"), dim("counterparty_kind", "Counterparty kind"), dim("counterparty_name", "Counterparty"), dim("owner_user_id", "Owner"), dim("auto_renew", "Auto-renews", "auto_renew::text"), dim("governing_law", "Governing law"), dim("currency", "Currency"), money("value_minor", "Value"), num("renewal_count", "Renewals"), num("notice_period_days", "Notice (days)"), date("start_date", "Starts"), date("end_date", "Ends"), date("signed_at", "Signed"), date("terminated_at", "Terminated"), date("created_at", "Created")],
  },
  contract_obligations: {
    key: "contract_obligations", label: "Contract obligations", description: "Obligations and key dates (payment terms, SLAs, deliverables, notice and renewal dates).", from: "contract_obligations o LEFT JOIN contracts c ON c.id = o.contract_id AND c.user_id = o.user_id", table: "contract_obligations", scopeColumn: "o.user_id", area: "crm", defaultDate: "due_date",
    fields: [dim("contract_id", "Contract", "o.contract_id"), dim("contract_number", "Contract number", "c.number"), dim("kind", "Kind", "o.kind"), dim("title", "Title", "o.title"), dim("status", "Status", "o.status"), dim("source", "Source", "o.source"), dim("owner_user_id", "Owner", "o.owner_user_id"), date("due_date", "Due", "o.due_date"), date("reminded_at", "Reminded", "o.reminded_at"), date("created_at", "Created", "o.created_at")],
  },
  attendance: {
    key: "attendance", label: "Attendance", description: "Clock in and out by person, how it was made and worked minutes net of unpaid breaks.", from: "attendance a LEFT JOIN staff_profiles s ON s.id = a.staff_id AND s.user_id = a.user_id", table: "attendance", scopeColumn: "a.user_id", area: "team", defaultDate: "clock_in",
    fields: [dim("id", "Entry", "a.id"), dim("staff", "Person", "s.display_name"), dim("role", "Role", "s.role_title"), dim("source", "Source", "a.source"), dim("kiosk_id", "Kiosk", "a.kiosk_id"), dim("open", "Still on the clock", "(a.clock_out IS NULL)::text"), dim("scheduled", "Had a shift", "(a.shift_id IS NOT NULL)::text"), num("minutes", "Worked minutes", "a.minutes"), date("clock_in", "Clock in", "a.clock_in"), date("clock_out", "Clock out", "a.clock_out")],
  },
  pay_run_lines: {
    key: "pay_run_lines", label: "Pay run lines", description: "Approved pay runs by person: hours and gross pay. No tax or net pay.", from: "pay_run_lines l JOIN pay_runs r ON r.id = l.run_id AND r.user_id = l.user_id", table: "pay_run_lines", scopeColumn: "l.user_id", area: "settings", defaultDate: "period_to", currencyColumn: "l.currency", where: "r.status = 'approved'",
    fields: [dim("run", "Pay run", "r.number::text"), dim("staff", "Person", "l.display_name"), dim("role", "Role", "l.role_title"), dim("employment_type", "Employment", "l.employment_type"), dim("currency", "Currency", "l.currency"), money("gross_minor", "Gross pay", "l.gross_minor"), money("reimbursement_minor", "Reimbursements", "l.reimbursement_minor"), num("regular_hours", "Ordinary hours", "l.regular_hours::numeric"), num("overtime_hours", "Overtime hours", "l.overtime_hours::numeric"), num("paid_leave_hours", "Paid leave hours", "l.paid_leave_hours::numeric"), date("period_from", "Period start", "r.period_from"), date("period_to", "Period end", "r.period_to"), date("approved_at", "Approved", "r.approved_at")],
  },
  class_attendance: {
    key: "class_attendance", label: "Class attendance", description: "Class seats by session, class, attendance status and whether a pack credit paid for them.", from: "class_bookings b JOIN class_sessions s ON s.id = b.session_id AND s.user_id = b.user_id LEFT JOIN booking_types t ON t.id = s.booking_type_id AND t.user_id = s.user_id", table: "class_bookings", scopeColumn: "b.user_id", area: "calendar", defaultDate: "session_at",
    fields: [dim("id", "Seat", "b.id"), dim("session_id", "Session", "b.session_id"), dim("class", "Class", "t.name"), dim("staff_id", "Instructor", "s.staff_id"), dim("status", "Attendance", "b.status"), dim("source", "Source", "b.source"), dim("contact_id", "Contact", "b.contact_id"), dim("paid_with_pack", "Pack credit", "(b.pack_id IS NOT NULL)::text"), num("seats", "Seats", "1"), date("session_at", "Session date", "s.starts_at"), date("checked_in_at", "Checked in", "b.checked_in_at"), date("created_at", "Booked at", "b.created_at")],
  },
  service_jobs: {
    key: "service_jobs", label: "Service jobs", description: "Field jobs by status and priority, with labour minutes and time on site.", from: "service_jobs", table: "service_jobs", scopeColumn: "user_id", area: "calendar", defaultDate: "scheduled_start",
    fields: [dim("id", "Job"), dim("number", "Number"), dim("title", "Title"), dim("status", "Status"), dim("priority", "Priority"), dim("contact_id", "Contact"), dim("resource_id", "Vehicle"), dim("invoice_id", "Invoice"), num("labour_minutes", "Labour minutes"), num("on_site_minutes", "Minutes on site", "EXTRACT(EPOCH FROM (completed_at - on_site_at)) / 60"), num("travel_minutes", "Travel minutes", "EXTRACT(EPOCH FROM (on_site_at - en_route_at)) / 60"), date("scheduled_start", "Scheduled"), date("completed_at", "Completed"), date("created_at", "Created")],
  },
  course_enrollments: {
    key: "course_enrollments", label: "Course enrolments", description: "Learners by course, source, status and progress.", from: "course_enrollments e LEFT JOIN courses c ON c.id = e.course_id AND c.user_id = e.user_id", table: "course_enrollments", scopeColumn: "e.user_id", area: "knowledge", defaultDate: "enrolled_at",
    fields: [dim("id", "Enrolment", "e.id"), dim("course", "Course", "c.title"), dim("contact_id", "Contact", "e.contact_id"), dim("staff_id", "Staff", "e.staff_id"), dim("source", "Source", "e.source"), dim("status", "Status", "e.status"), num("progress_pct", "Progress", "e.progress_pct", "percent"), date("enrolled_at", "Enrolled", "e.enrolled_at"), date("started_at", "Started", "e.started_at"), date("completed_at", "Completed", "e.completed_at")],
  },
  quiz_attempts: {
    key: "quiz_attempts", label: "Quiz attempts", description: "Quiz scores and pass rates by course and lesson.", from: "quiz_attempts q LEFT JOIN lessons l ON l.id = q.lesson_id AND l.user_id = q.user_id", table: "quiz_attempts", scopeColumn: "q.user_id", area: "knowledge", defaultDate: "created_at",
    fields: [dim("id", "Attempt", "q.id"), dim("course_id", "Course", "q.course_id"), dim("lesson", "Quiz", "l.title"), dim("enrollment_id", "Enrolment", "q.enrollment_id"), dim("passed", "Passed", "q.passed::text"), num("attempt_no", "Attempt number", "q.attempt_no"), num("score_pct", "Score", "q.score_pct", "percent"), date("created_at", "Submitted", "q.created_at")],
  },
  expense_claim_items: {
    key: "expense_claim_items", label: "Expense claim lines", description: "Employee expense claim lines by category, person, project, status and policy flags.", from: "expense_claim_items i JOIN expense_claims c ON c.id = i.claim_id AND c.user_id = i.user_id LEFT JOIN staff_profiles s ON s.id = c.staff_id AND s.user_id = c.user_id", table: "expense_claim_items", scopeColumn: "i.user_id", area: "billing", defaultDate: "spent_on", currencyColumn: "c.currency",
    fields: [dim("id", "Line", "i.id"), dim("claim_id", "Claim", "i.claim_id"), dim("claim_title", "Claim title", "c.title"), dim("claim_status", "Claim status", "c.status"), dim("staff", "Person", "s.display_name"), dim("kind", "Kind", "i.kind"), dim("category", "Category", "i.category"), dim("merchant", "Merchant", "i.merchant"), dim("status", "Line status", "i.status"), dim("paid_by", "Paid by", "i.paid_by"), dim("project_id", "Project", "i.project_id"), dim("billable", "Billable", "i.billable::text"), dim("flagged", "Flagged", "(CASE WHEN i.violations IS NULL OR i.violations = '[]' THEN 'no' ELSE 'yes' END)"), dim("currency", "Currency", "c.currency"), money("amount_minor", "Amount", "i.amount_minor"), money("tax_minor", "Tax", "i.tax_minor"), date("spent_on", "Spent", "i.spent_on"), date("created_at", "Logged", "i.created_at")],
  },
  event_tickets: {
    key: "event_tickets", label: "Event tickets", description: "Tickets sold per event and ticket type, with check-in and refund status.", from: "event_tickets t JOIN ticketed_events e ON e.id = t.event_id AND e.user_id = t.user_id LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id AND tt.user_id = t.user_id", table: "event_tickets", scopeColumn: "t.user_id", area: "billing", defaultDate: "created_at", currencyColumn: "t.currency", where: "t.status <> 'transferred'",
    fields: [dim("id", "Ticket", "t.id"), dim("event_id", "Event", "t.event_id"), dim("event_title", "Event title", "e.title"), dim("event_kind", "Event type", "e.kind"), dim("ticket_type", "Ticket type", "tt.name"), dim("status", "Status", "t.status"), dim("gate", "Gate", "t.checked_in_gate"), dim("order_id", "Order", "t.order_id"), dim("contact_id", "Contact", "t.contact_id"), dim("currency", "Currency", "t.currency"), money("price_minor", "Price", "t.price_minor"), money("refunded_minor", "Refunded", "t.refunded_minor"), date("created_at", "Sold", "t.created_at"), date("checked_in_at", "Checked in", "t.checked_in_at"), date("event_starts_at", "Event date", "e.starts_at")],
  },
  sales_deals: {
    key: "sales_deals", label: "Deals", description: "Sales deals by pipeline, stage, owner and outcome.", from: "sales_deals d LEFT JOIN sales_pipelines p ON p.id = d.pipeline_id AND p.user_id = d.user_id", table: "sales_deals", scopeColumn: "d.user_id", area: "crm", deletedColumn: "d.deleted_at", defaultDate: "created_at", currencyColumn: "d.currency",
    fields: [dim("id", "Deal", "d.id"), dim("title", "Title", "d.title"), dim("pipeline", "Pipeline", "p.name"), dim("stage_id", "Stage", "d.stage_id"), dim("status", "Status", "d.status"), dim("owner_user_id", "Owner", "d.owner_user_id"), dim("contact_id", "Contact", "d.contact_id"), dim("source", "Source", "d.source"), dim("lost_reason", "Lost reason", "d.lost_reason"), dim("currency", "Currency", "d.currency"), money("value_minor", "Value", "d.value_minor"), date("created_at", "Created", "d.created_at"), date("expected_close", "Expected close", "d.expected_close"), date("closed_at", "Closed", "d.closed_at"), date("updated_at", "Updated", "d.updated_at")],
  },
  form_submissions: {
    key: "form_submissions", label: "Form submissions", description: "Answers received per form, new or known contacts and campaign source (no answers).", from: "form_submissions s LEFT JOIN forms f ON f.id = s.form_id AND f.user_id = s.user_id", table: "form_submissions", scopeColumn: "s.user_id", area: "crm", defaultDate: "created_at",
    fields: [dim("id", "Submission", "s.id"), dim("form", "Form", "f.name"), dim("form_id", "Form id", "s.form_id"), dim("status", "Status", "s.status"), dim("contact_created", "New contact", "s.contact_created::text"), dim("contact_id", "Contact", "s.contact_id"), date("created_at", "Received", "s.created_at")],
  },
  lead_scores: {
    key: "lead_scores", label: "Lead scores", description: "Current score per contact by band and owner.", from: "lead_scores", table: "lead_scores", scopeColumn: "user_id", area: "crm", defaultDate: "computed_at",
    fields: [dim("contact_id", "Contact"), dim("band", "Band"), dim("owner_user_id", "Owner"), num("score", "Score"), num("fit_score", "Fit"), num("activity_score", "Activity"), date("qualified_at", "Qualified"), date("computed_at", "Scored")],
  },
  commission_statements: {
    key: "commission_statements", label: "Commission statements", description: "Approved and paid sales commission by person and month.", from: "sales_commission_statements", table: "sales_commission_statements", scopeColumn: "user_id", area: "billing", defaultDate: "approved_at", currencyColumn: "currency",
    fields: [dim("id", "Statement"), dim("member_user_id", "Person"), dim("period_key", "Month"), dim("status", "Status"), dim("currency", "Currency"), money("total_minor", "Commission"), num("entry_count", "Sales"), date("approved_at", "Approved"), date("paid_at", "Paid")],
  },
  prop_leases: {
    key: "prop_leases", label: "Leases", description: "Leases by property, unit and status with rent, deposit and dates.", from: "prop_leases l JOIN prop_units u ON u.id = l.unit_id AND u.user_id = l.user_id JOIN prop_properties p ON p.id = l.property_id AND p.user_id = l.user_id", table: "prop_leases", scopeColumn: "l.user_id", area: "billing", defaultDate: "start_date", currencyColumn: "l.currency",
    fields: [dim("id", "Lease", "l.id"), dim("number", "Number", "l.number"), dim("property", "Property", "p.name"), dim("unit", "Unit", "u.name"), dim("status", "Status", "l.status"), dim("frequency", "Rent frequency", "l.frequency"), dim("contact_id", "Tenant", "l.contact_id"), dim("currency", "Currency", "l.currency"), money("rent_minor", "Rent", "l.rent_minor"), money("deposit_minor", "Deposit", "l.deposit_minor"), date("start_date", "Starts", "l.start_date"), date("end_date", "Ends", "l.end_date"), date("created_at", "Created", "l.created_at")],
  },
  prop_charges: {
    key: "prop_charges", label: "Rent and tenant charges", description: "Rent, late fees and other charges with what is paid and still owed, for revenue per unit and arrears.", from: "prop_charges ch JOIN prop_units u ON u.id = ch.unit_id AND u.user_id = ch.user_id JOIN prop_properties p ON p.id = ch.property_id AND p.user_id = ch.user_id LEFT JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id", table: "prop_charges", scopeColumn: "ch.user_id", area: "billing", defaultDate: "due_date", currencyColumn: "ch.currency", where: "ch.status NOT IN ('void', 'waived')",
    fields: [dim("id", "Charge", "ch.id"), dim("kind", "Kind", "ch.kind"), dim("property", "Property", "p.name"), dim("unit", "Unit", "u.name"), dim("lease_id", "Lease", "ch.lease_id"), dim("contact_id", "Tenant", "ch.contact_id"), dim("status", "Status", "ch.status"), dim("invoice_status", "Invoice status", "i.status"), dim("currency", "Currency", "ch.currency"), money("amount_minor", "Amount", "ch.amount_minor"), money("paid_minor", "Paid", "COALESCE(i.paid_minor, 0)"), money("owed_minor", "Owed", `(CASE WHEN i.status IN ('sent', 'partially_paid', 'overdue') THEN ${outstandingSql("i")} ELSE 0 END)`), date("due_date", "Due", "ch.due_date"), date("created_at", "Created", "ch.created_at")],
  },
  prop_stays: {
    key: "prop_stays", label: "Stays", description: "Nightly bookings by property, unit, status and source with nights, guests and revenue.", from: "prop_stays s JOIN prop_units u ON u.id = s.unit_id AND u.user_id = s.user_id JOIN prop_properties p ON p.id = s.property_id AND p.user_id = s.user_id", table: "prop_stays", scopeColumn: "s.user_id", area: "billing", defaultDate: "check_in", currencyColumn: "s.currency",
    fields: [dim("id", "Stay", "s.id"), dim("code", "Code", "s.code"), dim("property", "Property", "p.name"), dim("unit", "Unit", "u.name"), dim("status", "Status", "s.status"), dim("source", "Source", "s.source"), dim("policy", "Cancellation policy", "s.policy"), dim("contact_id", "Guest", "s.contact_id"), dim("currency", "Currency", "s.currency"), num("nights", "Nights", "s.nights"), num("guests", "Guests", "s.guests"), money("total_minor", "Total", "s.total_minor"), money("refund_minor", "Refunded", "s.refund_minor"), date("check_in", "Arrival", "s.check_in"), date("check_out", "Departure", "s.check_out"), date("created_at", "Booked", "s.created_at")],
  },
  hire_bookings: {
    key: "hire_bookings", label: "Hire bookings", description: "Vehicle and equipment hire by item and status with revenue, extras and damage.", from: "hire_bookings b JOIN hire_items h ON h.id = b.item_id AND h.user_id = b.user_id", table: "hire_bookings", scopeColumn: "b.user_id", area: "billing", defaultDate: "starts_at", currencyColumn: "b.currency",
    fields: [dim("id", "Booking", "b.id"), dim("number", "Number", "b.number"), dim("item", "Item", "h.name"), dim("kind", "Kind", "h.kind"), dim("status", "Status", "b.status"), dim("contact_id", "Customer", "b.contact_id"), dim("currency", "Currency", "b.currency"), num("qty", "Units", "b.qty"), money("total_minor", "Hire price", "b.total_minor"), money("extra_minor", "Extras", "b.extra_minor"), money("damage_minor", "Damage", "b.damage_minor"), date("starts_at", "Starts", "b.starts_at"), date("ends_at", "Ends", "b.ends_at"), date("created_at", "Booked", "b.created_at")],
  },
};

export const RECORDS_DATASET_PREFIX = "records:";

/** Base fields every records dataset has, before the type's own fields are appended. */
const RECORD_BASE_FIELDS: DatasetField[] = [dim("id", "Record"), dim("title", "Title"), dim("stage", "Stage"), dim("contact_id", "Contact"), dim("assigned_to", "Assignee"), dim("currency", "Currency"), money("amount_minor", "Amount"), date("created_at", "Created"), date("updated_at", "Updated"), date("due_at", "Due")];

const JSON_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * Build a dataset for one record type. JSON keys are taken from the type's
 * stored field definitions (snake_case validated) and bound as parameters by
 * the compiler, never interpolated.
 */
export function recordsDataset(type: { id: string; name: string; fields: FieldDef[] }): Dataset {
  const base = new Set(RECORD_BASE_FIELDS.map((f) => f.key));
  const extra: DatasetField[] = [];
  for (const f of type.fields) {
    if (!JSON_KEY_RE.test(f.key) || base.has(`f_${f.key}`)) continue;
    const key = `f_${f.key}`;
    if (f.type === "number") extra.push({ key, label: f.label, kind: "measure", jsonKey: f.key, format: "number", aggregations: MEASURE });
    else if (f.type === "money") extra.push({ key, label: f.label, kind: "measure", jsonKey: f.key, format: "money", aggregations: MEASURE });
    else if (f.type === "date") extra.push({ key, label: f.label, kind: "date", jsonKey: f.key, aggregations: ["count", "count_distinct", "min", "max"] });
    else if (f.type === "textarea") continue;
    else extra.push({ key, label: f.label, kind: "dimension", jsonKey: f.key, aggregations: ["count", "count_distinct"] });
  }
  return {
    key: `${RECORDS_DATASET_PREFIX}${type.id}`,
    label: type.name,
    description: `Records of type ${type.name}.`,
    from: "records",
    table: "records",
    scopeColumn: "user_id",
    area: "crm",
    deletedColumn: "deleted_at",
    defaultDate: "created_at",
    currencyColumn: "currency",
    where: "type_id = {{type_id}}",
    fields: [...RECORD_BASE_FIELDS, ...extra],
  };
}

export function isRecordsDatasetKey(key: string): boolean {
  return key.startsWith(RECORDS_DATASET_PREFIX) && key.length > RECORDS_DATASET_PREFIX.length && key.length <= 140;
}

export function recordTypeIdFromKey(key: string): string | null {
  return isRecordsDatasetKey(key) ? key.slice(RECORDS_DATASET_PREFIX.length) : null;
}

export function fieldByKey(ds: Dataset, key: string): DatasetField | null {
  return ds.fields.find((f) => f.key === key) ?? null;
}

/** Catalogue entry as the API exposes it (fields + allowed aggregations). */
export function describeDataset(ds: Dataset) {
  return {
    key: ds.key,
    label: ds.label,
    description: ds.description,
    area: ds.area,
    default_date: ds.defaultDate,
    fields: ds.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind, format: f.format ?? null, aggregations: f.aggregations ?? (f.kind === "dimension" ? ["count", "count_distinct"] : MEASURE) })),
  };
}
export type DatasetDescription = ReturnType<typeof describeDataset>;
