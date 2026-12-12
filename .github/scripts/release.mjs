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
  // package from the version in its package.json instead of failing.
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
    // Each package under its own heading, with its changelog's headings one level down.
    const sections = Object.entries(released).map(
      ([name, changelog]) => `## ${name}\n\n${changelog.contents.trim().replace(/^(#+)/gm, '#$1')}`,
    );
    await writeFile(options.notes, `${sections.join('\n\n')}\n`);
  }
}
