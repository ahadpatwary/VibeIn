// Must be the very first import: tsyringe relies on the Reflect metadata polyfill.
import 'reflect-metadata';
import 'dotenv/config';
import { bootstrap } from './bootstrap';

bootstrap().catch((err) => {
  // The logger may not exist yet (e.g. invalid env), so write to stderr directly.
  console.error('Fatal: failed to start', err);
  process.exit(1);
});
