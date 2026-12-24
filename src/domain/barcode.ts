// Reads EAN-13, UPC-A and EAN-8 (the codes on shop goods) from one line of a camera picture.
// iPhones have no built-in reader for web apps, and this is far smaller than a barcode library.

/** Bar widths of each digit, white bar first. The "G" set is the same, mirrored. */
const DIGITS = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112'].map((s) => [...s].map(Number));
/** Which of the six left digits are mirrored tells the hidden first digit. */
const FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function checkDigitOk(code: string): boolean {
  const sum = [...code].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0;
}
/** One form for the same code: a 12-digit UPC is a 13-digit EAN starting with 0. */
export function sameCode(code: string): string {
  const clean = code.trim().replace(/[\s-]/g, '').toLowerCase();
  return /^\d{12}$/.test(clean) ? `0${clean}` : clean;
}

/**
 * Widths of the dark and light bars along a line, starting with a light one.
 * Finds each darkest and lightest point in turn; a bar ends half-way between the two,
 * so blur, shadows and glare matter much less than with one fixed cut-off.
 */
function barsOf(line: ArrayLike<number>): number[] {
  const n = line.length;
  let [low, high] = [Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    low = Math.min(low, line[i]!);
    high = Math.max(high, line[i]!);
  }
  const step = Math.max(12, (high - low) * 0.12);
  const peaks: number[] = [];
  let [top, bottom] = [0, 0];
  let rising: boolean | null = null;
  for (let i = 1; i < n; i++) {
    const v = line[i]!;
    if (v > line[top]!) top = i;
    if (v < line[bottom]!) bottom = i;
    if (rising !== false && v < line[top]! - step) {
      peaks.push(top);
      rising = false;
      bottom = i;
    } else if (rising !== true && v > line[bottom]! + step) {
      peaks.push(bottom);
      rising = true;
      top = i;
    }
  }
  if (peaks.length < 2) return [];
  peaks.push(rising ? top : bottom);
  const bars: number[] = line[peaks[0]!]! < line[peaks[1]!]! ? [0] : [];
  let start = 0;
  for (let k = 1; k < peaks.length; k++) {
    const [a, b] = [peaks[k - 1]!, peaks[k]!];
    const half = (line[a]! + line[b]!) / 2;
    const down = line[a]! > line[b]!;
    let edge = b;
    for (let i = a + 1; i <= b; i++)
      if (down ? line[i]! <= half : line[i]! >= half) {
        edge = i - 1 + (line[i - 1]! - half) / (line[i - 1]! - line[i]!);
        break;
      }
    bars.push(edge - start);
    start = edge;
  }
  bars.push(n - start);
  return bars;
}

function readDigit(w: number[]): { digit: number; mirrored: boolean } | null {
  const total = w[0]! + w[1]! + w[2]! + w[3]!;
  let best = 1.3;
  let found: { digit: number; mirrored: boolean } | null = null;
  for (let digit = 0; digit < 10; digit++)
    for (const mirrored of [false, true]) {
      let off = 0;
      for (let k = 0; k < 4; k++) off += Math.abs((w[k]! * 7) / total - DIGITS[digit]![mirrored ? 3 - k : k]!);
      if (off < best) {
        best = off;
        found = { digit, mirrored };
      }
    }
  return found;
}

function readAt(bars: number[], at: number, half: 4 | 6): string | null {
  const count = 11 + half * 8;
  if (at + count > bars.length) return null;
  const w = bars.slice(at, at + count);
  const unit = w.reduce((a, b) => a + b, 0) / (11 + half * 14);
  // There is always empty space before the first bar.
  if (unit < 0.8 || bars[at - 1]! < unit * 4) return null;
  const middle = 3 + half * 4;
  const guards = [0, 1, 2, middle, middle + 1, middle + 2, middle + 3, middle + 4, count - 3, count - 2, count - 1];
  if (guards.some((g) => w[g]! < unit * 0.35 || w[g]! > unit * 1.9)) return null;
  // Blur and thick ink make every dark bar wider by the same amount; take that off.
  const mean = (dark: boolean) => {
    const list = guards.filter((g) => (g % 2 === 0) === dark);
    return list.reduce((s, g) => s + w[g]!, 0) / list.length;
  };
  const extra = (mean(true) - mean(false)) / 2;
  const fair = w.map((x, i) => Math.max(0.1, i % 2 === 0 ? x - extra : x + extra));
  let code = '';
  let sides = '';
  for (let d = 0; d < half * 2; d++) {
    const from = d < half ? 3 + d * 4 : middle + 5 + (d - half) * 4;
    const read = readDigit(fair.slice(from, from + 4));
    if (!read || (d >= half && read.mirrored)) return null;
    if (d < half) sides += read.mirrored ? 'G' : 'L';
    code += read.digit;
  }
  if (half === 6) {
    const first = FIRST.indexOf(sides);
    if (first < 0) return null;
    code = first + code;
  } else if (sides !== 'LLLL') return null;
  return checkDigitOk(code) ? code : null;
}

/** One line of brightness values (0 = black, 255 = white), read in both directions. */
export function readLine(line: ArrayLike<number>): string | null {
  const bars = barsOf(line);
  if (bars.length < 45) return null;
  const forward = bars;
  const backward = [...bars].reverse();
  for (const list of bars.length % 2 ? [forward, backward] : [forward, [0, ...backward]])
    for (let i = 1; i < list.length; i += 2) {
      const code = readAt(list, i, 6) ?? readAt(list, i, 4);
      if (code) return code;
    }
  return null;
}

/** Tries several lines across a picture. Two lines must agree, so a misread is very unlikely. */
export function readPicture(rgba: ArrayLike<number>, width: number, height: number): string | null {
  const seen = new Map<string, number>();
  const line = new Float32Array(width);
  for (let k = 0; k < 15; k++) {
    const y = Math.round(height * (0.5 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.06));
    if (y < 1 || y >= height - 1) continue;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const p = ((y + dy) * width + x) * 4;
        sum += rgba[p]! * 0.3 + rgba[p + 1]! * 0.59 + rgba[p + 2]! * 0.11;
      }
      line[x] = sum / 3;
    }
    const code = readLine(line);
    if (!code) continue;
    const times = (seen.get(code) ?? 0) + 1;
    if (times === 2) return code;
    seen.set(code, times);
  }
  return null;
}
