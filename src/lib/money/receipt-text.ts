import { DEFAULT_LOCALE, interpolate, isLocale, type Locale, type TVars } from "@/lib/i18n/core";

/**
 * Wording of the payment receipt email, kept beside the code that sends it. Whole sentences with placeholders, one
 * set per language; a language that has none reads English. (Machine translated, like the rest of the catalogs: have
 * a speaker check the money wording.)
 */

export const RECEIPT_METHODS = ["cash", "bank_transfer", "cheque", "card_machine", "upi", "other", "online"] as const;
export type ReceiptMethod = (typeof RECEIPT_METHODS)[number];

interface ReceiptCopy {
  subject: string;
  body: string;
  referenceLine: string;
  balanceOwing: string;
  balancePaid: string;
  methods: Record<ReceiptMethod, string>;
}

const EN: ReceiptCopy = {
  subject: "Receipt {number} from {from}",
  body: "{greeting}\n\n{from} has received your payment of {amount} for invoice {invoice}.\n\nReceipt: {number}\nDate: {date}\nPaid by: {method}{referenceLine}\n\n{balanceLine}\n\nView the invoice: {url}\n",
  referenceLine: "\nReference: {reference}",
  balanceOwing: "Balance still owing: {balance}.",
  balancePaid: "This invoice is now paid in full.",
  methods: { cash: "Cash", bank_transfer: "Bank transfer", cheque: "Cheque", card_machine: "Card machine", upi: "UPI", other: "Other", online: "Online payment" },
};

const COPY: Partial<Record<Locale, ReceiptCopy>> = {
  en: EN,
  es: {
    subject: "Recibo {number} de {from}",
    body: "{greeting}\n\n{from} ha recibido su pago de {amount} por la factura {invoice}.\n\nRecibo: {number}\nFecha: {date}\nForma de pago: {method}{referenceLine}\n\n{balanceLine}\n\nVer la factura: {url}\n",
    referenceLine: "\nReferencia: {reference}",
    balanceOwing: "Saldo pendiente: {balance}.",
    balancePaid: "Esta factura ya está pagada por completo.",
    methods: { cash: "Efectivo", bank_transfer: "Transferencia bancaria", cheque: "Cheque", card_machine: "Terminal de tarjeta", upi: "UPI", other: "Otro", online: "Pago en línea" },
  },
  fr: {
    subject: "Reçu {number} de {from}",
    body: "{greeting}\n\n{from} a bien reçu votre paiement de {amount} pour la facture {invoice}.\n\nReçu : {number}\nDate : {date}\nMode de paiement : {method}{referenceLine}\n\n{balanceLine}\n\nVoir la facture : {url}\n",
    referenceLine: "\nRéférence : {reference}",
    balanceOwing: "Solde restant dû : {balance}.",
    balancePaid: "Cette facture est maintenant entièrement réglée.",
    methods: { cash: "Espèces", bank_transfer: "Virement bancaire", cheque: "Chèque", card_machine: "Terminal de paiement", upi: "UPI", other: "Autre", online: "Paiement en ligne" },
  },
  de: {
    subject: "Quittung {number} von {from}",
    body: "{greeting}\n\n{from} hat Ihre Zahlung von {amount} für die Rechnung {invoice} erhalten.\n\nQuittung: {number}\nDatum: {date}\nBezahlt mit: {method}{referenceLine}\n\n{balanceLine}\n\nRechnung ansehen: {url}\n",
    referenceLine: "\nReferenz: {reference}",
    balanceOwing: "Offener Restbetrag: {balance}.",
    balancePaid: "Diese Rechnung ist jetzt vollständig bezahlt.",
    methods: { cash: "Bargeld", bank_transfer: "Überweisung", cheque: "Scheck", card_machine: "Kartenterminal", upi: "UPI", other: "Sonstiges", online: "Online-Zahlung" },
  },
  pt: {
    subject: "Recibo {number} de {from}",
    body: "{greeting}\n\n{from} recebeu o seu pagamento de {amount} referente à fatura {invoice}.\n\nRecibo: {number}\nData: {date}\nForma de pagamento: {method}{referenceLine}\n\n{balanceLine}\n\nVer a fatura: {url}\n",
    referenceLine: "\nReferência: {reference}",
    balanceOwing: "Saldo ainda em aberto: {balance}.",
    balancePaid: "Esta fatura está agora totalmente paga.",
    methods: { cash: "Dinheiro", bank_transfer: "Transferência bancária", cheque: "Cheque", card_machine: "Maquininha de cartão", upi: "UPI", other: "Outro", online: "Pagamento online" },
  },
  id: {
    subject: "Tanda terima {number} dari {from}",
    body: "{greeting}\n\n{from} telah menerima pembayaran Anda sebesar {amount} untuk faktur {invoice}.\n\nTanda terima: {number}\nTanggal: {date}\nDibayar dengan: {method}{referenceLine}\n\n{balanceLine}\n\nLihat faktur: {url}\n",
    referenceLine: "\nReferensi: {reference}",
    balanceOwing: "Sisa tagihan: {balance}.",
    balancePaid: "Faktur ini sekarang sudah lunas.",
    methods: { cash: "Tunai", bank_transfer: "Transfer bank", cheque: "Cek", card_machine: "Mesin kartu", upi: "UPI", other: "Lainnya", online: "Pembayaran online" },
  },
  hi: {
    subject: "{from} की ओर से रसीद {number}",
    body: "{greeting}\n\n{from} को चालान {invoice} के लिए आपका {amount} का भुगतान मिल गया है।\n\nरसीद: {number}\nतारीख: {date}\nभुगतान का तरीका: {method}{referenceLine}\n\n{balanceLine}\n\nचालान देखें: {url}\n",
    referenceLine: "\nसंदर्भ: {reference}",
    balanceOwing: "बकाया शेष राशि: {balance}।",
    balancePaid: "यह चालान अब पूरी तरह चुका दिया गया है।",
    methods: { cash: "नकद", bank_transfer: "बैंक ट्रांसफर", cheque: "चेक", card_machine: "कार्ड मशीन", upi: "यूपीआई", other: "अन्य", online: "ऑनलाइन भुगतान" },
  },
  ar: {
    subject: "الإيصال {number} من {from}",
    body: "{greeting}\n\nاستلم {from} دفعتك البالغة {amount} للفاتورة {invoice}.\n\nالإيصال: {number}\nالتاريخ: {date}\nطريقة الدفع: {method}{referenceLine}\n\n{balanceLine}\n\nعرض الفاتورة: {url}\n",
    referenceLine: "\nالمرجع: {reference}",
    balanceOwing: "الرصيد المتبقي: {balance}.",
    balancePaid: "تم سداد هذه الفاتورة بالكامل.",
    methods: { cash: "نقداً", bank_transfer: "تحويل مصرفي", cheque: "شيك", card_machine: "جهاز البطاقات", upi: "UPI", other: "أخرى", online: "دفع إلكتروني" },
  },
  ja: {
    subject: "{from} からの領収書 {number}",
    body: "{greeting}\n\n{from} は請求書 {invoice} に対するお支払い {amount} を受領しました。\n\n領収書: {number}\n日付: {date}\nお支払い方法: {method}{referenceLine}\n\n{balanceLine}\n\n請求書を見る: {url}\n",
    referenceLine: "\n参照: {reference}",
    balanceOwing: "未払い残高: {balance}",
    balancePaid: "この請求書は全額お支払い済みです。",
    methods: { cash: "現金", bank_transfer: "銀行振込", cheque: "小切手", card_machine: "カード端末", upi: "UPI", other: "その他", online: "オンライン決済" },
  },
  zh: {
    subject: "来自 {from} 的收据 {number}",
    body: "{greeting}\n\n{from} 已收到您为发票 {invoice} 支付的 {amount}。\n\n收据：{number}\n日期：{date}\n付款方式：{method}{referenceLine}\n\n{balanceLine}\n\n查看发票：{url}\n",
    referenceLine: "\n参考号：{reference}",
    balanceOwing: "尚欠余额：{balance}。",
    balancePaid: "此发票现已全额付清。",
    methods: { cash: "现金", bank_transfer: "银行转账", cheque: "支票", card_machine: "刷卡机", upi: "UPI", other: "其他", online: "在线支付" },
  },
};

const copyFor = (locale: string | null | undefined): ReceiptCopy => COPY[isLocale(locale) ? locale : DEFAULT_LOCALE] ?? EN;

export function receiptMethodLabel(locale: string | null | undefined, method: string): string {
  const m = copyFor(locale).methods;
  return (m as Record<string, string>)[method] ?? m.other;
}

export interface ReceiptVars {
  greeting: string;
  from: string;
  amount: string;
  invoice: string;
  number: string;
  date: string;
  method: string;
  reference: string | null;
  /** Formatted balance still owing, or null when the invoice is settled. */
  balance: string | null;
  url: string;
}

/** Subject and body of the receipt in `locale`. */
export function renderReceipt(locale: string | null | undefined, v: ReceiptVars): { subject: string; body: string } {
  const c = copyFor(locale);
  const vars: TVars = {
    greeting: v.greeting, from: v.from, amount: v.amount, invoice: v.invoice, number: v.number, date: v.date, method: v.method, url: v.url,
    referenceLine: v.reference ? interpolate(c.referenceLine, { reference: v.reference }) : "",
    balanceLine: v.balance ? interpolate(c.balanceOwing, { balance: v.balance }) : c.balancePaid,
  };
  return { subject: interpolate(c.subject, vars), body: interpolate(c.body, vars) };
}
