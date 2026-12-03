import { Hono } from 'hono';
import { context } from '@devvit/web/server';
import type {
  BoardResponse,
  ErrorResponse,
  InitResponse,
  SubmitResponse,
} from '../../shared/api';
import { dayNumber, isDayKey, sanitizePlanes } from '../../shared/geometry';
import {
  board,
  dayForCurrentPost,
  getRank,
  getStats,
  getSubmission,
  hall,
  participants,
  submit,
  today,
  topScore,
} from '../core/game';

export const api = new Hono();

const fail = (message: string) => ({ status: 'error', message }) satisfies ErrorResponse;

api.get('/init', async (c) => {
  try {
    const day = await dayForCurrentPost();
    const username = context.username ?? null;
    const [count, top, mine, stats] = await Promise.all([
      participants(day),
      topScore(day),
      username ? getSubmission(day, username) : null,
      username ? getStats(username) : null,
    ]);
    const rank = mine && username ? await getRank(day, username) : 0;
    return c.json<InitResponse>({
      type: 'init',
      day,
      number: dayNumber(day),
      today: today(),
      username,
      participants: count,
      mine: mine ? { ...mine, rank } : null,
      stats,
      topScore: top,
    });
  } catch (err) {
    console.error('init failed', err);
    return c.json(fail('Could not load the puzzle'), 500);
  }
});

api.post('/submit', async (c) => {
  const username = context.username;
  if (!username) return c.json(fail('Log in to submit your carving'), 401);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(fail('Bad request'), 400);
  }
  const { day, planes: raw } = (body ?? {}) as Record<string, unknown>;
  const planes = sanitizePlanes(raw);
  if (!isDayKey(day) || !planes) return c.json(fail('Invalid carving'), 400);
  // Only accept the post's own puzzle day, and never a future day.
  const postDay = await dayForCurrentPost();
  if (day !== postDay || day > today()) return c.json(fail('This puzzle is not available'), 400);
  try {
    const { submission, already } = await submit(day, username, planes);
    const [rank, count, stats] = await Promise.all([
      getRank(day, username),
      participants(day),
      getStats(username),
    ]);
    return c.json<SubmitResponse>({
      type: 'submit',
      score: submission.score,
      rank,
      participants: count,
      stats,
      alreadySubmitted: already,
    });
  } catch (err) {
    console.error('submit failed', err);
    return c.json(fail('Could not save your carving'), 500);
  }
});

api.get('/board', async (c) => {
  try {
    const q = c.req.query('day');
    const day = isDayKey(q) ? q : await dayForCurrentPost();
    const [top, count, h] = await Promise.all([board(day, 24), participants(day), hall(10)]);
    return c.json<BoardResponse>({ type: 'board', day, participants: count, top, hall: h });
  } catch (err) {
    console.error('board failed', err);
    return c.json(fail('Could not load the gallery'), 500);
  }
});
