// Tags a merged release PR: one `<package>@<version>` tag (nx.json's releaseTag pattern) for each package whose
// version the release commit changed. The release workflow runs it on main when the last commit is a release, then
// pushes the tags. Running it again tags nothing new.
//
//   node .github/scripts/tag-release.mjs   # prints each tag it made
import { readFile } from 'node:fs/promises';
import { simpleGit } from 'simple-git';

const git = simpleGit();

/**
 * A package.json's `name` and `version`, from its text. Throws, naming the file, when the text isn't valid JSON
 * or either field is missing or not text, so the run stops before it makes a tag like `name@undefined`.
 */
function readPackage(text, where) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where} isn't valid JSON`, { cause: error });
  }
  const { name, version } = json ?? {};
  if (typeof name !== 'string' || typeof version !== 'string') {
    throw new Error(`${where} has no name or version`);
  }
  return { name, version };
}

/**
 * The `version` in a package.json at a commit. Returns undefined when the file didn't exist at that commit (a new
 * package). Any other git failure stops the run with git's error, before more tags are made.
 */
async function versionAt(commit, path) {
  const existed = (await git.raw(['ls-tree', '--name-only', commit, '--', path])).trim() !== '';
  if (!existed) return undefined;
  return readPackage(await git.show([`${commit}:${path}`]), `${path} at ${commit}`).version;
}

// HEAD is the merged release PR's commit, and HEAD^ is main just before it.
// 1. List the package.json files the release commit changed. The release changes a package.json only to bump
//    its version, so these are the released packages.
// 2. For each one, read its name and new version, and skip it when the version is the same as before (some other
//    field changed) or its tag already exists (this script already ran for this commit).
// 3. Tag the rest `<name>@<version>`. The workflow then pushes the tags.
const changed = (await git.raw(['diff', '--name-only', 'HEAD^', 'HEAD', '--', '**/package.json', 'package.json']))
  .split('\n')
  .filter((path) => path !== '');
const existing = new Set((await git.tags()).all);
for (const path of changed) {
  const { name, version } = readPackage(await readFile(path, 'utf8'), path);
  const tag = `${name}@${version}`;
  if (version === (await versionAt('HEAD^', path)) || existing.has(tag)) continue;
  await git.addAnnotatedTag(tag, `Release ${tag}`);
  console.log(tag);
}
