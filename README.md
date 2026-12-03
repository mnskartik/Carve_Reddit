# Carve — sculpt a silhouette

A daily Reddit puzzle (Devvit Web). Every day there's one block (marble, wood or ice) and one target shadow on the wall. You get **5 straight cuts** to carve the block so its silhouette matches the shadow. Your score is the silhouette similarity (intersection-over-union, 0–100%).

## Features
- **The light isn't always head-on**: the shadow on the wall can be rotated and/or mirrored relative to the block, so you have to turn the target in your head before you cut. Difficulty ramps through the week (UTC): Mon straight-on → Tue mirrored → Wed quarter-turn → Thu any angle → Fri angle + mirror → Sat/Sun "Expert", with no block outline on the wall. Scoring compares in block space, so it stays exact.
- **Community challenges**: the **Create** tab lets anyone carve a shape, pick a material and a twist, and post it as a new challenge post. Each challenge has its own leaderboard and gallery, and creators can watch who matches them. Limit: 3 per user per day, with at least 2 real cuts and a sensible amount of the block remaining (validated on the server). Recent challenges are listed in every post's Gallery.
- **Daily loop**: one puzzle per UTC day, generated from the date, so every player gets the same block. A scheduled job posts it at 00:01 UTC. One ranked submission per player. Undo is allowed until you submit.
- **Two cutting tools**: **Line** (straight cut with adjustable handles) and **Free** (draw any curve). A cut can split the block into several pieces; the biggest piece is kept by default, and you tap any piece to choose what falls. You can **submit early** at any point with one tap; unused cuts don't cost anything.
- **Free-form targets**: about half the puzzles include curved, organic edges as well as straight ones.
- **Cutting UX**: drag a line across the block, then adjust it with the endpoint handles. Tap the piece you want to fall (or use Flip), then press Cut. Keys: Enter cuts, F flips, Esc cancels, Ctrl/Cmd+Z undoes, R resets, and Shift snaps the angle to 15°.
- **Server-side scoring**: the client sends only the cut planes. The server rebuilds the carving and scores it, so scores can't be faked.
- **Gallery**: the day's top 24 carvings as thumbnails. They stay hidden until you've submitted, so nobody can copy. There's also an all-time **Hall of Sculptors**.
- **Flair**: the daily top 3 get 🥇 Master Sculptor / 🥈 Fine Sculptor / 🥉 Sculptor flair. The cron job awards it automatically, and a mod menu item can award it by hand.
- **Practice mode**: endless random blocks that aren't ranked.
- **Shaders**: one WebGL1 fragment shader draws the procedural marble, wood and ice, a bevelled top face, an exact extruded side (an analytic Minkowski sweep, with no sampling), the falling piece and a soft shadow. If WebGL isn't available it falls back to Canvas2D.

## Responsive / performance
- Phones in portrait get a stacked layout. Landscape screens, tablets and desktops get a sidebar layout. Safe-area insets are respected and touch targets are at least 44px.
- The page renders only when something changes (no idle animation loop). Shaded pixels are capped at about 2.4M (DPR ≤ 2), and the page recovers from WebGL context loss.
- Client JS is about 40 KB with no framework. The feed splash is very light: Canvas2D only, no WebGL.
- Supports reduced motion, keyboard play and ARIA labels.

## Develop
```bash
npm install
npm run login        # once
npm run dev          # devvit playtest on your test subreddit
npm run test:unit    # geometry / scoring tests
npm run build
npm run launch       # upload + publish
```
Mod menu (subreddit ⋯): **Carve: post today's block** and **Carve: award yesterday's flair**.
Installing the app also creates today's post.

## Layout
- `src/shared/shape.ts`: general shapes and cuts (straight + freehand) built on `polygon-clipping`, with exact IoU scoring (shared by client and server)
- `src/shared/geometry.ts`: the seeded daily puzzle generator, twists, days
- `src/server`: Hono routes (`/api/init`, `/api/submit`, `/api/board`), Redis leaderboards and stats, the daily scheduler, flair
- `src/client/game.ts`: game controller (input, staging, animation, results, gallery)
- `src/client/render/`: WebGL shader + renderer, Canvas2D fallback, wall/thumbnail drawing
- `src/client/splash.ts`: the inline feed card
