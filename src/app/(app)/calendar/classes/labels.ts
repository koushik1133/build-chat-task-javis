/** Display labels for the scheduling page (client-safe: no DB imports). */
export const RESOURCE_KINDS = [
  { id: "room", label: "Room" },
  { id: "equipment", label: "Equipment" },
  { id: "vehicle", label: "Vehicle" },
  { id: "other", label: "Other" },
] as const;

export const STAFF_MODES_LABEL = [
  { id: "any", label: "Any qualified person (first free)" },
  { id: "specific", label: "A specific person (customer picks)" },
  { id: "round_robin", label: "Take turns (whoever has had fewest)" },
  { id: "collective", label: "Everyone ticked, together" },
] as const;
