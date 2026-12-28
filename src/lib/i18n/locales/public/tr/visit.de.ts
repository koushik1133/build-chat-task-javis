import type { visit } from "../source/visit";

export const visit_de: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "Wohin sollen wir kommen?",
  "public.booking.visit.line1": "Straße und Hausnummer",
  "public.booking.visit.line2": "Wohnung, Büro oder Etage (optional)",
  "public.booking.visit.city": "Ort",
  "public.booking.visit.state": "Bundesland oder Region (optional)",
  "public.booking.visit.postalCode": "Postleitzahl",
  "public.booking.visit.country": "Land (optional)",
  "public.booking.visit.invalid": "Bitte geben Sie die Adresse für den Besuch an: Straße und Hausnummer sowie Ort oder Postleitzahl.",
};
