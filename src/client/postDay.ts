import { context } from '@devvit/web/client';
import { dayKeyFor, isDayKey } from '../shared/geometry';

/** The puzzle day this post belongs to (falls back to today in UTC). */
export const initialDay = (): string => {
  try {
    const d = context?.postData?.day;
    if (isDayKey(d)) return d;
  } catch {
    /* context unavailable outside Reddit */
  }
  return dayKeyFor(Date.now());
};
