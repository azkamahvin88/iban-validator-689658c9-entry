# Study notes

## Leaderboard evidence (dev phase, 2026-12-17, 3192 entries, cpu_us asc)

Top entries all pass 3/3; titles cluster on one design: a single byte pass
over the raw buffer, head-4 deferred, lazy/table mod-97, native skip of
certain-invalid lines (#1 91.5ms "one byte pass", #2/#5 "head-deferred
int32-lazy mod-97 byte scan, native invalid skip", #6 "head-deferred
byte-table"). Slower: phase-separated + SWAR tail blocks (#13, 140ms),
string/regex approaches. Conclusion: no string decode, no split, no regex,
no SWAR; one pass over bytes with tables.

## Practice data profile (p1-practice: 95,189 lines, 2,696,267 bytes)

- 46,623 valid / 48,566 invalid. Invalid split: 28,271 checksum-only
  (must scan fully), 6,411 bad country code, 5,867 charset/check-digit,
  4,583 too short, 3,434 too long. So ~15% of lines can be abandoned
  early and skipped natively; the rest must be folded.
- Bytes: 68% digits, 17% letters, 11% spaces, 0.3% other. Average
  non-space length 24.2.

## Candidates benchmarked (local, p1-practice; warm = median of 31-51
## in-process reps after warmup, cold = fresh process, exec-only timer)

| candidate | warm ms | cold ms |
|---|---|---|
| string decode + split + regex baseline | 136.0 | — |
| branchy byte loop, double lazy-mod (rem>9e13) | 37.0 | — |
| branchy byte loop, int32-threshold lazy-mod | 22.8 | — |
| digit-pair folding (lookahead) | 29.8 / 17.5 (table) | — |
| branchless mult/add/inc/bad tables, no skip | 23.5 | — |
| mod-97 every char | 25.3 | — |
| table-mod 97x36, rem*36+v | 18.9 (14.5 w/o per-char length check) | — |
| table-mod, remainder stored scaled r*37, space = identity column | 12.6 | 47 (unrolled-head version) |
| same table, compact head loop (chosen) | ~14 | ~29-30 |
| chosen + 2-char / 4-char unroll, head fast-path, final tables | 12.4-13.9 | no gain, larger code |
| chosen + warm-up call on input slice | — | worse (33-48) |
| unified single-loop state machine | 15.3 | 30.4 |
| output via string array + join | 47.4 | — |
| output via preallocated Buffer, unrolled byte writes (chosen) | fastest | fastest |

Key findings:

1. Table-mod beats lazy-mod: one load `T[r*37+v]` replaces multiply,
   compare and occasional division. Storing the remainder pre-scaled
   (r*37) removes the index multiply; making space an identity column
   (v=36) removes the space branch, and a parallel inc table counts
   non-space length.
2. A per-character `pos>34` length check cost ~4.4ms warm; length is
   checked once at end of line instead (scanning is O(n) anyway).
3. Double-precision lazy-mod is slow (heap numbers); int32-threshold
   lazy-mod is better but still loses to the table.
4. Digit-pair folding and unrolling do not pay: lookahead branches and
   code growth eat the saved iterations.
5. Cold single-run execution (what the grader measures) rewards small
   code: an unrolled 4-copy head parser was ~47ms cold vs ~29-30ms for
   the compact head loop, despite being slightly faster warm. Warm-up
   calls on an input slice also hurt; V8 OSR already tiers up mid-run.
6. Native `Buffer.indexOf(10)` skip for certain-invalid lines is free
   (equal to flag-and-continue warm) and bounds worst-case long lines.
7. Preallocated output Buffer with unrolled template byte writes beats
   string concatenation/join by ~3x.

## Chosen design

Compact head loop collecting country code + check digits (head weighted
sum accumulated, folded at end via the 27 = 10^6 mod 97 factor), body
folded through the scaled-remainder table with space identity column,
native newline skip on certain-invalid, one preallocated output buffer
(grows only for pathological near-empty-line inputs), single write.
