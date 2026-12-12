// The gateway's logger: JSON lines, one per event, following the logging skill. Every line carries the startup
// fields (service.name, service.version and deployment.environment.name).
import { pino, type DestinationStream, type Logger } from 'pino';
import packageJson from '../package.json' with { type: 'json' };

export type { Logger } from 'pino';

/**
 * A logger writing to `destination` (stdout by default, where the cluster collects it). LOG_LEVEL sets the level
 * (info by default); DEPLOYMENT_ENVIRONMENT says where it runs (local by default).
 */
export function createLogger(env: NodeJS.ProcessEnv, destination?: DestinationStream): Logger {
  return pino(
    {
      level: env['LOG_LEVEL'] ?? 'info',
      base: {
        'service.name': 'gateway',
        'service.version': packageJson.version,
        'deployment.environment.name': env['DEPLOYMENT_ENVIRONMENT'] ?? 'local',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
}
