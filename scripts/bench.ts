/**
 * `npm run bench`                       measure and print the table
 * `npm run bench:report`                also write `reports/bench.json` and `reports/bench.md`
 * `npx tsx scripts/bench.ts --write-baseline`   (re)write `tests/perf/baseline.json` from this machine's measurements
 * `--scale N` multiplies the iteration counts (medians over more runs).
 *
 * Test counts / coverage are read (never invented) from `coverage/coverage-summary.json` and a vitest JSON report
 * (`npx vitest run --reporter=json --outputFile=reports/vitest.json`) when present.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BASELINE_PATH,
  GATES,
  METRIC_KEYS,
  limitFor,
  machineClass,
  measureAll,
  readBaseline,
  renderMarkdown,
} from './lib/benchRun';
import type { Baseline, CoverageStats, TestStats } from './lib/benchRun';
import { isMainModule } from './lib/main';
import { REPO_ROOT } from './lib/manifest';

const ROOT = REPO_ROOT;
const VITEST_REPORTS = ['reports/vitest.json', 'reports/vitest-report.json', 'vitest-report.json'];

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

function readCoverage(): CoverageStats | undefined {
  const rel = 'coverage/coverage-summary.json';
  const total = obj(obj(readJson(resolve(ROOT, rel)))?.total);
  const pct = (k: string): number | undefined => num(obj(total?.[k])?.pct);
  const [lines, statements, branches, functions] = [
    pct('lines'),
    pct('statements'),
    pct('branches'),
    pct('functions'),
  ];
  if (
    lines === undefined ||
    statements === undefined ||
    branches === undefined ||
    functions === undefined
  )
    return undefined;
  return { lines, statements, branches, functions, source: rel };
}

function readTests(): TestStats | undefined {
  for (const rel of VITEST_REPORTS) {
    if (!existsSync(resolve(ROOT, rel))) continue;
    const r = obj(readJson(resolve(ROOT, rel)));
    const total = num(r?.numTotalTests);
    const passed = num(r?.numPassedTests);
    const failed = num(r?.numFailedTests);
    if (total === undefined || passed === undefined || failed === undefined) continue;
    const files = Array.isArray(r?.testResults) ? (r.testResults as unknown[]).length : 0;
    return {
      total,
      passed,
      failed,
      skipped: num(r?.numPendingTests) ?? 0,
      files,
      source: rel,
    };
  }
  return undefined;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const scaleIdx = args.indexOf('--scale');
  const scale = scaleIdx >= 0 ? Number(args[scaleIdx + 1]) : 1;
  const result = await measureAll({
    scale: Number.isFinite(scale) ? scale : 1,
    log: (l) => process.stderr.write(`${l}\n`),
  });
  const node = process.versions.node;
  const machine = machineClass();
  const baseline = readBaseline();

  if (args.includes('--write-baseline')) {
    const out: Baseline = { schema: 1, node, machine, metrics: result.metrics };
    mkdirSync(resolve(ROOT, 'tests/perf'), { recursive: true });
    writeFileSync(BASELINE_PATH, `${JSON.stringify(out, null, 2)}\n`);
    process.stdout.write(`wrote ${BASELINE_PATH}\n`);
  }

  const rows = METRIC_KEYS.map((k) => {
    const lim = limitFor(k, baseline?.metrics[k]);
    const over = result.metrics[k] > lim;
    return `${over ? 'FAIL' : 'ok  '} ${GATES[k].label.padEnd(40)} ${String(result.metrics[k]).padStart(10)} ${GATES[k].unit}  (limit ${Number.isFinite(lim) ? String(Math.round(lim * 100) / 100) : 'none'})`;
  });
  process.stdout.write(`${rows.join('\n')}\n`);

  if (args.includes('--report')) {
    const dir = resolve(ROOT, 'reports');
    mkdirSync(dir, { recursive: true });
    const tests = readTests();
    const coverage = readCoverage();
    const baseForReport = args.includes('--write-baseline')
      ? ({ schema: 1, node, machine, metrics: result.metrics } satisfies Baseline)
      : baseline;
    writeFileSync(
      resolve(dir, 'bench.json'),
      `${JSON.stringify({ node, machine, metrics: result.metrics, detail: result.detail, baseline: baseForReport?.metrics ?? null, tests: tests ?? null, coverage: coverage ?? null }, null, 2)}\n`,
    );
    writeFileSync(
      resolve(dir, 'bench.md'),
      renderMarkdown({ node, machine, result, baseline: baseForReport, tests, coverage }),
    );
    process.stdout.write(`wrote ${resolve(dir, 'bench.json')} and ${resolve(dir, 'bench.md')}\n`);
  }
  return 0;
}

if (isMainModule(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      process.stderr.write(`bench failed: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    },
  );
}
