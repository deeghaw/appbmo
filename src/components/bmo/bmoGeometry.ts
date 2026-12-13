/**
 * Pixel-art geometry & span-to-SVG path builder ported faithfully from
 * C:\Projetos\chatube\overlay\avatar.js (140 x 178 grid).
 */

export const GW = 140;
export const GH = 178;
export const CX = 70;

export const PALETTE = {
  neon: '#3df28d',
  ink: '#050806',
  body: '#6c6c6c',
  bodyHi: '#9c9c9c',
  bodyLeft: '#7f7f7f',
  bodyRight: '#585858',
  bodyBottom: '#464646',
  screen: '#06150f',
  glareA: '#1f7d56',
  glareB: '#145a3f',
  glareC: '#0e4431',
  bevel: '#8e8e8e',
  pad: '#3a3a3a',
  padHi: '#555555',
  arrow: '#8a8a8a',
  btn: '#1c1c1c',
  label: '#141414',
  stickRing: '#5a5a5a',
  stickIn: '#393939',
  bubble: '#3df28d',
  bubbleInk: '#0b3a26',
  dot: '#0b2a1c',
  eye: '#43f293',
  eyeRim: '#1e9a5c',
  eyeHi: '#eafff3',
  mouth: '#4ef09a',
  mouthIn: '#0a4f33',
  tongue: '#1fae6b',
  blue: '#2f6bff',
  green: '#3ddc57',
  red: '#f23a3a',
  yellow: '#ffcc33',
} as const;

export type BmoMood = 'idle' | 'listening' | 'thinking' | 'speaking' | 'happy' | 'vision' | 'browsing' | 'alert';

export interface ColorLayerPath {
  color: string;
  d: string;
}

type SpanFn = (y: number, x0: number, x1: number, c: string) => void;

export function makeShapes(span: SpanFn) {
  return {
    span,
    rect(x: number, y: number, w: number, h: number, c: string) {
      for (let r = 0; r < h; r++) {
        span(y + r, x, x + w - 1, c);
      }
    },
    ellipse(cx: number, cy: number, rx: number, ry: number, c: string) {
      const top = Math.ceil(cy - ry - 0.5);
      const bottom = Math.floor(cy + ry - 0.5);
      for (let y = top; y <= bottom; y++) {
        const dy = (y + 0.5 - cy) / ry;
        const k = 1 - dy * dy;
        if (k < 0) continue;
        const half = rx * Math.sqrt(k);
        const x0 = Math.ceil(cx - half - 0.5);
        const x1 = Math.floor(cx + half - 0.5);
        if (x1 >= x0) span(y, x0, x1, c);
      }
    },
    chamfer(x: number, y: number, w: number, h: number, cut: number, c: string) {
      for (let r = 0; r < h; r++) {
        const edge = Math.min(r, h - 1 - r);
        const inset = edge < cut ? cut - (edge - (edge % 2)) : 0;
        span(y + r, x + inset, x + w - 1 - inset, c);
      }
    },
    glyph(rows: readonly string[], x: number, y: number, c: string) {
      for (let j = 0; j < rows.length; j++) {
        const row = rows[j];
        let i = 0;
        while (i < row.length) {
          if (row[i] !== '#') {
            i++;
            continue;
          }
          let k = i;
          while (k < row.length && row[k] === '#') k++;
          span(y + j, x + i, x + k - 1, c);
          i = k;
        }
      }
    },
  };
}

const FONT: Record<string, readonly string[]> = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  C: ['.##', '#..', '#..', '#..', '.##'],
  E: ['###', '#..', '##.', '#..', '###'],
  L: ['#..', '#..', '#..', '#..', '###'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
};

const BUTTON_GLYPHS: Record<string, readonly string[]> = {
  X: ['##...##', '###.###', '.#####.', '..###..', '.#####.', '###.###', '##...##'],
  Y: ['##...##', '###.###', '.#####.', '..###..', '..###..', '..###..', '..###..'],
  A: ['..###..', '.#####.', '###.###', '###.###', '#######', '###.###', '###.###'],
  B: ['######.', '###.###', '###.###', '######.', '###.###', '###.###', '######.'],
};

const BUTTONS = [
  { x: 110, y: 95.5, color: PALETTE.blue, g: 'X' },
  { x: 97.5, y: 108, color: PALETTE.green, g: 'Y' },
  { x: 122.5, y: 108, color: PALETTE.red, g: 'A' },
  { x: 110, y: 120.5, color: PALETTE.yellow, g: 'B' },
] as const;

function drawLabel(S: ReturnType<typeof makeShapes>, text: string, x: number, y: number, c: string) {
  let cursor = x;
  for (const ch of text) {
    const g = FONT[ch];
    if (g) S.glyph(g, cursor, y, c);
    cursor += 4;
  }
}

/**
 * Builds the static console chassis once as merged horizontal SVG paths per color.
 * Merging adjacent runs keeps the SVG tree tiny (~23 Path nodes) and pixel-exact.
 */
export function buildStaticLayerPaths(): ColorLayerPath[] {
  const grid = new Array<string | null>(GW * GH).fill(null);

  const S = makeShapes((y, x0, x1, c) => {
    const ry = Math.round(y);
    if (ry < 0 || ry >= GH) return;
    const from = Math.max(0, Math.round(x0));
    const to = Math.min(GW - 1, Math.round(x1));
    const rowOffset = ry * GW;
    for (let x = from; x <= to; x++) {
      grid[rowOffset + x] = c;
    }
  });

  // Outer neon border, black ink outline, gray chassis & bevels
  S.chamfer(0, 0, 140, 178, 8, PALETTE.neon);
  S.chamfer(4, 4, 132, 170, 6, PALETTE.ink);
  S.chamfer(7, 7, 126, 164, 4, PALETTE.body);
  S.rect(11, 7, 118, 2, PALETTE.bodyHi);
  S.rect(7, 11, 2, 156, PALETTE.bodyLeft);
  S.rect(131, 11, 2, 156, PALETTE.bodyRight);
  S.rect(9, 167, 122, 2, PALETTE.bodyBottom);
  S.rect(11, 169, 118, 2, PALETTE.bodyBottom);

  // Screen & bezel
  S.rect(16, 16, 108, 66, PALETTE.ink);
  S.rect(18, 18, 104, 59, PALETTE.screen);
  S.rect(18, 79, 104, 2, PALETTE.bevel);

  // Diagonal screen glare bands
  const glareBands: [number, number, string][] = [
    [0, 12, PALETTE.glareA],
    [15, 24, PALETTE.glareB],
    [27, 33, PALETTE.glareC],
  ];
  for (let b = 0; b <= 33; b++) {
    for (const [from, to, color] of glareBands) {
      const a0 = Math.max(0, from - b);
      const a1 = to - b;
      if (a1 >= a0) S.span(21 + b, 20 + a0, 20 + a1, color);
    }
  }

  // D-pad
  S.rect(13, 100, 38, 16, PALETTE.ink);
  S.rect(24, 89, 16, 38, PALETTE.ink);
  S.rect(15, 102, 34, 12, PALETTE.pad);
  S.rect(26, 91, 12, 34, PALETTE.pad);
  S.rect(15, 102, 11, 1, PALETTE.padHi);
  S.rect(38, 102, 11, 1, PALETTE.padHi);
  S.rect(26, 91, 12, 1, PALETTE.padHi);
  const arrowWidths = [2, 4, 4, 6, 6, 8];
  for (let i = 0; i < 6; i++) {
    const w = arrowWidths[i];
    S.rect(32 - w / 2, 94 + i, w, 1, PALETTE.arrow);
    S.rect(32 - w / 2, 121 - i, w, 1, PALETTE.arrow);
    S.rect(18 + i, 108 - w / 2, 1, w, PALETTE.arrow);
    S.rect(45 - i, 108 - w / 2, 1, w, PALETTE.arrow);
  }

  // SELECT / START
  [61, 79].forEach((bx) => {
    S.ellipse(bx, 115, 6, 6, PALETTE.ink);
    S.ellipse(bx, 115, 4, 4, PALETTE.pad);
  });
  drawLabel(S, 'SELECT', 47, 124, PALETTE.label);
  drawLabel(S, 'START', 74, 124, PALETTE.label);

  // X Y A B buttons
  BUTTONS.forEach((b) => {
    S.ellipse(b.x, b.y, 8.5, 8.5, PALETTE.ink);
    S.ellipse(b.x, b.y, 6.5, 6.5, PALETTE.btn);
    S.glyph(BUTTON_GLYPHS[b.g], Math.round(b.x - 3.5), Math.round(b.y - 3.5), b.color);
  });

  // Analog sticks
  [32, 108].forEach((sx) => {
    S.ellipse(sx, 147, 17, 17, PALETTE.ink);
    S.ellipse(sx, 147, 14, 14, PALETTE.stickRing);
    S.ellipse(sx + 1, 148, 12, 12, PALETTE.stickIn);
  });

  // Chat bubble at the bottom
  S.chamfer(56, 140, 28, 18, 4, PALETTE.bubbleInk);
  S.chamfer(58, 142, 24, 14, 2, PALETTE.bubble);
  (
    [
      [59, 66],
      [59, 65],
      [59, 63],
      [59, 62],
      [59, 60],
      [59, 59],
    ] as const
  ).forEach(([a, b], i) => {
    S.rect(a, 158 + i, b - a + 1, 1, PALETTE.bubbleInk);
  });
  (
    [
      [61, 64],
      [61, 63],
      [61, 61],
    ] as const
  ).forEach(([a, b], i) => {
    S.rect(a, 158 + i, b - a + 1, 1, PALETTE.bubble);
  });
  S.rect(61, 156, 4, 2, PALETTE.bubble);

  // Compress grid into merged horizontal spans grouped by color
  const byColor = new Map<string, string[]>();
  for (let y = 0; y < GH; y++) {
    const rowOffset = y * GW;
    let x = 0;
    while (x < GW) {
      const c = grid[rowOffset + x];
      if (!c) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < GW && grid[rowOffset + end] === c) {
        end++;
      }
      const w = end - x;
      let parts = byColor.get(c);
      if (!parts) {
        parts = [];
        byColor.set(c, parts);
      }
      parts.push(`M${x} ${y}h${w}v1h-${w}z`);
      x = end;
    }
  }

  const layers: ColorLayerPath[] = [];
  byColor.forEach((parts, color) => {
    layers.push({ color, d: parts.join('') });
  });
  return layers;
}

export const STATIC_BMO_LAYERS: readonly ColorLayerPath[] = buildStaticLayerPaths();

const EYE_X = [43, 97] as const;
const EYE_Y = 54.5;
const EYE_RX = 9;
const EYE_RY = 11.5;
const MOUTH_TOP = 58;
const MOUTH_FRAMES = [null, { w: 16, h: 10 }, { w: 18, h: 13 }, { w: 20, h: 16 }] as const;
const DOT_X = [61, 68, 75] as const;

function mouthHalf(m: { w: number; h: number }, r: number): number {
  const straight = Math.max(2, Math.round(m.h * 0.3));
  if (r < straight) return m.w / 2;
  const t = (r - straight + 0.5) / (m.h - straight);
  return (m.w / 2) * Math.sqrt(Math.max(0, 1 - t * t));
}

export interface DynamicFrameInput {
  lookX: number;
  lookY: number;
  blink: number;
  mouthFrame: number;
  activeDot: number; // -1 when idle, 0..2 when animating
  mood: BmoMood;
  pulseStep: number; // 0..3 for subtle status LED / eye shimmer
}

/**
 * Generates SVG path layers for the animated eyes, mouth, and speech-bubble dots.
 */
export function buildDynamicLayerPaths(input: DynamicFrameInput): ColorLayerPath[] {
  const byColor = new Map<string, string[]>();

  const pushSpan = (y: number, x0: number, x1: number, c: string) => {
    const ry = Math.round(y);
    const rx0 = Math.round(x0);
    const rx1 = Math.round(x1);
    if (rx1 < rx0 || ry < 0 || ry >= GH) return;
    const w = rx1 - rx0 + 1;
    let list = byColor.get(c);
    if (!list) {
      list = [];
      byColor.set(c, list);
    }
    list.push(`M${rx0} ${ry}h${w}v1h-${w}z`);
  };

  const D = makeShapes(pushSpan);
  const gx = Math.round(input.lookX) * 3;
  const gy = Math.round(input.lookY) * 2;

  const drawEye = (cx: number) => {
    const x = cx + gx;
    const y = EYE_Y + gy;

    // Happy / excited eyes curve upward into cheerful arcs
    if (input.mood === 'happy' && input.blink < 0.2) {
      D.rect(x - 7, y - 3, 14, 2, PALETTE.eye);
      D.rect(x - 8, y - 1, 3, 2, PALETTE.eye);
      D.rect(x + 5, y - 1, 3, 2, PALETTE.eye);
      D.rect(x - 5, y - 5, 10, 2, PALETTE.eyeHi);
      return;
    }

    const ry = Math.max(0.6, EYE_RY * (1 - 0.94 * input.blink));
    if (ry > 2.5) {
      D.ellipse(x, y, EYE_RX, ry, PALETTE.eyeRim);
      D.ellipse(x, y, EYE_RX - 1, ry - 1, PALETTE.eye);
    } else {
      D.ellipse(x, y, EYE_RX, ry, PALETTE.eye);
    }

    if (input.blink < 0.2) {
      D.chamfer(x - 5, 46 + gy, 9, 8, 1, PALETTE.eyeHi);
    }

    // Subtle vision/browsing scanner glint inside the eyes
    if ((input.mood === 'vision' || input.mood === 'browsing') && input.blink < 0.2) {
      const scanY = 47 + ((input.pulseStep * 3) % 10) + gy;
      D.rect(x - 6, scanY, 12, 1, PALETTE.eyeHi);
    }
  };

  drawEye(EYE_X[0]);
  drawEye(EYE_X[1]);

  // Mouth
  const cx = CX + Math.round(input.lookX);
  const frame = Math.max(0, Math.min(3, input.mouthFrame));
  if (frame === 0) {
    if (input.mood === 'listening') {
      // Attentive little 'o' / curious smile
      D.rect(cx - 5, MOUTH_TOP + 2, 10, 2, PALETTE.mouth);
      D.rect(cx - 6, MOUTH_TOP + 1, 2, 2, PALETTE.mouth);
      D.rect(cx + 4, MOUTH_TOP + 1, 2, 2, PALETTE.mouth);
    } else if (input.mood === 'thinking' || input.mood === 'browsing') {
      // Slight wavy/thoughtful line
      D.rect(cx - 7, MOUTH_TOP + 3, 6, 2, PALETTE.mouth);
      D.rect(cx + 1, MOUTH_TOP + 2, 6, 2, PALETTE.mouth);
    } else if (input.mood === 'alert') {
      // Surprised 'o'
      D.ellipse(cx, MOUTH_TOP + 5, 4, 4, PALETTE.mouth);
      D.ellipse(cx, MOUTH_TOP + 5, 2, 2, PALETTE.mouthIn);
    } else {
      // Classic closed smile from avatar.js
      D.rect(cx - 8, MOUTH_TOP, 2, 7, PALETTE.mouth);
      D.rect(cx + 6, MOUTH_TOP, 2, 7, PALETTE.mouth);
      D.rect(cx - 6, MOUTH_TOP + 5, 12, 2, PALETTE.mouth);
    }
  } else {
    const m = MOUTH_FRAMES[frame]!;
    for (let r = 0; r < m.h; r++) {
      const k = Math.round(mouthHalf(m, r));
      if (k > 0) D.span(MOUTH_TOP + r, cx - k, cx + k - 1, PALETTE.mouth);
    }
    for (let r = 2; r < m.h - 2; r++) {
      const k = Math.round(mouthHalf(m, r)) - 2;
      if (k > 0) D.span(MOUTH_TOP + r, cx - k, cx + k - 1, PALETTE.mouthIn);
    }
    const tongueRows = Math.max(2, Math.round(m.h * 0.28));
    for (let r = m.h - 2 - tongueRows; r < m.h - 2; r++) {
      const inner = Math.round(mouthHalf(m, r)) - 2;
      const k = Math.min(Math.round(m.w * 0.2), inner);
      if (k > 0) D.span(MOUTH_TOP + r, cx - k, cx + k - 1, PALETTE.tongue);
    }
  }

  // Speech-bubble dots
  for (let i = 0; i < 3; i++) {
    D.rect(DOT_X[i], i === input.activeDot ? 145 : 147, 4, 4, PALETTE.dot);
  }

  const layers: ColorLayerPath[] = [];
  byColor.forEach((parts, color) => {
    layers.push({ color, d: parts.join('') });
  });
  return layers;
}

export function pickMouthFrame(prev: number): number {
  const pool = [0, 1, 1, 2, 2, 2, 3, 3];
  let next = pool[Math.floor(Math.random() * pool.length)];
  if (next === prev) {
    next = (next + 1 + Math.floor(Math.random() * 2)) % 4;
  }
  return next;
}
