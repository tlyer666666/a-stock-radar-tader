type PriceBar = Record<string, unknown> & { close?: number | string };

function numericField(bar: PriceBar | undefined, field: string): number {
  const raw = bar?.[field];
  if (raw === null || raw === undefined || raw === "") return Number.NaN;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : Number.NaN;
}

export function averageAt(data: readonly PriceBar[], days: number, index: number, field = "close") {
  if (index + 1 < days) return Number.NaN;
  const slice = data.slice(Math.max(0, index - days + 1), index + 1);
  let sum = 0;
  for (const item of slice) {
    const val = numericField(item, field);
    if (!Number.isFinite(val)) return Number.NaN;
    sum += val;
  }
  return sum / days;
}

export function calculatePriceMovingAverages(data: readonly PriceBar[]) {
  return {
    ma5: data.map((_, index: number) => averageAt(data, 5, index)),
    ma10: data.map((_, index: number) => averageAt(data, 10, index)),
    ma20: data.map((_, index: number) => averageAt(data, 20, index)),
    ma60: data.map((_, index: number) => averageAt(data, 60, index))
  };
}

export function calculateBollingerBands(data: readonly PriceBar[], mid: number[], enabled = true) {
  if (!enabled) return { upper: [] as number[], lower: [] as number[] };
  const upper = Array<number>(data.length).fill(Number.NaN);
  const lower = Array<number>(data.length).fill(Number.NaN);
  for (let index = 19; index < data.length; index += 1) {
    const mean = mid[index] ?? Number.NaN;
    if (!Number.isFinite(mean)) continue;
    let squaredDeviation = 0;
    let valid = true;
    for (let rowIndex = index - 19; rowIndex <= index; rowIndex += 1) {
      const close = numericField(data[rowIndex], "close");
      if (!Number.isFinite(close)) {
        valid = false;
        break;
      }
      squaredDeviation += (close - mean) ** 2;
    }
    if (!valid) continue;
    const deviation = Math.sqrt(squaredDeviation / 20);
    upper[index] = mean + deviation * 2;
    lower[index] = mean - deviation * 2;
  }
  return { upper, lower };
}
