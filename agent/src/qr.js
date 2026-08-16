/**
 * QR kód do terminálu, bez jediné závislosti.
 *
 * Agent je schválně bez `node_modules` a odkaz s tokenem se do telefonu opisuje
 * blbě - má v sobě 43 náhodných znaků. Balíček na QR by tu zásadu porušil,
 * takže je kodér tady: bajtový režim, úroveň korekce L, verze 1-10. To pokryje
 * i nejdelší adresu, kterou agent vypisuje (Tailscale + token, ~75 znaků).
 *
 * Kreslí se půlblokovými znaky (▀), takže je kód i v okně terminálu čtvercový
 * a vejde se na obrazovku - jeden řádek textu nese dva řádky modulů.
 *
 *   node src/qr.js "http://…"
 */

// --- Galoisovo těleso GF(256) -----------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d; // generující polynom QR
}
for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];

function mul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

/** Generující polynom Reed-Solomonova kódu o `degree` kontrolních bajtech. */
function rsPolynomial(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= mul(poly[j], EXP[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, degree) {
  const poly = rsPolynomial(degree);
  const out = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ out[0];
    out.shift();
    out.push(0);
    for (let i = 0; i < degree; i += 1) out[i] ^= mul(poly[i + 1], factor);
  }
  return out;
}

// --- tabulky verzí (úroveň korekce L) ---------------------------------------

/** [kontrolních bajtů na blok, [počet bloků, datových bajtů v bloku], …]. */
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

/** Středy zarovnávacích čtverečků. Verze 1 žádné nemá. */
const ALIGNMENT = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

/**
 * Formátové informace pro úroveň L, index = maska.
 *
 * Opsané z normy, ne dopočítané: BCH kód s XOR maskou je patnáct řádků kódu,
 * které se dělají snadno špatně, a chybný formát znamená, že kód nikdo
 * nenačte - přitom je těch hodnot jen osm.
 */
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

/** Informace o verzi; potřebná od verze 7 výš. */
const VERSION_INFO = {
  7: "000111110010010100",
  8: "001000010110111100",
  9: "001001101010011001",
  10: "001010010011010011",
};

function dataCapacity(version) {
  return VERSIONS[version].groups.reduce((sum, [count, size]) => sum + count * size, 0);
}

// --- sestavení dat ----------------------------------------------------------

function pickVersion(byteLength) {
  for (let version = 1; version <= 10; version += 1) {
    const header = 4 + (version < 10 ? 8 : 16);
    if (dataCapacity(version) * 8 >= header + byteLength * 8) return version;
  }
  throw new Error("Text je na QR kód moc dlouhý (limit je verze 10).");
}

function buildCodewords(bytes, version) {
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };

  push(0b0100, 4); // bajtový režim
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);

  const capacity = dataCapacity(version) * 8;
  for (let i = 0; i < 4 && bits.length < capacity; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  }
  // Výplň se střídá 236 / 17, jak říká norma.
  const PAD = [0xec, 0x11];
  while (data.length < dataCapacity(version)) data.push(PAD[data.length % 2 === 0 ? 0 : 1]);

  return data;
}

/** Datové i kontrolní bloky se prokládají po bajtech - kvůli odolnosti proti šmouze. */
function interleave(data, version) {
  const { ec, groups } = VERSIONS[version];
  const blocks = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i += 1) {
      const chunk = data.slice(offset, offset + size);
      offset += size;
      blocks.push({ data: chunk, ec: rsEncode(chunk, ec) });
    }
  }

  const out = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i += 1) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  }
  for (let i = 0; i < ec; i += 1) {
    for (const block of blocks) out.push(block.ec[i]);
  }
  return out;
}

// --- matice -----------------------------------------------------------------

function emptyMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Array(size).fill(0)),
    reserved: Array.from({ length: size }, () => new Array(size).fill(false)),
  };
}

function place(m, row, col, value) {
  m.modules[row][col] = value;
  m.reserved[row][col] = true;
}

function drawFinder(m, row, col) {
  for (let r = -1; r <= 7; r += 1) {
    for (let c = -1; c <= 7; c += 1) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || cc < 0 || rr >= m.size || cc >= m.size) continue;
      const inSquare = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      const onRing = r === 0 || r === 6 || c === 0 || c === 6;
      const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      place(m, rr, cc, inSquare && (onRing || inCore) ? 1 : 0);
    }
  }
}

function drawFunctionPatterns(m, version) {
  const size = m.size;

  drawFinder(m, 0, 0);
  drawFinder(m, 0, size - 7);
  drawFinder(m, size - 7, 0);

  // Časovací řady
  for (let i = 8; i < size - 8; i += 1) {
    place(m, 6, i, i % 2 === 0 ? 1 : 0);
    place(m, i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Zarovnávací čtverečky, kromě těch, které by seděly na hledáčcích
  const centers = ALIGNMENT[version];
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const ring = Math.max(Math.abs(dr), Math.abs(dc));
          place(m, r + dr, c + dc, ring === 1 ? 0 : 1);
        }
      }
    }
  }

  // Vždy tmavý modul
  place(m, size - 8, 8, 1);

  // Místo pro formátové informace - vyplní se až podle vybrané masky
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      m.reserved[8][i] = true;
      m.reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    m.reserved[8][size - 1 - i] = true;
    m.reserved[size - 1 - i][8] = true;
  }

  const versionBits = VERSION_INFO[version];
  if (versionBits) {
    // Zapisuje se pozpátku: nejnižší bit řetězce jde do levého horního rohu bloku.
    for (let i = 0; i < 18; i += 1) {
      const bit = Number(versionBits[17 - i]);
      const row = Math.floor(i / 3);
      const col = size - 11 + (i % 3);
      place(m, row, col, bit);
      place(m, col, row, bit);
    }
  }
}

function placeData(m, codewords) {
  const bits = [];
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((byte >> i) & 1);
  }

  let index = 0;
  let upward = true;
  for (let right = m.size - 1; right > 0; right -= 2) {
    // Svislá časovací řada se v cik-caku přeskakuje.
    if (right === 6) right -= 1;
    for (let step = 0; step < m.size; step += 1) {
      const row = upward ? m.size - 1 - step : step;
      for (const col of [right, right - 1]) {
        if (m.reserved[row][col]) continue;
        m.modules[row][col] = index < bits.length ? bits[index] : 0;
        index += 1;
      }
    }
    upward = !upward;
  }
}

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

function applyMask(base, mask) {
  const out = emptyMatrix(base.size);
  for (let r = 0; r < base.size; r += 1) {
    for (let c = 0; c < base.size; c += 1) {
      out.reserved[r][c] = base.reserved[r][c];
      out.modules[r][c] =
        base.reserved[r][c] || !maskBit(mask, r, c)
          ? base.modules[r][c]
          : base.modules[r][c] ^ 1;
    }
  }
  return out;
}

function writeFormat(m, mask) {
  const bits = FORMAT_L[mask];
  const size = m.size;
  for (let i = 0; i < 15; i += 1) {
    const bit = Number(bits[14 - i]);
    // Kolem levého horního hledáčku
    if (i < 6) m.modules[8][i] = bit;
    else if (i < 8) m.modules[8][i + 1] = bit;
    else if (i === 8) m.modules[7][8] = bit;
    else m.modules[14 - i][8] = bit;

    /* Kopie u zbylých dvou hledáčků. Zlom je na sedmičce, ne na osmičce:
       ve sloupci 8 je místo jen pro sedm modulů, protože na pozici
       (size-8, 8) sedí vždy tmavý modul a formát tam nepatří. */
    if (i < 7) m.modules[size - 1 - i][8] = bit;
    else m.modules[8][size - 15 + i] = bit;
  }

  m.modules[size - 8][8] = 1;
}

/** Trest podle normy - čím nižší, tím líp se kód čte. */
function penalty(m) {
  const size = m.size;
  let score = 0;

  const runScore = (line) => {
    let sum = 0;
    let run = 1;
    for (let i = 1; i < line.length; i += 1) {
      if (line[i] === line[i - 1]) {
        run += 1;
        if (run === 5) sum += 3;
        else if (run > 5) sum += 1;
      } else {
        run = 1;
      }
    }
    return sum;
  };

  for (let i = 0; i < size; i += 1) {
    score += runScore(m.modules[i]);
    score += runScore(m.modules.map((row) => row[i]));
  }

  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = m.modules[r][c];
      if (v === m.modules[r][c + 1] && v === m.modules[r + 1][c] && v === m.modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  const PATTERNS = [
    [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0],
    [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1],
  ];
  const hasPattern = (line, at) =>
    PATTERNS.some((p) => p.every((bit, i) => line[at + i] === bit));
  for (let i = 0; i < size; i += 1) {
    const row = m.modules[i];
    const col = m.modules.map((r) => r[i]);
    for (let j = 0; j + 11 <= size; j += 1) {
      if (hasPattern(row, j)) score += 40;
      if (hasPattern(col, j)) score += 40;
    }
  }

  let dark = 0;
  for (const row of m.modules) for (const v of row) dark += v;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;

  return score;
}

// --- veřejné rozhraní --------------------------------------------------------

/** Matice modulů (1 = tmavý) pro daný text. */
export function encodeQr(text) {
  const bytes = [...Buffer.from(text, "utf8")];
  const version = pickVersion(bytes.length);
  const codewords = interleave(buildCodewords(bytes, version), version);

  const base = emptyMatrix(version * 4 + 17);
  drawFunctionPatterns(base, version);
  placeData(base, codewords);

  let best = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = applyMask(base, mask);
    writeFormat(candidate, mask);
    const score = penalty(candidate);
    if (!best || score < best.score) best = { score, matrix: candidate };
  }

  return best.matrix.modules;
}

/**
 * QR jako text do terminálu.
 *
 * Půlblok `▀` kreslí dva řádky modulů najednou: znak v konzoli je zhruba
 * dvakrát vyšší než širší, takže by kód jinak byl protáhlý a čtečka by
 * se s ním prala. Klidová zóna jsou čtyři moduly, jak má být.
 */
export function renderQr(text, { quiet = 4 } = {}) {
  const modules = encodeQr(text);
  const size = modules.length;
  const total = size + quiet * 2;
  const at = (row, col) => {
    const r = row - quiet;
    const c = col - quiet;
    return r >= 0 && c >= 0 && r < size && c < size ? modules[r][c] : 0;
  };

  const lines = [];
  for (let row = 0; row < total; row += 2) {
    let line = "";
    for (let col = 0; col < total; col += 1) {
      const top = at(row, col) === 1;
      const bottom = row + 1 < total && at(row + 1, col) === 1;
      // Tmavý modul = prázdné místo: terminál má tmavé pozadí a čtečky
      // čekají tmavé moduly na světlém podkladu.
      if (top && bottom) line += " ";
      else if (top) line += "▄";
      else if (bottom) line += "▀";
      else line += "█";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

// Spuštění z příkazové řádky: `node src/qr.js "text"`
if (process.argv[1] && process.argv[1].endsWith("qr.js")) {
  const text = process.argv[2];
  if (!text) {
    console.error("Použití: node src/qr.js \"<text>\"");
    process.exit(1);
  }
  console.log(renderQr(text));
}
