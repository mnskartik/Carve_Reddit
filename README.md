# Carve — sculpt a silhouette

A daily Reddit puzzle (Devvit Web). Every day there's one block (marble, wood or ice) and one target shadow on the wall. You get **5 cuts**, straight or freehand, to carve the block so its silhouette matches the shadow. Your score is the silhouette similarity (intersection-over-union, 0–100%).

## Features
- **The light isn't always head-on**: the shadow on the wall can be rotated and/or mirrored relative to the block, so you have to turn the target in your head before you cut. Difficulty ramps through the week (UTC): Mon straight-on → Tue mirrored → Wed quarter-turn → Thu any angle → Fri angle + mirror → Sat/Sun "Expert", with no block outline on the wall. Scoring compares in block space, so it stays exact.
- **Community challenges**: the **Create** tab lets anyone carve a shape, pick a material and a twist, and post it as a new challenge post. Each challenge has its own leaderboard and gallery, and creators can watch who matches them. Limit: 3 per user per day, with at least 2 real cuts and a sensible amount of the block remaining (validated on the server). Recent challenges are listed in every post's Gallery.
- **Daily loop**: one puzzle per UTC day, generated from the date, so every player gets the same block. A scheduled job posts it at 00:01 UTC. One ranked submission per player. Undo is allowed until you submit.
- **Two cutting tools**: **Line** (straight cut with adjustable handles) and **Free** (draw any curve). A cut can split the block into several pieces; the biggest piece is kept by default, and you tap any piece to choose what falls. You can **submit early** at any point with one tap; unused cuts don't cost anything.
- **Free-form targets**: about half the puzzles include curved, organic edges as well as straight ones.
- **Cutting UX**: with Line, drag across the block and adjust the endpoint handles; with Free, draw any curve. Tap the piece you want to fall (or use Flip), then press Cut. Keys: Enter cuts, F flips, L/D switch tools, Esc cancels, Ctrl/Cmd+Z undoes, R resets, and Shift snaps the line angle to 15°.
- **Server-side scoring**: the client sends only the cuts. The server rebuilds the carving and scores it, so scores can't be faked.
- **Gallery**: the day's top 24 carvings as thumbnails. Their cuts are withheld by the server until you've submitted, so nobody can copy. There's also an all-time **Hall of Sculptors**.
- **Replays**: once you've played, tap any gallery carving (or **Watch the best carving** on the results screen) to watch it cut by cut, with the match % after each cut. The target is shown turned back to face the block, so twisted days are easier to learn from. **Replay mine** puts your own run next to it.
- **Score breakdown**: the results screen splits your score into match, extra material and missed shadow (adding up to 100%), and says where on the shadow most of the loss is.
- **Spoiler-free share**: **Share result** copies a coarse emoji grid of your carving as the wall shows it (🟩 match · 🟥 extra · 🟨 missed), plus your score and rank, ready to paste as a comment.
- **Flair**: the daily top 3 get 🥇 Master Sculptor / 🥈 Fine Sculptor / 🥉 Sculptor flair. The cron job awards it automatically, and a mod menu item can award it by hand.
- **Practice mode**: endless random blocks that aren't ranked.
- **Shaders**: one WebGL1 fragment shader draws the procedural marble, wood and ice, a bevelled top face, an extruded 3D side, the falling piece and a soft shadow, from a screen-resolution mask of the carved shape (so curves look as crisp as straight edges). If WebGL isn't available it falls back to Canvas2D.

## Responsive / performance
- Phones in portrait get a stacked layout. Landscape screens, tablets and desktops get a sidebar layout. Safe-area insets are respected and touch targets are at least 44px.
- The page renders only when something changes (no idle animation loop). Shaded pixels are capped at about 2.4M (DPR ≤ 2), and the page recovers from WebGL context loss.
- No UI framework; client JS is about 85 KB (≈30 KB gzipped). The feed card uses Canvas2D only, no WebGL.
- Supports reduced motion, keyboard play and ARIA labels.

## Develop
```bash
npm install
npm run login        # once
npm run dev          # devvit playtest on your test subreddit
npm run test:unit    # geometry / scoring tests
npm run build
npm run deploy       # checks + tests + build + upload
npx devvit install <subreddit>
npm run launch       # submit for public review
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

## Production notes
- **Daily schedule**: the `daily-carve` cron (00:01 UTC) awards yesterday's flair and then posts today's block. Creating the post is idempotent (an atomic per-day claim), so the cron, the install trigger and the mod menu can't double-post.
- **Server-authoritative scoring**: the client only sends cuts. The server validates them (counts, point limits, finite coordinates within range), re-carves with the same shared code and scores. Geometry that the polygon library can't process is rejected with a 400 and never crashes the server. Each player gets one submission per puzzle (`hSetNX`), so retries are safe.
- **Abuse limits**: 3 challenge posts per user per day (the quota is refunded if posting fails); freehand strokes are limited to 64 points and 8 kept pieces.
- **Resilience**: `/api/init` and `/api/board` retry transient failures with backoff, and requests time out after 12 s. A challenge post never falls back to the wrong puzzle when offline. Guests get a local score and a login prompt.
- **Performance**: the stage renders only on change. Staged-cut geometry is recomputed at most once per frame. The shape mask is re-uploaded only when the shape changes. The shader skips pixels outside the shape's bounds. Pixel and mask budgets are capped. Gallery thumbnails are drawn in small time slices.
- **Before publishing**: `npm run deploy` runs type checks, the unit and fuzz tests, and a build before uploading. Then run `npm run launch` to submit for review. The app needs to be a moderator with flair permissions in the subreddit for user flair.
