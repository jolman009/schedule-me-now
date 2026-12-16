import { assertSettings } from './settings';
import { createApp } from './app';
import { config } from './infra';
import { log } from './logging';

// Stop now, with a clear message, if a setting is missing or wrong.
assertSettings();

// Errors outside a request (a promise nobody waited on) still get one log line with a stack.
process.on('unhandledRejection', (reason) => {
  const e = reason instanceof Error ? reason : new Error(String(reason));
  log.error('unhandled rejection', { error: e.name, message: e.message.slice(0, 500), stack: e.stack?.split('\n').slice(0, 12).join('\n') });
});

createApp().listen(config.port, () => {
  log.info('server started', { port: config.port, siteTz: config.defaultTz });
});
