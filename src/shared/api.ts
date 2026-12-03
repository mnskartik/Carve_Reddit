import type { Plane } from './geometry';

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

export type InitResponse = {
  type: 'init';
  day: string;
  number: number;
  today: string;
  username: string | null;
  participants: number;
  mine: (Submission & { rank: number }) | null;
  stats: Stats | null;
  topScore: number | null;
};

export type SubmitRequest = { day: string; planes: Plane[] };

export type SubmitResponse = {
  type: 'submit';
  score: number;
  rank: number;
  participants: number;
  stats: Stats;
  alreadySubmitted: boolean;
};

export type BoardEntry = Submission & { rank: number };

export type BoardResponse = {
  type: 'board';
  day: string;
  participants: number;
  top: BoardEntry[];
  hall: { username: string; points: number; wins: number }[];
};

export type ErrorResponse = { status: 'error'; message: string };
