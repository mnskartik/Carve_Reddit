import { Hono } from 'hono';
import { dayKeyFor } from '../../shared/geometry';
import { awardFlair, createDailyPost } from '../core/game';

export const scheduler = new Hono();

// Runs just after 00:00 UTC: crown yesterday's sculptors, then open today's block.
scheduler.post('/daily', async (c) => {
  const yesterday = dayKeyFor(Date.now() - 86400000);
  try {
    await awardFlair(yesterday);
  } catch (err) {
    console.error('daily flair failed', err);
  }
  try {
    await createDailyPost();
  } catch (err) {
    console.error('daily post failed', err);
  }
  return c.json({ status: 'ok' });
});
