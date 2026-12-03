import type {
  BoardResponse,
  CreateChallengeRequest,
  CreateChallengeResponse,
  InitResponse,
  SubmitResponse,
} from '../shared/api';
import type { Plane } from '../shared/geometry';

const getJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message ?? `HTTP ${res.status}`);
  return data;
};

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const fetchInit = () => getJson<InitResponse>('/api/init');
export const fetchBoard = () => getJson<BoardResponse>('/api/board');
export const postSubmit = (planes: Plane[]) => getJson<SubmitResponse>('/api/submit', post({ planes }));
export const postChallenge = (req: CreateChallengeRequest) =>
  getJson<CreateChallengeResponse>('/api/challenge', post(req));
