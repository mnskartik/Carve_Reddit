import { context, reddit, redis } from '@devvit/web/server';
import type { BoardEntry, Stats, Submission } from '../../shared/api';
import {
  carve,
  dayKeyFor,
  dayNumber,
  isDayKey,
  packPlanes,
  puzzleForDay,
  scorePercent,
  type Plane,
} from '../../shared/geometry';

const k = {
  scores: (day: string) => `carve:day:${day}:scores`,
  subs: (day: string) => `carve:day:${day}:subs`,
  dayPost: (day: string) => `carve:day:${day}:post`,
  flaired: 'carve:flaired',
  post: (postId: string) => `carve:post:${postId}`,
  user: (name: string) => `carve:user:${name}`,
  hall: 'carve:hall:points',
  hallWins: 'carve:hall:wins',
};

export const today = () => dayKeyFor(Date.now());

/** Which puzzle day this post shows. */
export const dayForCurrentPost = async (): Promise<string> => {
  const pd = context.postData;
  if (pd && isDayKey(pd.day)) return pd.day;
  if (context.postId) {
    const d = await redis.get(k.post(context.postId));
    if (isDayKey(d)) return d;
  }
  return today();
};

/** Rank key: score first, then earlier submission wins ties. */
const rankScore = (score: number, ts: number, day: string): number => {
  const dayStart = Date.parse(`${day}T00:00:00Z`);
  const secs = Math.max(0, Math.min(9_999_999, Math.floor((ts - dayStart) / 1000)));
  return Math.round(score * 10) * 10_000_000 + (9_999_999 - secs);
};

export const getRank = async (day: string, username: string) => {
  const [r, card] = await Promise.all([
    redis.zRank(k.scores(day), username),
    redis.zCard(k.scores(day)),
  ]);
  return r === undefined ? 0 : card - r;
};

export const getSubmission = async (day: string, username: string) => {
  const raw = await redis.hGet(k.subs(day), username);
  return raw ? (JSON.parse(raw) as Submission) : null;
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

export const participants = (day: string) => redis.zCard(k.scores(day));

export const topScore = async (day: string): Promise<number | null> => {
  const top = await redis.zRange(k.scores(day), 0, 0, { by: 'rank', reverse: true });
  const first = top[0];
  if (!first) return null;
  return Math.floor(first.score / 10_000_000) / 10;
};

export const submit = async (day: string, username: string, planes: Plane[]) => {
  const existing = await getSubmission(day, username);
  if (existing) {
    return { submission: existing, already: true };
  }
  const puzzle = puzzleForDay(day);
  const score = scorePercent(carve(planes), puzzle.target);
  const ts = Date.now();
  const submission: Submission = { username, score, planes: packPlanes(planes), ts };

  // hSetNX guards against double-submits racing each other.
  const created = await redis.hSetNX(k.subs(day), username, JSON.stringify(submission));
  if (!created) {
    const s = await getSubmission(day, username);
    return { submission: s ?? submission, already: true };
  }
  await redis.zAdd(k.scores(day), { member: username, score: rankScore(score, ts, day) });

  // Stats & streak (streak counts consecutive puzzle days played).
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

export const board = async (day: string, limit = 24): Promise<BoardEntry[]> => {
  const top = await redis.zRange(k.scores(day), 0, limit - 1, { by: 'rank', reverse: true });
  if (top.length === 0) return [];
  const raws = await redis.hMGet(
    k.subs(day),
    top.map((t) => t.member)
  );
  const out: BoardEntry[] = [];
  raws.forEach((raw, i) => {
    if (!raw) return;
    const s = JSON.parse(raw) as Submission;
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

// ---------------------------------------------------------------- posts

export const createDailyPost = async (day = today()) => {
  const existing = await redis.get(k.dayPost(day));
  if (existing) return { id: existing, created: false };
  const n = dayNumber(day);
  const puzzle = puzzleForDay(day);
  const mat = puzzle.material[0]!.toUpperCase() + puzzle.material.slice(1);
  const post = await reddit.submitCustomPost({
    title: `Carve #${n} — today's block is ${mat}. Make 5 cuts to match the shadow.`,
    entry: 'default',
    postData: { day },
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
  const top = await board(day, 3);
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
