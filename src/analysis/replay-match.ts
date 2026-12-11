import { CONDITIONS, NOMINAL_FLOWS, validateHistoricalPowerRecords, type HistoricalCondition, type HistoricalPowerRecord } from "./historical.ts";

/**
 * Compares flow-level means of a user-supplied historical table with per-replicate means of a
 * legacy simulator replay (`bun run legacy:simulate`). A match is evidence about where numbers
 * may have come from; it is not a measurement and does not validate either source.
 */
export const REPLAY_SYSTEM_FOR_CONDITION: Readonly<Record<HistoricalCondition, string>> = {
  "fixed-42": "Control_42Deg",
  taph: "Fuzzy_Controller",
};

const REPLAY_HEADER = "Timestamp_ms,Flow_LPM,Trial_Rep,System_Type,Blade_Angle_Deg,Measured_RPM,Generated_Voltage_V,Generated_Current_A,Generated_Wattage_W";

export interface ReplayCellMean {
  readonly replicate: number;
  readonly system: string;
  readonly nominalFlowLpm: number;
  readonly rows: number;
  /** Mean of the historical scaled power field over every row of the replicate's trial. */
  readonly meanPowerW: number;
}

/** Means per replicate, system and flow over all rows of each replay CSV. */
export function replayCellMeans(files: readonly { replicate: number; csv: string }[]): readonly ReplayCellMean[] {
  const sums = new Map<string, { replicate: number; system: string; nominalFlowLpm: number; rows: number; total: number }>();
  for (const { replicate, csv } of files) {
    if (!Number.isInteger(replicate) || replicate < 1) throw new Error("Replicate must be a positive integer");
    const lines = csv.replace(/\r\n/g, "\n").trimEnd().split("\n");
    if (lines.shift() !== REPLAY_HEADER) throw new Error("Unexpected legacy replay header");
    for (const [index, line] of lines.entries()) {
      const fields = line.split(",");
      if (fields.length !== 9) throw new Error(`Replay line ${index + 2}: expected nine fields`);
      const nominalFlowLpm = Number(fields[1]);
      const system = fields[3]!;
      const power = Number(fields[8]);
      if (!Number.isFinite(nominalFlowLpm) || !Number.isFinite(power)) throw new Error(`Replay line ${index + 2}: non-numeric value`);
      const key = `${replicate}/${system}/${nominalFlowLpm}`;
      const cell = sums.get(key) ?? { replicate, system, nominalFlowLpm, rows: 0, total: 0 };
      cell.rows += 1;
      cell.total += power;
      sums.set(key, cell);
    }
  }
  return [...sums.values()]
    .map(({ total, ...cell }) => ({ ...cell, meanPowerW: total / cell.rows }))
    .sort((a, b) => a.replicate - b.replicate || a.system.localeCompare(b.system) || a.nominalFlowLpm - b.nominalFlowLpm);
}

export interface FlowMeanMatch {
  readonly nominalFlowLpm: number;
  readonly condition: HistoricalCondition;
  readonly tableFlowMeanW: number;
  /** Replicates whose replay mean rounds to the same value as the table flow mean. */
  readonly matchingReplicates: readonly number[];
}

const roundTo = (value: number, decimals: number) => Number(value.toFixed(decimals));

/** For each flow and condition, lists the replay replicates whose rounded mean equals the table's rounded flow mean. */
export function matchFlowMeansToReplay(records: readonly HistoricalPowerRecord[], replay: readonly ReplayCellMean[], decimals = 4): readonly FlowMeanMatch[] {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) throw new Error("Decimals must be an integer from 0 to 12");
  validateHistoricalPowerRecords(records);
  return NOMINAL_FLOWS.flatMap((nominalFlowLpm) => CONDITIONS.map((condition) => {
    const values = records.filter((r) => r.nominalFlowLpm === nominalFlowLpm && r.condition === condition).map((r) => r.reportedPowerW);
    const tableFlowMeanW = values.reduce((a, b) => a + b, 0) / values.length;
    const target = roundTo(tableFlowMeanW, decimals);
    const system = REPLAY_SYSTEM_FOR_CONDITION[condition];
    const matchingReplicates = replay
      .filter((cell) => cell.system === system && cell.nominalFlowLpm === nominalFlowLpm && roundTo(cell.meanPowerW, decimals) === target)
      .map((cell) => cell.replicate);
    return { nominalFlowLpm, condition, tableFlowMeanW, matchingReplicates };
  }));
}
