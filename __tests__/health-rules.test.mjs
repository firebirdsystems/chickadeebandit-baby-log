import { describe, it, expect } from "vitest";
import {
  TEMP_METHODS, tempMethodLabel, tempC100From, tempValue, fmtTemp, isFever, tempError, repeatChoices, recentMedicines, knownMedicine,
  nextDoses, doseWait, doseWaits, latestTemperature, healthLineChangesAt, nextDatedEntry, MAX_WAIT_MIN,
} from "../src/logic.js";

const NOW = new Date("2026-10-29T18:00:00.000Z");
const at = (minutesAgo) => new Date(NOW.getTime() - minutesAgo * 60000).toISOString();
const dose = (id, minutesAgo, over = {}) => ({ id, baby_id: "b1", entry_type: "medicine", started_at: at(minutesAgo), med_name: "Motrin", med_dose: "1 ml", repeat_after_min: 360, ...over });
const temp = (id, minutesAgo, over = {}) => ({ id, baby_id: "b1", entry_type: "temperature", started_at: at(minutesAgo), temp_c100: 3850, ...over });

describe("a reading", () => {
  it("is judged a fever from 38.0 °C, and is refused outside 30 to 45 °C", () => {
    expect([2999, 3000, 4500, 4501].map((c) => tempError(c) === "")).toEqual([false, true, true, false]);
    expect(tempError(4501)).toBe("That temperature looks wrong. Check the number and the units.");
    expect(tempError(undefined)).toBe("Enter the temperature.");
    expect(["", "x", null, undefined].map((c) => isFever(c))).toEqual([false, false, false, false]);
  });
  it("is typed and shown to the tenth, and nothing is shown for none", () => {
    expect(tempC100From(" ", "metric")).toBeNull();
    expect(tempC100From(null, "metric")).toBeNull();
    expect(tempC100From("32", "imperial")).toBe(0);
    expect(tempC100From("37.84", "metric")).toBe(3780);
    expect([null, "", "x", undefined].map((c) => tempValue(c, "metric"))).toEqual(["", "", "", ""]);
    expect(tempValue("3844", "imperial")).toBe("101.2");
    expect(fmtTemp("", "imperial")).toBe("");
  });
  it("names how it was taken, or shows what is stored", () => {
    expect(TEMP_METHODS.map((m) => tempMethodLabel(m.value))).toEqual(["Rectal", "Armpit", "Ear", "Forehead", "Mouth"]);
    expect(tempMethodLabel("patch")).toBe("patch");
  });
});

describe("the last reading", () => {
  it("is this child's, taken within the last 24 hours, and not one dated ahead or with no number", () => {
    expect(latestTemperature([temp("a", 24 * 60)], "b1", NOW).id).toBe("a");
    expect(latestTemperature([temp("a", 24 * 60 + 1)], "b1", NOW)).toBeNull();
    expect(latestTemperature([temp("a", 0)], "b1", NOW).id).toBe("a");
    expect(latestTemperature([temp("a", -1), temp("b", 1, { baby_id: "b2" }), temp("c", 1, { entry_type: "note" }), temp("d", 1, { temp_c100: null }), temp("e", 1, { temp_c100: "" })], "b1", NOW)).toBeNull();
    expect(latestTemperature([temp("a", 90)], "b1", NOW, 1)).toBeNull();
    expect(latestTemperature([temp("z", 30), temp("a", 10), temp("m", 20)], "b1", NOW).id).toBe("a");
  });
});

describe("which times are read", () => {
  // The reading's own time decides whether it is the one shown.
  const seen = (iso, now) => !!latestTemperature([temp("t", 0, { started_at: iso })], "b1", new Date(now), 1000 * 24 * 365);
  const ms = (iso, wait = 1) => nextDoses([dose("d", 0, { started_at: iso, repeat_after_min: wait })], "b1", new Date("2026-05-10T12:00:00Z"))[0]?.notBefore.toISOString();
  it("an offset is taken off, and a fraction of a second kept to the millisecond", () => {
    expect(ms("2026-05-10T07:00:00-05:00")).toBe("2026-05-10T12:01:00.000Z");
    expect(ms("2026-05-10T17:30:00+05:30")).toBe("2026-05-10T12:01:00.000Z");
    expect(ms("2026-05-10T12:00:00Z")).toBe("2026-05-10T12:01:00.000Z");
    expect(ms("2026-05-10T11:59:59.5Z")).toBe("2026-05-10T12:00:59.500Z");
    expect(ms("2026-05-10T11:59:59.1239Z")).toBe("2026-05-10T12:00:59.123Z");
  });
  it("a time that does not exist is no time, rather than one rolled over to the next", () => {
    const now = "2027-06-01T00:00:00Z";
    for (const good of ["2026-01-01T00:00:00Z", "2026-12-31T23:59:59Z", "2026-05-10T12:00:00+23:59"]) expect(seen(good, now), good).toBe(true);
    for (const bad of [
      "2026-00-10T12:00:00Z", "2026-13-10T12:00:00Z", "2026-05-00T12:00:00Z", "2026-04-31T12:00:00Z", "2026-05-10T24:00:00Z", "2026-05-10T12:60:00Z",
      "2026-05-10T12:00:60Z", "2026-05-10T12:00:00+24:00", "2026-05-10T12:00:00+05:60", "2026-05-10T12:00:00", "2026-05-10T12:00Z", " 2026-05-10T12:00:00Z", "2026-05-10T12:00:00Z ", null, 5,
    ]) expect(seen(bad, now), String(bad)).toBe(false);
  });
});

describe("the medicines given before", () => {
  it("one per name, however it was cased or spaced, with the last dose's own values", () => {
    const log = [dose("a", 300, { med_name: "  infant  Tylenol", med_dose: "old" }), dose("b", 100, { med_name: " Infant Tylenol ", med_dose: null, repeat_after_min: "240" }), dose("c", 200)];
    expect(recentMedicines(log, "b1", Infinity, NOW)).toEqual([
      { med_name: "Infant Tylenol", med_dose: "", repeat_after_min: 240 }, { med_name: "Motrin", med_dose: "1 ml", repeat_after_min: 360 },
    ]);
    expect(recentMedicines(log, "b1", 1, NOW).map((m) => m.med_name)).toEqual(["Infant Tylenol"]);
    expect(knownMedicine(recentMedicines(log, "b1", Infinity, NOW), "INFANT   tylenol").repeat_after_min).toBe(240);
  });
  it("of two doses at the same moment the later id counts, whatever order they load in", () => {
    const tie = [dose("a", 10, { med_dose: "first" }), dose("b", 10, { med_dose: "second" })];
    for (const log of [tie, [...tie].reverse()]) expect(recentMedicines(log, "b1", 6, NOW)[0].med_dose).toBe("second");
  });
  it("leaves out a dose with no name, another type and another child", () => {
    expect(recentMedicines([dose("a", 1, { med_name: " " }), dose("b", 1, { med_name: null }), dose("c", 1, { entry_type: "note" }), dose("d", 1, { baby_id: "b2" }), dose("e", 1, { started_at: "soon" })], "b1", 6, NOW)).toEqual([]);
  });
  it("a wait is a whole number of minutes up to a year; anything else is none", () => {
    const wait = (v) => recentMedicines([dose("a", 1, { repeat_after_min: v })], "b1", 6, NOW)[0].repeat_after_min;
    expect([1, MAX_WAIT_MIN, MAX_WAIT_MIN + 1, 0, -60, 90.5, "", null, undefined, "soon"].map(wait)).toEqual([1, 525600, null, null, null, null, null, null, null, null]);
    expect(repeatChoices(0, -5, 90.5, "300", 300)).toEqual([240, 300, 360, 480, 720, 1440]);
  });
});

describe("not again before", () => {
  it("lists what is still waited for, soonest first, each with its own dose and time", () => {
    const log = [dose("a", 10), dose("b", 100, { med_name: "Tylenol ", med_dose: null, repeat_after_min: 240 })];
    // Tylenol: 240 - 100 = 140 minutes from now. Motrin: 360 - 10 = 350.
    expect(nextDoses(log, "b1", NOW)).toEqual([
      { name: "Tylenol", dose: "", givenAt: at(100), notBefore: new Date(at(-140)) }, { name: "Motrin", dose: "1 ml", givenAt: at(10), notBefore: new Date(at(-350)) },
    ]);
  });
  it("ends exactly when the wait does", () => {
    expect(nextDoses([dose("a", 360)], "b1", NOW)).toEqual([]);
    expect(nextDoses([dose("a", 359)], "b1", NOW)).toHaveLength(1);
  });
});

describe("a new dose too close to another", () => {
  const near = (log, chosen = null, name = "Motrin", exclude = null) => doseWaits(log, "b1", name, NOW, chosen, exclude).map((w) => w.id);
  it("is clear once the whole wait has passed, on either side", () => {
    expect(near([dose("a", 360)])).toEqual([]);
    expect(near([dose("a", 359)])).toEqual(["a"]);
    expect(near([dose("a", -360)], 360)).toEqual([]);
    expect(near([dose("a", -359)], 360)).toEqual(["a"]);
  });
  it("a wait on the form that is not one leaves a later dose to its own", () => {
    for (const chosen of [0, -5, 90.5, MAX_WAIT_MIN + 1, null, undefined]) expect(near([dose("a", -100)], chosen), String(chosen)).toEqual(["a"]);
    expect(near([dose("a", -100, { repeat_after_min: null })], MAX_WAIT_MIN)).toEqual(["a"]);
    expect(near([dose("a", -100, { repeat_after_min: null })], 1)).toEqual([]);
    expect(near([dose("a", -100, { repeat_after_min: null })], MAX_WAIT_MIN + 1)).toEqual([]);
  });
  it("a dose at the very same time was given before this one: its own wait judges it, and the next one after is looked at too", () => {
    expect(near([dose("a", 0, { repeat_after_min: null })], 240)).toEqual([]);
    expect(near([dose("a", 0), dose("b", -3)], 240)).toEqual(["a", "b"]);
  });
  it("names the dose, how much, when, and until when", () => {
    expect(doseWait([dose("a", 60, { med_name: " Motrin ", med_dose: null })], "b1", "motrin", NOW)).toEqual({ id: "a", name: "Motrin", dose: "", givenAt: at(60), notBefore: new Date(at(-300)) });
    expect(doseWait([], "b1", "motrin", NOW)).toBeNull();
  });
  it("looks at this child's doses of that medicine only, without the one being saved", () => {
    expect(near([dose("a", 5, { baby_id: "b2" }), dose("b", 5, { med_name: "Tylenol" }), dose("c", 5)])).toEqual(["c"]);
    expect(near([dose("a", 5), dose("b", 20)], null, "Motrin", "a")).toEqual(["b"]);
    expect(near([dose("a", 5, { med_name: "" })], null, "  ")).toEqual([]);
  });
});

describe("when the health line changes by itself", () => {
  // Noon on this device's clock, so midnight is 12 hours off.
  const noon = new Date(2026, 5, 10, 12, 0);
  const midnight = new Date(2026, 5, 11, 0, 0).getTime();
  const ago = (minutes) => new Date(noon.getTime() - minutes * 60000).toISOString();
  const next = (log) => healthLineChangesAt(log, "b1", noon);
  const inMin = (m) => noon.getTime() + m * 60000;
  it("is the soonest thing on it to end, or midnight", () => {
    expect(next([dose("a", 0, { started_at: ago(60) })])).toBe(inMin(300));
    expect(next([temp("t", 0, { started_at: ago(20 * 60) })])).toBe(inMin(4 * 60));
    expect(next([temp("t", 0, { started_at: ago(60) })])).toBe(midnight);
    expect(next([dose("a", 0, { started_at: ago(0), repeat_after_min: 1440 })])).toBe(midnight);
    expect(next([dose("a", 0, { started_at: ago(60) }), dose("b", 0, { med_name: "Tylenol", started_at: ago(60), repeat_after_min: 240 }), temp("t", 0, { started_at: ago(23 * 60) })])).toBe(inMin(60));
  });
  it("an entry dated ahead brings the next change forward; with nothing shown, midnight does not matter", () => {
    expect(next([temp("t", 0, { started_at: ago(-13 * 60) })])).toBe(inMin(13 * 60));
    expect(next([dose("a", 0, { started_at: ago(60) }), temp("t", 0, { started_at: ago(-10) })])).toBe(inMin(10));
    expect(next([dose("a", 0, { started_at: ago(600) })])).toBeNull();
  });
  it("the soonest dated ahead is this child's, a medicine or a temperature, after now", () => {
    const log = [temp("a", -30), dose("b", -20), dose("c", -40), temp("d", -5, { baby_id: "b2" }), temp("e", -5, { entry_type: "feed" }), dose("f", 0), dose("g", -1, { started_at: "soon" })];
    expect(nextDatedEntry(log, "b1", NOW)).toBe(NOW.getTime() + 20 * 60000);
    expect(nextDatedEntry([dose("f", 0)], "b1", NOW)).toBeNull();
  });
});
