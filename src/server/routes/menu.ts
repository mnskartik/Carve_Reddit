import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { dayKeyFor } from '../../shared/geometry';
import { awardFlair, createDailyPost } from '../core/game';

export const menu = new Hono();

menu.post('/post-create', async (c) => {
  try {
    const post = await createDailyPost();
    if (!post.id) {
      return c.json<UiResponse>({ showToast: "Today's post is being created. Try again in a minute" });
    }
    return c.json<UiResponse>({
      navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}`,
      ...(post.created ? {} : { showToast: "Today's Carve post already exists" }),
    });
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<UiResponse>({ showToast: 'Failed to create post' }, 400);
  }
});

menu.post('/award-flair', async (c) => {
  try {
    const yesterday = dayKeyFor(Date.now() - 86400000);
    const res = await awardFlair(yesterday);
    return c.json<UiResponse>({
      showToast: res.skipped
        ? 'Flair for yesterday was already awarded'
        : `Flair awarded to ${res.awarded.length} sculptor(s)`,
    });
  } catch (error) {
    console.error(`Error awarding flair: ${error}`);
    return c.json<UiResponse>({ showToast: 'Failed to award flair' }, 400);
  }
});
