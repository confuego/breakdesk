// Applies pending migrations to the database at DATABASE_URL, connecting as its owner. Tilt runs it against
// the local cluster whenever a migration changes; the deploy job will do the same in week 8.
//
//   DATABASE_URL=postgresql://... pnpm --filter @breakdesk/gateway-data migrate
import { GatewayData } from '../src/index.ts';

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString === '') {
  console.error('Set DATABASE_URL to the database to migrate.');
  process.exit(2);
}

const data = GatewayData.connect({ connectionString });
const result = await data.migrate();
await data.close();

if (!result.ok) {
  console.error(result.error.message, result.error.cause ?? '');
  process.exit(1);
}
console.log(result.value.length > 0 ? `Applied: ${result.value.join(', ')}` : 'Already up to date.');
