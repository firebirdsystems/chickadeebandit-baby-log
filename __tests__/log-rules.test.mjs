import { describe, it, expect } from "vitest";
import {
  ENTRY_TYPES, typeMeta, fmtDuration, timeAgo, dayKey, groupByDay, summarizeDay, runningSleep, ageLabel, entryDetail, searchableFields, storedDiffers, changedFields,
  sortShifts, runningShift, canEditShift, shiftLength, shiftTimesError, latestHandoff, hoursByMember, localStamp,
  isCalendarDate, defaultRecordRange, recordRangeError, recordUrl,
  REMINDER_KINDS, reminderMinutes, suggestedMinutes, fmtMinutes, reminderChoices, nextReminders,
} from "../src/logic.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** An instant from this device's wall clock, as the page stores it. */
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();

describe("durations and ages of an entry", () => {
  it("a duration rounds down to the minute, with hours from 60 on", () => {
    expect([0, MIN - 1, MIN, 59 * MIN, HOUR, 10 * HOUR + 59 * MIN + 59_999].map(fmtDuration)).toEqual(["<1m", "<1m", "1m", "59m", "1h 00m", "10h 59m"]);
    expect([undefined, NaN, Infinity].map(fmtDuration)).toEqual(["", "", ""]);
  });
  it("time ago changes unit at a minute, an hour and a day", () => {
    const now = new Date("2026-05-10T12:00:00Z");
    const ago = (ms) => timeAgo(new Date(now.getTime() - ms).toISOString(), now);
    expect([-5 * MIN, 59_999, MIN, 59 * MIN, HOUR, 23 * HOUR + 59 * MIN, DAY, 3 * DAY - 1].map(ago))
      .toEqual(["just now", "just now", "1m ago", "59m ago", "1h ago", "23h ago", "1d ago", "2d ago"]);
  });
});

describe("the day an entry is on", () => {
  it("is this device's calendar day, zero-padded", () => {
    expect(dayKey(local(2026, 1, 5, 0, 0))).toBe("2026-01-05");
    expect(dayKey(local(2026, 12, 31, 23, 59))).toBe("2026-12-31");
    expect(dayKey("nope")).toBe("");
  });
  it("groups a mixed-up log by day, newest first, and leaves the log as it was", () => {
    const log = [
      { id: "a", started_at: local(2026, 5, 1, 8) }, { id: "b", started_at: local(2026, 5, 2, 0, 1) },
      { id: "c", started_at: local(2026, 5, 1, 23, 59) }, { id: "d", started_at: local(2026, 5, 2, 9) },
    ];
    expect(groupByDay(log).map((g) => [g.key, g.entries.map((e) => e.id)])).toEqual([["2026-05-02", ["d", "b"]], ["2026-05-01", ["c", "a"]]]);
    expect(log.map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
    expect(groupByDay([])).toEqual([]);
  });
});

describe("a day's totals", () => {
  const now = new Date(2026, 4, 1, 15, 0);
  const sum = (entries) => summarizeDay(entries, "2026-05-01", now);
  it("counts only that day's entries, each under its own type", () => {
    expect(sum([
      { entry_type: "feed", started_at: local(2026, 5, 1, 13) },
      { entry_type: "feed", started_at: local(2026, 5, 1, 6) },
      { entry_type: "feed", started_at: local(2026, 5, 1, 10) },
      { entry_type: "feed", started_at: local(2026, 4, 30, 23, 59) },
      { entry_type: "diaper", started_at: local(2026, 5, 1, 7) },
      { entry_type: "diaper", started_at: local(2026, 5, 2, 0) },
      { entry_type: "sleep", started_at: local(2026, 5, 1, 1), ended_at: local(2026, 5, 1, 3) },
      { entry_type: "sleep", started_at: local(2026, 5, 1, 9), ended_at: local(2026, 5, 1, 9, 30) },
      { entry_type: "pump", started_at: local(2026, 5, 1, 9), ended_at: local(2026, 5, 1, 10) },
    ])).toEqual({ feedCount: 3, lastFeedAt: local(2026, 5, 1, 13), diaperCount: 1, sleepMs: 150 * MIN, sleeping: false });
  });
  it("adds a nap still running up to now", () => {
    expect(sum([
      { entry_type: "sleep", started_at: local(2026, 5, 1, 9), ended_at: local(2026, 5, 1, 10) },
      { entry_type: "sleep", started_at: local(2026, 5, 1, 14, 30), ended_at: null },
    ])).toMatchObject({ sleepMs: 90 * MIN, sleeping: true });
  });
  it("a nap with a wrong end, or one dated ahead, never takes time off the total", () => {
    const good = { entry_type: "sleep", started_at: local(2026, 5, 1, 9), ended_at: local(2026, 5, 1, 10) };
    expect(sum([good, { ...good, ended_at: local(2026, 5, 1, 8) }, { ...good, ended_at: "later" }]).sleepMs).toBe(HOUR);
    expect(sum([good, { entry_type: "sleep", started_at: local(2026, 5, 1, 20), ended_at: null }]).sleepMs).toBe(HOUR);
  });
  it("a day with nothing logged is all zeros, with no last feed", () => {
    expect(sum([])).toEqual({ feedCount: 0, lastFeedAt: null, diaperCount: 0, sleepMs: 0, sleeping: false });
  });
});

describe("the running nap", () => {
  it("is this child's newest sleep with no end, never a running pump", () => {
    const e = (id, over = {}) => ({ id, baby_id: "b1", entry_type: "sleep", started_at: "2026-05-01T09:00:00.000Z", ended_at: null, ...over });
    const log = [
      e("old"), e("new", { started_at: "2026-05-01T11:00:00.000Z", ended_at: "" }), e("done", { started_at: "2026-05-01T12:00:00.000Z", ended_at: "2026-05-01T13:00:00.000Z" }),
      e("pump", { entry_type: "pump", started_at: "2026-05-01T12:30:00.000Z" }), e("sibling", { baby_id: "b2", started_at: "2026-05-01T12:30:00.000Z" }),
    ];
    expect(runningSleep(log, "b1").id).toBe("new");
    expect(runningSleep(log.slice(2), "b1")).toBeNull();
  });
});

describe("the child's age", () => {
  const now = new Date(2026, 5, 30, 18, 0);
  const born = (days) => { const d = new Date(2026, 5, 30 - days, 12); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  it("is in days to two weeks, weeks to ten, then months to two years", () => {
    expect([0, 1, 2, 13, 14, 20, 21, 69, 70].map((d) => ageLabel(born(d), now)))
      .toEqual(["0 days", "1 day", "2 days", "13 days", "2 weeks", "2 weeks", "3 weeks", "9 weeks", "2 months"]);
    expect(ageLabel("2024-08-15", now)).toBe("22 months");
    expect(ageLabel("2024-06-15", now)).toBe("2 years");
    expect(ageLabel("2023-07-15", now)).toBe("2 years");
  });
  it("is empty for a birth date still ahead or not a date", () => {
    expect(["2026-07-01", "nope", null].map((d) => ageLabel(d, now))).toEqual(["", "", ""]);
  });
  it("gains each month on the day of the month the child was born", () => {
    const at = (day, hour = 9) => ageLabel("2025-06-30", new Date(`${day}T${String(hour).padStart(2, "0")}:00:00`));
    expect(["2025-12-29", "2025-12-30", "2026-06-29", "2026-06-30", "2027-06-29", "2027-06-30", "2028-06-29", "2028-06-30"].map((d) => at(d)))
      .toEqual(["5 months", "6 months", "11 months", "12 months", "23 months", "2 years", "2 years", "3 years"]);
  });
  it("counts days from midnight, not from noon", () => {
    const at = (day, hour) => ageLabel("2026-06-10", new Date(`${day}T${String(hour).padStart(2, "0")}:30:00`));
    expect([at("2026-06-10", 0), at("2026-06-11", 0), at("2026-06-11", 23), at("2026-06-24", 7)]).toEqual(["0 days", "1 day", "1 day", "2 weeks"]);
  });
});

describe("an entry's line", () => {
  it("shows what each type recorded and leaves out what was not said", () => {
    const line = (e, units) => entryDetail(e, units);
    expect(line({ entry_type: "feed", feed_kind: "nurse-left", amount_ml: null })).toBe("Nursed (L)");
    expect(line({ entry_type: "feed", feed_kind: "nurse-right", amount_ml: "" })).toBe("Nursed (R)");
    expect(line({ entry_type: "feed", feed_kind: "solids", amount_ml: 0 })).toBe("Solids · 0 ml");
    expect(line({ entry_type: "feed", feed_kind: "", amount_ml: 60 })).toBe("60 ml");
    expect(line({ entry_type: "pump", amount_ml: 80, feed_kind: "bottle" })).toBe("80 ml");
    expect(line({ entry_type: "pump", amount_ml: null })).toBe("");
    expect(line({ entry_type: "pump", amount_ml: "" })).toBe("");
    expect(["wet", "dirty", "both", "", "green"].map((k) => line({ entry_type: "diaper", diaper_kind: k }))).toEqual(["Wet", "Dirty", "Wet + dirty", "", "green"]);
    expect(line({ entry_type: "medicine", med_name: "", med_dose: "2 ml" })).toBe("2 ml");
    expect(line({ entry_type: "medicine", med_name: "Motrin", med_dose: "" })).toBe("Motrin");
    expect(line({ entry_type: "temperature", temp_c100: null, temp_method: "armpit" })).toBe("Armpit");
    expect(line({ entry_type: "temperature", temp_c100: 3700, temp_method: "ear" })).toBe("37.0 °C · Ear");
    expect(line({ entry_type: "note", amount_ml: 5, note: "x" })).toBe("");
  });
  it("each type has its own name, and one this page does not know reads as a note", () => {
    expect(ENTRY_TYPES.map((t) => typeMeta(t.value).label)).toEqual(["Feed", "Diaper", "Sleep", "Pump", "Temperature", "Medicine", "Note"]);
    expect(typeMeta("bath")).toEqual({ value: "note", label: "Note", glyph: "note" });
  });
});

describe("what search looks in", () => {
  const item = { note: "n", entry_type: "feed", feed_kind: "bottle", diaper_kind: "wet", med_name: "Motrin", med_dose: "2 ml", temp_method: "ear", temp_c100: 3900 };
  it("is every word on the entry, and the reading only of a temperature", () => {
    expect(searchableFields(item)).toEqual(["n", "feed", "bottle", "wet", "Motrin", "2 ml", "ear"]);
    expect(searchableFields({ ...item, entry_type: "temperature" }).slice(7)).toEqual(["39.0 °C", "102.2 °F", "fever"]);
    // 37.97 °C is shown as 38.0 °C, a fever, though 100.3 °F is not: either finds it.
    expect(searchableFields({ ...item, entry_type: "temperature", temp_c100: 3797 }).slice(7)).toEqual(["38.0 °C", "100.3 °F", "fever"]);
    expect(searchableFields({ ...item, entry_type: "temperature", temp_c100: 3700 }).slice(7)).toEqual(["37.0 °C", "98.6 °F", ""]);
  });
});

describe("what an edit changed", () => {
  it("a missing column is the same as an empty one, and 0 is neither", () => {
    expect(changedFields({}, { note: "", amount_ml: null })).toEqual({});
    expect(changedFields({ amount_ml: null }, { amount_ml: 0 })).toEqual({ amount_ml: 0 });
    expect(changedFields({ note: "x" }, { note: "" })).toEqual({ note: "" });
    expect(storedDiffers(null, { note: "" })).toBe(false);
    expect(storedDiffers(null, { note: "x" })).toBe(true);
    // One changed field among several is a difference.
    expect(storedDiffers({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(true);
  });
});

describe("shifts", () => {
  const NOW = new Date("2026-03-10T18:00:00.000Z");
  const s = (id, over = {}) => ({ id, member_id: "m1", member_name: "Pat", started_at: "2026-03-10T08:00:00.000Z", ended_at: "", handoff: "", ...over });
  it("two started at the same moment keep one order, whatever order they load in", () => {
    expect(sortShifts([s("a"), s("b")]).map((x) => x.id)).toEqual(["b", "a"]);
    expect(sortShifts([s("b"), s("a")]).map((x) => x.id)).toEqual(["b", "a"]);
    expect(sortShifts([s("a", { started_at: null }), s("b")]).map((x) => x.id)).toEqual(["b", "a"]);
  });
  it("a member's running shift is the newest of theirs", () => {
    const rows = [s("old", { started_at: "2026-03-09T08:00:00.000Z" }), s("new"), s("other", { member_id: "m2", started_at: "2026-03-10T10:00:00.000Z" })];
    expect(runningShift(rows, "m1").id).toBe("new");
    // A row with nobody on it is not the shift of a page that does not know its member.
    expect(runningShift([s("x", { member_id: undefined })], undefined)).toBeNull();
  });
  it("a member with no id edits nothing, not even a shift with nobody on it", () => {
    expect(canEditShift({}, { id: "x" }, false)).toBe(false);
    expect(canEditShift({ id: "m1" }, null, true)).toBe(false);
  });
  it("a length needs two real times in order; the same minute is under one", () => {
    expect(shiftLength("2026-03-09T08:00:00.000Z", "2026-03-09T08:00:00.000Z")).toBe("<1m");
    expect(shiftLength("nope", "2026-03-09T08:00:00.000Z")).toBe("");
  });
  it("says exactly what is wrong with a shift's times, and allows up to now and up to two days", () => {
    const err = (start, end) => shiftTimesError(start, end, NOW);
    const now = NOW.toISOString();
    expect(err("nope", "")).toBe("Choose when the shift started.");
    expect(err(now, "")).toBe("");
    expect(err("2026-03-10T18:00:00.001Z", "")).toBe("A shift cannot start in the future.");
    expect(err("2026-03-10T08:00:00.000Z", null)).toBe("Choose when the shift ended.");
    expect(err("2026-03-10T08:00:00.000Z", "2026-03-10T18:00:00.001Z")).toBe("A shift cannot end in the future.");
    expect(err("2026-03-10T08:00:00.000Z", "2026-03-10T08:00:00.000Z")).toBe("The shift must end after it starts.");
    expect(err("2026-03-08T18:00:00.000Z", now)).toBe("");
    expect(err("2026-03-08T17:59:59.999Z", now)).toBe("A shift cannot be longer than two days. Check the dates.");
    // One left running for days is only judged once it ends.
    expect(err("2026-03-01T08:00:00.000Z", "")).toBe("");
  });
  it("the handoff to read first is the last one left by a shift that has ended", () => {
    const rows = [
      s("a", { ended_at: "2026-03-09T12:00:00.000Z", handoff: "older" }), s("b", { ended_at: "2026-03-10T12:00:00.000Z", handoff: "newest" }),
      s("c", { ended_at: "2026-03-10T13:00:00.000Z", handoff: "   " }), s("d", { handoff: "still running" }), s("e", { ended_at: "2026-03-10T14:00:00.000Z", handoff: null }),
    ];
    expect(latestHandoff(rows).id).toBe("b");
    const tie = [s("x", { ended_at: "2026-03-10T12:00:00.000Z", handoff: "x" }), s("y", { ended_at: "2026-03-10T12:00:00.000Z", handoff: "y" })];
    expect([latestHandoff(tie).id, latestHandoff(tie.reverse()).id]).toEqual(["y", "y"]);
  });
  it("hours: shifts that started in the last 7 days, by default, and only ones with a real length", () => {
    const at = (ms) => new Date(NOW.getTime() - ms).toISOString();
    const rows = [
      s("edge", { started_at: at(7 * DAY), ended_at: at(7 * DAY - HOUR) }),
      s("before", { started_at: at(7 * DAY + 1), ended_at: at(7 * DAY - HOUR) }),
      s("bad", { started_at: "nope", ended_at: at(0) }), s("bad2", { started_at: at(HOUR), ended_at: "nope" }),
      s("backwards", { started_at: at(HOUR), ended_at: at(2 * HOUR) }), s("running", { started_at: at(5 * HOUR) }),
    ];
    expect(hoursByMember(rows, undefined, NOW)).toEqual([{ member_id: "m1", member_name: "Pat", minutes: 60 }]);
  });
  it("hours: a member's name comes from any shift that has one, and equal hours keep one order", () => {
    const end = "2026-03-10T09:00:00.000Z";
    const rows = [s("1", { member_id: "m2", member_name: undefined, ended_at: end }), s("2", { ended_at: end }), s("3", { member_id: "m2", member_name: "Gran", ended_at: end }), s("4", { ended_at: end, member_name: "Patricia" })];
    expect(hoursByMember(rows, 7, NOW)).toEqual([{ member_id: "m1", member_name: "Pat", minutes: 120 }, { member_id: "m2", member_name: "Gran", minutes: 120 }]);
    // A shift of no length is no hours, not a line reading 0.
    expect(hoursByMember([s("z", { ended_at: "2026-03-10T08:00:00.000Z" })], 7, NOW)).toEqual([]);
    expect(hoursByMember([s("n", { member_name: undefined, ended_at: end })], 7, NOW)[0].member_name).toBe("");
  });
});

describe("the household's clock", () => {
  it("with no usable zone, an instant is written on this device's clock", () => {
    expect(localStamp(local(2026, 1, 5, 7, 8), "")).toBe("2026-01-05T07:08");
    expect(localStamp(local(2026, 11, 25, 17, 45), "Not/AZone")).toBe("2026-11-25T17:45");
  });
  it("every part is the zone's, across a year end and a half-hour offset", () => {
    expect(localStamp("2026-12-31T19:05:00.000Z", "Asia/Kolkata")).toBe("2027-01-01T00:35");
  });
});

describe("the report's dates", () => {
  it("a calendar date is a real day, written in full", () => {
    expect(["2024-02-29", "2000-02-29", "0050-01-01", "2026-12-31"].map(isCalendarDate)).toEqual([true, true, true, true]);
    expect(["2026-02-29", "1900-02-29", "2026-00-10", "2026-13-01", "2026-04-31", "2026-04-00", "2026-4-1", "2026-04-011", "x2026-04-01", "", null].filter(isCalendarDate)).toEqual([]);
  });
  it("covers fourteen days, across a year end too, and nothing for a day that is not one", () => {
    expect(defaultRecordRange("2026-01-05")).toEqual({ from: "2025-12-23", to: "2026-01-05" });
    expect(defaultRecordRange("2026-02-30")).toEqual({ from: "", to: "" });
  });
  it("names the bound that is wrong; one day, or an open end, can be opened", () => {
    expect(recordRangeError("nope", "2026-03-01")).toBe("From is not a date.");
    expect(recordRangeError("2026-03-01", "nope")).toBe("To is not a date.");
    expect(recordRangeError("2026-03-02", "2026-03-01")).toBe("From must not be later than To.");
    expect(recordRangeError("2026-03-01", "2026-03-01")).toBe("");
    expect(recordRangeError("2026-03-01", "")).toBe("");
    expect(recordRangeError("", "2026-03-01")).toBe("");
  });
  it("the address carries the dates that are set", () => {
    expect(recordUrl("/r", "a/b", "csv", "2026-03-01", "", "https://x.test/run/")).toBe("https://x.test/r/a%2Fb?format=csv&from=2026-03-01");
  });
});

describe("reminders", () => {
  const kind = (id) => REMINDER_KINDS.find((k) => k.id === id);
  it("a wait is 1 minute to 72 hours; under a minute, or not a number, is off", () => {
    const minutes = (v) => reminderMinutes({ feed_interval_min: v }, kind("feed"));
    expect([1, 0.5, 4320, 4320.5, " ", "45", true, Infinity].map(minutes)).toEqual([1, null, 4320, 4320, null, 45, null, null]);
    expect(reminderMinutes(null, kind("feed"))).toBeNull();
  });
  it("the suggested wait steps up at each age on the table", () => {
    const now = new Date(2026, 5, 30, 18, 0);
    const born = (days) => { const d = new Date(2026, 5, 30 - days, 12); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const at = (id, days) => days.map((d) => suggestedMinutes(id, born(d), now));
    expect(at("wake_window", [0, 27, 28, 55, 56, 90, 91, 121, 122, 182, 183, 273, 274, 364, 365, 547, 548]))
      .toEqual([60, 60, 75, 75, 90, 90, 105, 105, 135, 135, 165, 165, 195, 195, 270, 270, 330]);
    expect(at("feed", [0, 55, 56, 182, 183, 900])).toEqual([180, 180, 210, 210, 240, 240]);
    expect(["", "nope", "2026-07-05"].map((d) => suggestedMinutes("wake_window", d, now))).toEqual([90, 90, 90]);
    // Newborn on the morning of the birth too.
    expect(suggestedMinutes("wake_window", "2026-06-30", new Date(2026, 5, 30, 8, 0))).toBe(60);
  });
  it("offers every quarter hour of each kind's range, in order, with the stored value in its place", () => {
    const range = (from, to) => Array.from({ length: (to - from) / 15 + 1 }, (_, i) => from + i * 15);
    expect(reminderChoices("feed")).toEqual(range(60, 360));
    expect(reminderChoices("wake_window")).toEqual(range(30, 420));
    expect(reminderChoices("long_nap")).toEqual(range(30, 300));
    expect(reminderChoices("long_nap", 45, 1, 4320, 4321, 0, 32.5, null, "50")).toEqual([1, ...range(30, 300), 4320]);
  });
  it("writes a wait in hours and minutes", () => {
    expect([1, 59, 60, 61, 1440].map(fmtMinutes)).toEqual(["1 min", "59 min", "1 h", "1 h 1 min", "24 h"]);
  });
  it("counts each kind from its own anchor, in the order the tab lists them", () => {
    const baby = { id: "b1", feed_interval_min: 180, wake_window_min: 90, max_nap_min: 120 };
    const e = (id, entry_type, started_at, ended_at = null) => ({ id, baby_id: "b1", entry_type, started_at, ended_at });
    const out = (log) => nextReminders(baby, log).map((r) => [r.kind.id, r.minutes, r.dueAt.toISOString()]);
    expect(out([
      e("d", "diaper", "2026-05-01T12:00:00.000Z"), e("f", "feed", "2026-05-01T09:00:00.000Z"), e("s", "sleep", "2026-05-01T10:00:00.000Z", "2026-05-01T11:00:00.000Z"),
    ])).toEqual([["feed", 180, "2026-05-01T12:00:00.000Z"], ["wake_window", 90, "2026-05-01T12:30:00.000Z"]]);
    expect(out([e("s", "sleep", "2026-05-01T10:00:00.000Z")])).toEqual([["long_nap", 120, "2026-05-01T12:00:00.000Z"]]);
    expect(out([])).toEqual([]);
    // Two sleeps logged from the same start: the later id counts, whatever order they load in.
    const tie = [e("a", "sleep", "2026-05-01T10:00:00.000Z", "2026-05-01T11:00:00.000Z"), e("b", "sleep", "2026-05-01T10:00:00.000Z", "2026-05-01T11:30:00.000Z")];
    for (const log of [tie, [...tie].reverse()]) expect(out(log)).toEqual([["wake_window", 90, "2026-05-01T13:00:00.000Z"]]);
    // The latest start counts, not the highest id.
    const feeds = [e("a", "feed", "2026-05-01T09:00:00.000Z"), e("z", "feed", "2026-05-01T06:00:00.000Z")];
    for (const log of [feeds, [...feeds].reverse()]) expect(out(log)).toEqual([["feed", 180, "2026-05-01T12:00:00.000Z"]]);
    // A time with anything around it is not the instant the hub ranks by.
    for (const bad of [" 2026-05-01T09:00:00.000Z", "2026-05-01T09:00:00.000Z "]) expect(out([e("f", "feed", bad)])).toEqual([]);
    // An end that is not an instant holds the wake window, as the hub reads it.
    expect(out([e("s", "sleep", "2026-05-01T10:00:00.000Z", "11:00")])).toEqual([]);
  });
});
