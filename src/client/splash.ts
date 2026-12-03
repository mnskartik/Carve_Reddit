import './styles.css';
import { requestExpandedMode } from '@devvit/web/client';
import type { Challenge } from '../shared/api';
import { dayNumber, puzzleForDay, safeCarve, twistLabel } from '../shared/geometry';
import { drawWall } from './render/silhouette';
import { initialDay, isChallengePost, postChallenge } from './postDay';
import { fetchInit } from './net';

const $ = (id: string) => document.getElementById(id)!;
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

let day = initialDay();
let challenge: Challenge | null = postChallenge();

const paint = () => {
  if (challenge) {
    const ch = challenge;
    const twist = { rot: ch.rot, mirror: ch.mirror };
    document.documentElement.dataset.mat = ch.material;
    $('swatch').className = `swatch ${ch.material}`;
    $('matName').textContent = `${cap(ch.material)} · ${twistLabel(twist)}`;
    $('kicker').textContent = `Community challenge · by u/${ch.creator}`;
    $('desc').textContent = `u/${ch.creator} carved this shadow. Can you match it in five cuts?`;
    drawWall($('wall') as HTMLCanvasElement, { target: safeCarve(ch.cuts) ?? [], twist, ghostBlock: true });
    return;
  }
  if (isChallengePost()) {
    // Shape arrives with /api/init.
    $('kicker').textContent = 'Community challenge';
    return;
  }
  const puzzle = puzzleForDay(day);
  document.documentElement.dataset.mat = puzzle.material;
  $('swatch').className = `swatch ${puzzle.material}`;
  $('matName').textContent = `${cap(puzzle.material)} · ${puzzle.difficulty}`;
  $('kicker').textContent = `Daily sculpting puzzle · #${dayNumber(day)}`;
  $('desc').textContent = `Five cuts. One block. ${twistLabel(puzzle.twist)}: make its shadow match.`;
  drawWall($('wall') as HTMLCanvasElement, {
    target: puzzle.target,
    twist: puzzle.twist,
    ghostBlock: puzzle.ghost,
  });
};

paint();
new ResizeObserver(() => paint()).observe($('wall'));

$('start').addEventListener('click', (e) => requestExpandedMode(e, 'game'));

fetchInit()
  .then((init) => {
    if (init.puzzle.kind === 'challenge') challenge = init.puzzle.challenge;
    else if (init.puzzle.day !== day || challenge) {
      challenge = null;
      day = init.puzzle.day;
    }
    paint();
    const n = init.participants;
    const noun = challenge ? 'solver' : 'sculptor';
    $('count').textContent = n
      ? `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`
      : `Be the first ${noun}`;
    if (challenge && init.username === challenge.creator) {
      $('mine').textContent = 'Your challenge';
      $('start').textContent = 'See who matched it';
    } else if (init.mine) {
      $('mine').textContent = `You: ${init.mine.score}% · #${init.mine.rank}`;
      $('start').textContent = 'View results';
    } else if (init.topScore !== null) {
      $('mine').textContent = `Best: ${init.topScore}%`;
    }
  })
  .catch(() => {
    /* splash still works offline: the target is in the post data */
  });
