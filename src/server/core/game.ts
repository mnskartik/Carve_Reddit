import { context, reddit, redis } from '@devvit/web/server';
import type { BoardEntry, Challenge, ChallengeSummary, Stats, Submission } from '../../shared/api';
import {
  dayKeyFor,
  dayNumber,
  isDayKey,
  packCuts,
  puzzleForDay,
  safeCarve,
  scoreShapes,
  twistLabel,
  type Cut,
  type Material,
  type Twist,
} from '../../shared/geometry';

const k = {
  scores: (scope: string) => `carve:${scope}:scores`,
  subs: (scope: string) => `carve:${scope}:subs`,
  dayPost: (day: string) => `carve:day:${day}:post`,
  dayClaims: 'carve:day:claims',
  flaired: 'carve:flaired',
  post: (postId: string) => `carve:post:${postId}`,
  user: (name: string) => `carve:user:${name}`,
  hall: 'carve:hall:points',
  hallWins: 'carve:hall:wins',
  challenge: (id: string) => `carve:challenge:${id}`,
  challenges: 'carve:challenges',
  challengeSeq: 'carve:challenge:seq',
  challengeLimit: (user: string, day: string) => `carve:challenge:limit:${user}:${day}`,
};

/** A ranked puzzle: either the daily block or a player-made challenge. */
export type Scope =
  | { kind: 'daily'; day: string; key: string }
  | { kind: 'challenge'; challenge: Challenge; key: string };

export const today = () => dayKeyFor(Date.now());

const dailyScope = (day: string): Scope => ({ kind: 'daily', day, key: `day:${day}` });

/** Older records stored straight cuts under `planes`. */
const withCuts = <T extends { cuts: Cut[] }>(o: T): T => ({
  ...o,
  cuts: o.cuts ?? (o as { planes?: Cut[] }).planes ?? [],
});

export const getChallenge = async (id: string): Promise<Challenge | null> => {
  const raw = await redis.get(k.challenge(id));
  return raw ? withCuts(JSON.parse(raw) as Challenge) : null;
};

/** Which puzzle this post shows. */
export const scopeForPost = async (): Promise<Scope> => {
  const pd = context.postData;
  if (pd && pd.kind === 'challenge' && typeof pd.id === 'string') {
    const ch = await getChallenge(pd.id);
    if (ch) return { kind: 'challenge', challenge: ch, key: `ch:${ch.id}` };
  }
  if (pd && isDayKey(pd.day)) return dailyScope(pd.day);
  if (context.postId) {
    const d = await redis.get(k.post(context.postId));
    if (isDayKey(d)) return dailyScope(d);
  }
  return dailyScope(today());
};

const scopeStart = (s: Scope) =>
  s.kind === 'daily' ? Date.parse(`${s.day}T00:00:00Z`) : s.challenge.created;

export const scopeTarget = (s: Scope) =>
  s.kind === 'daily' ? puzzleForDay(s.day).target : (safeCarve(s.challenge.cuts) ?? []);

/** Rank key: score first, then earlier submission wins ties. */
const rankScore = (score: number, ts: number, start: number): number => {
  const secs = Math.max(0, Math.min(9_999_999, Math.floor((ts - start) / 1000)));
  return Math.round(score * 10) * 10_000_000 + (9_999_999 - secs);
};

export const getRank = async (scope: Scope, username: string) => {
  const [r, card] = await Promise.all([
    redis.zRank(k.scores(scope.key), username),
    redis.zCard(k.scores(scope.key)),
  ]);
  return r === undefined ? 0 : card - r;
};

export const getSubmission = async (scope: Scope, username: string) => {
  const raw = await redis.hGet(k.subs(scope.key), username);
  return raw ? withCuts(JSON.parse(raw) as Submission) : null;
};

export const getStats = async (username: string): Promise<Stats> => {
  const h = await redis.hGetAll(k.user(username));
  return {
    played: Number(h.played ?? 0),
    best: Number(h.best ?? 0),
    streak: Number(h.streak ?? 0),
    wins: Number(h.wins ?? 0),
  };
};

export const participants = (scope: Scope) => redis.zCard(k.scores(scope.key));

export const topScore = async (scope: Scope): Promise<number | null> => {
  const top = await redis.zRange(k.scores(scope.key), 0, 0, { by: 'rank', reverse: true });
  const first = top[0];
  if (!first) return null;
  return Math.floor(first.score / 10_000_000) / 10;
};

export const submit = async (scope: Scope, username: string, cuts: Cut[]) => {
  const existing = await getSubmission(scope, username);
  if (existing) {
    return { submission: existing, already: true };
  }
  const carved = safeCarve(cuts);
  if (!carved) return { submission: null, already: false };
  const score = scoreShapes(carved, scopeTarget(scope));
  const ts = Date.now();
  const submission: Submission = { username, score, cuts: packCuts(cuts), ts };

  // hSetNX guards against double-submits racing each other.
  const created = await redis.hSetNX(k.subs(scope.key), username, JSON.stringify(submission));
  if (!created) {
    const s = await getSubmission(scope, username);
    return { submission: s ?? submission, already: true };
  }
  await redis.zAdd(k.scores(scope.key), {
    member: username,
    score: rankScore(score, ts, scopeStart(scope)),
  });

  if (scope.kind === 'challenge') return { submission, already: false };

  // Daily stats & streak (streak counts consecutive puzzle days played).
  const day = scope.day;
  const userKey = k.user(username);
  const h = await redis.hGetAll(userKey);
  const lastDay = isDayKey(h.lastDay) ? h.lastDay : null;
  const n = dayNumber(day);
  const last = lastDay ? dayNumber(lastDay) : -Infinity;
  // Only playing the newest puzzle extends a streak; replaying old posts doesn't break it.
  const streak = n === last + 1 ? Number(h.streak ?? 0) + 1 : n > last ? 1 : Number(h.streak ?? 0);
  await redis.hSet(userKey, {
    played: String(Number(h.played ?? 0) + 1),
    best: String(Math.max(Number(h.best ?? 0), score)),
    streak: String(streak),
    lastDay: n > last || !lastDay ? day : lastDay,
  });
  await redis.zIncrBy(k.hall, username, score);
  return { submission, already: false };
};

export const board = async (scope: Scope, limit = 24): Promise<BoardEntry[]> => {
  const top = await redis.zRange(k.scores(scope.key), 0, limit - 1, {
    by: 'rank',
    reverse: true,
  });
  if (top.length === 0) return [];
  const raws = await redis.hMGet(
    k.subs(scope.key),
    top.map((t) => t.member)
  );
  const out: BoardEntry[] = [];
  raws.forEach((raw, i) => {
    if (!raw) return;
    const s = withCuts(JSON.parse(raw) as Submission);
    out.push({ ...s, rank: i + 1 });
  });
  return out;
};

export const hall = async (limit = 10) => {
  const top = await redis.zRange(k.hall, 0, limit - 1, { by: 'rank', reverse: true });
  const wins = await Promise.all(top.map((t) => redis.zScore(k.hallWins, t.member)));
  return top.map((t, i) => ({
    username: t.member,
    points: Math.round(t.score),
    wins: wins[i] ?? 0,
  }));
};

// ---------------------------------------------------------------- challenges

export const MAX_CHALLENGES_PER_DAY = 3;

export const recentChallenges = async (limit = 8, excludeId?: string): Promise<ChallengeSummary[]> => {
  const ids = await redis.zRange(k.challenges, 0, limit, { by: 'rank', reverse: true });
  const list = await Promise.all(
    ids.filter((m) => m.member !== excludeId).slice(0, limit).map((m) => getChallenge(m.member))
  );
  const plays = await Promise.all(
    list.map((c) => (c ? redis.zCard(k.scores(`ch:${c.id}`)) : Promise.resolve(0)))
  );
  const out: ChallengeSummary[] = [];
  list.forEach((c, i) => {
    if (!c) return;
    out.push({
      id: c.id,
      creator: c.creator,
      material: c.material,
      url: c.url,
      plays: plays[i] ?? 0,
      created: c.created,
    });
  });
  return out;
};

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export const createChallenge = async (
  creator: string,
  cuts: Cut[],
  material: Material,
  twist: Twist
): Promise<{ ok: true; challenge: Challenge } | { ok: false; message: string }> => {
  const limitKey = k.challengeLimit(creator, today());
  const count = await redis.incrBy(limitKey, 1);
  if (count === 1) await redis.expire(limitKey, 2 * 86400);
  if (count > MAX_CHALLENGES_PER_DAY) {
    return { ok: false, message: `You can post ${MAX_CHALLENGES_PER_DAY} challenges a day. Come back tomorrow!` };
  }

  try {
    return { ok: true, challenge: await postChallenge(creator, cuts, material, twist) };
  } catch (err) {
    await redis.incrBy(limitKey, -1);
    throw err;
  }
};

const postChallenge = async (
  creator: string,
  cuts: Cut[],
  material: Material,
  twist: Twist
): Promise<Challenge> => {
  const seq = await redis.incrBy(k.challengeSeq, 1);
  const id = seq.toString(36);
  const packed = packCuts(cuts);
  const created = Date.now();
  // Everything the splash needs to render without a network call (< 2 KB).
  const post = await reddit.submitCustomPost({
    title: `Can you match u/${creator}'s carving? ${cap(material)} · ${twistLabel(twist)}`,
    entry: 'default',
    // Freehand cuts can exceed the 2 KB post-data limit, so the shape comes from /api/init.
    postData: { kind: 'challenge', id, creator, material, rot: twist.rot, mirror: twist.mirror },
    textFallback: {
      text: `A community Carve challenge by u/${creator}. Open on new Reddit or the app to play.`,
    },
  });
  const challenge: Challenge = {
    id,
    creator,
    cuts: packed,
    material,
    rot: twist.rot,
    mirror: twist.mirror,
    created,
    postId: post.id,
    url: `https://www.reddit.com${post.permalink}`,
  };
  await Promise.all([
    redis.set(k.challenge(id), JSON.stringify(challenge)),
    redis.zAdd(k.challenges, { member: id, score: created }),
  ]);
  return challenge;
};

// ---------------------------------------------------------------- posts

export const createDailyPost = async (day = today()) => {
  const existing = await redis.get(k.dayPost(day));
  if (existing) return { id: existing, created: false };
  // Claim the day atomically so overlapping scheduler/menu/install runs can't double-post.
  const claimed = await redis.hSetNX(k.dayClaims, day, String(Date.now()));
  if (!claimed) {
    const claimedAt = Number((await redis.hGet(k.dayClaims, day)) ?? 0);
    // A claim older than 2 minutes without a post means that attempt failed: take over.
    if (Date.now() - claimedAt < 120_000) return { id: '', created: false };
    await redis.hSet(k.dayClaims, { [day]: String(Date.now()) });
  }
  const n = dayNumber(day);
  const puzzle = puzzleForDay(day);
  const post = await reddit.submitCustomPost({
    title: `Carve #${n} (${puzzle.difficulty}): a ${cap(puzzle.material)} block, ${twistLabel(puzzle.twist).toLowerCase()}. 5 cuts to match it.`,
    entry: 'default',
    postData: { kind: 'daily', day },
    textFallback: {
      text: `Carve #${n}: sculpt a ${puzzle.material} block so its shadow matches the target. Open on new Reddit or the app to play.`,
    },
  });
  await Promise.all([redis.set(k.dayPost(day), post.id), redis.set(k.post(post.id), day)]);
  return { id: post.id, created: true };
};

// ---------------------------------------------------------------- flair

const FLAIRS = [
  { text: '🥇 Master Sculptor', bg: '#d4a72c' },
  { text: '🥈 Fine Sculptor', bg: '#9aa4b1' },
  { text: '🥉 Sculptor', bg: '#b0703c' },
];

/** Award flair to the top 3 of a finished day. Idempotent per day. */
export const awardFlair = async (day: string) => {
  const first = await redis.hSetNX(k.flaired, day, String(Date.now()));
  if (!first) return { awarded: [] as string[], skipped: true };
  const top = await board(dailyScope(day), 3);
  const subredditName = context.subredditName;
  const awarded: string[] = [];
  for (const [i, entry] of top.entries()) {
    const f = FLAIRS[i]!;
    try {
      if (i === 0) await redis.zIncrBy(k.hallWins, entry.username, 1);
      if (i === 0) await redis.hIncrBy(k.user(entry.username), 'wins', 1);
      await reddit.setUserFlair({
        subredditName,
        username: entry.username,
        text: `${f.text} · Carve #${dayNumber(day)} · ${entry.score}%`,
        backgroundColor: f.bg,
        textColor: 'dark',
      });
      awarded.push(entry.username);
    } catch (err) {
      console.error(`Flair failed for ${entry.username}`, err);
    }
  }
  return { awarded, skipped: false };
};
