import { context } from '@devvit/web/client';
import { MATERIALS, dayKeyFor, isDayKey, sanitizePlanes, sanitizeTwist } from '../shared/geometry';
import type { Challenge } from '../shared/api';

const postData = (): Record<string, unknown> | undefined => {
  try {
    return context?.postData as Record<string, unknown> | undefined;
  } catch {
    return undefined; // context unavailable outside Reddit
  }
};

/** The daily puzzle day this post belongs to (falls back to today in UTC). */
export const initialDay = (): string => {
  const d = postData()?.day;
  return isDayKey(d) ? d : dayKeyFor(Date.now());
};

/** A challenge embedded in the post's data, so the page can render before any fetch. */
export const postChallenge = (): Challenge | null => {
  const pd = postData();
  if (!pd || pd.kind !== 'challenge' || typeof pd.id !== 'string') return null;
  const planes = sanitizePlanes(pd.planes);
  const twist = sanitizeTwist(pd.rot, pd.mirror);
  const material = MATERIALS.find((m) => m === pd.material);
  if (!planes || !twist || !material || typeof pd.creator !== 'string') return null;
  return {
    id: pd.id,
    creator: pd.creator,
    planes,
    material,
    rot: twist.rot,
    mirror: twist.mirror,
    created: 0,
    postId: '',
    url: '',
  };
};
