import type {
  BoardResponse,
  CreateChallengeRequest,
  CreateChallengeResponse,
  InitResponse,
  SubmitResponse,
} from '../shared/api';
import type { Cut } from '../shared/geometry';

/** Error carrying the HTTP status (0 = network failure). */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

const getJson = async <T>(url: string, init?: RequestInit, timeoutMs = 12000): Promise<T> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: ctrl.signal });
  } catch {
    throw new HttpError('Connection problem. Check your network and try again', 0);
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new HttpError(data?.message ?? `Something went wrong (${res.status})`, res.status);
  return data;
};

/** Retry transient failures (network / 5xx) with a short backoff. */
export const withRetry = async <T>(fn: () => Promise<T>, tries = 3): Promise<T> => {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) throw err;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  throw last;
};

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const fetchInit = () => withRetry(() => getJson<InitResponse>('/api/init'));
export const fetchBoard = () => withRetry(() => getJson<BoardResponse>('/api/board'), 2);
export const postSubmit = (cuts: Cut[]) => getJson<SubmitResponse>('/api/submit', post({ cuts }));
export const postChallenge = (req: CreateChallengeRequest) =>
  getJson<CreateChallengeResponse>('/api/challenge', post(req));
