// Tags a merged release PR: one `<package>@<version>` tag (nx.json's releaseTag pattern) for each package whose
// version the release commit changed. The release workflow runs it on main when the last commit is a release, then
// pushes the tags. Running it again tags nothing new.
//
//   node .github/scripts/tag-release.mjs   # prints each tag it made
import { readFile } from 'node:fs/promises';
import { simpleGit } from 'simple-git';

const git = simpleGit();

/**
 * The `version` in a package.json at a commit. Returns undefined when the file didn't exist at that commit (a new
 * package). Any other git failure stops the run with git's error, before more tags are made.
 */
async function versionAt(commit, path) {
  const existed = (await git.raw(['ls-tree', '--name-only', commit, '--', path])).trim() !== '';
  if (!existed) return undefined;
  return JSON.parse(await git.show([`${commit}:${path}`])).version;
}

const changed = (await git.raw(['diff', '--name-only', 'HEAD^', 'HEAD', '--', '**/package.json', 'package.json']))
  .split('\n')
  .filter((path) => path !== '');
const existing = new Set((await git.tags()).all);
for (const path of changed) {
  const { name, version } = JSON.parse(await readFile(path, 'utf8'));
  const tag = `${name}@${version}`;
  if (version === (await versionAt('HEAD^', path)) || existing.has(tag)) continue;
  await git.addAnnotatedTag(tag, `Release ${tag}`);
  console.log(tag);
}
