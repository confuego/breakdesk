// The gateway's logger: JSON lines, one per event, following the logging skill. Every line carries the startup
// fields (service.name, service.version and deployment.environment.name).
import { type } from 'arktype';
import { pino, type DestinationStream, type Logger } from 'pino';
import packageJson from '../package.json' with { type: 'json' };

export type { Logger } from 'pino';

const LevelSchema = type("'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'");

/**
 * A logger writing to `destination` (stdout by default, where the cluster collects it). LOG_LEVEL sets the level
 * (info by default). An unknown LOG_LEVEL is reported and treated as info, so a typo can't hide errors.
 * DEPLOYMENT_ENVIRONMENT says where it runs (local by default).
 */
export function createLogger(env: NodeJS.ProcessEnv, destination?: DestinationStream): Logger {
  const level = LevelSchema(env['LOG_LEVEL'] ?? 'info');
  const log = pino(
    {
      level: level instanceof type.errors ? 'info' : level,
      base: {
        'service.name': 'gateway',
        'service.version': packageJson.version,
        'deployment.environment.name': env['DEPLOYMENT_ENVIRONMENT'] ?? 'local',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
  if (level instanceof type.errors) {
    log.warn(
      `LOG_LEVEL is "${env['LOG_LEVEL'] ?? ''}", so using info: it can be trace, debug, info, warn, error or fatal`,
    );
  }
  return log;
}
