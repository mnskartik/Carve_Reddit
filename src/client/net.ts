import type { BoardResponse, InitResponse, SubmitResponse } from '../shared/api';
import type { Plane } from '../shared/geometry';

const getJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message ?? `HTTP ${res.status}`);
  return data;
};

export const fetchInit = () => getJson<InitResponse>('/api/init');
export const fetchBoard = (day: string) =>
  getJson<BoardResponse>(`/api/board?day=${encodeURIComponent(day)}`);
export const postSubmit = (day: string, planes: Plane[]) =>
  getJson<SubmitResponse>('/api/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ day, planes }),
  });
