// Bayesian experiment results. Conversion metrics use a Beta(1 + conversions, 1 + misses)
// posterior per treatment; numeric metrics a normal posterior on the mean. Probabilities
// and intervals come from Monte Carlo draws with a fixed seed, so results are stable.

export interface ArmInput { variation: number; name: string; baseline: boolean; n: number; conversions: number; sum: number; sumSq: number }
export interface ArmResult extends ArmInput {
  conversionRate: number | null;
  mean: number | null;
  probabilityToBeBest: number;
  probabilityToBeatBaseline: number | null;
  relativeDifference: { median: number; lower: number; upper: number } | null; // vs baseline, 90% credible interval
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) + 0.5) / 4294967296; };
}

function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(r())) * Math.cos(2 * Math.PI * r());
}

/** Marsaglia and Tsang's gamma sampler. */
function gamma(shape: number, r: () => number): number {
  if (shape < 1) return gamma(shape + 1, r) * Math.pow(r(), 1 / shape);
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { x = normal(r); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = r();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function beta(a: number, b: number, r: () => number): number {
  const x = gamma(a, r);
  return x / (x + gamma(b, r));
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];

export function analyse(arms: ArmInput[], numeric: boolean, lowerIsBetter: boolean, draws = 4000): ArmResult[] {
  const r = rng(20261227);
  const samples = arms.map((a) => {
    const out = new Array<number>(draws);
    if (numeric) {
      const mean = a.n ? a.sum / a.n : 0;
      const variance = a.n > 1 ? Math.max(0, (a.sumSq - a.n * mean * mean) / (a.n - 1)) : 1;
      const sd = Math.sqrt(variance / Math.max(1, a.n));
      for (let i = 0; i < draws; i++) out[i] = mean + sd * normal(r);
    } else {
      for (let i = 0; i < draws; i++) out[i] = beta(1 + a.conversions, 1 + Math.max(0, a.n - a.conversions), r);
    }
    return out;
  });
  const better = (x: number, y: number) => (lowerIsBetter ? x < y : x > y);
  const wins = arms.map(() => 0);
  for (let i = 0; i < draws; i++) {
    let best = 0;
    for (let j = 1; j < arms.length; j++) if (better(samples[j][i], samples[best][i])) best = j;
    wins[best]++;
  }
  const bi = arms.findIndex((a) => a.baseline);
  return arms.map((a, j) => {
    let beat: number | null = null, rel: ArmResult['relativeDifference'] = null;
    if (bi >= 0 && j !== bi) {
      let w = 0;
      const diffs: number[] = [];
      for (let i = 0; i < draws; i++) {
        if (better(samples[j][i], samples[bi][i])) w++;
        const base = samples[bi][i];
        if (base !== 0) diffs.push((samples[j][i] - base) / Math.abs(base));
      }
      beat = w / draws;
      diffs.sort((x, y) => x - y);
      if (diffs.length) rel = { median: quantile(diffs, 0.5), lower: quantile(diffs, 0.05), upper: quantile(diffs, 0.95) };
    }
    return {
      ...a,
      conversionRate: numeric || !a.n ? null : a.conversions / a.n,
      mean: numeric ? (a.n ? a.sum / a.n : null) : null,
      probabilityToBeBest: wins[j] / draws,
      probabilityToBeatBaseline: beat,
      relativeDifference: rel,
    };
  });
}
