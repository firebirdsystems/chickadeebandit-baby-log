import { describe, it, expect } from "vitest";
import {
  defaultUnits, gramsFrom, mmFrom, lbOz, fmtWeight, fmtLength, lengthValue, growthError, sortGrowth, growthSeries, chartPoints,
  ageInDays, lmsAt, zScore, normalCdf, whoPercentile, percentileLabel, percentileLine, percentileChart, PERCENTILE_LINES,
} from "../src/logic.js";

const DAYS_PER_MONTH = 365.25 / 12;

describe("percentiles against WHO's published values", () => {
  // From the WHO (2006) weight-, length- and head-circumference-for-age
  // percentile tables, as a parent would enter them: the child's sex, birth
  // date, the day it was measured, and grams or millimetres.
  const at = (column, value, sex, measured, born = "2025-01-01") => whoPercentile(column, value, sex, born, measured);
  it("places a birth measurement at its published percentile", () => {
    // Weight at birth, kg. Boys: 5th 2.604, 50th 3.346, 95th 4.215. Girls: 5th 2.532, 50th 3.232, 95th 4.041.
    expect(at("weight_g", 2604, "male", "2025-01-01")).toBeCloseTo(5, 1);
    expect(at("weight_g", 4215, "male", "2025-01-01")).toBeCloseTo(95, 1);
    expect(at("weight_g", 2532, "female", "2025-01-01")).toBeCloseTo(5, 1);
    expect(at("weight_g", 4041, "female", "2025-01-01")).toBeCloseTo(95, 1);
    // Length at birth, cm: boys 10th 47.46, girls 90th 51.53. Head: boys 25th 33.61, girls 75th 34.68.
    expect(Math.abs(at("length_mm", 474.6, "male", "2025-01-01") - 10)).toBeLessThan(0.1);
    expect(Math.abs(at("length_mm", 515.3, "female", "2025-01-01") - 90)).toBeLessThan(0.1);
    expect(Math.abs(at("head_mm", 336.1, "male", "2025-01-01") - 25)).toBeLessThan(0.2);
    expect(Math.abs(at("head_mm", 346.8, "female", "2025-01-01") - 75)).toBeLessThan(0.2);
  });
  it("places a one-year-old at theirs, by the days since birth", () => {
    // 365 days is a quarter of a day short of 12 months. Boys: 5th 8.053 kg, 90th 11.091 kg. Girls: 25th 8.243 kg; length 50th 74.0 cm.
    expect(Math.abs(at("weight_g", 8053, "male", "2026-01-01") - 5)).toBeLessThan(0.1);
    expect(Math.abs(at("weight_g", 11091, "male", "2026-01-01") - 90)).toBeLessThan(0.1);
    expect(Math.abs(at("weight_g", 8243, "female", "2026-01-01") - 25)).toBeLessThan(0.1);
    expect(Math.abs(at("length_mm", 740, "female", "2026-01-01") - 50)).toBeLessThan(0.5);
  });
  it("uses the last row, not one past it, on a second birthday across a leap day", () => {
    // Boys at 24 months: 12.1515 kg is the median, 15.277 kg the 97.7th.
    expect(Math.abs(at("weight_g", 12151.5, "male", "2026-01-01", "2024-01-01") - 50)).toBeLessThan(0.01);
    expect(Math.abs(at("weight_g", 15276.7, "male", "2026-01-01", "2024-01-01") - 97.725)).toBeLessThan(0.01);
  });
  it("is null when the measurement, sex or measure cannot be placed", () => {
    for (const value of [null, undefined, "", "x", 0, -5]) expect(at("weight_g", value, "male", "2025-01-01"), String(value)).toBeNull();
    expect(at("note", 5, "male", "2025-01-01")).toBeNull();
    expect(at("weight_g", 3300, "other", "2025-01-01")).toBeNull();
    expect(at("weight_g", 3300, "male", "2024-12-31")).toBeNull();
    // A number stored as text is still that number.
    expect(at("weight_g", "3346.4", "male", "2025-01-01")).toBeCloseTo(50, 5);
  });
});

describe("the standard at an age", () => {
  it("is the row at a whole month, and part of the way to the next between them", () => {
    // Boys' weight: birth 0.3487, 3.3464, 0.14602; one month 0.2297, 4.4709, 0.13395.
    expect(lmsAt("weight", "male", 0)).toEqual({ L: 0.3487, M: 3.3464, S: 0.14602 });
    const quarter = lmsAt("weight", "male", DAYS_PER_MONTH / 4);
    expect(quarter.L).toBeCloseTo(0.31895, 8);
    expect(quarter.M).toBeCloseTo(3.627525, 8);
    expect(quarter.S).toBeCloseTo(0.1430025, 8);
    const last = lmsAt("weight", "male", 731);
    expect([last.L, last.M, last.S].map((v) => Number(v.toFixed(6)))).toEqual([-0.0137, 12.1515, 0.11426]);
  });
  it("covers birth to 24 months only", () => {
    expect([-1, 732, NaN, null, undefined, Infinity].map((d) => lmsAt("weight", "male", d))).toEqual([null, null, null, null, null, null]);
    expect(lmsAt("height", "male", 10)).toBeNull();
  });
});

describe("z-scores", () => {
  // Boys' weight at 6 months, whose published SD lines are 5.7 (-3), 6.4 (-2), 9.8 (+2) and 10.9 kg (+3).
  const lms = { L: 0.1257, M: 7.934, S: 0.10958 };
  const sd = (z) => lms.M * Math.pow(1 + lms.L * lms.S * z, 1 / lms.L);
  it("agree with the published SD lines", () => {
    expect([-3, -2, 2, 3].map((z) => Number(sd(z).toFixed(1)))).toEqual([5.7, 6.4, 9.8, 10.9]);
    expect([-2.5, -1, 0, 1, 2.5].map((z) => zScore(lms, sd(z)))).toEqual([-2.5, -1, 0, 1, 2.5].map((z) => expect.closeTo(z, 8)));
  });
  it("past 3 SD, count in steps of the gap between the 2 and 3 SD lines, as WHO's software does", () => {
    const up = sd(3) - sd(2), down = sd(-2) - sd(-3);
    expect(zScore(lms, sd(3) + up)).toBeCloseTo(4, 8);
    expect(zScore(lms, sd(3) + 2.5 * up)).toBeCloseTo(5.5, 8);
    expect(zScore(lms, sd(-3) - down)).toBeCloseTo(-4, 8);
    expect(zScore(lms, sd(-3) - down / 2)).toBeCloseTo(-3.5, 8);
  });
  it("a standard with no skew is a plain logarithm", () => {
    const flat = { L: 0, M: 10, S: 0.1 };
    expect(zScore(flat, 10 * Math.exp(0.15))).toBeCloseTo(1.5, 8);
    const [two, three] = [10 * Math.exp(0.2), 10 * Math.exp(0.3)];
    expect(zScore(flat, three + (three - two))).toBeCloseTo(4, 8);
  });
  it("length is evenly spread, so any distance is counted the same way", () => {
    // Girls at birth: 49.1477 cm, S 0.0379.
    expect(zScore({ L: 1, M: 49.1477, S: 0.0379 }, 49.1477 * (1 - 5 * 0.0379))).toBeCloseTo(-5, 8);
  });
  it("become percentiles by the standard normal table", () => {
    // Φ(0.5), Φ(1), Φ(1.6449), Φ(2) and Φ(3), from a published table.
    const table = [[0.5, 0.691462], [1, 0.841345], [1.6449, 0.950004], [2, 0.97725], [3, 0.99865]];
    for (const [z, p] of table) {
      expect(normalCdf(z)).toBeCloseTo(p, 5);
      expect(normalCdf(-z)).toBeCloseTo(1 - p, 5);
    }
  });
});

describe("how a percentile is written", () => {
  it("in words only below the 1st and above the 99th", () => {
    expect([0.99, 1, 1.4, 1.5, 98.6, 99, 99.01].map(percentileLabel)).toEqual(["below the 1st", "1st", "1st", "2nd", "99th", "99th", "above the 99th"]);
    expect([10, 14, 20, 23, 24, 91, 92, 93].map(percentileLabel)).toEqual(["10th", "14th", "20th", "23rd", "24th", "91st", "92nd", "93rd"]);
    expect([undefined, NaN, Infinity].map(percentileLabel)).toEqual(["", "", ""]);
  });
});

describe("units", () => {
  it("pounds and inches in the US, Liberia and Myanmar only", () => {
    expect(["en-US", "es-us", "en-LR", "my-MM", "en-US-u-hc-h12"].map(defaultUnits)).toEqual(Array(5).fill("imperial"));
    expect(["en", "us", "en-CA", "en-USX", undefined, null].map(defaultUnits)).toEqual(Array(6).fill("metric"));
  });
  it("ounces alone, pounds alone, and a word in either field", () => {
    const g = (lb, oz) => gramsFrom({ units: "imperial", lb, oz });
    expect(g("8", " ")).toBe(3629);
    expect(g(" ", "8")).toBe(227);
    expect(g("7", "x")).toBeNaN();
    expect(gramsFrom({ units: "imperial" })).toBeNull();
    expect(gramsFrom({ units: "metric" })).toBeNull();
    expect(gramsFrom({ units: "metric", kg: "x" })).toBeNaN();
    expect(mmFrom(undefined, "metric")).toBeNull();
    expect(mmFrom(" ", "metric")).toBeNull();
    expect(mmFrom("13.55", "imperial")).toBe(344);
  });
  it("sixteen ounces is a pound, even when rounding makes them", () => {
    expect(lbOz(3628)).toEqual({ lb: 8, oz: 0 });
    expect(lbOz(3620)).toEqual({ lb: 7, oz: 15.7 });
  });
  it("kilograms to two places under 10 kg and one from there", () => {
    expect([9990, 10000, "3450"].map((g) => fmtWeight(g, "metric"))).toEqual(["9.99 kg", "10.0 kg", "3.45 kg"]);
    expect(["", "x", undefined].map((g) => fmtWeight(g, "metric"))).toEqual(["", "", ""]);
    expect(["", "x", null].map((v) => fmtLength(v, "metric"))).toEqual(["", "", ""]);
    expect(fmtLength("505", "metric")).toBe("50.5 cm");
  });
  it("a length goes back in its field to the tenth", () => {
    expect([lengthValue(501, "imperial"), lengthValue(347, "metric"), lengthValue("", "metric"), lengthValue(undefined, "imperial")]).toEqual(["19.7", "34.7", "", ""]);
  });
});

describe("a measurement's checks", () => {
  const check = (over, today = "2026-05-02") => growthError({ measured_date: "2026-05-02", weight_g: null, length_mm: null, head_mm: null, ...over }, today);
  it("each measure is accepted across its whole range and refused past either end", () => {
    const wrong = (what) => `That ${what} looks wrong. Check the number and the units.`;
    for (const [key, min, max, what] of [["weight_g", 300, 40000, "weight"], ["length_mm", 200, 1300, "length"], ["head_mm", 200, 600, "head size"]]) {
      expect([min - 1, min, max, max + 1].map((v) => check({ [key]: v })), key).toEqual([wrong(what), "", "", wrong(what)]);
      expect(check({ [key]: NaN })).toBe(`The ${what} is not a number.`);
    }
  });
  it("one wrong measure stops the save even when another is fine", () => {
    expect(check({ weight_g: 3400, head_mm: 20 })).toMatch(/head size/);
  });
  it("needs a real day, today at the latest, and something measured", () => {
    expect(check({ measured_date: "2026-05-03", weight_g: 3400 })).toBe("A measurement cannot be in the future.");
    expect(check({ measured_date: "2026-05-03", weight_g: 3400 }, "")).toBe("");
    expect(check({ measured_date: "soon", weight_g: 3400 })).toBe("Choose the day it was measured.");
    expect(check({})).toBe("Enter a weight, a length or a head size.");
  });
});

describe("the growth list and chart", () => {
  it("two on one day are in the order they were recorded, then by id", () => {
    const g = (id, created_at, measured_date = "2026-05-01") => ({ id, created_at, measured_date });
    const rows = [g("z", "1"), g("b", "2"), g("c", "2"), g("a", "0", "2026-05-02")];
    expect(sortGrowth(rows).map((r) => r.id)).toEqual(["a", "c", "b", "z"]);
    expect(sortGrowth([...rows].reverse()).map((r) => r.id)).toEqual(["a", "c", "b", "z"]);
    expect(rows.map((r) => r.id)).toEqual(["z", "b", "c", "a"]);
  });
  it("draws only what was measured, on a day that exists", () => {
    const row = (weight_g, measured_date = "2026-05-01") => ({ weight_g, measured_date });
    expect(growthSeries([row("3400"), row(""), row("x"), row(null), row(3500, "2026-02-30")], "weight_g")).toEqual([{ date: "2026-05-01", value: 3400 }]);
  });
  it("points sit by the day and the value, with a tenth of the range spare above and below", () => {
    // Box 320 × 110, 10 around: x runs 10 to 310 over 10 days; y runs 100 to 10 over 90 to 210.
    const series = [{ date: "2026-04-28", value: 100 }, { date: "2026-05-01", value: 150 }, { date: "2026-05-08", value: 200 }];
    expect(chartPoints(series, 320, 110, 10)).toEqual([
      { date: "2026-04-28", value: 100, x: 10, y: 92.5 }, { date: "2026-05-01", value: 150, x: 100, y: 55 }, { date: "2026-05-08", value: 200, x: 310, y: 17.5 },
    ]);
  });
  it("the days between are the calendar's, a short February included", () => {
    // Jan 31 to Feb 28 is 28 days and to Mar 28 is 56: the middle point is halfway across.
    const series = ["2026-01-31", "2026-02-28", "2026-03-28"].map((date, i) => ({ date, value: 100 + i }));
    expect(chartPoints(series, 320, 110, 10).map((p) => p.x)).toEqual([10, 160, 310]);
  });
  it("values that do not change draw a level line through the middle", () => {
    const flat = [{ date: "2026-05-01", value: 3400 }, { date: "2026-05-02", value: 3400 }];
    expect(chartPoints(flat, 100, 50).map((p) => [p.x, p.y])).toEqual([[8, 25], [92, 25]]);
    expect(chartPoints([{ date: "2026-05-01", value: 0 }], 100, 50).map((p) => [p.x, p.y])).toEqual([[50, 25]]);
  });
  it("an age needs two real days, and counts across a leap day", () => {
    expect(ageInDays("2024-02-28", "2024-03-01")).toBe(2);
    expect(ageInDays("2025-12-31", "2026-01-01")).toBe(1);
    expect(ageInDays("2026-01-02", "2026-01-01")).toBe(-1);
    expect(ageInDays("2026-01-01", "soon")).toBeNull();
  });
});

describe("the chart over the WHO lines", () => {
  it("a line is the standard's value in stored units, and stops where the standard does", () => {
    // Girls' length at birth 49.1477 cm; +2 SD is 49.1477 × (1 + 2 × 0.0379) = 52.8731 cm.
    const [birth, past] = percentileLine("length_mm", "female", 2, [0, 732]);
    expect(birth).toBeCloseTo(528.731, 3);
    expect(past).toBeNull();
    expect(percentileLine("note", "female", 0, [0])).toEqual([null]);
  });
  it("each line is drawn at the z-score of the percentile it is labelled with", () => {
    const percent = { "2nd": 2.275, "5th": 5, "10th": 10, "25th": 25, "50th": 50, "75th": 75, "90th": 90, "95th": 95, "98th": 97.725 };
    for (const l of PERCENTILE_LINES) expect(normalCdf(l.z) * 100, l.label).toBeCloseTo(percent[l.label], 1);
  });
  it("a child on the median sits on the 50th line, in the middle of two months", () => {
    // Boys at 6 months: 7.934 kg. The lines run from 30.5 days before to 30.5 after, in 24 steps.
    const days = 6 * DAYS_PER_MONTH;
    const chart = percentileChart([{ days, value: 7934, id: "g" }], "weight_g", "male", 320, 130, 10);
    const [dot] = chart.dots;
    expect(dot.id).toBe("g");
    expect(chart.lines.every((l) => l.points.length === 25 && l.points[0].x === 10 && l.points[24].x === 310)).toBe(true);
    const line = (label) => chart.lines.find((l) => l.label === label);
    expect(line("50th").points[12]).toEqual({ x: 160, y: dot.y });
    expect(dot.x).toBe(160);
    // Below the 25th line and above the 10th would be further down the page.
    expect(line("75th").points[12].y).toBeLessThan(dot.y);
    expect(line("25th").points[12].y).toBeGreaterThan(dot.y);
    expect([line("2nd").z, line("98th").z]).toEqual([-2, 2]);
  });
  it("everything drawn stays inside the box, a child far off the lines included", () => {
    const chart = percentileChart([{ days: 10, value: 1500 }, { days: 200, value: 15000 }], "weight_g", "female", 320, 130, 10);
    const all = [...chart.dots, ...chart.lines.flatMap((l) => l.points)];
    for (const p of all) { expect(p.x).toBeGreaterThanOrEqual(10); expect(p.x).toBeLessThanOrEqual(310); expect(p.y).toBeGreaterThan(10); expect(p.y).toBeLessThan(120); }
    // The range is 13,500 g, and 4% of it is left clear at each end: 110 × 0.04 / 1.08 = 4.1.
    expect(chart.dots.map((d) => d.y)).toEqual([115.9, 14.1]);
  });
  it("the ages shown never start before birth or run past 24 months", () => {
    // At birth: birth to 30.5 days, so the point is on the left edge.
    expect(percentileChart([{ days: 0, value: 3300 }], "weight_g", "male", 320, 130, 10).dots[0].x).toBe(10);
    // At 731 days: from 700.5 to 731, so it is on the right edge.
    expect(percentileChart([{ days: 731, value: 12000 }], "weight_g", "male", 320, 130, 10).dots[0].x).toBe(310);
    // Exactly two months apart is wide enough as it is.
    expect(percentileChart([{ days: 100, value: 6000 }, { days: 161, value: 7000 }], "weight_g", "male", 320, 130).dots.map((d) => d.x)).toEqual([8, 312]);
    // Closer than that: 130 ± 30.5 days, so 120 is 20.5 of 61 days in.
    expect(percentileChart([{ days: 120, value: 6000 }, { days: 140, value: 6500 }], "weight_g", "male", 320, 130, 10).dots.map((d) => d.x)).toEqual([110.8, 209.2]);
  });
  it("is not drawn by age when a point has no place on the standard", () => {
    const chart = (days, sex = "male") => percentileChart([{ days: 10, value: 4000 }, { days, value: 4000 }], "weight_g", sex, 320, 130);
    expect([chart(-1), chart(732), chart(null), chart(20, "")]).toEqual([null, null, null, null]);
    expect(percentileChart([], "weight_g", "male", 320, 130)).toBeNull();
    expect(chart(731)).not.toBeNull();
  });
});
