import { Hono } from 'hono';
import { context } from '@devvit/web/server';
import type {
  BoardResponse,
  CreateChallengeResponse,
  ErrorResponse,
  InitResponse,
  PuzzleInfo,
  SubmitResponse,
} from '../../shared/api';
import {
  MATERIALS,
  MAX_CUTS,
  challengeProblem,
  dayNumber,
  sanitizeCuts,
  sanitizeTwist,
  safeCarve,
  type Material,
} from '../../shared/geometry';
import {
  board,
  createChallenge,
  getRank,
  getStats,
  getSubmission,
  hall,
  participants,
  recentChallenges,
  scopeForPost,
  submit,
  today,
  topScore,
  type Scope,
} from '../core/game';

export const api = new Hono();

const fail = (message: string) => ({ status: 'error', message }) satisfies ErrorResponse;

const puzzleInfo = (s: Scope): PuzzleInfo =>
  s.kind === 'daily'
    ? { kind: 'daily', day: s.day, number: dayNumber(s.day) }
    : { kind: 'challenge', challenge: s.challenge };

api.get('/init', async (c) => {
  try {
    const scope = await scopeForPost();
    const username = context.username ?? null;
    const [count, top, mine, stats] = await Promise.all([
      participants(scope),
      topScore(scope),
      username ? getSubmission(scope, username) : null,
      username && scope.kind === 'daily' ? getStats(username) : null,
    ]);
    const rank = mine && username ? await getRank(scope, username) : 0;
    return c.json<InitResponse>({
      type: 'init',
      puzzle: puzzleInfo(scope),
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
  const cuts = sanitizeCuts((body as Record<string, unknown> | null)?.cuts, MAX_CUTS);
  if (!cuts) return c.json(fail('Invalid carving'), 400);
  try {
    const scope = await scopeForPost();
    if (scope.kind === 'daily' && scope.day > today()) {
      return c.json(fail('This puzzle is not available yet'), 400);
    }
    if (scope.kind === 'challenge' && scope.challenge.creator === username) {
      return c.json(fail("You made this one! Share it and see who can match you."), 400);
    }
    const { submission, already } = await submit(scope, username, cuts);
    if (!submission) return c.json(fail('That carving could not be read. Try different cuts'), 400);
    const [rank, count, stats] = await Promise.all([
      getRank(scope, username),
      participants(scope),
      scope.kind === 'daily' ? getStats(username) : null,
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
    const scope = await scopeForPost();
    const username = context.username ?? null;
    const [entries, count, h, challenges, mine] = await Promise.all([
      board(scope, 24),
      participants(scope),
      scope.kind === 'daily' ? hall(10) : Promise.resolve([]),
      recentChallenges(8, scope.kind === 'challenge' ? scope.challenge.id : undefined),
      username ? getSubmission(scope, username) : null,
    ]);
    // Others' cuts (thumbnails, replays) are only revealed once you've played, so nobody can copy.
    const revealed =
      !!mine || (scope.kind === 'challenge' && !!username && scope.challenge.creator === username);
    const top = revealed ? entries : entries.map((e) => ({ ...e, cuts: [] }));
    return c.json<BoardResponse>({ type: 'board', participants: count, top, hall: h, challenges });
  } catch (err) {
    console.error('board failed', err);
    return c.json(fail('Could not load the gallery'), 500);
  }
});

api.post('/challenge', async (c) => {
  const username = context.username;
  if (!username) return c.json(fail('Log in to post a challenge'), 401);
  let body: Record<string, unknown>;
  try {
    body = ((await c.req.json()) ?? {}) as Record<string, unknown>;
  } catch {
    return c.json(fail('Bad request'), 400);
  }
  const cuts = sanitizeCuts(body.cuts, MAX_CUTS);
  const twist = sanitizeTwist(body.rot, body.mirror);
  const material = MATERIALS.find((m) => m === body.material) as Material | undefined;
  if (!cuts || !twist || !material) return c.json(fail('Invalid challenge'), 400);
  const problem = challengeProblem(cuts);
  if (problem) return c.json(fail(problem), 400);
  if (!safeCarve(cuts)?.length) return c.json(fail('Invalid challenge'), 400);
  try {
    const res = await createChallenge(username, cuts, material, twist);
    if (!res.ok) return c.json(fail(res.message), 429);
    return c.json<CreateChallengeResponse>({
      type: 'challenge',
      id: res.challenge.id,
      url: res.challenge.url,
    });
  } catch (err) {
    console.error('challenge failed', err);
    return c.json(fail('Could not post your challenge'), 500);
  }
});
