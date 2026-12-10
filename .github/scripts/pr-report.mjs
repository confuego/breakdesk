// Writes the PR report comment, with two sections:
//   - Test coverage: one row per Nx project, plus the files under 80% in each.
//   - Release preview: the versions and changelogs Nx Release would publish if the PR were merged now.
//
// The Checks workflow runs it after the tests, on a commit that simulates the squash merge.
//
//   node .github/scripts/pr-report.mjs report.md
import { readFile, writeFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { createProjectGraphAsync, workspaceRoot } from '@nx/devkit';
import { release } from './release.mjs';

const BAR = 80; // percent; CI fails if a total is below it
const METRICS = ['lines', 'branches', 'functions', 'statements'];
// GitHub rejects comments over 65,536 characters. Each section may use about half.
const MAX_SECTION = 30_000;

const outputPath = process.argv[2];
if (!outputPath) throw new Error('usage: pr-report.mjs <output.md>');

const report = [
  '<!-- pr-report -->',
  `## PR report for ${process.env.HEAD_SHA?.slice(0, 7) ?? 'this commit'}`,
  await coverageSection(),
  await releaseSection(),
];
await writeFile(outputPath, report.join('\n\n') + '\n');

// ---------------------------------------------------------------------------------------------------------
// Test coverage

async function coverageSection() {
  const title = '### Test coverage';
  const summary = await readCoverageSummary();
  if (summary === null)
    return `${title}\nNo coverage report: the tests failed before measuring it. See the Checks run.`;

  const projects = await groupFilesByProject(summary);
  const intro =
    `Product code exercised by the business scenarios, by Nx project. ` +
    `CI fails if any total is below ${BAR}% (❌); ⚠️ marks a project or file below ${BAR}%.`;

  const projectTable = table('Project', [
    { label: '**All projects**', metrics: summary.total, flag: '❌', bold: true },
    ...projects.map((p) => ({ label: code(p.name), metrics: p.total, flag: '⚠️' })),
  ]);
  const fileLists = projects.map(filesUnderBar).filter((list) => list !== null);

  return fitOrShorten(
    [title, intro, projectTable, ...fileLists],
    [title, intro, projectTable, `Too many files under ${BAR}% to list here; the Checks run log has them all.`],
  );
}

/** Vitest's json-summary report: { total, '<absolute path>': metrics, ... }, or null if the tests never got there. */
async function readCoverageSummary() {
  try {
    return JSON.parse(await readFile('coverage/coverage-summary.json', 'utf8'));
  } catch {
    return null;
  }
}

/** [{ name, total, files: [{ path, metrics }] }], sorted by project name. */
async function groupFilesByProject(summary) {
  const graph = await createProjectGraphAsync();
  // A file belongs to the project with the longest root that contains it.
  const roots = Object.values(graph.nodes)
    .map((node) => ({ name: node.name, root: `${node.data.root}/` }))
    .toSorted((a, b) => b.root.length - a.root.length);

  const projects = new Map();
  for (const [absolutePath, metrics] of Object.entries(summary)) {
    if (absolutePath === 'total') continue;
    if (metrics.statements.total === 0) continue; // type-only files have nothing to run
    const path = relative(workspaceRoot, absolutePath);
    const owner = roots.find((r) => path.startsWith(r.root));
    const name = owner?.name ?? '(no project)';
    const files = projects.get(name) ?? [];
    files.push({ path: owner ? path.slice(owner.root.length) : path, metrics });
    projects.set(name, files);
  }

  return [...projects]
    .map(([name, files]) => ({ name, files, total: addUp(files.map((f) => f.metrics)) }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Sums covered and total counts across files, for each metric. */
function addUp(fileMetrics) {
  return Object.fromEntries(
    METRICS.map((metric) => {
      const covered = fileMetrics.reduce((sum, m) => sum + m[metric].covered, 0);
      const total = fileMetrics.reduce((sum, m) => sum + m[metric].total, 0);
      return [metric, { covered, total, pct: total === 0 ? 100 : (100 * covered) / total }];
    }),
  );
}

/** A collapsed table of a project's files under the bar, or null if every file meets it. */
function filesUnderBar(project) {
  const under = project.files.filter((f) => METRICS.some((metric) => f.metrics[metric].pct < BAR));
  if (under.length === 0) return null;

  const others = project.files.length - under.length;
  const summary = `${plural(under.length, 'file')} under ${BAR}% in <code>${project.name}</code>`;
  const rows = under.map((f) => ({ label: code(f.path), metrics: f.metrics, flag: '⚠️' }));
  const footer = others > 0 ? `\n\nThe other ${plural(others, 'file')} meet the bar.` : '';
  return `<details><summary>${summary}</summary>\n\n${table('File', rows)}${footer}\n</details>`;
}

/** A markdown table with one column per metric; each row is { label, metrics, flag, bold? }. */
function table(firstColumn, rows) {
  const header = `| ${firstColumn} | ${METRICS.map(capitalize).join(' | ')} |`;
  const align = `| --- | ${METRICS.map(() => '---:').join(' | ')} |`;
  const body = rows.map(({ label, metrics, flag, bold = false }) => {
    const cells = METRICS.map((metric) => {
      const text = percent(metrics[metric], flag);
      return bold ? `**${text}**` : text;
    });
    return `| ${label} | ${cells.join(' | ')} |`;
  });
  return [header, align, ...body].join('\n');
}

/** "93.8% (15/16)", followed by the flag when below the bar. */
function percent({ pct, covered, total }, flag) {
  return `${pct.toFixed(1)}% (${covered}/${total})${pct < BAR ? ` ${flag}` : ''}`;
}

// ---------------------------------------------------------------------------------------------------------
// Release preview

async function releaseSection() {
  const title = '### Release preview';
  // A dry run: changes no files, makes no commit or tag. Nx prints its own output to the job log.
  const released = Object.entries(await release({ dryRun: true }));
  if (released.length === 0) {
    return (
      `${title}\nMerging this PR releases nothing: no released package gets a \`feat\`, \`fix\` or breaking change ` +
      `(types such as \`build\`, \`chore\`, \`docs\` and \`test\` never change a version).`
    );
  }

  const versions = [
    'If this PR were merged now, Nx Release would publish:',
    '',
    '| Package | New version |',
    '| --- | --- |',
    ...released.map(([name, changelog]) => `| ${code(name)} | ${changelog.releaseVersion.rawVersion} |`),
  ].join('\n');
  const changelogs = released.map(
    ([name, changelog]) =>
      `<details><summary>Changelog for <code>${name}</code></summary>\n\n${changelog.contents}\n</details>`,
  );

  return fitOrShorten(
    [title, versions, ...changelogs],
    [title, versions, 'The changelogs are too long to show here; the Checks run log has them.'],
  );
}

// ---------------------------------------------------------------------------------------------------------
// Helpers

/** Joins the full section, or the short one if the full one would make the comment too long. */
function fitOrShorten(full, short) {
  const text = full.join('\n\n');
  return text.length <= MAX_SECTION ? text : short.join('\n\n');
}

function code(text) {
  return `\`${text}\``;
}

function capitalize(word) {
  return word[0].toUpperCase() + word.slice(1);
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
