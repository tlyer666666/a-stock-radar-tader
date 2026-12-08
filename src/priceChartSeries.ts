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

export function rollingAverageSeries(data: readonly PriceBar[], days: number, field = "close"): number[] {
  const len = data.length;
  const out = new Array<number>(len).fill(Number.NaN);
  if (days <= 0 || len < days) return out;
  let runningSum = 0;
  let invalidCount = 0;
  for (let i = 0; i < len; i += 1) {
    const val = numericField(data[i], field);
    if (Number.isFinite(val)) runningSum += val;
    else invalidCount += 1;
    if (i >= days) {
      const oldVal = numericField(data[i - days], field);
      if (Number.isFinite(oldVal)) runningSum -= oldVal;
      else invalidCount -= 1;
    }
    if (i + 1 >= days && invalidCount === 0) {
      if ((i & 255) === 0) {
        let exact = 0;
        for (let k = i - days + 1; k <= i; k += 1) exact += numericField(data[k], field);
        runningSum = exact;
      }
      out[i] = runningSum / days;
    }
  }
  return out;
}

export function calculatePriceMovingAverages(data: readonly PriceBar[]) {
  return {
    ma5: rollingAverageSeries(data, 5),
    ma10: rollingAverageSeries(data, 10),
    ma20: rollingAverageSeries(data, 20),
    ma60: rollingAverageSeries(data, 60)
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
