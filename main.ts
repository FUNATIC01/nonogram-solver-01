// Nonogram solver entrypoint (Node 22, main.ts at the repository root).
//
// Reads every puzzle.txt under the input directory (default /input, or
// $MAKEFUN_INPUT_DIR), solves each nonogram with solver.mjs, and writes
// solution.txt under the output directory (default /output, or
// $MAKEFUN_OUTPUT_DIR). See DESIGN.md for the method.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EMPTY, FILLED, parsePuzzle, gridToText, solvePuzzle,
} from './solver.mjs';

// Per-puzzle deterministic work budget (line solves), by size class.
// Tuned so the whole 10-puzzle set finishes in ~20 s locally, leaving a
// wide margin under the 60 s limit for a slower grader. (The big puzzles
// fail at 200k too, so cutting their budget to 100k costs no solve rate on
// the practice set — the real fix for them is a stronger search, v2.)
function budgetFor(cells) {
  if (cells <= 900) return 15000;
  if (cells <= 2500) return 40000;
  return 100000;
}

// Item 6: restart modes (env-selected for the sweep; the shipped candidate
// hardcodes the winning mode). Attempt table entries: { share, seed, flip,
// top3 }. seed 0 = v1 behavior exactly. Shares sum to 1 for modes A-E
// (same total budget as v1); mode F sums to 1.5 (full attempt 1 + 50%
// extra restart budget, ~25 s per set, still well under 60 s).
//   0: v1 control — single attempt, full budget.
//   A: 2 attempts [60,40]; restart = seeded tie-breaks, majority first.
//   B: 2 attempts [60,40]; restart = seeded tie-breaks, minority first.
//   C: 3 attempts [50,30,20]; seeds 1,2; value order M, m.
//   D: 4 attempts [40,25,20,15]; seeds 1,2,3; value order M, m, M.
//   E: 3 attempts [50,30,20]; restarts pick among the 3 most-skewed cells.
//   F: attempt 1 = FULL v1 budget (keeps every v1 solve: v1's late solves
//      need 31-33k of 40k), attempt 2 = 50% extra, seed 1. Added after the
//      A-E sweep: the split budget itself caused the losses (set-04 i005
//      solves at 33,437 and set-05 i006 at 30,924 line solves in v1, both
//      cut off by attempt 1's 60% = 24,000 share), while the restart
//      genuinely solved set-02 i005 in 6,003 line solves. F keeps the v1
//      solves and adds only the restart gain. Total 1.5x v1 budget (~25 s
//      per set, still well under 60 s).
const RESTART_MODES = {
  '0': null,
  A: [
    { share: 0.6, seed: 0, flip: false, top3: false },
    { share: 0.4, seed: 1, flip: false, top3: false },
  ],
  B: [
    { share: 0.6, seed: 0, flip: false, top3: false },
    { share: 0.4, seed: 1, flip: true, top3: false },
  ],
  C: [
    { share: 0.5, seed: 0, flip: false, top3: false },
    { share: 0.3, seed: 1, flip: false, top3: false },
    { share: 0.2, seed: 2, flip: true, top3: false },
  ],
  D: [
    { share: 0.4, seed: 0, flip: false, top3: false },
    { share: 0.25, seed: 1, flip: false, top3: false },
    { share: 0.2, seed: 2, flip: true, top3: false },
    { share: 0.15, seed: 3, flip: false, top3: false },
  ],
  E: [
    { share: 0.5, seed: 0, flip: false, top3: false },
    { share: 0.3, seed: 1, flip: false, top3: true },
    { share: 0.2, seed: 2, flip: true, top3: true },
  ],
  F: [
    { share: 1.0, seed: 0, flip: false, top3: false },
    { share: 0.5, seed: 1, flip: false, top3: false },
  ],
};
const RESTART_MODE = process.env.NONO_RESTART_MODE ?? 'F';
const RESTART_ATTEMPTS = RESTART_MODES[RESTART_MODE] ?? null;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const puzzles = [];
  for (const id of ids) {
    let text;
    try {
      text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
    } catch {
      continue;
    }
    const p = parsePuzzle(text);
    puzzles.push({ id, ...p, cells: p.width * p.height });
  }
  // Smallest first: cheap wins banked early, big puzzles get the rest.
  puzzles.sort((a, b) => a.cells - b.cells || (a.id < b.id ? -1 : 1));
  const stats = [];
  for (const p of puzzles) {
    const res = solvePuzzle(p.width, p.height, p.rowClues, p.colClues, budgetFor(p.cells), RESTART_ATTEMPTS);
    if (process.env.NONO_STATS) {
      stats.push({ id: p.id, W: p.width, H: p.height, solved: res.solved, lineSolves: res.lineSolves, nodes: res.nodes, attempts: res.attemptsUsed });
    }
    const outGrid = res.solved ? res.grid : (() => {
      // Fallback: format-valid completion (scores 0 for this puzzle, but the
      // run still completes and the other puzzles can score).
      const g = new Uint8Array(p.width * p.height);
      for (let i = 0; i < g.length; i++) g[i] = EMPTY;
      return g;
    })();
    mkdirSync(join(O, p.id), { recursive: true });
    writeFileSync(join(O, p.id, 'solution.txt'), gridToText(outGrid, p.width, p.height));
  }
  if (process.env.NONO_STATS) {
    writeFileSync(process.env.NONO_STATS, JSON.stringify(stats, null, 1) + '\n');
  }
}

main();
