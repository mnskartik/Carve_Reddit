import './styles.css';
import { requestExpandedMode } from '@devvit/web/client';
import { initialDay } from './postDay';
import { dayNumber, puzzleForDay } from '../shared/geometry';
import { drawWall } from './render/silhouette';
import { fetchInit } from './net';

const $ = (id: string) => document.getElementById(id)!;
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

let day = initialDay();
const paint = () => {
  const puzzle = puzzleForDay(day);
  document.documentElement.dataset.mat = puzzle.material;
  $('swatch').className = `swatch ${puzzle.material}`;
  $('matName').textContent = cap(puzzle.material);
  $('kicker').textContent = `Daily sculpting puzzle · #${dayNumber(day)}`;
  drawWall($('wall') as HTMLCanvasElement, { target: puzzle.target, ghostBlock: true });
};

paint();
new ResizeObserver(() => paint()).observe($('wall'));

$('start').addEventListener('click', (e) => requestExpandedMode(e, 'game'));

fetchInit()
  .then((init) => {
    if (init.day !== day) {
      day = init.day;
      paint();
    }
    const n = init.participants;
    $('count').textContent = n ? `${n.toLocaleString()} sculptor${n === 1 ? '' : 's'}` : 'Be the first sculptor';
    if (init.mine) {
      $('mine').textContent = `You: ${init.mine.score}% · #${init.mine.rank}`;
      $('start').textContent = 'View results';
    } else if (init.topScore !== null) {
      $('mine').textContent = `Best: ${init.topScore}%`;
    }
  })
  .catch(() => {
    /* splash still works offline: target is deterministic */
  });
