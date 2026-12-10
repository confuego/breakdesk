// Versions and changelogs every changed package from its conventional commits, with Nx Release.
// On every PR, CI runs it as a dry run for the PR report, then for real on a throwaway copy (the release
// rehearsal), so a PR previews exactly what this code will do once merged. A release workflow on main comes later.
//
//   node .github/scripts/release.mjs --dry-run   # preview: changes no files, makes no commit or tag
//   node .github/scripts/release.mjs             # bump versions, write CHANGELOG.md files, commit and tag
import { execFileSync } from 'node:child_process';
import { releaseChangelog, releaseVersion } from 'nx/release';

/**
 * Returns each released package's new version and changelog entry: { '@breakdesk/oms-data': { releaseVersion, contents } }.
 * Empty when no commit since the last release changes a version (e.g. only chore, docs or test commits).
 *
 * The caller chooses the mode: pr-report.mjs calls release({ dryRun: true }); run from the command line,
 * dryRun is true when `--dry-run` is passed (see the bottom of this file).
 * @param {{ dryRun: boolean, commit?: boolean }} options
 *   dryRun: compute versions and changelogs without writing files.
 *   commit: make the release commit and tags; defaults to the opposite of dryRun.
 */
export async function release({ dryRun, commit = !dryRun }) {
  // Before the first release there are no tags to compare against. After it, a package that has never been
  // released still has no tag of its own: nx.json's fallbackCurrentVersionResolver "disk" makes Nx start that
  // package from the version in its package.json instead of failing.
  const firstRelease = execFileSync('git', ['tag', '--list', '*@*'], { encoding: 'utf8' }).trim() === '';
  const { workspaceVersion, projectsVersionData } = await releaseVersion({ dryRun, firstRelease, verbose: false });
  const { projectChangelogs = {} } = await releaseChangelog({
    version: workspaceVersion,
    versionData: projectsVersionData,
    dryRun,
    firstRelease,
    gitCommit: commit,
    gitTag: commit,
  });
  return projectChangelogs;
}

if (import.meta.main) {
  const released = await release({ dryRun: process.argv.includes('--dry-run') });
  const names = Object.entries(released).map(([name, c]) => `${name}@${c.releaseVersion.rawVersion}`);
  console.log(names.length ? `Released: ${names.join(', ')}` : 'Nothing to release.');
}
