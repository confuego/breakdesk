// Warns about every npm package a PR adds that was published without npm provenance: proof, signed by npm,
// that the package was built by CI from its public source repo, not uploaded from someone's machine.
// GitHub's dependency review action does the rest (licences, vulnerabilities, OpenSSF Scorecard); it doesn't
// check provenance. Type packages from DefinitelyTyped never have it, so missing provenance warns, not fails.
//
//   node .github/scripts/check-provenance.mjs < changes.json   # the action's `dependency-changes` output
import { type } from 'arktype';
import { text } from 'node:stream/consumers';

const Changes = type({ change_type: 'string', ecosystem: 'string', name: 'string', version: 'string' }).array();
const Version = type({ 'dist?': { 'attestations?': { 'provenance?': 'object' } } });

const changes = Changes(JSON.parse(await text(process.stdin)));
if (changes instanceof type.errors) {
  console.error(`Unexpected dependency-changes input: ${changes.summary}`);
  process.exit(1);
}

const added = changes.filter((change) => change.change_type === 'added' && change.ecosystem === 'npm');
const missing = [];
for (const { name, version } of added) {
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}/${version}`);
  const published = response.ok ? Version(await response.json()) : undefined;
  if (
    published === undefined ||
    published instanceof type.errors ||
    published.dist?.attestations?.provenance === undefined
  ) {
    missing.push(`${name}@${version}`);
  }
}

for (const pkg of missing) {
  console.log(
    `::warning title=No npm provenance::${pkg} was published without npm provenance; say why it's acceptable in the PR (library-or-custom skill)`,
  );
}
console.log(
  `${added.length} npm package(s) added; ${added.length - missing.length} with provenance, ${missing.length} without.`,
);
