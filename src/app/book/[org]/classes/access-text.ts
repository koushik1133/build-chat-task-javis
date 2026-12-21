import type { Locale } from "@/lib/i18n/core";

/**
 * What a class's membership rule says on the public booking page. Kept beside the page, one entry per language,
 * so the public catalog files stay untouched; each is a whole sentence with `{percent}` as its only placeholder.
 * The plan names are added in brackets after it.
 */
export interface AccessText {
  membersOnly: string;
  freeForMembers: string;
  discountForMembers: string;
  /** A confirmed address with no active membership tried to take a members-only seat. */
  notMember: string;
}

export const ACCESS_TEXT: Record<Locale, AccessText> = {
  en: { membersOnly: "Members only", freeForMembers: "Free for members", discountForMembers: "{percent}% off for members", notMember: "This class is for members only, and no active membership was found for this email address." },
  es: { membersOnly: "Solo para socios", freeForMembers: "Gratis para socios", discountForMembers: "{percent} % de descuento para socios", notMember: "Esta clase es solo para socios y no se encontró una membresía activa para este correo electrónico." },
  hi: { membersOnly: "केवल सदस्यों के लिए", freeForMembers: "सदस्यों के लिए निःशुल्क", discountForMembers: "सदस्यों के लिए {percent}% की छूट", notMember: "यह कक्षा केवल सदस्यों के लिए है और इस ईमेल पते पर कोई सक्रिय सदस्यता नहीं मिली।" },
  fr: { membersOnly: "Réservé aux membres", freeForMembers: "Gratuit pour les membres", discountForMembers: "{percent} % de réduction pour les membres", notMember: "Ce cours est réservé aux membres et aucun abonnement actif n'a été trouvé pour cette adresse e-mail." },
  de: { membersOnly: "Nur für Mitglieder", freeForMembers: "Kostenlos für Mitglieder", discountForMembers: "{percent} % Rabatt für Mitglieder", notMember: "Dieser Kurs ist nur für Mitglieder, und für diese E-Mail-Adresse wurde keine aktive Mitgliedschaft gefunden." },
  pt: { membersOnly: "Somente para membros", freeForMembers: "Grátis para membros", discountForMembers: "{percent}% de desconto para membros", notMember: "Esta aula é somente para membros e nenhuma assinatura ativa foi encontrada para este e-mail." },
  ar: { membersOnly: "للأعضاء فقط", freeForMembers: "مجاني للأعضاء", discountForMembers: "خصم {percent}% للأعضاء", notMember: "هذه الحصة للأعضاء فقط، ولم يُعثر على عضوية نشطة لهذا البريد الإلكتروني." },
  id: { membersOnly: "Khusus anggota", freeForMembers: "Gratis untuk anggota", discountForMembers: "Diskon {percent}% untuk anggota", notMember: "Kelas ini khusus anggota, dan tidak ditemukan keanggotaan aktif untuk alamat email ini." },
  ja: { membersOnly: "会員限定", freeForMembers: "会員は無料", discountForMembers: "会員は{percent}%オフ", notMember: "このクラスは会員限定です。このメールアドレスに有効な会員資格が見つかりませんでした。" },
  zh: { membersOnly: "仅限会员", freeForMembers: "会员免费", discountForMembers: "会员享{percent}%折扣", notMember: "此课程仅限会员，未找到与此电子邮件地址关联的有效会员资格。" },
};

export interface PublicAccessInfo {
  mode: "open" | "members_only" | "members_free" | "members_discount";
  planNames: string[];
  anyPlan: boolean;
  discountPercent: number | null;
}

/** The line shown under a class, or null for an open class. Never says anything about the visitor. */
export function accessLine(access: PublicAccessInfo | null | undefined, locale: Locale): string | null {
  if (!access || access.mode === "open") return null;
  const text = ACCESS_TEXT[locale] ?? ACCESS_TEXT.en;
  const base = access.mode === "members_only" ? text.membersOnly : access.mode === "members_free" ? text.freeForMembers : text.discountForMembers.replace("{percent}", String(access.discountPercent ?? 0));
  const plans = access.anyPlan ? "" : access.planNames.join(", ");
  return plans ? `${base} (${plans})` : base;
}
