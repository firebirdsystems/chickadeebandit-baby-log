import { describe, it, expect, beforeEach } from "vitest";
import {
  insertBabyStatement, saveRemindersStatement, newEntryRow, insertEntryStatement, updateEntryStatement, endSleepStatement,
  insertShiftStatement, updateShiftStatement, insertGrowthStatement, updateGrowthStatement, mergeLogReads,
  entryFieldsFrom, growthFieldsFrom, shiftTimesFrom, doseWaitKey, hasUnseenWait,
} from "../src/page-logic.js";

/** The columns an INSERT names, each with the value it gets: a parameter, or the literal written in the SQL. */
function inserted({ sql, params }) {
  const [, table, cols, values] = /^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)$/.exec(sql);
  const rest = [...params];
  const row = Object.fromEntries(cols.split(",").map((c, i) => {
    const v = values.split(",")[i].trim();
    return [c.trim(), v === "?" ? rest.shift() : Number(v)];
  }));
  expect(rest, "every parameter is bound").toEqual([]);
  expect(values.split(",")).toHaveLength(cols.split(",").length);
  return { table, row };
}

/** A datetime-local input's text, on this device's clock, as the instant the page stores. */
const instant = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).toISOString();

describe("what each insert stores, column by column", () => {
  it("a child starts unarchived", () => {
    expect(inserted(insertBabyStatement({
      id: "b1", name: "Willow", birth_date: "2026-04-20", sex: "female", emoji: "👶", archived: 0, created_by: "m1", created_at: "2026-04-21T10:00:00.000Z",
    }))).toEqual({
      table: "app_baby_log__babies",
      row: { id: "b1", name: "Willow", birth_date: "2026-04-20", sex: "female", emoji: "👶", archived: 0, created_by: "m1", created_at: "2026-04-21T10:00:00.000Z" },
    });
  });

  it("an entry carries its instant and the household's own time, and every value under its own column", () => {
    const row = {
      id: "e1", baby_id: "b1", entry_type: "medicine", started_at: "2026-05-01T03:30:00.000Z", ended_at: "2026-05-01T03:40:00.000Z", amount_ml: 120,
      feed_kind: "bottle", diaper_kind: "wet", temp_c100: 3840, temp_method: "ear", med_name: "Infant Tylenol", med_dose: "2.5 ml", repeat_after_min: 240,
      note: "Fussy", created_by: "m1", created_by_name: "Alex", created_at: "2026-05-01T03:31:00.000Z",
    };
    expect(inserted(insertEntryStatement(row, "2026-04-30T23:30"))).toEqual({
      table: "app_baby_log__entries", row: { ...row, local_at: "2026-04-30T23:30" },
    });
  });

  it("a shift and a measurement keep every value under its own column", () => {
    const shift = {
      id: "s1", member_id: "m3", member_name: "Pat", started_at: "2026-05-01T12:00:00.000Z", ended_at: "", shift_date: "2026-05-01",
      summary: "Park", handoff: "Bottle at 4", created_at: "2026-05-01T12:00:01.000Z", updated_at: "2026-05-01T12:00:02.000Z",
    };
    expect(inserted(insertShiftStatement(shift))).toEqual({ table: "app_baby_log__shifts", row: shift });
    const growth = {
      id: "g1", baby_id: "b1", measured_date: "2026-05-01", weight_g: 3400, length_mm: 500, head_mm: 345, note: "Birth",
      created_by: "m1", created_by_name: "Alex", created_at: "2026-05-01T12:00:00.000Z",
    };
    expect(inserted(insertGrowthStatement(growth))).toEqual({ table: "app_baby_log__growth", row: growth });
  });
});

describe("a new entry's row", () => {
  const who = { id: "e1", babyId: "b1", me: { id: "m1", name: "Alex" }, now: "2026-05-01T12:00:00.000Z" };
  it("fills the columns a caller leaves out with each column's empty value, as the sleep timer does", () => {
    expect(newEntryRow({ entry_type: "sleep", started_at: "2026-05-01T12:00:00.000Z" }, who)).toEqual({
      id: "e1", baby_id: "b1", entry_type: "sleep", started_at: "2026-05-01T12:00:00.000Z", ended_at: null, amount_ml: null, feed_kind: "", diaper_kind: "",
      temp_c100: null, temp_method: "", med_name: "", med_dose: "", repeat_after_min: null, note: "",
      created_by: "m1", created_by_name: "Alex", created_at: "2026-05-01T12:00:00.000Z",
    });
  });
  it("keeps what the form gave, and is always logged as the member who is logged in", () => {
    const row = newEntryRow({ entry_type: "feed", amount_ml: 90, note: "x", created_by: "someone-else" }, { ...who, me: { id: "m1" } });
    expect([row.amount_ml, row.note, row.created_by, row.created_by_name]).toEqual([90, "x", "m1", ""]);
  });
});

describe("what each update changes", () => {
  it("an edit writes only the columns that changed, on the one entry", () => {
    expect(updateEntryStatement("e1", { note: "Fussed first", amount_ml: 90 })).toEqual({
      sql: "UPDATE app_baby_log__entries SET note = ?, amount_ml = ? WHERE id = ?", params: ["Fussed first", 90, "e1"],
    });
  });
  it("ending a nap leaves one that somebody already ended alone", () => {
    expect(endSleepStatement("e1", "2026-05-01T14:00:00.000Z")).toEqual({
      sql: "UPDATE app_baby_log__entries SET ended_at = ? WHERE id = ? AND (ended_at IS NULL OR ended_at = '')", params: ["2026-05-01T14:00:00.000Z", "e1"],
    });
  });
  it("a shift is written only while it is as the page read it", () => {
    expect(updateShiftStatement("s1", { summary: "Park", updated_at: "new" }, "read")).toEqual({
      sql: "UPDATE app_baby_log__shifts SET summary = ?, updated_at = ? WHERE id = ? AND updated_at = ?", params: ["Park", "new", "s1", "read"],
    });
  });
  it("a measurement's edit sets each measure from its own field", () => {
    expect(updateGrowthStatement("g1", { note: "n", head_mm: 345, length_mm: 500, weight_g: 3400, measured_date: "2026-05-01" })).toEqual({
      sql: "UPDATE app_baby_log__growth SET measured_date=?, weight_g=?, length_mm=?, head_mm=?, note=? WHERE id=?", params: ["2026-05-01", 3400, 500, 345, "n", "g1"],
    });
  });
  it("each reminder's wait goes to its own column, null turning it off", () => {
    expect(saveRemindersStatement("b1", { max_nap_min: 120, wake_window_min: null, feed_interval_min: 180 })).toEqual({
      sql: "UPDATE app_baby_log__babies SET feed_interval_min = ?, wake_window_min = ?, max_nap_min = ? WHERE id = ?", params: [180, null, 120, "b1"],
    });
  });
});

describe("the log from its three reads", () => {
  it("adds an old running nap and old doses to the newest entries, each once", () => {
    const e = (id) => ({ id });
    expect(mergeLogReads([e("f1"), e("n1"), e("d1")], [e("n1"), e("n0")], [e("d1"), e("d0"), e("n0")]).map((x) => x.id)).toEqual(["f1", "n1", "d1", "n0", "d0"]);
    expect(mergeLogReads([], [], [])).toEqual([]);
  });
});

describe("the entry form", () => {
  let blank, opened;
  beforeEach(() => {
    // The kinds are selects, so a value is in every one whatever the type is.
    blank = {
      type: "feed", start: "2026-05-01T09:30", end: "", amount: "", feedKind: "bottle", diaperKind: "wet", temp: "", tempMethod: "",
      medName: "", medDose: "", repeat: "", note: "",
    };
    opened = { start: "2026-05-01T09:30", end: "", temp: "" };
  });
  const fields = (form, options = {}) => {
    const out = entryFieldsFrom({ ...blank, ...form }, { opened, units: "metric", ...options });
    expect(out.error).toBeUndefined();
    return out.fields;
  };
  const error = (form, options = {}) => entryFieldsFrom({ ...blank, ...form }, { opened, units: "metric", ...options }).error;
  const empty = { ended_at: null, amount_ml: null, feed_kind: "", diaper_kind: "", temp_c100: null, temp_method: "", med_name: "", med_dose: "", repeat_after_min: null, note: "" };
  const start = instant(2026, 5, 1, 9, 30);

  it("saves each type's own fields and leaves the others' empty, whatever the hidden inputs still hold", () => {
    // Everything typed, then the type changed: only the chosen type's inputs count.
    const typed = { end: "2026-05-01T10:15", amount: "90", feedKind: "solids", diaperKind: "both", temp: "38.4", tempMethod: "ear", medName: " Motrin ", medDose: " 1.25 ml ", repeat: "360", note: " fussy " };
    const base = { ...empty, started_at: start, note: "fussy" };
    const end = instant(2026, 5, 1, 10, 15);
    expect(fields({ ...typed, type: "feed" })).toEqual({ ...base, entry_type: "feed", amount_ml: 90, feed_kind: "solids" });
    expect(fields({ ...typed, type: "pump" })).toEqual({ ...base, entry_type: "pump", amount_ml: 90, ended_at: end });
    expect(fields({ ...typed, type: "sleep" })).toEqual({ ...base, entry_type: "sleep", ended_at: end });
    expect(fields({ ...typed, type: "diaper" })).toEqual({ ...base, entry_type: "diaper", diaper_kind: "both" });
    expect(fields({ ...typed, type: "temperature" })).toEqual({ ...base, entry_type: "temperature", temp_c100: 3840, temp_method: "ear" });
    expect(fields({ ...typed, type: "medicine" })).toEqual({ ...base, entry_type: "medicine", med_name: "Motrin", med_dose: "1.25 ml", repeat_after_min: 360 });
    expect(fields({ ...typed, type: "note" })).toEqual({ ...base, entry_type: "note" });
  });

  it("an amount left empty is not said, which is not 0 ml; a sleep left without an end is running", () => {
    expect(fields({ amount: "" }).amount_ml).toBeNull();
    expect(fields({ amount: "0" }).amount_ml).toBe(0);
    expect(fields({ amount: "abc" }).amount_ml).toBeNull();
    expect(fields({ type: "sleep" }).ended_at).toBeNull();
  });

  it("refuses a time that is not one, and an end before the start; the same minute is allowed", () => {
    expect(error({ start: "soon" })).toBe("Enter a valid date and time.");
    expect(error({ type: "sleep", end: "later" })).toBe("Enter a valid date and time.");
    expect(error({ type: "sleep", end: "2026-05-01T09:29" })).toBe("End time is before start time.");
    expect(fields({ type: "sleep", end: "2026-05-01T09:30" }).ended_at).toBe(start);
    // A feed has no end: one left in the hidden input does not stop it.
    expect(fields({ type: "feed", end: "2026-05-01T09:00" }).ended_at).toBeNull();
    expect(fields({ type: "feed", end: "later" }).ended_at).toBeNull();
  });

  it("reads a temperature in the units on the form, and refuses an empty or impossible one", () => {
    // 101.2 °F = 38.444… °C
    expect(fields({ type: "temperature", temp: "101.2" }, { units: "imperial" }).temp_c100).toBe(3844);
    expect(error({ type: "temperature", temp: "" })).toBe("Enter the temperature.");
    expect(error({ type: "temperature", temp: "101.2" })).toMatch(/looks wrong/);
    expect(error({ type: "medicine", medName: "  " })).toBe("Enter the medicine.");
    // Neither is asked of the other types.
    expect(error({ type: "note" })).toBeUndefined();
  });

  it("a medicine with no wait said has none", () => {
    expect(fields({ type: "medicine", medName: "Saline", repeat: "" }).repeat_after_min).toBeNull();
  });

  describe("editing", () => {
    let nap;
    beforeEach(() => {
      // Stored to the second; the form's inputs show minutes.
      const sec = (iso, s) => iso.replace(":00.000Z", `:${s}.000Z`);
      nap = { id: "e1", entry_type: "sleep", started_at: sec(start, "42"), ended_at: sec(instant(2026, 5, 1, 10, 15), "17") };
      opened = { start: "2026-05-01T09:30", end: "2026-05-01T10:15", temp: "" };
    });

    it("a time left alone keeps its stored seconds; one changed is what was typed", () => {
      const same = fields({ type: "sleep", end: "2026-05-01T10:15" }, { existing: nap });
      expect([same.started_at, same.ended_at]).toEqual([nap.started_at, nap.ended_at]);
      const moved = fields({ type: "sleep", start: "2026-05-01T09:00", end: "2026-05-01T10:20" }, { existing: nap });
      expect([moved.started_at, moved.ended_at]).toEqual([instant(2026, 5, 1, 9, 0), instant(2026, 5, 1, 10, 20)]);
    });

    it("a nap still running stays running, and an end that is cleared runs again", () => {
      opened.end = "";
      expect(fields({ type: "sleep" }, { existing: { ...nap, ended_at: null } }).ended_at).toBeNull();
      expect(fields({ type: "sleep" }, { existing: { ...nap, ended_at: "" } }).ended_at).toBeNull();
      opened.end = "2026-05-01T10:15";
      expect(fields({ type: "sleep", end: "" }, { existing: nap }).ended_at).toBeNull();
    });

    it("an end belongs to sleep and pumping only: changing the type drops or re-reads it", () => {
      expect(fields({ type: "note", end: "2026-05-01T10:15" }, { existing: nap }).ended_at).toBeNull();
      expect(fields({ type: "pump", end: "2026-05-01T10:15" }, { existing: nap }).ended_at).toBe(instant(2026, 5, 1, 10, 15));
    });

    it("a reading left alone keeps its stored value even when it could not be typed again", () => {
      const reading = { id: "t1", entry_type: "temperature", started_at: start, ended_at: null, temp_c100: 9999 };
      opened = { start: "2026-05-01T09:30", end: "", temp: "100.0" };
      expect(fields({ type: "temperature", temp: "100.0", note: "typo" }, { existing: reading })).toMatchObject({ temp_c100: 9999, note: "typo" });
      expect(error({ type: "temperature", temp: "99.0" }, { existing: reading })).toMatch(/looks wrong/);
      expect(fields({ type: "temperature", temp: "38.4" }, { existing: reading }).temp_c100).toBe(3840);
      // Changed from another type: an empty reading was never stored, so it is asked for.
      opened.temp = "";
      expect(error({ type: "temperature", temp: "" }, { existing: nap })).toBe("Enter the temperature.");
    });

    it("a dose's stored wait is kept unless the wait was changed on the form", () => {
      const dose = { id: "d1", entry_type: "medicine", started_at: start, ended_at: null, med_name: "Motrin", repeat_after_min: 300 };
      const form = { type: "medicine", medName: "Motrin", repeat: "360" };
      expect(fields(form, { existing: dose }).repeat_after_min).toBe(300);
      expect(fields(form, { existing: dose, repeatPicked: true }).repeat_after_min).toBe(360);
      expect(fields({ ...form, repeat: "" }, { existing: dose, repeatPicked: true }).repeat_after_min).toBeNull();
      expect(fields(form, { existing: { ...dose, repeat_after_min: undefined } }).repeat_after_min).toBeNull();
      // It was not a dose before: the form's wait is the only one there is.
      expect(fields(form, { existing: nap }).repeat_after_min).toBe(360);
    });
  });
});

describe("the growth form", () => {
  const form = (over = {}) => ({ date: "2026-05-01", lb: "", oz: "", kg: "", length: "", head: "", note: "", ...over });
  it("a new measurement is converted from the units on the form, and what was left empty is not measured", () => {
    expect(growthFieldsFrom(form({ kg: "3.45", length: "50.5", note: " Birth " }), { opened: form(), units: "metric" }))
      .toEqual({ measured_date: "2026-05-01", weight_g: 3450, length_mm: 505, head_mm: null, note: "Birth" });
    // 7 lb 8 oz = 120 oz × 28.349523125 g = 3401.94 g; 20 in = 508 mm; 13.5 in = 342.9 mm.
    expect(growthFieldsFrom(form({ lb: "7", oz: "8", length: "20", head: "13.5" }), { opened: form(), units: "imperial" }))
      .toEqual({ measured_date: "2026-05-01", weight_g: 3402, length_mm: 508, head_mm: 343, note: "" });
  });
  it("an edit moves only the measures it changed, though the form shows the others rounded", () => {
    // 3411 g shows as 7 lb 8.3 oz, which is 3410 g; 501 mm as 19.7 in, which is 500; 347 mm as 13.7 in, which is 348.
    const g = { weight_g: 3411, length_mm: 501, head_mm: 347 };
    const opened = form({ lb: "7", oz: "8.3", length: "19.7", head: "13.7" });
    const edit = (over) => growthFieldsFrom({ ...opened, ...over }, { existing: g, opened, units: "imperial" });
    expect(edit({ note: "at home" })).toEqual({ measured_date: "2026-05-01", weight_g: 3411, length_mm: 501, head_mm: 347, note: "at home" });
    // 7 lb 9 oz = 121 oz = 3430.29 g.
    expect(edit({ oz: "9" })).toMatchObject({ weight_g: 3430, length_mm: 501, head_mm: 347 });
    // 8 lb 8.3 oz = 136.3 oz = 3864.04 g.
    expect(edit({ lb: "8" })).toMatchObject({ weight_g: 3864, length_mm: 501, head_mm: 347 });
    expect(edit({ length: "20" })).toMatchObject({ weight_g: 3411, length_mm: 508, head_mm: 347 });
    expect(edit({ head: "" })).toMatchObject({ weight_g: 3411, length_mm: 501, head_mm: null });
  });
  it("a kilogram edit moves the weight", () => {
    const opened = form({ kg: "3.4" });
    expect(growthFieldsFrom({ ...opened, kg: "3.5" }, { existing: { weight_g: 3400, length_mm: null, head_mm: null }, opened, units: "metric" }).weight_g).toBe(3500);
  });
});

describe("the shift form's times", () => {
  it("an empty end is a shift still running, but not when the shift is being ended", () => {
    const start = instant(2026, 5, 1, 9, 30);
    expect(shiftTimesFrom("2026-05-01T09:30", "2026-05-01T17:00", true)).toEqual({ startedAt: start, endedAt: instant(2026, 5, 1, 17, 0) });
    expect(shiftTimesFrom("2026-05-01T09:30", "", false)).toEqual({ startedAt: start, endedAt: "" });
    expect(shiftTimesFrom("2026-05-01T09:30", "", true)).toEqual({ startedAt: start, endedAt: null });
    expect(shiftTimesFrom("", "x", false)).toEqual({ startedAt: "", endedAt: null });
  });
});

describe("the check for a dose the form has not shown", () => {
  const w = (id, iso) => ({ id, notBefore: new Date(iso) });
  it("asks again for a new dose or a changed wait, and not for what was already shown", () => {
    const a = w("a", "2026-05-01T12:00:00Z"), b = w("b", "2026-05-01T12:00:00Z");
    expect(doseWaitKey([a, b])).toBe("a|2026-05-01T12:00:00.000Z b|2026-05-01T12:00:00.000Z");
    expect(hasUnseenWait(doseWaitKey([a]), doseWaitKey([a]))).toBe(false);
    expect(hasUnseenWait(doseWaitKey([a, b]), doseWaitKey([b]))).toBe(false);
    // Two logged in the same minute are two doses.
    expect(hasUnseenWait(doseWaitKey([a]), doseWaitKey([a, b]))).toBe(true);
    expect(hasUnseenWait(doseWaitKey([a]), doseWaitKey([w("a", "2026-05-01T14:00:00Z")]))).toBe(true);
    // Nothing shown yet, and nothing to show.
    expect(hasUnseenWait("", doseWaitKey([a]))).toBe(true);
    expect(hasUnseenWait(doseWaitKey([a]), "")).toBe(false);
  });
});
