// Fastest Bulk IBAN Checksum Validator in Node
//
// One pass over the raw input Buffer: no string decode, no split, no regex.
// - Byte table maps each byte to a value: digit 0-9, letter 10-35
//   (both cases), space 36, anything else -1 (non-ASCII bytes included).
// - The 4 head characters (country code + check digits) are collected
//   first and folded into the checksum only at end of line, because the
//   mod-97 order is body-then-head. Their weighted sum is accumulated
//   while scanning: head = cc0*10000 + cc1*100 + d2*10 + d3.
// - Body checksum uses a precomputed transition table. The running
//   remainder r (0..96) is stored scaled as r*37, so folding a byte of
//   value v is a single table load T[r*37 + v] with no multiply and no
//   division: digit v -> (r*10+v)%97, letter v -> (r*100+v)%97, and the
//   space column v=36 is the identity, so spaces need no branch.
// - A parallel table counts non-space characters (inc[36]=0).
// - As soon as a line is certainly invalid (bad head character, bad
//   check digit, or an illegal body byte) the rest of the line is
//   skipped with the native Buffer.indexOf newline search.
// - Output goes into one preallocated Buffer, written byte by byte and
//   flushed with a single writeFileSync. It only grows if a pathological
//   input (many near-empty lines) would overflow the initial capacity.
//
// Final check per line: length 15..34, no illegal byte, and
// (fin[rem] + head) % 97 === 1, where fin[r*37] = (r * 27) % 97 and
// 27 = 1000000 % 97 is the factor the body remainder picks up when the
// four head characters (letter, letter, digit, digit) are folded after
// it. Indexing fin by the scaled remainder rem = r*37 directly avoids
// a division (rem / 37) on every line that reaches the final check.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const val = new Int8Array(256).fill(-1);
for (let d = 0; d < 10; d++) val[48 + d] = d;
for (let l = 0; l < 26; l++) {
  val[65 + l] = 10 + l;
  val[97 + l] = 10 + l;
}
val[32] = 36;

const inc = new Uint8Array(37).fill(1);
inc[36] = 0;

const T = new Uint16Array(97 * 37);
for (let r = 0; r < 97; r++) {
  const base = r * 37;
  for (let v = 0; v < 36; v++) {
    T[base + v] = ((v < 10 ? r * 10 + v : r * 100 + v) % 97) * 37;
  }
  T[base + 36] = base;
}

const fin = new Uint8Array(97 * 37);
for (let r = 0; r < 97; r++) fin[r * 37] = (r * 27) % 97;

function run(src) {
  const n = src.length;
  let cap = n * 2 + 64;
  let out = Buffer.allocUnsafe(cap);
  let i = 0;
  let o = 0;

  const emit = (c0, c1, valid) => {
    out[o] = c0;
    out[o + 1] = c1;
    if (valid) {
      out[o + 2] = 32; out[o + 3] = 86; out[o + 4] = 65; out[o + 5] = 76;
      out[o + 6] = 73; out[o + 7] = 68; out[o + 8] = 10;
      o += 9;
    } else {
      out[o + 2] = 32; out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86;
      out[o + 6] = 65; out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68;
      out[o + 10] = 10;
      o += 11;
    }
  };

  while (i < n) {
    if (o + 11 > cap) {
      const bigger = Buffer.allocUnsafe(cap * 2);
      out.copy(bigger, 0, 0, o);
      out = bigger;
      cap *= 2;
    }

    // Head: two letters (country code), then two check digits.
    // c0/c1 stay 'X' until both letters are known, so an incomplete or
    // non-letter head naturally reports "XX INVALID".
    let c0 = 88;
    let c1 = 88;
    let first = 88;
    let head = 0;
    let pos = 0;
    let dead = false;

    while (pos < 4) {
      if (i >= n) {
        emit(c0, c1, false);
        dead = true;
        break;
      }
      const b = src[i++];
      if (b === 32) continue;
      if (b === 10) {
        emit(c0, c1, false);
        dead = true;
        break;
      }
      const v = val[b];
      if (pos < 2) {
        if (v < 10 || v === 36) {
          const j = src.indexOf(10, i);
          i = j < 0 ? n : j + 1;
          emit(88, 88, false);
          dead = true;
          break;
        }
        if (pos === 0) {
          first = b & 223;
          head = v * 10000;
        } else {
          c0 = first;
          c1 = b & 223;
          head += v * 100;
        }
      } else {
        const d = b - 48;
        if (d < 0 || d > 9) {
          const j = src.indexOf(10, i);
          i = j < 0 ? n : j + 1;
          emit(c0, c1, false);
          dead = true;
          break;
        }
        head += pos === 2 ? d * 10 : d;
      }
      pos++;
    }
    if (dead) continue;

    // Body: fold every remaining non-space byte through the table.
    let rem = 0;
    let bad = 0;
    let b;
    let v;
    while (i < n) {
      b = src[i++];
      v = val[b];
      if (v >= 0) {
        rem = T[rem + v];
        pos += inc[v];
      } else if (b === 10) {
        break;
      } else {
        bad = 1;
        const j = src.indexOf(10, i);
        i = j < 0 ? n : j + 1;
        break;
      }
    }

    let valid = false;
    if (!bad && pos >= 15 && pos <= 34) {
      valid = ((fin[rem] + head) % 97) === 1;
    }
    emit(c0, c1, valid);
  }

  return out.subarray(0, o);
}

const name = readdirSync('/input')[0];
writeFileSync('/output/' + name.slice(0, -2) + 'out', run(readFileSync('/input/' + name)));
