// Nonogram solver core (pure logic, no I/O).
//
// Reads every puzzle.txt under the input directory (default /input, or
// $MAKEFUN_INPUT_DIR), solves each nonogram, and writes solution.txt under
// the output directory (default /output, or $MAKEFUN_OUTPUT_DIR).
//
// Method (own design, written from scratch):
//   - Exact line solver: capped-count dynamic programming over block
//     placements. For every cell it decides whether it is filled in all
//     placements, empty in all placements, or undecided, and it counts
//     placements for branching.
//   - Constraint propagation over rows and columns with a dirty-line queue.
//   - Depth-first search with a most-constrained-line branch choice and a
//     deterministic work budget (counted in line solves, never wall time),
//     so two runs on the same input produce byte-identical output.
//   - Any grid satisfying every clue scores full points; the search stops at
//     the first valid grid it finds.
//
// No dependencies, no network, no randomness, no wall clock in the decision
// path. Plain JavaScript in a .ts file (Node 22 runs it as-is).

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;
const CAP = 1000000000; // placement-count cap; count > 0 means "possible"

function capAdd(a, b) {
  const s = a + b;
  return s >= CAP ? CAP : s;
}
function capMul(a, b) {
  const p = a * b;
  return p >= CAP ? CAP : p;
}

// Deterministic PRNG (mulberry32) for item-6 seeded restarts. Fixed seeds
// only; never seeded from the clock, so runs stay byte-identical.
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Line analysis (optimized). Computes the four capped-count DP tables
// (Int32Array, counts capped at CAP) and the BOOLEAN per-cell possibilities:
//   sc.fbool[x] = 1 when cell x can be FILLED in some valid placement,
//   sc.ebool[x] = 1 when cell x can be EMPTY in some valid placement.
// Boolean possibilities use exact integer difference arrays (no capping),
// so forcing decisions stay sound. Magnitudes (for branching) are computed
// separately by lineCounts(), only on the branch line.
// Returns true when at least one placement exists, false on contradiction.
// Fills sc.total (placement count, capped).
function analyzeLine(cells, clues, sc) {
  const n = cells.length;
  const k = clues.length;
  const W = k + 1;
  const emp = sc.emp;
  const fil = sc.fil;
  emp[0] = 0;
  fil[0] = 0;
  for (let i = 0; i < n; i++) {
    emp[i + 1] = emp[i] + (cells[i] === EMPTY ? 1 : 0);
    fil[i + 1] = fil[i] + (cells[i] === FILLED ? 1 : 0);
  }
  const pre = sc.pre;
  const pre2 = sc.pre2;
  const suf = sc.suf;
  const suf2 = sc.suf2;
  const rb = sc.rb; // row bases: rb[i] = i * W
  for (let i = 0; i <= n; i++) rb[i] = i * W;

  // pre[i][j]: blocks 0..j-1 fit in [0,i) with cell i-1 a gap (or i==0).
  for (let j = 0; j <= k; j++) pre[j] = j === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) pre[rb[i]] = fil[i] === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) {
    const base = rb[i];
    const pb = rb[i - 1];
    const notFilled = cells[i - 1] !== FILLED ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = notFilled ? pre[pb + j] : 0;
      const c = clues[j - 1];
      const t = i - 1 - c;
      if (t >= 0 && notFilled && emp[i - 1] - emp[t] === 0) {
        v += pre[rb[t] + j - 1];
        if (v >= CAP) v = CAP;
      }
      pre[base + j] = v;
    }
  }

  // pre2[i][j]: blocks 0..j-1 fit in [0,i).
  for (let j = 0; j <= k; j++) pre2[j] = j === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) pre2[rb[i]] = fil[i] === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) {
    const base = rb[i];
    const pb = rb[i - 1];
    const notFilled = cells[i - 1] !== FILLED ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = notFilled ? pre2[pb + j] : 0;
      const c = clues[j - 1];
      const pi = i - c - 1;
      if (emp[i] - emp[i - c] === 0 && (pi < 0 || cells[pi] !== FILLED)) {
        v += pre2[rb[pi < 0 ? 0 : pi] + j - 1];
        if (v >= CAP) v = CAP;
      }
      pre2[base + j] = v;
    }
  }

  // suf[i][j]: blocks j..k-1 fit in [i,n) with cell i a gap (or i==n).
  for (let j = 0; j <= k; j++) suf[rb[n] + j] = j === k ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) suf[rb[i] + k] = fil[n] - fil[i] === 0 ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) {
    const base = rb[i];
    const nb = rb[i + 1];
    const notFilled = cells[i] !== FILLED ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = notFilled ? suf[nb + j] : 0;
      const c = clues[j];
      if (i + 1 + c <= n && notFilled && emp[i + 1 + c] - emp[i + 1] === 0) {
        v += suf[rb[i + 1 + c] + j + 1];
        if (v >= CAP) v = CAP;
      }
      suf[base + j] = v;
    }
  }

  // suf2[i][j]: blocks j.. fit in [i,n).
  for (let j = 0; j <= k; j++) suf2[rb[n] + j] = j === k ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) suf2[rb[i] + k] = fil[n] - fil[i] === 0 ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) {
    const base = rb[i];
    const nb = rb[i + 1];
    const notFilled = cells[i] !== FILLED ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = notFilled ? suf2[nb + j] : 0;
      const c = clues[j];
      if (i + c <= n && emp[i + c] - emp[i] === 0 && (i + c >= n || cells[i + c] !== FILLED)) {
        const ni = i + c + 1;
        const next = ni > n ? (j + 1 === k ? 1 : 0) : suf2[rb[ni] + j + 1];
        v += next;
        if (v >= CAP) v = CAP;
      }
      suf2[base + j] = v;
    }
  }

  const total = pre2[rb[n] + k];
  sc.total = total;
  if (total === 0) return false;

  // Boolean filled-possible via exact difference array.
  const fbool = sc.fbool;
  const diff = sc.diff;
  for (let x = 0; x <= n; x++) diff[x] = 0;
  for (let j = 0; j < k; j++) {
    const c = clues[j];
    for (let t = 0; t + c <= n; t++) {
      if (pre[rb[t] + j] === 0) continue;
      if (suf[rb[t + c] + j + 1] === 0) continue;
      if (emp[t + c] - emp[t] !== 0) continue;
      diff[t]++;
      diff[t + c]--;
    }
  }
  let run = 0;
  for (let x = 0; x < n; x++) {
    run += diff[x];
    fbool[x] = run > 0 ? 1 : 0;
  }
  // Boolean empty-possible: exists j with pre2[x][j] > 0 and suf2[x+1][j] > 0.
  const ebool = sc.ebool;
  for (let x = 0; x < n; x++) {
    if (cells[x] === FILLED) {
      ebool[x] = 0;
      continue;
    }
    let e = 0;
    const px = rb[x];
    const sx = rb[x + 1];
    for (let j = 0; j <= k; j++) {
      if (pre2[px + j] !== 0 && suf2[sx + j] !== 0) {
        e = 1;
        break;
      }
    }
    ebool[x] = e;
  }
  return true;
}

// Per-cell placement-count magnitudes for branching (called only on the
// branch line, after analyzeLine). Fills sc.fcnt / sc.ecnt (capped).
function lineCounts(cells, clues, sc) {
  const n = cells.length;
  const k = clues.length;
  const W = k + 1;
  const rb = sc.rb;
  const pre = sc.pre;
  const suf = sc.suf;
  const pre2 = sc.pre2;
  const suf2 = sc.suf2;
  const emp = sc.emp;
  const fcnt = sc.fcnt;
  const ecnt = sc.ecnt;
  for (let x = 0; x < n; x++) {
    fcnt[x] = 0;
    ecnt[x] = 0;
  }
  for (let j = 0; j < k; j++) {
    const c = clues[j];
    for (let t = 0; t + c <= n; t++) {
      const a = pre[rb[t] + j];
      if (a === 0) continue;
      const b = suf[rb[t + c] + j + 1];
      if (b === 0) continue;
      if (emp[t + c] - emp[t] !== 0) continue;
      const w = capMul(a, b);
      for (let x = t; x < t + c; x++) fcnt[x] = capAdd(fcnt[x], w);
    }
  }
  for (let x = 0; x < n; x++) {
    if (cells[x] === FILLED) continue;
    let s = 0;
    const px = rb[x];
    const sx = rb[x + 1];
    for (let j = 0; j <= k; j++) {
      const a = pre2[px + j];
      if (a === 0) continue;
      const b = suf2[sx + j];
      if (b === 0) continue;
      s = capAdd(s, capMul(a, b));
    }
    ecnt[x] = s;
  }
}

// Apply one line analysis to the cells: force cells that are the same in all
// placements. Returns -1 on contradiction, 0 for no change, 1 for changed.
function applyLine(cells, clues, sc) {
  if (!analyzeLine(cells, clues, sc)) return -1;
  let changed = 0;
  for (let x = 0; x < cells.length; x++) {
    if (cells[x] !== UNKNOWN) continue;
    const f = sc.fbool[x] === 1;
    const e = sc.ebool[x] === 1;
    if (!f && !e) return -1;
    if (f && !e) {
      cells[x] = FILLED;
      changed = 1;
    } else if (!f && e) {
      cells[x] = EMPTY;
      changed = 1;
    }
  }
  return changed;
}

function makeScratch(maxN, maxK) {
  const size = (maxN + 1) * (maxK + 1);
  return {
    emp: new Int32Array(maxN + 1),
    fil: new Int32Array(maxN + 1),
    rb: new Int32Array(maxN + 1),
    pre: new Int32Array(size),
    pre2: new Int32Array(size),
    suf: new Int32Array(size),
    suf2: new Int32Array(size),
    fbool: new Uint8Array(maxN),
    ebool: new Uint8Array(maxN),
    fcnt: new Float64Array(maxN),
    ecnt: new Float64Array(maxN),
    diff: new Int32Array(maxN + 1),
    line: new Uint8Array(maxN),
    total: 0,
  };
}

// ---------------------------------------------------------------------------
// Propagation over the whole grid.
// dirtyInit: array of line ids (row r -> r, column c -> H + c).
// counter: { lineSolves, maxLineSolves } — deterministic work budget.
// Returns 0 on fixpoint, -1 on contradiction, -2 on budget exhaustion.
// ---------------------------------------------------------------------------
function propagate(grid, W, H, rowClues, colClues, sc, dirtyInit, counter) {
  const nLines = H + W;
  const inQueue = new Uint8Array(nLines);
  const queue = [];
  for (const id of dirtyInit) {
    if (!inQueue[id]) {
      inQueue[id] = 1;
      queue.push(id);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    inQueue[id] = 0;
    counter.lineSolves++;
    if (counter.lineSolves > counter.maxLineSolves) return -2;
    let changed;
    if (id < H) {
      // Row id.
      const r = id;
      const base = r * W;
      for (let x = 0; x < W; x++) sc.line[x] = grid[base + x];
      changed = applyLine(sc.line.subarray(0, W), rowClues[r], sc);
      if (changed === -1) return -1;
      if (changed === 1) {
        for (let x = 0; x < W; x++) {
          if (grid[base + x] !== sc.line[x]) {
            grid[base + x] = sc.line[x];
            const cid = H + x;
            if (!inQueue[cid]) {
              inQueue[cid] = 1;
              queue.push(cid);
            }
          }
        }
      }
    } else {
      // Column id - H.
      const c = id - H;
      for (let y = 0; y < H; y++) sc.line[y] = grid[y * W + c];
      changed = applyLine(sc.line.subarray(0, H), colClues[c], sc);
      if (changed === -1) return -1;
      if (changed === 1) {
        for (let y = 0; y < H; y++) {
          if (grid[y * W + c] !== sc.line[y]) {
            grid[y * W + c] = sc.line[y];
            if (!inQueue[y]) {
              inQueue[y] = 1;
              queue.push(y);
            }
          }
        }
      }
    }
  }
  return 0;
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

// Pick a branch line: the line with the fewest unknown cells, then its most
// skewed unknown cell from that line's placement counts. After this returns,
// sc holds the chosen line's analysis (cells in sc.line, counts in
// sc.fcnt / sc.ecnt). Returns { isRow, li, total, r, c, value },
// { budgetOut: true }, or null when solved.
function pickBranch(grid, W, H, rowClues, colClues, sc, counter) {
  // Collect every line tied at the fewest unknown cells. v1 picked the
  // first (rows first, lowest index); item 6 lets a seeded attempt pick
  // among the tied lines instead. With no rng (attempt 0 / v1 mode),
  // tiedLines[0] is exactly v1's choice.
  let bestUnk = Infinity;
  const tiedLines = [];
  for (let r = 0; r < H; r++) {
    const base = r * W;
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[base + x] === UNKNOWN) unk++;
    if (unk > 0) {
      if (unk < bestUnk) {
        bestUnk = unk;
        tiedLines.length = 0;
        tiedLines.push(r);
      } else if (unk === bestUnk) {
        tiedLines.push(r);
      }
    }
  }
  for (let c = 0; c < W; c++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + c] === UNKNOWN) unk++;
    if (unk > 0) {
      if (unk < bestUnk) {
        bestUnk = unk;
        tiedLines.length = 0;
        tiedLines.push(H + c);
      } else if (unk === bestUnk) {
        tiedLines.push(H + c);
      }
    }
  }
  if (tiedLines.length === 0) return null;
  const ctx = counter.ctx;
  let bestLine = tiedLines[0];
  if (ctx && ctx.rng && tiedLines.length > 1) {
    bestLine = tiedLines[Math.floor(ctx.rng() * tiedLines.length)];
  }
  counter.lineSolves++;
  if (counter.lineSolves > counter.maxLineSolves) return { budgetOut: true };
  const isRow = bestLine < H;
  const li = isRow ? bestLine : bestLine - H;
  const len = isRow ? W : H;
  const clues = isRow ? rowClues[li] : colClues[li];
  for (let p = 0; p < len; p++) sc.line[p] = isRow ? grid[li * W + p] : grid[p * W + li];
  if (!analyzeLine(sc.line.subarray(0, len), clues, sc)) return null;
  lineCounts(sc.line.subarray(0, len), clues, sc);
  let bestPos = -1;
  let bestSkew = -1;
  let bestVal = FILLED;
  if (ctx && ctx.top3 && ctx.rng) {
    // Stronger variation: pick by seed among the 3 most-skewed cells.
    const cands = [];
    for (let p = 0; p < len; p++) {
      if (sc.line[p] !== UNKNOWN) continue;
      const f = sc.fcnt[p];
      const e = sc.ecnt[p];
      const tot = f + e;
      if (tot === 0) continue;
      cands.push({ p, skew: Math.abs(f - e) / tot, val: f >= e ? FILLED : EMPTY });
    }
    if (cands.length === 0) return null;
    cands.sort((a, b) => b.skew - a.skew || a.p - b.p);
    const pick = cands[Math.floor(ctx.rng() * Math.min(3, cands.length))];
    bestPos = pick.p;
    bestSkew = pick.skew;
    bestVal = pick.val;
  } else {
    // v1 cell choice, plus the seeded exact-tie pick: cells whose skew
    // equals the max (exact float equality on integer-count ratios, common
    // at skew 1.0). With no rng this is exactly v1.
    const tiedCells = [];
    for (let p = 0; p < len; p++) {
      if (sc.line[p] !== UNKNOWN) continue;
      const f = sc.fcnt[p];
      const e = sc.ecnt[p];
      const tot = f + e;
      if (tot === 0) continue;
      const skew = Math.abs(f - e) / tot;
      if (skew > bestSkew) {
        bestSkew = skew;
        bestPos = p;
        bestVal = f >= e ? FILLED : EMPTY;
        tiedCells.length = 0;
        tiedCells.push(p);
      } else if (skew === bestSkew) {
        tiedCells.push(p);
      }
    }
    if (bestPos < 0) return null;
    if (ctx && ctx.rng && tiedCells.length > 1) {
      bestPos = tiedCells[Math.floor(ctx.rng() * tiedCells.length)];
      const f = sc.fcnt[bestPos];
      const e = sc.ecnt[bestPos];
      bestVal = f >= e ? FILLED : EMPTY;
    }
  }
  const r = isRow ? li : bestPos;
  const c = isRow ? bestPos : li;
  return { isRow, li, total: sc.total, r, c, value: bestVal };
}

// Enumerate every valid placement of a line (after analyzeLine has filled
// sc.pre / sc.suf / sc.emp for it). A placement is a Uint8Array of the line's
// cells (FILLED where a block sits, EMPTY elsewhere). Returns null when the
// number of placements exceeds `limit` (too many to branch on).
function enumeratePlacements(n, clues, sc, limit) {
  const k = clues.length;
  const W = k + 1;
  const idx = (i, j) => i * W + j;
  const pre = sc.pre;
  const suf = sc.suf;
  const emp = sc.emp;
  const allEmpty = (a, b) => emp[b] - emp[a] === 0;
  const out = [];
  const starts = new Array(k);
  const emit = () => {
    const line = new Uint8Array(n);
    for (let p = 0; p < n; p++) line[p] = EMPTY;
    for (let j = 0; j < k; j++) {
      for (let x = starts[j]; x < starts[j] + clues[j]; x++) line[x] = FILLED;
    }
    out.push(line);
  };
  const rec = (j, minT) => {
    if (out.length >= limit) return;
    if (j === k) {
      emit();
      return;
    }
    const c = clues[j];
    for (let t = minT; t + c <= n; t++) {
      if (pre[idx(t, j)] === 0) continue;
      if (!allEmpty(t, t + c)) continue;
      if (suf[idx(t + c, j + 1)] === 0) continue;
      starts[j] = t;
      rec(j + 1, t + c + 1);
      if (out.length >= limit) return;
    }
  };
  rec(0, 0);
  return out.length >= limit ? null : out;
}

// Score a placement by agreement with the per-cell majority (fcnt vs ecnt):
// placements that set more cells to their majority value are tried first.
function placementScore(line, fcnt, ecnt) {
  let s = 0;
  for (let x = 0; x < line.length; x++) {
    const f = fcnt[x];
    const e = ecnt[x];
    if (line[x] === FILLED) s += f >= e ? 1 : -1;
    else s += e >= f ? 1 : -1;
  }
  return s;
}
function probeTry(grid, W, H, rowClues, colClues, sc, counter, r, c, value) {
  const copy = grid.slice();
  copy[r * W + c] = value;
  const pr = propagate(copy, W, H, rowClues, colClues, sc, [r, H + c], counter);
  if (pr === -1) return { status: -1 };
  if (pr === -2) return { status: -2 };
  return countUnknown(copy) === 0 ? { status: 1, grid: copy } : { status: 0 };
}

// One probing round on the real grid: take the line with the fewest unknown
// cells (only when it has few enough to be cheap), try both values for each
// of its unknown cells. Returns 2 if a probe solved the puzzle (grid set to
// the solution), 1 if a cell was forced (caller re-propagates), 0 if nothing
// was forced, -1 on contradiction, -2 on budget out.
const PROBE_MAX_UNK = 10;
function probeRound(grid, W, H, rowClues, colClues, sc, counter) {
  let bestLine = -1;
  let bestUnk = Infinity;
  for (let r = 0; r < H; r++) {
    const base = r * W;
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[base + x] === UNKNOWN) unk++;
    if (unk > 0 && unk < bestUnk) {
      bestUnk = unk;
      bestLine = r;
    }
  }
  for (let c = 0; c < W; c++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + c] === UNKNOWN) unk++;
    if (unk > 0 && unk < bestUnk) {
      bestUnk = unk;
      bestLine = H + c;
    }
  }
  if (bestLine < 0 || bestUnk > PROBE_MAX_UNK) return 0;
  const isRow = bestLine < H;
  const li = isRow ? bestLine : bestLine - H;
  const len = isRow ? W : H;
  const cells = [];
  for (let p = 0; p < len; p++) {
    const v = isRow ? grid[li * W + p] : grid[p * W + li];
    if (v === UNKNOWN) cells.push(p);
  }
  for (const p of cells) {
    const r = isRow ? li : p;
    const c = isRow ? p : li;
    for (const v of [FILLED, EMPTY]) {
      const t = probeTry(grid, W, H, rowClues, colClues, sc, counter, r, c, v);
      if (t.status === -2) return -2;
      if (t.status === 1) {
        grid.set(t.grid);
        return 2;
      }
      if (t.status === -1) {
        grid[r * W + c] = v === FILLED ? EMPTY : FILLED;
        return 1;
      }
    }
  }
  return 0;
}

// Depth-first search on a grid copy. dirtyInit: lines to (re)solve first
// (all lines at the root; only the branched cell's row+column in children,
// since the child grid is a copy of the parent's fixpoint grid plus one
// assignment). Returns 1 solved, 0 failed (no solution under this branch),
// -1 budget exhausted.
const PROBE_ROUNDS = 6;
const PLACEMENT_LIMIT = 2000;
// Placement branching is DISABLED for v1 (PLACEMENT_BRANCH_MAX = 0): on the
// practice set it made the search worse, not better (i006 solved with cell
// branching, failed with placement branching). Kept for v2 experiments.
const PLACEMENT_BRANCH_MAX = 0;
function dfs(grid, W, H, rowClues, colClues, sc, counter, dirtyInit, depth) {
  counter.nodes++;
  const pr = propagate(grid, W, H, rowClues, colClues, sc, dirtyInit, counter);
  if (pr === -1) return 0;
  if (pr === -2) return -1;
  if (countUnknown(grid) === 0) return 1;
  // Probing rounds at the root only: force what lookahead proves, before any
  // branching. (During search, placement branching is strong enough and
  // probing per node costs more than it saves.)
  if (depth === 0) {
    for (let round = 0; round < PROBE_ROUNDS; round++) {
      const prb = probeRound(grid, W, H, rowClues, colClues, sc, counter);
      if (prb === -2) return -1;
      if (prb === 2) return 1;
      if (prb === -1) return 0;
      if (prb === 0) break;
      const all = [];
      for (let i = 0; i < H + W; i++) all.push(i);
      const pr2 = propagate(grid, W, H, rowClues, colClues, sc, all, counter);
      if (pr2 === -1) return 0;
      if (pr2 === -2) return -1;
      if (countUnknown(grid) === 0) return 1;
    }
  }
  // Branch on a whole line when it has few placements (each branch fixes the
  // whole line, so contradictions surface fast); otherwise fall back to a
  // single-cell branch on the line's most skewed unknown cell. sc already
  // holds the chosen line's analysis (cells in sc.line, counts in fcnt/ecnt).
  const br = pickBranch(grid, W, H, rowClues, colClues, sc, counter);
  if (br === null) return 0;
  if (br.budgetOut) return -1;
  const isRow = br.isRow;
  const li = br.li;
  const len = isRow ? W : H;
  const placements = br.total <= PLACEMENT_BRANCH_MAX
    ? enumeratePlacements(len, isRow ? rowClues[li] : colClues[li], sc, PLACEMENT_LIMIT)
    : null;
  if (placements !== null && placements.length > 0) {
    // Only the crossing lines through previously-unknown cells of this line
    // can change: those are the dirty lines for the child.
    const dirty = [];
    for (let p = 0; p < len; p++) {
      if (sc.line[p] === UNKNOWN) dirty.push(isRow ? H + p : p);
    }
    // Score and order placements by majority agreement (stable: ties keep
    // enumeration order, so the run stays deterministic).
    const scored = placements.map((line, i) => ({
      line,
      score: placementScore(line, sc.fcnt, sc.ecnt),
      i,
    }));
    scored.sort((a, b) => b.score - a.score || a.i - b.i);
    for (const { line } of scored) {
      const child = grid.slice();
      if (isRow) {
        for (let x = 0; x < W; x++) child[li * W + x] = line[x];
      } else {
        for (let y = 0; y < H; y++) child[y * W + li] = line[y];
      }
      const r = dfs(child, W, H, rowClues, colClues, sc, counter, dirty, depth + 1);
      if (r === 1) {
        grid.set(child);
        return 1;
      }
      if (r === -1) return -1;
    }
    return 0;
  }
  // Too many placements to enumerate: fall back to single-cell branching on
  // the same line's most skewed unknown cell. Item 6: a seeded attempt may
  // try the minority value first (counter.ctx.flip).
  const idx = br.r * W + br.c;
  const other = br.value === FILLED ? EMPTY : FILLED;
  const order = (counter.ctx && counter.ctx.flip) ? [other, br.value] : [br.value, other];
  for (const v of order) {
    const child = grid.slice();
    child[idx] = v;
    const r = dfs(child, W, H, rowClues, colClues, sc, counter, [br.r, H + br.c], depth + 1);
    if (r === 1) {
      grid.set(child);
      return 1;
    }
    if (r === -1) return -1;
  }
  return 0;
}

// Solve one puzzle. Item 6: seeded restarts.
// attempts: [{ share, seed, flip, top3 }]; shares sum to 1 (same total
// budget as v1, split across attempts). seed 0 = v1 behavior exactly (no
// rng, first tie, majority first). Each attempt runs DFS from scratch on a
// fresh grid with its share of the budget; the first attempt that solves
// wins. Returns { solved, grid, lineSolves, nodes, attemptsUsed } with
// lineSolves/nodes summed across attempts (comparable with v1's stats).
function solvePuzzle(W, H, rowClues, colClues, maxLineSolves, attempts) {
  const sc = makeScratch(Math.max(W, H), 64);
  const all = [];
  for (let i = 0; i < H + W; i++) all.push(i);
  const table = attempts && attempts.length > 0
    ? attempts
    : [{ share: 1, seed: 0, flip: false, top3: false }];
  let totalLineSolves = 0;
  let totalNodes = 0;
  let attemptsUsed = 0;
  for (const a of table) {
    attemptsUsed++;
    const grid = new Uint8Array(W * H); // all UNKNOWN
    const attemptBudget = Math.max(1, Math.floor(maxLineSolves * a.share));
    const counter = { lineSolves: 0, maxLineSolves: attemptBudget, nodes: 0, ctx: null };
    if (a.seed !== 0) {
      counter.ctx = {
        rng: mulberry32((0x9E3779B9 ^ Math.imul(a.seed, 0x85EBCA6B)) >>> 0),
        flip: !!a.flip,
        top3: !!a.top3,
      };
    } else if (a.flip || a.top3) {
      counter.ctx = { rng: null, flip: !!a.flip, top3: !!a.top3 };
    }
    const r = dfs(grid, W, H, rowClues, colClues, sc, counter, all, 0);
    totalLineSolves += counter.lineSolves;
    totalNodes += counter.nodes;
    if (r === 1) {
      return { solved: true, grid, lineSolves: totalLineSolves, nodes: totalNodes, attemptsUsed };
    }
    // r === 0 (search exhausted) or r === -1 (budget out): next attempt.
  }
  return {
    solved: false,
    grid: new Uint8Array(W * H),
    lineSolves: totalLineSolves,
    nodes: totalNodes,
    attemptsUsed,
  };
}


function parsePuzzle(text) {
  const lines = text.split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const parseClue = (s) => {
    const t = (s || '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rowClues = [];
  for (let r = 0; r < height; r++) rowClues.push(parseClue(lines[1 + r]));
  const colClues = [];
  for (let c = 0; c < width; c++) colClues.push(parseClue(lines[1 + height + c]));
  return { width, height, rowClues, colClues };
}

function gridToText(grid, W, H) {
  const rows = [];
  for (let r = 0; r < H; r++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[r * W + x] === FILLED ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

export {
  UNKNOWN, FILLED, EMPTY,
  analyzeLine, lineCounts, applyLine, makeScratch, propagate, countUnknown,
  pickBranch, dfs, solvePuzzle, parsePuzzle, gridToText,
};
