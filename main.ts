// Nonogram solver: exact line solving (DP over block placements, to a fixpoint),
// full probing, and depth-first search with most-constrained-line branching.
// Deterministic: every budget is a count of work (line solves / search nodes),
// never the wall clock. No clock, no randomness, no environment reads except
// the two MAKEFUN_*_DIR overrides the kit's starter uses.
//
// Usage (local, practice set):
//   MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const W = Number(parts[0]);
  const H = Number(parts[1]);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < H; y++) rows.push(clue(lines[1 + y] ?? '0'));
  for (let x = 0; x < W; x++) cols.push(clue(lines[1 + H + x] ?? '0'));
  return { W, H, rows, cols };
}

function gridText(p, grid) {
  const out = [];
  for (let y = 0; y < p.H; y++) {
    let row = '';
    for (let x = 0; x < p.W; x++) row += grid[y * p.W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function verify(p, grid) {
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const runsOf = (cells) => {
    const out = [];
    let run = 0;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < p.H; y++) {
    if (!same(runsOf(grid.subarray(y * p.W, (y + 1) * p.W)), p.rows[y])) return false;
  }
  const col = new Int8Array(p.H);
  for (let x = 0; x < p.W; x++) {
    for (let y = 0; y < p.H; y++) col[y] = grid[y * p.W + x];
    if (!same(runsOf(col), p.cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exact line solver (one line against its clue).
// fwd[j][i]: blocks 0..j-1 fit in cells [0, i).  bwd[j][i]: blocks j..k-1 fit
// in cells [i, L). A cell is forced filled iff every placement covering it
// is impossible otherwise; forced empty iff no placement fills it.
// Scratch buffers are reused across calls (allocated once per puzzle).
// ---------------------------------------------------------------------------

function makeScratch(maxLen, maxK) {
  const W1 = maxLen + 1;
  const W2 = maxLen + 2;
  return {
    emptyBefore: new Int32Array(maxLen + 1),
    filledBefore: new Int32Array(maxLen + 1),
    fwd: new Uint8Array((maxK + 1) * W1),
    bwd: new Uint8Array((maxK + 1) * W2),
    canEmpty: new Uint8Array(maxLen),
    fillMark: new Int32Array(maxLen + 1),
    rowBuf: new Int8Array(maxLen),
    rowOut: new Int8Array(maxLen),
    colBuf: new Int8Array(maxLen),
    colOut: new Int8Array(maxLen),
    W1,
    W2,
  };
}

// Solve one line exactly. `line` holds UNKNOWN/FILLED/EMPTY, `clue` the block
// lengths. Writes the forced value of every cell into `out` (UNKNOWN where
// both values stay possible). Returns false when no placement fits.
function solveLine(line, clue, out, s) {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, fwd, bwd, canEmpty, fillMark, W1, W2 } = s;
  // Scratch is reused across calls: clear the DP tables first, because the
  // recurrences read boundary slots (fwd[*][0], bwd[*][L]) that a call does
  // not write; stale 1s there would admit placements that do not fit.
  fwd.fill(0);
  bwd.fill(0);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const st = i - len;
      if (!ok && st >= 0 && noEmpty(st, i)) {
        if (j === 1) ok = fwd[st] === 1;
        else ok = st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  for (let c = 0; c < L; c++) canEmpty[c] = 0;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty[c] = 1; break; }
    }
  }
  for (let c = 0; c <= L; c++) fillMark[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let st = 0; st + len <= L; st++) {
      if (!noEmpty(st, st + len)) continue;
      const left = j === 0
        ? fwd[st] === 1
        : st >= 1 && line[st - 1] !== FILLED && fwd[j * W1 + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right = j === k - 1
        ? bwd[k * W2 + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    if (line[c] === FILLED) {
      if (run <= 0) return false;
      out[c] = FILLED;
      continue;
    }
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Line solving to a fixpoint over the whole grid.
// `budget` caps the line solves spent; exceeding it stops with 'stuck'.
// dirtyRows/dirtyCols restrict the first pass to changed lines (null = all).
// ---------------------------------------------------------------------------

function lineSolve(p, grid, budget, scr, dirtyRows, dirtyCols) {
  const { W, H, rows, cols } = p;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  let work = 0;
  for (let more = true; more;) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        scr.rowBuf[x] = grid[y * W + x];
        if (scr.rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(scr.rowBuf.subarray(0, W), rows[y], scr.rowOut, scr)) {
        return { status: 'contradiction', work };
      }
      for (let x = 0; x < W; x++) {
        if (scr.rowOut[x] !== scr.rowBuf[x]) {
          grid[y * W + x] = scr.rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        scr.colBuf[y] = grid[y * W + x];
        if (scr.colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(scr.colBuf.subarray(0, H), cols[x], scr.colOut, scr)) {
        return { status: 'contradiction', work };
      }
      for (let y = 0; y < H; y++) {
        if (scr.colOut[y] !== scr.colBuf[y]) {
          grid[y * W + x] = scr.colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', work };
  return { status: verify(p, grid) ? 'solved' : 'contradiction', work };
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

// ---------------------------------------------------------------------------
// Probing: try every unknown cell both ways (line solving after each trial).
// A value that contradicts is ruled out; cells both trials agree on are set.
// Mutates `grid`; returns the status reached within `budget` line solves.
// ---------------------------------------------------------------------------

function probe(p, grid, budget, scr) {
  const { W, H } = p;
  let work = 0;
  let r = lineSolve(p, grid, budget, scr);
  work += r.work;
  if (r.status !== 'stuck' || work > budget) return { status: r.status, work };
  for (let moved = true; moved;) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const y = (cell / W) | 0;
      const x = cell % W;
      const results = [];
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[cell] = v;
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[y] = 1;
        dc[x] = 1;
        const t = lineSolve(p, g, budget - work, scr, dr, dc);
        work += t.work;
        results.push({ grid: g, status: t.status });
        if (work > budget) return { status: 'stuck', work };
      }
      const [a, b] = results;
      if (a.status === 'solved') { grid.set(a.grid); return { status: 'solved', work }; }
      if (b.status === 'solved') { grid.set(b.grid); return { status: 'solved', work }; }
      if (a.status === 'contradiction' && b.status === 'contradiction') {
        return { status: 'contradiction', work };
      }
      let changed = false;
      if (a.status === 'contradiction') { grid.set(b.grid); changed = true; }
      else if (b.status === 'contradiction') { grid.set(a.grid); changed = true; }
      else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          r = lineSolve(p, grid, budget - work, scr);
          work += r.work;
          if (r.status !== 'stuck') return { status: r.status, work };
        }
      }
      if (changed) moved = true;
    }
  }
  return { status: 'stuck', work };
}

// ---------------------------------------------------------------------------
// Depth-first search. Branch cell: the first unknown cell of the row or
// column with the fewest unknown cells (rows first, lowest index on ties).
// Budgets are node counts / line solves, never time. `best` tracks the
// most-determined grid seen, emitted if the budget runs out.
// ---------------------------------------------------------------------------

function branchCell(p, grid) {
  const { W, H } = p;
  // One pass over the grid: unknown counts per row/column and each line's
  // first unknown cell. Branch on the first unknown of the most
  // constrained line (rows first on ties, lowest index).
  const rowN = new Int32Array(H);
  const colN = new Int32Array(W);
  const rowFirst = new Int32Array(H).fill(-1);
  const colFirst = new Int32Array(W).fill(-1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (grid[i] !== UNKNOWN) continue;
      rowN[y]++;
      colN[x]++;
      if (rowFirst[y] < 0) rowFirst[y] = i;
      if (colFirst[x] < 0) colFirst[x] = i;
    }
  }
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    if (rowN[y] > 0 && rowN[y] < bestCount) { bestCount = rowN[y]; best = rowFirst[y]; }
  }
  for (let x = 0; x < W; x++) {
    if (colN[x] > 0 && colN[x] < bestCount) { bestCount = colN[x]; best = colFirst[x]; }
  }
  return best;
}

function solvePuzzle(p) {
  const cells = p.W * p.H;
  const maxLen = Math.max(p.W, p.H);
  let maxK = 0;
  for (const c of p.rows) maxK = Math.max(maxK, c.length);
  for (const c of p.cols) maxK = Math.max(maxK, c.length);
  const scr = makeScratch(maxLen, maxK);
  const grid = new Int8Array(cells);

  // Node / work budgets by size class. Small puzzles are cheap and the
  // search usually finishes fast; large ones get a bounded shot and the
  // best partial grid is emitted instead of hanging.
  const small = cells <= 900;
  const medium = cells <= 2600;
  const probeBudget = small ? 200000 : medium ? 150000 : 20000;
  const nodeBudget = small ? 60000 : medium ? 30000 : 1000;
  const workBudget = small ? 4000000 : medium ? 2000000 : 150000;

  let work = 0;
  let nodes = 0;
  let aborted = false;
  let best = null;
  let bestUnknown = Infinity;
  const noteBest = (g) => {
    const u = countUnknown(g);
    if (u < bestUnknown) { bestUnknown = u; best = g.slice(); }
  };

  // 1) Probe at the root (full budget on small/medium; a capped probe on
  //    large puzzles — it settles almost nothing there, but the cap keeps it
  //    cheap and it can still catch an unusually easy large puzzle).
  if (probeBudget > 0) {
    const r = probe(p, grid, probeBudget, scr);
    work += r.work;
    if (r.status === 'solved') return { grid, solved: true, work, nodes };
    if (r.status === 'contradiction') return { grid, solved: false, work, nodes };
  } else {
    const r = lineSolve(p, grid, workBudget, scr);
    work += r.work;
    if (r.status === 'solved') return { grid, solved: true, work, nodes };
    if (r.status === 'contradiction') return { grid, solved: false, work, nodes };
  }
  noteBest(grid);

  // 2) Depth-first search with line solving after each branch.
  const visit = (g) => {
    if (aborted) return null;
    if (++nodes > nodeBudget || work > workBudget) { aborted = true; return null; }
    const cell = branchCell(p, g);
    if (cell < 0) return verify(p, g) ? g : null;
    const y = (cell / p.W) | 0;
    const x = cell % p.W;
    for (const v of [FILLED, EMPTY]) {
      const child = g.slice();
      child[cell] = v;
      const dr = new Uint8Array(p.H);
      const dc = new Uint8Array(p.W);
      dr[y] = 1;
      dc[x] = 1;
      const r = lineSolve(p, child, workBudget - work, scr, dr, dc);
      work += r.work;
      if (work > workBudget) { aborted = true; return null; }
      if (r.status === 'contradiction') continue;
      if (r.status === 'solved') return child;
      noteBest(child);
      const found = visit(child);
      if (found) return found;
      if (aborted) return null;
    }
    return null;
  };

  const solved = visit(grid);
  if (solved) return { grid: solved, solved: true, work, nodes };
  return { grid: best ?? grid, solved: false, work, nodes, aborted };
}

// ---------------------------------------------------------------------------
// Driver: every instance in /input, one solution file each, always written.
// ---------------------------------------------------------------------------

function main() {
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    let p;
    let outGrid;
    try {
      p = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    } catch {
      continue;
    }
    try {
      const r = solvePuzzle(p);
      outGrid = r.grid;
    } catch {
      // Never let one instance kill the other nine: emit an empty grid.
      outGrid = new Int8Array(p.W * p.H);
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(p, outGrid));
  }
}

main();
