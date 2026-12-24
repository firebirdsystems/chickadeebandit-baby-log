/**
 * What the page writes and says, worked out from values instead of the DOM:
 * the statements it sends, the fields a form's inputs mean, and the lines a
 * caregiver acts on. index.html reads the inputs, calls these, and draws.
 * No DOM, no fetch — importable in both browser and test environments.
 */

import {
  WHO_MEASURES, dayKey, fmtLength, fmtTemp, fmtWeight, gramsFrom, isFever, medicineError, mmFrom, nextReminders,
  percentileLabel, tempC100From, tempError, whoPercentile,
} from "./logic.js";

/* ── Statements ────────────────────────────────────────────────────────────── */

export const SHIFT_COLS = "id, member_id, member_name, started_at, ended_at, shift_date, summary, handoff, created_at, updated_at";
export const GROWTH_COLS = "id, baby_id, measured_date, weight_g, length_mm, head_mm, note, created_by, created_by_name, created_at";

export function insertBabyStatement(row) {
  return {
    sql: "INSERT INTO app_baby_log__babies (id, name, birth_date, sex, emoji, archived, created_by, created_at) VALUES (?,?,?,?,?,0,?,?)",
    params: [row.id, row.name, row.birth_date, row.sex, row.emoji, row.created_by, row.created_at],
  };
}

/** How long each of a child's reminders waits, in whole minutes; null turns one off. */
export function saveRemindersStatement(id, values) {
  return {
    sql: "UPDATE app_baby_log__babies SET feed_interval_min = ?, wake_window_min = ?, max_nap_min = ? WHERE id = ?",
    params: [values.feed_interval_min, values.wake_window_min, values.max_nap_min, id],
  };
}

/**
 * A new entry's row. Every column the INSERT names, so a caller passing only
 * some (the sleep timer) sends the column's empty value, never a NULL a NOT
 * NULL column refuses.
 */
export function newEntryRow(fields, { id, babyId, me, now }) {
  return { id, baby_id: babyId, ended_at: null, amount_ml: null, feed_kind: "", diaper_kind: "", temp_c100: null, temp_method: "", med_name: "", med_dose: "", repeat_after_min: null, note: "", ...fields, created_by: me.id, created_by_name: me.name ?? "", created_at: now };
}

/** `localAt` is the entry's start on the household's clock (migration 004). */
export function insertEntryStatement(row, localAt) {
  return {
    sql: "INSERT INTO app_baby_log__entries (id, baby_id, entry_type, started_at, local_at, ended_at, amount_ml, feed_kind, diaper_kind, temp_c100, temp_method, med_name, med_dose, repeat_after_min, note, created_by, created_by_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    params: [row.id, row.baby_id, row.entry_type, row.started_at, localAt, row.ended_at, row.amount_ml, row.feed_kind, row.diaper_kind, row.temp_c100, row.temp_method, row.med_name, row.med_dose, row.repeat_after_min, row.note, row.created_by, row.created_by_name, row.created_at],
  };
}

/** Writes only the columns in `set`: two people may have the same entry open. */
export function updateEntryStatement(id, set) {
  const cols = Object.keys(set);
  return {
    sql: `UPDATE app_baby_log__entries SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
    params: [...cols.map((c) => set[c]), id],
  };
}

/**
 * Only a nap that is still running: a page that has not seen another
 * caregiver end it must not move the wake-up time they recorded.
 */
export function endSleepStatement(id, endedAt) {
  return {
    sql: "UPDATE app_baby_log__entries SET ended_at = ? WHERE id = ? AND (ended_at IS NULL OR ended_at = '')",
    params: [endedAt, id],
  };
}

export function insertShiftStatement(row) {
  return {
    sql: `INSERT INTO app_baby_log__shifts (${SHIFT_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    params: [row.id, row.member_id, row.member_name, row.started_at, row.ended_at, row.shift_date, row.summary, row.handoff, row.created_at, row.updated_at],
  };
}

/** Guarded on the `updated_at` the page read: a shift someone else has written since is left alone. */
export function updateShiftStatement(id, set, readUpdatedAt) {
  const cols = Object.keys(set);
  return {
    sql: `UPDATE app_baby_log__shifts SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND updated_at = ?`,
    params: [...cols.map((c) => set[c]), id, readUpdatedAt],
  };
}

export function insertGrowthStatement(row) {
  return {
    sql: `INSERT INTO app_baby_log__growth (${GROWTH_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    params: [row.id, row.baby_id, row.measured_date, row.weight_g, row.length_mm, row.head_mm, row.note, row.created_by, row.created_by_name, row.created_at],
  };
}

export function updateGrowthStatement(id, fields) {
  return {
    sql: "UPDATE app_baby_log__growth SET measured_date=?, weight_g=?, length_mm=?, head_mm=?, note=? WHERE id=?",
    params: [fields.measured_date, fields.weight_g, fields.length_mm, fields.head_mm, fields.note, id],
  };
}

/* ── Reads ─────────────────────────────────────────────────────────────────── */

/** The log from its three reads (the newest entries, every running nap, the newest doses), each entry once. */
export function mergeLogReads(recent, running, medicines) {
  const seen = new Set(recent.map((e) => e.id));
  const more = [...running, ...medicines].filter((e) => !seen.has(e.id) && seen.add(e.id));
  return [...recent, ...more];
}

/* ── Forms ─────────────────────────────────────────────────────────────────── */

/**
 * The entry form's inputs as the columns to save: { fields }, or { error }
 * with the line to show. `form` holds the inputs' raw text; `existing` is the
 * entry being edited, or null; `opened` is the text its start, end and temp
 * inputs opened with; `repeatPicked` is whether the wait was changed here.
 */
export function entryFieldsFrom(form, { existing: e = null, opened, units, repeatPicked = false }) {
  const { type: entryType, start: startRaw, end: endRaw, amount: amountRaw, temp: tempRaw, repeat: repeatRaw } = form;
  const showsEnd = ["sleep", "pump"].includes(entryType);
  const amount = ["feed", "pump"].includes(entryType) && amountRaw !== "" ? Number(amountRaw) : null;
  const start = new Date(startRaw);
  const end = showsEnd && endRaw ? new Date(endRaw) : null;
  // toISOString throws on a date it could not parse.
  if (Number.isNaN(start.getTime()) || (end && Number.isNaN(end.getTime()))) return { error: "Enter a valid date and time." };
  // The inputs hold minutes only, so a time left alone keeps the stored one
  // rather than being rewritten from the rounded copy.
  const startedAt = e && startRaw === opened.start ? e.started_at : start.toISOString();
  const endedAt = e && showsEnd && e.entry_type === entryType && endRaw === opened.end ? (e.ended_at || null) : (end ? end.toISOString() : null);
  if (endedAt && endedAt < startedAt) return { error: "End time is before start time." };
  // A reading left alone keeps its stored value and is not judged again: a
  // stored one the form cannot hold must not block a fix to the note or time.
  const tempKept = !!e && e.entry_type === "temperature" && tempRaw === opened.temp;
  const tempC100 = entryType !== "temperature" ? null : tempKept ? e.temp_c100 : tempC100From(tempRaw, units);
  const med = entryType !== "medicine" ? { med_name: "", med_dose: "", repeat_after_min: null } : {
    med_name: form.medName.trim(),
    med_dose: form.medDose.trim(),
    // A stored wait the list cannot show (written some other way) is kept
    // unless the wait was changed here.
    repeat_after_min: e && e.entry_type === "medicine" && !repeatPicked ? (e.repeat_after_min ?? null) : repeatRaw === "" ? null : Number(repeatRaw),
  };
  const invalid = entryType === "temperature" ? (tempKept ? "" : tempError(tempC100)) : entryType === "medicine" ? medicineError(med) : "";
  if (invalid) return { error: invalid };
  return {
    fields: {
      entry_type: entryType,
      started_at: startedAt,
      ended_at: endedAt,
      amount_ml: Number.isFinite(amount) ? amount : null,
      feed_kind: entryType === "feed" ? form.feedKind : "",
      diaper_kind: entryType === "diaper" ? form.diaperKind : "",
      temp_c100: tempC100,
      temp_method: entryType === "temperature" ? form.tempMethod : "",
      ...med,
      note: form.note.trim(),
    },
  };
}

/**
 * The growth form's inputs as whole grams and millimetres (see growthError
 * for null and NaN). `g` is the measurement being edited, or null; `opened`
 * is the text its inputs opened with.
 */
export function growthFieldsFrom(form, { existing: g = null, opened, units }) {
  // A measure whose fields still hold what the form opened with keeps its
  // stored value: the form shows it rounded (0.1 oz, 0.1 in), and converting
  // that back would move a number nobody changed.
  const untouched = (...ids) => !!g && ids.every((id) => form[id] === opened[id]);
  return {
    measured_date: form.date,
    weight_g: untouched("lb", "oz", "kg") ? g.weight_g : gramsFrom({ units, lb: form.lb, oz: form.oz, kg: form.kg }),
    length_mm: untouched("length") ? g.length_mm : mmFrom(form.length, units),
    head_mm: untouched("head") ? g.head_mm : mmFrom(form.head, units),
    note: form.note.trim(),
  };
}

/**
 * A shift form's two times as instants, for shiftTimesError: "" for a time
 * left empty, except an end that is asked for (`ending`), which is null, as
 * one that is not a date is.
 */
export function shiftTimesFrom(startRaw, endRaw, ending) {
  const toIso = (raw) => { const d = new Date(raw); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  const startedAt = startRaw ? toIso(startRaw) : "";
  const endedAt = endRaw ? toIso(endRaw) : (ending ? null : "");
  return { startedAt, endedAt };
}

/* ── The dose form's wait notice ───────────────────────────────────────────── */

/**
 * Which doses and waits a notice names, for the check at submit: its text
 * changes at midnight, and two doses logged in the same minute read the same.
 */
export function doseWaitKey(waits) {
  return waits.map((w) => `${w.id}|${w.notBefore.toISOString()}`).join(" ");
}

/** Whether `key` names a dose or wait that `shownKey`, the notice already on the form ("" for none), did not. */
export function hasUnseenWait(shownKey, key) {
  const shown = new Set(shownKey.split(" "));
  return key.split(" ").some((k) => k && !shown.has(k));
}

/* ── Lines ─────────────────────────────────────────────────────────────────── */

/** "Infant Tylenol 2.5 ml at 2:10 PM, not again before 6:10 PM"; `when` writes a Date. */
export function doseWaitText(w, when) {
  return `${w.name}${w.dose ? ` ${w.dose}` : ""} at ${when(new Date(w.givenAt))}, not again before ${when(w.notBefore)}`;
}

/**
 * "Last temperature 101.2 °F, fever, 1:05 PM · Infant Tylenol 2.5 ml at 2:10 PM,
 * not again before 6:10 PM": what the next caregiver must know first. The
 * latest reading of the last day, and each medicine still inside its wait. ""
 * for neither.
 */
export function healthLineText(temp, waits, units, when) {
  const parts = [];
  if (temp) parts.push(`Last temperature ${fmtTemp(temp.temp_c100, units)}${isFever(temp.temp_c100, units) ? ", fever" : ""}, ${when(new Date(temp.started_at))}`);
  for (const w of waits) parts.push(doseWaitText(w, when));
  return parts.join(" · ");
}

/** True when the hub's reminder status says it is not sending this child's reminder (over the allowance). */
export function reminderUnmonitored(status, babyId, kindId) {
  return (status?.unmonitored ?? []).some((u) => u.subject_id === babyId && u.kind_id === kindId);
}

/**
 * "Feed reminder at 3:40 PM · Wake window reminder at 4:10 PM", under the day's
 * summary; "" for none. Nothing in a shared space, where the hub does not send
 * them. Without the hub's status (`status` null, or `statusFailed`: a guest is
 * refused it, or the check failed) whether it is sent is unknown, so the line
 * gives the due time the parents set, which is true either way: "Feed due
 * 3:40 PM". `now` is in ms; `clock` writes an ISO instant.
 */
export function nextRemindersText(baby, entries, { status, statusFailed, now, clock }) {
  if (status?.context_unsupported) return "";
  const due = nextReminders(baby, entries);
  // The hub gives up on a reminder 120 minutes after it fell due
  // (MAX_LATE_MINUTES), so the page stops showing it then too.
  const live = due.filter(({ dueAt }) => now - dueAt.getTime() <= 120 * 60000);
  if (!live.length) return "";
  const known = !!status && !statusFailed;
  // A lapsed household is sent nothing: give the due times, not "reminder at".
  const paused = known && status.entitled === false;
  const parts = live.map(({ kind, dueAt }) => {
    const at = clock(dueAt.toISOString());
    const past = dueAt.getTime() <= now;
    if (!known || paused) return `${kind.label} ${past ? "was due" : "due"} ${at}`;
    return `${kind.label} reminder ${past ? "was due" : "at"} ${at}${reminderUnmonitored(status, baby.id, kind.id) ? " (not being sent)" : ""}`;
  });
  if (paused) parts.push("reminders paused while the household’s plan is inactive");
  return parts.join(" · ");
}

/** A measurement's WHO percentile for a child, or null (see whoPercentile). */
export function growthPercentile(g, key, baby) {
  return whoPercentile(key, g[key], baby.sex, baby.birth_date, g.measured_date);
}

/** Whether any of a child's measurements can be placed on the WHO standards. */
export function anyGrowthPercentile(rows, baby) {
  return rows.some((g) => Object.keys(WHO_MEASURES).some((k) => growthPercentile(g, k, baby) != null));
}

/** "3.40 kg (52nd) · 50.0 cm long (51st) · head 34.5 cm (50th)": what was measured, with its percentile where there is one. */
export function growthRowText(g, baby, units) {
  const weight = (v) => fmtWeight(v, units), length = (v) => fmtLength(v, units);
  const pct = (key) => growthPercentile(g, key, baby);
  const withPct = (text, p) => (p == null ? text : `${text} (${percentileLabel(p)})`);
  return [g.weight_g != null ? withPct(weight(g.weight_g), pct("weight_g")) : "", g.length_mm != null ? withPct(`${length(g.length_mm)} long`, pct("length_mm")) : "", g.head_mm != null ? withPct(`head ${length(g.head_mm)}`, pct("head_mm")) : ""].filter(Boolean).join(" · ");
}

/** "Today" / "Yesterday" / "Sun, Mar 1" for a day of the log. */
export function dayLabel(key, now = new Date()) {
  const today = dayKey(now.toISOString());
  // The calendar day before, not 24 hours ago: a day the clocks change is 23 or 25 hours long.
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  if (key === today) return "Today";
  if (key === yesterday) return "Yesterday";
  const d = new Date(`${key}T12:00:00`);
  return new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(d);
}
