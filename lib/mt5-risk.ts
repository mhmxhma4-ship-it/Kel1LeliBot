export const DEFAULT_MAX_RISK_PERCENT = 1;

export function getContractSize(symbolInfo: any): number | null {
  const value = Number(
    symbolInfo?.tradeContractSize ??
    symbolInfo?.contractSize ??
    symbolInfo?.trade_contract_size ??
    0
  );
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function estimateStopLossRiskUsd(input: {
  entry: number;
  stopLoss: number;
  volume: number;
  contractSize: number;
}): number | null {
  const { entry, stopLoss, volume, contractSize } = input;
  if (![entry, stopLoss, volume, contractSize].every(Number.isFinite) ||
      entry <= 0 || stopLoss <= 0 || volume <= 0 || contractSize <= 0) return null;
  return Math.abs(entry - stopLoss) * volume * contractSize;
}

export function getRiskBudgetUsd(equity: number, riskPercent = DEFAULT_MAX_RISK_PERCENT): number | null {
  if (!Number.isFinite(equity) || equity <= 0 ||
      !Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 5) return null;
  return equity * riskPercent / 100;
}

export function money(value: number): string {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}
