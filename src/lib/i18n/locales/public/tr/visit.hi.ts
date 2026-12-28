import type { visit } from "../source/visit";

export const visit_hi: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "हमें कहाँ आना है?",
  "public.booking.visit.line1": "सड़क का पता",
  "public.booking.visit.line2": "अपार्टमेंट, सुइट या मंज़िल (वैकल्पिक)",
  "public.booking.visit.city": "शहर या कस्बा",
  "public.booking.visit.state": "राज्य या क्षेत्र (वैकल्पिक)",
  "public.booking.visit.postalCode": "पिन कोड",
  "public.booking.visit.country": "देश (वैकल्पिक)",
  "public.booking.visit.invalid": "कृपया विज़िट का पता दर्ज करें: सड़क का पता और शहर या पिन कोड।",
};
