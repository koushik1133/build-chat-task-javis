/**
 * The screens read stored marketing JSON, and start a new form, without zod. These hold those hand written versions to
 * what the schemas (which the server uses) give.
 */
import { describe, expect, it } from "vitest";
import { AudienceDefinitionSchema, SequenceStepSchema, SequenceTriggerConfigSchema, parseAudienceDefinition, parseSteps, parseTriggerConfig } from "@/lib/marketing/types";
import { AUDIENCE_FIELDS, STEP_FIELDS, TRIGGER_FIELDS, readAudienceDefinition, readSteps, readTriggerConfig } from "@/lib/marketing/types.shared";
import { SettingsSchema } from "@/lib/forms/types";
import { blankFormSettings } from "@/lib/forms/types.shared";

const long = (n: number) => "x".repeat(n);
const VALUES: unknown[] = [
  undefined, null, true, false, 0, 1, 1.5, -1, 3650, 3651, 8760, 8761, "", "  ", " a ", "email", "sms", "lead", "marketing_sms",
  long(60), long(61), ` ${long(60)} `, long(80), long(81), long(120), long(121), long(300), long(301), long(50_000), long(50_001),
  [], ["lead"], ["nobody"], [" vip "], [""], [1], Array(11).fill("lead"), Array(21).fill("t"), Array(20).fill("t"), {}, { a: 1 },
];

/** Deterministic, so a failure can be run again. */
function random(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}
function cases(keys: string[], n = 6000): unknown[] {
  const next = random(7);
  const pick = <T>(a: T[]) => a[Math.floor(next() * a.length)];
  const single = keys.flatMap((k) => VALUES.map((v) => ({ [k]: v })));
  const mixed = Array.from({ length: n }, () => Object.fromEntries(Array.from({ length: Math.floor(next() * 4) }, () => [pick([...keys, ...keys, ...keys, "evil"]), pick(VALUES)])));
  return [...single, ...mixed, ...VALUES];
}
const json = (v: unknown) => JSON.stringify(v) ?? "";

describe("stored marketing JSON", () => {
  it("knows exactly the fields the schemas know", () => {
    expect(Object.keys(AUDIENCE_FIELDS)).toEqual(Object.keys(AudienceDefinitionSchema.shape));
    expect(Object.keys(STEP_FIELDS)).toEqual(Object.keys(SequenceStepSchema.shape));
    expect(Object.keys(TRIGGER_FIELDS)).toEqual(Object.keys(SequenceTriggerConfigSchema.shape));
  });

  it("reads audiences and triggers the same way", () => {
    for (const v of cases(Object.keys(AUDIENCE_FIELDS))) expect(readAudienceDefinition(json(v)), json(v).slice(0, 200)).toEqual(parseAudienceDefinition(json(v)));
    for (const v of cases(Object.keys(TRIGGER_FIELDS), 500)) expect(readTriggerConfig(json(v)), json(v).slice(0, 200)).toEqual(parseTriggerConfig(json(v)));
    for (const raw of [null, undefined, "", "not json", "[1]"]) expect(readAudienceDefinition(raw)).toEqual(parseAudienceDefinition(raw));
  });

  it("reads sequence steps the same way", () => {
    const good = { delay_hours: 2, channel: "sms", body_md: "hi" };
    let accepted = 0;
    for (const v of cases(Object.keys(STEP_FIELDS))) {
      for (const list of [[v], [{ ...good, ...(v as object) }], [good, v]]) {
        const want = parseSteps(json(list));
        expect(readSteps(json(list)), json(list).slice(0, 200)).toEqual(want);
        accepted += want.length;
      }
    }
    expect(accepted).toBeGreaterThan(200);
    for (const raw of [null, "", "{}", "nope", "[]"]) expect(readSteps(raw)).toEqual(parseSteps(raw));
  });
});

it("a new form starts with what the schema would fill in", () => {
  expect(blankFormSettings()).toEqual(SettingsSchema.parse({}));
});
