import type { Material, Plane } from './geometry';

export type Stats = {
  played: number;
  best: number;
  streak: number;
  wins: number;
};

export type Submission = {
  username: string;
  score: number;
  planes: Plane[];
  ts: number;
};

/** A player-made puzzle; its target is carve(planes) seen through the twist. */
export type Challenge = {
  id: string;
  creator: string;
  planes: Plane[];
  material: Material;
  rot: number;
  mirror: boolean;
  created: number;
  postId: string;
  url: string;
};

export type PuzzleInfo =
  | { kind: 'daily'; day: string; number: number }
  | { kind: 'challenge'; challenge: Challenge };

export type InitResponse = {
  type: 'init';
  puzzle: PuzzleInfo;
  today: string;
  username: string | null;
  participants: number;
  mine: (Submission & { rank: number }) | null;
  stats: Stats | null;
  topScore: number | null;
};

export type SubmitRequest = { planes: Plane[] };

export type SubmitResponse = {
  type: 'submit';
  score: number;
  rank: number;
  participants: number;
  stats: Stats | null;
  alreadySubmitted: boolean;
};

export type BoardEntry = Submission & { rank: number };

export type ChallengeSummary = {
  id: string;
  creator: string;
  material: Material;
  url: string;
  plays: number;
  created: number;
};

export type BoardResponse = {
  type: 'board';
  participants: number;
  top: BoardEntry[];
  hall: { username: string; points: number; wins: number }[];
  challenges: ChallengeSummary[];
};

export type CreateChallengeRequest = {
  planes: Plane[];
  material: Material;
  rot: number;
  mirror: boolean;
};

export type CreateChallengeResponse = { type: 'challenge'; id: string; url: string };

export type ErrorResponse = { status: 'error'; message: string };
