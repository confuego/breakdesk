#!/usr/bin/env node
// Testcontainers stability trial
//
// Question: is "start a fresh Postgres container for every test run" reliable enough to be how
// all tests get a database? If container start-up is flaky, PR checks fail for reasons that have
// nothing to do with the code, and people learn to ignore red builds.
//
// How: run this package's tests N times, each as a separate Vitest process that starts its own
// container, and record (a) any run that failed and (b) how long each container took to start
// (the global setup appends it to TRIAL_TIMINGS_FILE).
//
// Pass bar: 0 failed runs, and every container start under 10 seconds.
// The result is recorded in docs/adr/0001-testcontainers-for-test-databases.md.
//
// Usage (from this package): pnpm trial [runs=200]
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PASS_MS = 10_000;
const runs = Number(process.argv[2] ?? 200);
const timingsFile = join(mkdtempSync(join(tmpdir(), 'tc-trial-')), 'timings.txt');
writeFileSync(timingsFile, '');

// On GitHub Actions, Vitest adds its test results to the run's summary page every time it runs. Hide that
// from the runs, so the page shows the trial's one result (written below) instead of the same table N times.
const { GITHUB_STEP_SUMMARY: summaryFile, ...env } = process.env;

const failures = [];
for (let i = 1; i <= runs; i++) {
  const run = spawnSync('pnpm', ['exec', 'vitest', 'run'], {
    env: { ...env, TRIAL_TIMINGS_FILE: timingsFile },
    encoding: 'utf8',
  });
  if (run.status !== 0) failures.push({ run: i, output: (run.stdout + run.stderr).slice(-2000) });
  if (i % 20 === 0) console.log(`${i}/${runs} runs, ${failures.length} failed`);
}

const startMs = readFileSync(timingsFile, 'utf8')
  .trim()
  .split('\n')
  .filter(Boolean)
  .map(Number)
  .toSorted((a, b) => a - b);
/** 1476 → "1.5 s"; "–" when there was no sample. */
const seconds = (ms) => (ms === undefined ? '–' : `${(ms / 1000).toFixed(1)} s`);
const percentile = (p) => startMs[Math.min(startMs.length - 1, Math.floor((p / 100) * startMs.length))];
const result = {
  date: Temporal.Now.instant().toString(),
  where: process.env.CI ? 'github-actions' : 'local',
  runs,
  failedRuns: failures.length,
  containerStartMs: {
    min: startMs[0],
    p50: percentile(50),
    p95: percentile(95),
    max: startMs.at(-1),
    samples: startMs.length,
  },
  pass: failures.length === 0 && startMs.length === runs && (startMs.at(-1) ?? Infinity) < PASS_MS,
  failures: failures.slice(0, 5),
};
console.log(JSON.stringify(result, null, 2));
if (summaryFile) {
  const ms = result.containerStartMs;
  appendFileSync(
    summaryFile,
    [
      `## Testcontainers trial: ${result.pass ? 'passed' : 'failed'}`,
      '',
      `Bar: 0 failed runs, and every container start under ${PASS_MS / 1000} s.`,
      '',
      '| Runs | Failed | Container start p50 | p95 | Max |',
      '| ---: | ---: | ---: | ---: | ---: |',
      `| ${runs} | ${failures.length} | ${seconds(ms.p50)} | ${seconds(ms.p95)} | ${seconds(ms.max)} |`,
      '',
    ].join('\n'),
  );
}
process.exit(result.pass ? 0 : 1);
