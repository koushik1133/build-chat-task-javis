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
  /** Question on the emailed confirmation page of a members-only class. */
  confirmMembersOnly: string;
  /** The same for a class that is free for members and uses a prepaid session for everyone else. */
  confirmMembersFree: string;
  /** A member used a "use a prepaid session" link for a seat their membership already pays for. */
  covered: string;
}

export const ACCESS_TEXT: Record<Locale, AccessText> = {
  en: { membersOnly: "Members only", freeForMembers: "Free for members", discountForMembers: "{percent}% off for members", notMember: "This class is for members only, and no active membership was found for this email address.", confirmMembersOnly: "{name}, confirm your seat in {className} on {when}. Your membership is checked when you confirm.", confirmMembersFree: "{name}, confirm your seat in {className} on {when}. It is free with a membership; otherwise one prepaid session is used.", covered: "Your membership already covers this class, so no prepaid session was used." },
  es: { membersOnly: "Solo para socios", freeForMembers: "Gratis para socios", discountForMembers: "{percent} % de descuento para socios", notMember: "Esta clase es solo para socios y no se encontró una membresía activa para este correo electrónico.", confirmMembersOnly: "{name}, confirma tu plaza en {className} el {when}. Tu membresía se comprueba al confirmar.", confirmMembersFree: "{name}, confirma tu plaza en {className} el {when}. Es gratis con una membresía; si no, se usa una sesión prepagada.", covered: "Tu membresía ya cubre esta clase, así que no se usó ninguna sesión prepagada." },
  hi: { membersOnly: "केवल सदस्यों के लिए", freeForMembers: "सदस्यों के लिए निःशुल्क", discountForMembers: "सदस्यों के लिए {percent}% की छूट", notMember: "यह कक्षा केवल सदस्यों के लिए है और इस ईमेल पते पर कोई सक्रिय सदस्यता नहीं मिली।", confirmMembersOnly: "{name}, {when} को {className} में अपनी सीट की पुष्टि करें। पुष्टि करते समय आपकी सदस्यता जाँची जाती है।", confirmMembersFree: "{name}, {when} को {className} में अपनी सीट की पुष्टि करें। सदस्यता के साथ यह निःशुल्क है; अन्यथा एक प्रीपेड सत्र उपयोग होगा।", covered: "यह कक्षा आपकी सदस्यता में पहले से शामिल है, इसलिए कोई प्रीपेड सत्र उपयोग नहीं हुआ।" },
  fr: { membersOnly: "Réservé aux membres", freeForMembers: "Gratuit pour les membres", discountForMembers: "{percent} % de réduction pour les membres", notMember: "Ce cours est réservé aux membres et aucun abonnement actif n'a été trouvé pour cette adresse e-mail.", confirmMembersOnly: "{name}, confirmez votre place pour {className} le {when}. Votre abonnement est vérifié à la confirmation.", confirmMembersFree: "{name}, confirmez votre place pour {className} le {when}. C'est gratuit avec un abonnement ; sinon, une séance prépayée est utilisée.", covered: "Votre abonnement couvre déjà ce cours : aucune séance prépayée n'a été utilisée." },
  de: { membersOnly: "Nur für Mitglieder", freeForMembers: "Kostenlos für Mitglieder", discountForMembers: "{percent} % Rabatt für Mitglieder", notMember: "Dieser Kurs ist nur für Mitglieder, und für diese E-Mail-Adresse wurde keine aktive Mitgliedschaft gefunden.", confirmMembersOnly: "{name}, bestätige deinen Platz in {className} am {when}. Deine Mitgliedschaft wird bei der Bestätigung geprüft.", confirmMembersFree: "{name}, bestätige deinen Platz in {className} am {when}. Mit Mitgliedschaft ist er kostenlos; sonst wird eine Prepaid-Stunde verwendet.", covered: "Deine Mitgliedschaft deckt diesen Kurs bereits ab, daher wurde keine Prepaid-Stunde verwendet." },
  pt: { membersOnly: "Somente para membros", freeForMembers: "Grátis para membros", discountForMembers: "{percent}% de desconto para membros", notMember: "Esta aula é somente para membros e nenhuma assinatura ativa foi encontrada para este e-mail.", confirmMembersOnly: "{name}, confirme sua vaga em {className} em {when}. Sua assinatura é verificada na confirmação.", confirmMembersFree: "{name}, confirme sua vaga em {className} em {when}. É grátis com uma assinatura; caso contrário, uma sessão pré-paga é usada.", covered: "Sua assinatura já cobre esta aula, então nenhuma sessão pré-paga foi usada." },
  ar: { membersOnly: "للأعضاء فقط", freeForMembers: "مجاني للأعضاء", discountForMembers: "خصم {percent}% للأعضاء", notMember: "هذه الحصة للأعضاء فقط، ولم يُعثر على عضوية نشطة لهذا البريد الإلكتروني.", confirmMembersOnly: "{name}، أكّد مقعدك في {className} يوم {when}. يتم التحقق من عضويتك عند التأكيد.", confirmMembersFree: "{name}، أكّد مقعدك في {className} يوم {when}. المقعد مجاني مع العضوية، وإلا تُستخدم حصة مدفوعة مسبقًا.", covered: "عضويتك تغطي هذه الحصة، لذا لم تُستخدم أي حصة مدفوعة مسبقًا." },
  id: { membersOnly: "Khusus anggota", freeForMembers: "Gratis untuk anggota", discountForMembers: "Diskon {percent}% untuk anggota", notMember: "Kelas ini khusus anggota, dan tidak ditemukan keanggotaan aktif untuk alamat email ini.", confirmMembersOnly: "{name}, konfirmasikan kursi Anda di {className} pada {when}. Keanggotaan Anda diperiksa saat konfirmasi.", confirmMembersFree: "{name}, konfirmasikan kursi Anda di {className} pada {when}. Gratis dengan keanggotaan; jika tidak, satu sesi prabayar dipakai.", covered: "Keanggotaan Anda sudah mencakup kelas ini, jadi tidak ada sesi prabayar yang dipakai." },
  ja: { membersOnly: "会員限定", freeForMembers: "会員は無料", discountForMembers: "会員は{percent}%オフ", notMember: "このクラスは会員限定です。このメールアドレスに有効な会員資格が見つかりませんでした。", confirmMembersOnly: "{name}様、{when}の{className}のお席を確認してください。確認時に会員資格を照合します。", confirmMembersFree: "{name}様、{when}の{className}のお席を確認してください。会員は無料です。会員でない場合は前払いの回数券を1回分使用します。", covered: "このクラスは会員資格に含まれているため、前払いの回数券は使用していません。" },
  zh: { membersOnly: "仅限会员", freeForMembers: "会员免费", discountForMembers: "会员享{percent}%折扣", notMember: "此课程仅限会员，未找到与此电子邮件地址关联的有效会员资格。", confirmMembersOnly: "{name}，请确认您在 {when} 的 {className} 课程名额。确认时会核对您的会员资格。", confirmMembersFree: "{name}，请确认您在 {when} 的 {className} 课程名额。会员免费；非会员将使用一次预付课时。", covered: "您的会员资格已包含此课程，因此未使用预付课时。" },
};

export interface PublicAccessInfo {
  mode: "open" | "members_only" | "members_free" | "members_discount";
  planNames: string[];
  anyPlan: boolean;
  discountPercent: number | null;
}

/** The confirmation question for a class that members get for nothing; null when the usual sentence is right. */
export function memberSeatQuestion(mode: PublicAccessInfo["mode"] | undefined, locale: Locale, vars: { name: string; className: string; when: string }): string | null {
  if (mode !== "members_only" && mode !== "members_free") return null;
  const text = ACCESS_TEXT[locale] ?? ACCESS_TEXT.en;
  return (mode === "members_only" ? text.confirmMembersOnly : text.confirmMembersFree).replace("{name}", vars.name).replace("{className}", vars.className).replace("{when}", vars.when);
}

/** The line shown under a class, or null for an open class. Never says anything about the visitor. */
export function accessLine(access: PublicAccessInfo | null | undefined, locale: Locale): string | null {
  if (!access || access.mode === "open") return null;
  const text = ACCESS_TEXT[locale] ?? ACCESS_TEXT.en;
  const base = access.mode === "members_only" ? text.membersOnly : access.mode === "members_free" ? text.freeForMembers : text.discountForMembers.replace("{percent}", String(access.discountPercent ?? 0));
  const plans = access.anyPlan ? "" : access.planNames.join(", ");
  return plans ? `${base} (${plans})` : base;
}
