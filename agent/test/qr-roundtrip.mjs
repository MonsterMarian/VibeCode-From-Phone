/**
 * Kontrola QR kodéru: co se zakóduje, musí jít zase přečíst.
 *
 * Kodér v `src/qr.js` je psaný ručně a chyba v něm není vidět - kód vypadá
 * jako QR, jen ho čtečka nenačte. Tenhle skript proto dělá to, co čtečka:
 * z hotové matice zjistí masku z formátových informací, odmaskuje ji, vyzobe
 * datové moduly ve stejném cik-caku, rozplete bloky a přečte hlavičku i text.
 *
 *   npm test
 */
import { encodeQr } from "../src/qr.js";

const VERSIONS = [
  null,
  { ec: 7, groups: [[1, 19]] },
  { ec: 10, groups: [[1, 34]] },
  { ec: 15, groups: [[1, 55]] },
  { ec: 20, groups: [[1, 80]] },
  { ec: 26, groups: [[1, 108]] },
  { ec: 18, groups: [[2, 68]] },
  { ec: 20, groups: [[2, 78]] },
  { ec: 24, groups: [[2, 97]] },
  { ec: 30, groups: [[2, 116]] },
  { ec: 18, groups: [[2, 68], [2, 69]] },
];

const ALIGNMENT = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

const FORMAT_L = [
  "111011111000100",
  "111001011110011",
  "111110110101010",
  "111100010011101",
  "110011000101111",
  "110001100011000",
  "110110001000001",
  "110100101110110",
];

function maskBit(mask, row, col) {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

/** Moduly, které nenesou data - musí sedět s tím, co kreslí kodér. */
function reservedMap(size, version) {
  const res = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (r, c) => {
    if (r >= 0 && c >= 0 && r < size && c < size) res[r][c] = true;
  };
  const finder = (row, col) => {
    for (let r = -1; r <= 7; r += 1) for (let c = -1; c <= 7; c += 1) mark(row + r, col + c);
  };

  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (let i = 0; i < size; i += 1) {
    mark(6, i);
    mark(i, 6);
  }
  for (const r of ALIGNMENT[version]) {
    for (const c of ALIGNMENT[version]) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) for (let dc = -2; dc <= 2; dc += 1) mark(r + dr, c + dc);
    }
  }
  mark(size - 8, 8);
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      mark(8, i);
      mark(i, 8);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    mark(8, size - 1 - i);
    mark(size - 1 - i, 8);
  }
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const row = Math.floor(i / 3);
      const col = size - 11 + (i % 3);
      mark(row, col);
      mark(col, row);
    }
  }
  return res;
}

function decode(matrix) {
  const size = matrix.length;
  const version = (size - 17) / 4;

  const format = [];
  for (let i = 0; i < 15; i += 1) {
    if (i < 6) format.push(matrix[8][i]);
    else if (i < 8) format.push(matrix[8][i + 1]);
    else if (i === 8) format.push(matrix[7][8]);
    else format.push(matrix[14 - i][8]);
  }
  const bits = format.slice().reverse().join("");
  const mask = FORMAT_L.indexOf(bits);
  if (mask < 0) throw new Error(`formátové informace nesedí na žádnou masku: ${bits}`);

  const reserved = reservedMap(size, version);
  const stream = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (const col of [right, right - 1]) {
        if (reserved[row][col]) continue;
        stream.push(maskBit(mask, row, col) ? matrix[row][col] ^ 1 : matrix[row][col]);
      }
    }
    upward = !upward;
  }

  const codewords = [];
  for (let i = 0; i + 8 <= stream.length; i += 8) {
    codewords.push(stream.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  }

  const blocks = [];
  for (const [count, size_] of VERSIONS[version].groups) {
    for (let i = 0; i < count; i += 1) blocks.push({ size: size_, data: [] });
  }
  let index = 0;
  const longest = Math.max(...blocks.map((b) => b.size));
  for (let i = 0; i < longest; i += 1) {
    for (const block of blocks) if (i < block.size) block.data.push(codewords[index++]);
  }
  const data = blocks.flatMap((b) => b.data);

  let at = 0;
  const read = (count) => {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      value = (value << 1) | ((data[at >> 3] >> (7 - (at % 8))) & 1);
      at += 1;
    }
    return value;
  };

  const mode = read(4);
  if (mode !== 0b0100) throw new Error(`čekal se bajtový režim, přišlo ${mode}`);
  const length = read(version < 10 ? 8 : 16);
  const bytes = [];
  for (let i = 0; i < length; i += 1) bytes.push(read(8));

  return { version, mask, text: Buffer.from(bytes).toString("utf8") };
}

const CASES = [
  "http://192.168.1.23:8765/#t=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
  "http://100.101.102.103:8765/#t=xY_9-abcDEF",
  "http://10.0.0.2:8765/",
  // Čeština v UTF-8 zabírá víc bajtů než znaků - délka se počítá v bajtech.
  "Přeskoč žluťoučkého koně: http://192.168.1.1:8765/#t=ěščřžýáíé",
  `http://192.168.0.199:8765/#t=${"a".repeat(200)}`,
];

let failed = 0;
for (const text of CASES) {
  try {
    const { version, mask, text: decoded } = decode(encodeQr(text));
    if (decoded !== text) throw new Error(`přečteno jinak: ${decoded}`);
    console.log(`  ok   verze ${version}, maska ${mask}, ${text.length} znaků`);
  } catch (e) {
    failed += 1;
    console.error(`  CHYBA  ${text.slice(0, 40)}…\n         ${e.message}`);
  }
}

if (failed) {
  console.error(`\n  ${failed} z ${CASES.length} případů selhalo.`);
  process.exit(1);
}
console.log(`\n  ${CASES.length} případů prošlo.`);
