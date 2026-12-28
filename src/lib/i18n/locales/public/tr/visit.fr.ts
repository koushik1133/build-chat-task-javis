import type { visit } from "../source/visit";

export const visit_fr: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "Où devons-nous venir ?",
  "public.booking.visit.line1": "Adresse",
  "public.booking.visit.line2": "Appartement, bureau ou étage (facultatif)",
  "public.booking.visit.city": "Ville",
  "public.booking.visit.state": "État ou région (facultatif)",
  "public.booking.visit.postalCode": "Code postal",
  "public.booking.visit.country": "Pays (facultatif)",
  "public.booking.visit.invalid": "Veuillez saisir l'adresse de la visite : une adresse postale et une ville ou un code postal.",
};
