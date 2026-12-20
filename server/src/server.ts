import { createApp } from './app.js';
import { env } from './config/env.js';
import { scheduleCleanup } from './jobs/cleanup.js';
import { logger } from './lib/logger.js';

const app = createApp();
app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, `HariNav API listening on http://localhost:${env.PORT}`);
  if (!env.GOOGLE_MAPS_SERVER_KEY)
    logger.warn('GOOGLE_MAPS_SERVER_KEY is not set: map features disabled');
  if (!env.OPENAI_API_KEY) logger.warn('OPENAI_API_KEY is not set: AI planning disabled');
  scheduleCleanup();
});
