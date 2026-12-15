// What `pr-feedback setup` tells someone who has no GitHub App yet: how to create one, get its key and install it.
import { dirname } from 'node:path';
import { settingsPath } from './settings.ts';

/** GitHub refuses longer app names. */
const LONGEST_NAME = 34;

/**
 * GitHub's "new app" page with the settings pr-feedback needs filled in, e.g.
 * https://github.com/settings/apps/new?url=…&public=false&webhook_active=false&contents=write&pull_requests=write&name=…
 * The person can change any of them before creating the app. The parameters are GitHub's:
 * https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters
 */
function newAppUrl(page: string, owner: string, repo: string): string {
  const url = new URL(page);
  url.search = new URLSearchParams({
    url: `https://github.com/${repo}`,
    public: 'false',
    webhook_active: 'false',
    contents: 'write',
    pull_requests: 'write',
  }).toString();
  const name = `${owner}-bot`;
  if (name.length <= LONGEST_NAME) url.searchParams.set('name', name);
  return url.href;
}

/** The steps to create a GitHub App that can work on `repo` (`owner/repo`), ending where setup's questions start. */
export function appSteps(repo: string): string {
  const [owner = ''] = repo.split('/');
  const folder = dirname(settingsPath());
  return [
    '⚠️ You need a GitHub App first. Follow these steps, then come back here:',
    '',
    '1. Open this link. The settings are filled in, so the app can change code and pull requests, and nothing else.',
    `   ${newAppUrl('https://github.com/settings/apps/new', owner, repo)}`,
    `   If ${owner} is an organization, open this one instead:`,
    `   ${newAppUrl(`https://github.com/organizations/${owner}/settings/apps/new`, owner, repo)}`,
    '2. Choose a name nobody else on GitHub uses. If the bot will change files in .github/workflows, also set the',
    '   Workflows permission to "Read and write". Then click "Create GitHub App".',
    '3. On the app\'s settings page, note the App ID. Then, under "Credentials" and "Key pairs", click "New key".',
    '   GitHub downloads the private key, a .pem file.',
    '4. Move the key to where only you can read it.',
    '   ⚠️ Anyone who has this key can act as the bot. Never commit it or share it.',
    '   chmod 600 <the downloaded file>',
    `   mkdir -p ${folder}`,
    `   mv -i <the downloaded file> ${folder}/`,
    `5. Install the app: open https://github.com/apps/<name>/installations/new, choose "Only select repositories",`,
    `   and pick ${repo}.`,
    '',
    'Then answer the questions below.',
  ].join('\n');
}
