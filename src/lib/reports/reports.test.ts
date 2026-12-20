import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { csvCell, toCsv } from "./csv.ts";
import { addDays, isIsoDate, localToday, parseRange, presetRange } from "./range.ts";

describe("report date ranges", () => {
  it("uses Malawi time for today", () => {
    assert.equal(localToday(new Date("2026-12-20T21:59:00Z")), "2026-12-20");
    assert.equal(localToday(new Date("2026-12-20T22:00:00Z")), "2026-12-21");
  });
  it("validates real calendar dates only", () => {
    assert.ok(isIsoDate("2026-02-28")); assert.ok(!isIsoDate("2026-02-30")); assert.ok(!isIsoDate("26-02-01")); assert.ok(!isIsoDate(undefined)); assert.ok(!isIsoDate("2026-13-01"));
  });
  it("adds days across month and year ends", () => {
    assert.equal(addDays("2026-12-31", 1), "2027-01-01"); assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  });
  it("builds the presets", () => {
    assert.deepEqual(presetRange("today", "2026-12-20"), { from: "2026-12-20", to: "2026-12-20" });
    assert.deepEqual(presetRange("7d", "2026-12-20"), { from: "2026-12-14", to: "2026-12-20" });
    assert.deepEqual(presetRange("30d", "2026-12-20"), { from: "2026-11-21", to: "2026-12-20" });
    assert.deepEqual(presetRange("month", "2026-12-20"), { from: "2026-12-01", to: "2026-12-20" });
    assert.equal(presetRange("forever", "2026-12-20"), null);
  });
  it("defaults to the last 7 days and explains bad input", () => {
    const t = "2026-12-20";
    assert.deepEqual(parseRange({}, t), { range: { from: "2026-12-14", to: t } });
    assert.deepEqual(parseRange({ from: "2026-12-01", to: "2026-12-10" }, t), { range: { from: "2026-12-01", to: "2026-12-10" } });
    assert.match(parseRange({ from: "nope", to: "2026-12-10" }, t).problem ?? "", /valid start and end/);
    assert.match(parseRange({ from: "2026-12-10", to: "2026-12-01" }, t).problem ?? "", /before the start/);
    assert.match(parseRange({ from: "2026-12-10", to: "2026-12-25" }, t).problem ?? "", /future/);
    assert.match(parseRange({ from: "2025-01-01", to: "2026-12-20" }, t).problem ?? "", /one year/);
    assert.deepEqual(parseRange({ preset: "month", from: "junk" }, t).range, { from: "2026-12-01", to: t });
  });
});

describe("csv export", () => {
  it("quotes commas, quotes and line breaks", () => {
    assert.equal(csvCell('Fish, "fresh"'), '"Fish, ""fresh"""'); assert.equal(csvCell("a\nb"), '"a\nb"'); assert.equal(csvCell("plain"), "plain");
  });
  it("neutralises spreadsheet formulas but keeps negative numbers", () => {
    assert.equal(csvCell("=SUM(A1:A9)"), "'=SUM(A1:A9)"); assert.equal(csvCell("@cmd"), "'@cmd"); assert.equal(csvCell("+1"), "'+1");
    assert.equal(csvCell(-1500), "-1500"); assert.equal(csvCell("-3.5"), "-3.5");
  });
  it("writes empty cells for missing values and starts with a byte-order mark for Excel", () => {
    const out = toCsv(["A", "B"], [[1, null], ["x", undefined]]);
    assert.ok(out.startsWith("\uFEFFA,B\r\n")); assert.ok(out.endsWith("1,\r\nx,\r\n"));
  });
});
