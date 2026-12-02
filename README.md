# Nonogram Solver

A solver for nonogram puzzles. It reads ten puzzles, searches for a grid that satisfies every row and column clue, and writes one solution file per puzzle.

## How it works

The solver combines exact line solving with depth-first search. For each line, a dynamic program counts every placement of the clue blocks that fits the cells known so far. A cell is filled when it is filled in every placement, empty when it is empty in every placement, and undecided otherwise. A queue propagates these forced cells across rows and columns until nothing changes.

Line solving alone cannot finish these puzzles, so the solver branches. It picks the line with the fewest undecided cells, takes its most skewed undecided cell, and tries the majority value first. A lookahead step at the root tries both values for cells in the most constrained line and forces the value that survives. If the search still fails, the solver restarts it once with a different deterministic tie-break order, chosen by a fixed seed. The first attempt keeps the full search budget, so no puzzle the plain search solves is lost. Work is budgeted by a deterministic counter, so two runs on the same input produce identical output. The solver never reads the clock to decide anything.

## Running it

Node 22 or later, no dependencies.

```
node main.ts
```

The program reads puzzles from `/input/<id>/puzzle.txt` and writes solutions to `/output/<id>/solution.txt`. Set `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` to use other directories.

Input format: the first line holds the width and the height. The next lines hold the row clues from top to bottom, then the column clues from left to right. Each clue line lists block lengths separated by spaces. A line with no blocks is written as `0`.

Output format: one line per row, `#` for a filled cell and `.` for an empty cell.

## Benchmarks

Measured on the practice set of ten puzzles (sizes 22x17 to 65x69) and on ten generated sets of the same shape.

- Practice set: 5 of 10 puzzles solved, 25 seconds for the whole set.
- Generated sets: 48 of 100 puzzles solved, 24.5 to 27.8 seconds per set.
- Line solving alone solves 0 of 10 on the practice set.
- Two runs on the same input produce byte-identical output.
