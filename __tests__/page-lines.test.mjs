import { describe, it, expect, beforeEach } from "vitest";
import {
  doseWaitText, healthLineText, reminderUnmonitored, nextRemindersText, growthPercentile, anyGrowthPercentile, growthRowText, dayLabel,
} from "../src/page-logic.js";

const utc = (d) => d.toISOString().slice(11, 16);

describe("the health line", () => {
  const wait = { name: "Infant Tylenol", dose: "2.5 ml", givenAt: "2026-05-01T14:10:00.000Z", notBefore: new Date("2026-05-01T18:10:00Z") };
  it("a dose says what was given, when, and when not to give it again before", () => {
    expect(doseWaitText(wait, utc)).toBe("Infant Tylenol 2.5 ml at 14:10, not again before 18:10");
    expect(doseWaitText({ ...wait, dose: "" }, utc)).toBe("Infant Tylenol at 14:10, not again before 18:10");
  });
  it("puts the last temperature first, marking a fever, then each medicine still inside its wait", () => {
    const temp = { temp_c100: 3844, started_at: "2026-05-01T13:05:00.000Z" };
    expect(healthLineText(temp, [wait, { ...wait, name: "Motrin", dose: "" }], "imperial", utc))
      .toBe("Last temperature 101.2 °F, fever, 13:05 · Infant Tylenol 2.5 ml at 14:10, not again before 18:10 · Motrin at 14:10, not again before 18:10");
    expect(healthLineText({ ...temp, temp_c100: 3700 }, [], "metric", utc)).toBe("Last temperature 37.0 °C, 13:05");
    expect(healthLineText(null, [], "metric", utc)).toBe("");
  });
});

describe("the reminders line", () => {
  let baby, entries, options;
  beforeEach(() => {
    baby = { id: "b1", feed_interval_min: 180, wake_window_min: 90, max_nap_min: null };
    entries = [
      { id: "f", baby_id: "b1", entry_type: "feed", started_at: "2026-05-01T09:00:00.000Z", ended_at: null },
      { id: "s", baby_id: "b1", entry_type: "sleep", started_at: "2026-05-01T09:30:00.000Z", ended_at: "2026-05-01T11:00:00.000Z" },
    ];
    // The feed falls due at 12:00, the wake window at 12:30.
    options = { status: { entitled: true, unmonitored: [] }, statusFailed: false, now: Date.parse("2026-05-01T11:30:00Z"), clock: (iso) => iso.slice(11, 16) };
  });
  const line = (over = {}) => nextRemindersText(baby, entries, { ...options, ...over });
  const at = (time) => ({ now: Date.parse(`2026-05-01T${time}:00Z`) });

  it("says when the hub will send each one, and that one was due once it has passed", () => {
    expect(line()).toBe("Feed reminder at 12:00 · Wake window reminder at 12:30");
    expect(line(at("12:00"))).toBe("Feed reminder was due 12:00 · Wake window reminder at 12:30");
  });
  it("drops one 120 minutes after it fell due, when the hub gives up on it", () => {
    expect(line(at("14:00"))).toBe("Feed reminder was due 12:00 · Wake window reminder was due 12:30");
    expect(line(at("14:01"))).toBe("Wake window reminder was due 12:30");
    expect(line(at("14:31"))).toBe("");
  });
  it("never promises a reminder when it is not known whether the hub sends it", () => {
    expect(line({ status: null })).toBe("Feed due 12:00 · Wake window due 12:30");
    // An answer kept from before a failed check may be out of date.
    expect(line({ statusFailed: true, ...at("12:10") })).toBe("Feed was due 12:00 · Wake window due 12:30");
    expect(line({ statusFailed: true, status: { entitled: false } })).toBe("Feed due 12:00 · Wake window due 12:30");
  });
  it("says so when the household's plan is inactive, and when one is over the allowance", () => {
    expect(line({ status: { entitled: false } })).toBe("Feed due 12:00 · Wake window due 12:30 · reminders paused while the household’s plan is inactive");
    expect(line({ status: { entitled: true, unmonitored: [{ subject_id: "b1", kind_id: "wake_window" }] } }))
      .toBe("Feed reminder at 12:00 · Wake window reminder at 12:30 (not being sent)");
  });
  it("is empty in a shared space, and when nothing is due", () => {
    expect(line({ status: { entitled: true, context_unsupported: true } })).toBe("");
    entries = [];
    expect(line({ status: { entitled: false } })).toBe("");
  });
  it("a reminder over the allowance is one child's and one kind's", () => {
    const status = { unmonitored: [{ subject_id: "b1", kind_id: "feed" }] };
    expect(reminderUnmonitored(status, "b1", "feed")).toBe(true);
    expect(reminderUnmonitored(status, "b2", "feed")).toBe(false);
    expect(reminderUnmonitored(status, "b1", "wake_window")).toBe(false);
    expect(reminderUnmonitored(null, "b1", "feed")).toBe(false);
    expect(reminderUnmonitored({}, "b1", "feed")).toBe(false);
  });
});

describe("a measurement's line", () => {
  // The WHO medians for a boy at birth: 3.3464 kg, 49.8842 cm, head 34.4618 cm.
  const boy = { sex: "male", birth_date: "2026-05-01" };
  const born = { measured_date: "2026-05-01", weight_g: 3346, length_mm: 499, head_mm: 345 };
  it("gives each measure with its own percentile, for the child's sex and age that day", () => {
    expect(growthRowText(born, boy, "metric")).toBe("3.35 kg (50th) · 49.9 cm long (50th) · head 34.5 cm (51st)");
    // The same baby as a girl: WHO's girls are lighter, shorter and smaller-headed at birth.
    expect(growthPercentile(born, "weight_g", { ...boy, sex: "female" })).toBeGreaterThan(55);
    expect(growthRowText(born, boy, "imperial")).toMatch(/^7 lb 6 oz \(50th\) · 19\.6 in long \(50th\) · head 13\.6 in \(51st\)$/);
  });
  it("leaves out what was not measured, and the percentile where there is none", () => {
    expect(growthRowText({ ...born, weight_g: null, head_mm: null }, boy, "metric")).toBe("49.9 cm long (50th)");
    expect(growthRowText({ ...born, length_mm: null }, { ...boy, sex: "" }, "metric")).toBe("3.35 kg · head 34.5 cm");
  });
  it("credits WHO only when some measurement shows a percentile", () => {
    expect(anyGrowthPercentile([{ ...born, weight_g: null, length_mm: null }], boy)).toBe(true);
    expect(anyGrowthPercentile([{ ...born, measured_date: "2029-05-01" }, born], boy)).toBe(true);
    expect(anyGrowthPercentile([{ ...born, measured_date: "2029-05-01" }], boy)).toBe(false);
    expect(anyGrowthPercentile([born], { ...boy, sex: "" })).toBe(false);
    expect(anyGrowthPercentile([], boy)).toBe(false);
  });
});

describe("a day's heading", () => {
  it("is Today, Yesterday, or the day itself", () => {
    const now = new Date(2026, 4, 20, 15, 0);
    expect(dayLabel("2026-05-20", now)).toBe("Today");
    expect(dayLabel("2026-05-19", now)).toBe("Yesterday");
    const older = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date(2026, 4, 18, 12, 0));
    expect(dayLabel("2026-05-18", now)).toBe(older);
  });
  it("is Yesterday for the day before also just after midnight on the day after the clocks go forward", () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "America/New_York"; // 8 March 2026 is 23 hours long, 1 November 25.
      expect(dayLabel("2026-03-08", new Date(2026, 2, 9, 0, 30))).toBe("Yesterday");
      expect(dayLabel("2026-03-07", new Date(2026, 2, 9, 0, 30))).not.toBe("Yesterday");
      expect(dayLabel("2026-11-01", new Date(2026, 10, 2, 23, 30))).toBe("Yesterday");
      expect(dayLabel("2026-02-28", new Date(2026, 2, 1, 12, 0))).toBe("Yesterday");
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
  });
});
