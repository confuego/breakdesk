// Versions and changelogs every changed package from its conventional commits, with Nx Release.
// On every PR, CI runs it as a dry run for the PR report, then for real on a throwaway copy (the release
// rehearsal), so a PR previews exactly what this code will do once merged. On main, the release workflow runs it
// with --no-tag to build the release PR; the tags are added when that PR is merged (tag-release.mjs).
//
//   node .github/scripts/release.mjs --dry-run              # preview: changes no files, makes no commit or tag
//   node .github/scripts/release.mjs                        # bump versions, write CHANGELOG.md files, commit and tag
//   node .github/scripts/release.mjs --no-tag --notes out.md # the same without tags, and the changelogs in out.md
import { writeFile } from 'node:fs/promises';
import { Command } from 'commander';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toMarkdown } from 'mdast-util-to-markdown';
import { releaseChangelog, releaseVersion } from 'nx/release';
import { simpleGit } from 'simple-git';

/** A release PR's title, and so its squashed commit's first line, starts with this. */
export const releaseCommitPrefix = 'chore(release):';

/**
 * Returns each released package's new version and changelog entry: { '@breakdesk/oms-data': { releaseVersion, contents } }.
 *
 * Returns {} and releases nothing (no version bump, no changelog, no commit, no tag) in two cases:
 * - No commit since the last release changes a version: they're all chore, docs, test or other types that
 *   release nothing (commit-message skill). There is never an empty release; the workflow opens no release PR.
 * - The last commit is a merged release PR. The workflow tags it instead (tag-release.mjs). Releasing again on
 *   top of it would bump the same changes twice.
 *
 * The caller chooses the mode: pr-report.mjs calls release({ dryRun: true }); run from the command line,
 * dryRun is true when `--dry-run` is passed (see the bottom of this file).
 * @param {{ dryRun: boolean, commit?: boolean, tag?: boolean }} options
 *   dryRun: compute versions and changelogs without writing files.
 *   commit: make the release commit; defaults to the opposite of dryRun.
 *   tag: tag the release commit; defaults to `commit`.
 */
export async function release({ dryRun, commit = !dryRun, tag = commit }) {
  const git = simpleGit();
  const lastCommit = (await git.raw(['log', '-1', '--format=%s'])).trim();
  if (lastCommit.startsWith(releaseCommitPrefix)) return {};
  // Before the first release there are no tags to compare against. After it, a package that has never been
  // released still has no tag of its own: nx.json's fallbackCurrentVersionResolver "disk" makes Nx start that
  // package from the version in its package.json, and automaticFromRef starts its changelog from the commit that
  // added it. Without either, Nx fails.
  const firstRelease = (await git.tags(['--list', '*@*'])).all.length === 0;
  const { workspaceVersion, projectsVersionData } = await releaseVersion({ dryRun, firstRelease, verbose: false });
  const { projectChangelogs = {} } = await releaseChangelog({
    version: workspaceVersion,
    versionData: projectsVersionData,
    dryRun,
    firstRelease,
    gitCommit: commit,
    gitTag: tag,
  });
  return projectChangelogs;
}

/**
 * The release PR's description: each package under its own level-2 heading, followed by its changelog with every
 * top-level heading moved one level down (at most level 6), so the package names stand out. The changelogs are
 * read as markdown trees, so a `#` inside a code block is never mistaken for a heading.
 * Returns an empty string when nothing was released.
 *
 *   releaseNotes({ '@breakdesk/gateway': { contents: '## 0.1.0\n\n### Features\n\n- start' } })
 *   // '## @breakdesk/gateway\n\n### 0.1.0\n\n#### Features\n\n- start\n'
 */
function releaseNotes(released) {
  const children = Object.entries(released).flatMap(([name, changelog]) => [
    { type: 'heading', depth: 2, children: [{ type: 'text', value: name }] },
    ...fromMarkdown(changelog.contents).children.map((node) =>
      node.type === 'heading' ? { ...node, depth: Math.min(node.depth + 1, 6) } : node,
    ),
  ]);
  return children.length === 0 ? '' : toMarkdown({ type: 'root', children }, { bullet: '-' });
}

if (import.meta.main) {
  const options = new Command('release.mjs')
    .description('Version and changelog every changed package, then commit and tag the release.')
    .option('--dry-run', 'say what would be released, but change no files and make no commit or tag')
    .option('--no-tag', 'make the release commit without tagging it (the release PR is tagged when merged)')
    .option('--notes <file>', "write each released package's changelog to this file, for the release PR")
    .parse()
    .opts();
  const dryRun = options.dryRun === true;
  const released = await release({ dryRun, tag: !dryRun && options.tag !== false });
  const names = Object.entries(released).map(([name, c]) => `${name}@${c.releaseVersion.rawVersion}`);
  console.log(names.length ? `Released: ${names.join(', ')}` : 'Nothing to release.');
  if (typeof options.notes === 'string') {
    await writeFile(options.notes, releaseNotes(released));
  }
}
