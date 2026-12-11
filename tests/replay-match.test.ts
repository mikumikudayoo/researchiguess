import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HISTORICAL_CATEGORY, NOMINAL_FLOWS, type HistoricalPowerRecord } from "../src/analysis/historical.ts";
import { matchFlowMeansToReplay, replayCellMeans, type ReplayCellMean } from "../src/analysis/replay-match.ts";

// Replay outputs below come from running the preserved legacy simulator; they are software
// output, not research data or measurements. No manuscript values are embedded in this file.
let dir = "";
let means: readonly ReplayCellMean[] = [];
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "taph-replay-match-"));
  const run = Bun.spawnSync([process.execPath, resolve("legacy/a37d1d5/simulator.ts")], { cwd: dir });
  expect(run.exitCode).toBe(0);
  const files = [1, 2, 3, 4, 5].flatMap((replicate) => readdirSync(join(dir, `replicate_${replicate}`))
    .map((name) => ({ replicate, csv: readFileSync(join(dir, `replicate_${replicate}`, name), "utf8") })));
  means = replayCellMeans(files);
});
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const cell = (replicate: number, system: string, flow: number) =>
  means.find((m) => m.replicate === replicate && m.system === system && m.nominalFlowLpm === flow)!;

test("replay has 5 replicates × 4 systems × 5 flows, each averaged over 601 rows", () => {
  expect(means).toHaveLength(100);
  for (const m of means) expect(m.rows).toBe(601);
});

test("replicate 1 full-window means are pinned for fixed 42° and the legacy fuzzy schedule", () => {
  const fixed = NOMINAL_FLOWS.map((f) => cell(1, "Control_42Deg", f).meanPowerW.toFixed(6));
  const fuzzy = NOMINAL_FLOWS.map((f) => cell(1, "Fuzzy_Controller", f).meanPowerW.toFixed(6));
  expect(fixed).toEqual(["0.160982", "0.815780", "1.971478", "3.632743", "5.815944"]);
  expect(fuzzy).toEqual(["0.065938", "0.565867", "1.871390", "2.218266", "2.014737"]);
});

/** Synthetic table: five listed values per cell spread symmetrically around a chosen replicate's rounded mean. */
function syntheticTable(replicate: number, shiftW = 0): HistoricalPowerRecord[] {
  const offsets = [-0.0002, -0.0001, 0, 0.0001, 0.0002];
  return NOMINAL_FLOWS.flatMap((nominalFlowLpm) => (["fixed-42", "taph"] as const).flatMap((condition) => {
    const system = condition === "fixed-42" ? "Control_42Deg" : "Fuzzy_Controller";
    const centre = Number(cell(replicate, system, nominalFlowLpm).meanPowerW.toFixed(4)) + shiftW;
    return offsets.map((offset, k) => ({
      evidenceCategory: HISTORICAL_CATEGORY, nominalFlowLpm, condition,
      listedValueIndex: k + 1, reportedPowerW: Number((centre + offset).toFixed(4)),
    }));
  }));
}

test("a synthetic table built around replicate 2 matches replicate 2 in every cell", () => {
  const result = matchFlowMeansToReplay(syntheticTable(2), means);
  expect(result).toHaveLength(10);
  for (const row of result) expect(row.matchingReplicates).toContain(2);
  const fixedAt6 = result.find((r) => r.nominalFlowLpm === 6 && r.condition === "fixed-42")!;
  expect(fixedAt6.matchingReplicates).toEqual([2]);
});

test("a shifted synthetic table matches no replicate", () => {
  for (const row of matchFlowMeansToReplay(syntheticTable(2, 0.01), means)) expect(row.matchingReplicates).toEqual([]);
});

test("malformed replay input and invalid precision are refused", () => {
  expect(() => replayCellMeans([{ replicate: 1, csv: "wrong,header\n1,2" }])).toThrow("header");
  expect(() => replayCellMeans([{ replicate: 0, csv: "" }])).toThrow("positive integer");
  expect(() => matchFlowMeansToReplay(syntheticTable(1), means, 2.5)).toThrow("Decimals");
  expect(() => matchFlowMeansToReplay(syntheticTable(1).slice(1), means)).toThrow("fifty");
});
