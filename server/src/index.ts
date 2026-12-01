import { createApp } from './app';
import { config } from './infra';

createApp().listen(config.port, () => {
  console.log(`Shift scheduler API on http://localhost:${config.port} (site time zone ${config.defaultTz})`);
});
