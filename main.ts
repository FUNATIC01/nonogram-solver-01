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
    const res = solvePuzzle(p.width, p.height, p.rowClues, p.colClues, budgetFor(p.cells));
    if (process.env.NONO_STATS) {
      stats.push({ id: p.id, W: p.width, H: p.height, solved: res.solved, lineSolves: res.lineSolves, nodes: res.nodes });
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
