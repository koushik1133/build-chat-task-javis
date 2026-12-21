import { describe, expect, it } from "vitest";
import { cleanPhone, dialable, parseLeadData } from "../parse";

describe("parseLeadData", () => {
  it("reads the standard widget fields, including the phone number", () => {
    const f = parseLeadData(JSON.stringify({ name: "Ana Diaz", email: "Ana@Example.com", phone: "+44 7700 900123", company: "Diaz Ltd", message: "Can you quote a kitchen?", source: "website contact" }));
    expect(f).toMatchObject({ name: "Ana Diaz", email: "ana@example.com", phone: "+44 7700 900123", company: "Diaz Ltd", message: "Can you quote a kitchen?", source: "website contact", extra: [] });
  });

  it("finds a phone number under whatever the form called it", () => {
    for (const key of ["mobile", "Tel", "phone_number", "your-number", "WhatsApp"]) {
      expect(parseLeadData({ name: "A", [key]: "020 7946 0958" }).phone, key).toBe("020 7946 0958");
    }
  });

  it("does not mistake junk for a phone or an email", () => {
    const f = parseLeadData({ name: "A", phone: "call me", email: "not an email" });
    expect(f.phone).toBeNull();
    expect(f.email).toBeNull();
    // What could not be read stays visible as extra so nothing the visitor wrote is lost.
    expect(f.extra.map((e) => e.value)).toEqual(expect.arrayContaining(["call me", "not an email"]));
  });

  it("joins a first and last name and lists the remaining answers", () => {
    const f = parseLeadData({ first_name: "Ana", last_name: "Diaz", "Preferred day": "Tuesday", budget: "5000", _internal: "x" });
    expect(f.name).toBe("Ana Diaz");
    expect(f.extra).toEqual([{ label: "Preferred day", value: "Tuesday" }, { label: "Budget", value: "5000" }]);
  });

  it("survives unreadable data", () => {
    expect(parseLeadData("not json")).toMatchObject({ name: null, email: null, phone: null, message: null, extra: [] });
    expect(parseLeadData(null).extra).toEqual([]);
    expect(parseLeadData("[1,2]").name).toBeNull();
  });
});

describe("phone helpers", () => {
  it("accepts dialable numbers only", () => {
    expect(cleanPhone("+1 (555) 010-0001")).toBe("+1 (555) 010-0001");
    expect(cleanPhone("12345")).toBeNull();
    expect(cleanPhone("<script>")).toBeNull();
    expect(cleanPhone("1".repeat(20))).toBeNull();
  });
  it("makes a tel: safe number", () => {
    expect(dialable("+44 (0) 7700-900123")).toBe("+4407700900123");
    expect(dialable("020 7946 0958")).toBe("02079460958");
  });
});
