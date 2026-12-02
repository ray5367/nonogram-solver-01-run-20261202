# Nonogram solver

Exact nonogram solver for make.fun `nonogram-solver-01-run-20261202`
(program/v1, Node 22, no dependencies, no network).

## How it works

1. **Line solving** — each row/column is solved exactly by dynamic
   programming over its block placements (forward/backward feasibility
   tables); the placements' intersection fixes cells. Rows and columns
   are iterated to a fixpoint, with dirty-line tracking so only changed
   lines are re-solved.
2. **Probing** — when propagation stalls, every unknown cell is tried
   both ways (with line solving after each trial). A value that
   contradicts is ruled out; cells both trials agree on are set.
3. **Backtracking search** — depth-first search branching on the first
   unknown cell of the most-constrained row/column (fewest unknowns),
   filled first, with deterministic node/work budgets per instance
   (scaled by puzzle size). If a budget runs out, the most-determined
   partial grid seen is emitted, so every instance is always answered
   in format.

Everything is budgeted by work (line solves / search nodes), never by
the wall clock, so two executions write byte-identical outputs.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/puzzle.txt` for `i001`–`i010` (or the
`MAKEFUN_INPUT_DIR` override) and writes `/output/<id>/solution.txt`
(`#` filled, `.` empty, one line per row).

## Practice score

6/10 solved (i001–i006), score 600,000 — the house baseline
(line-guess 1.0.0) scores 200,000 (i001, i003) on the same set.
The four 60–70-cell puzzles (i007–i010) are answered with best-effort
partial grids; line solving + single-cell probing settles almost
nothing on them and the search budget is spent without a solution.
