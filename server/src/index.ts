import { assertSettings } from './settings';
import { createApp } from './app';
import { config } from './infra';

// Stop now, with a clear message, if a setting is missing or wrong.
assertSettings();

createApp().listen(config.port, () => {
  console.log(`Shift scheduler API on http://localhost:${config.port} (site time zone ${config.defaultTz})`);
});
