// The film's music, synthesized: an original ambient score in D minor, written as code so the film
// can be cut again without a licensed track. A low held chord under the cold open that stops dead on
// the cut to the title, a hit there and on the end card, slow pad chords that follow the acts, a soft
// pulse, a three-note bell figure on each act's first beat, a swell into every cut, and a major
// resolution under the end card. Deterministic: its noise is seeded.
import fs from "node:fs";

const SR = 48000;
const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
/** The pulse: eighth notes at 96 a minute. */
const EIGHTH = 60 / 96 / 2;

interface Chord {
  bass: number;
  pad: number[];
}
const CHORDS: Record<string, Chord> = {
  Dm: { bass: 38, pad: [57, 62, 65, 69] },
  Dm9: { bass: 38, pad: [57, 62, 64, 65] },
  Bb: { bass: 34, pad: [53, 57, 58, 62] },
  F: { bass: 41, pad: [57, 60, 65, 67] },
  C: { bass: 36, pad: [55, 60, 62, 64] },
  Gm: { bass: 43, pad: [53, 55, 58, 62] },
};
/** The chords each act moves through, and how the pulse plays under it. */
const ACTS: { chords: string[]; pulse: number }[] = [
  { chords: ["Dm", "Bb"], pulse: 0.5 },
  { chords: ["F", "C", "Dm"], pulse: 1 },
  { chords: ["Bb", "F", "C", "Dm"], pulse: 1 },
  // The question: the pulse drops out for the first half, and comes back as the card opens.
  { chords: ["Gm", "Bb", "C"], pulse: 0.5 },
  { chords: ["Dm", "Bb", "C"], pulse: 1 },
];

export interface Section {
  /** Seconds into the film. */
  at: number;
  kind: "open" | "title" | "act" | "end";
}

/** A small seeded generator (mulberry32), so two runs write the same music. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type Bus = [Float32Array, Float32Array];
const bus = (n: number): Bus => [new Float32Array(n), new Float32Array(n)];
const panGains = (pan: number): [number, number] => {
  const a = ((pan + 1) * Math.PI) / 4;
  return [Math.cos(a), Math.sin(a)];
};

/**
 * One sustained tone: sine with a little second and third harmonic, a slow tremolo, a cosine attack
 * and release. `detune` lists the oscillators' offsets in cents: a few cents apart they beat slowly,
 * as a chorus; a bass note takes one, since its beating would throb.
 */
function addPad(
  b: Bus,
  start: number,
  end: number,
  midi: number,
  gain: number,
  pan: number,
  lfoHz: number,
  rand: () => number,
  RELEASE = 2.4,
  detune: number[] = [-2, 0, 2.5],
): void {
  const [gl, gr] = panGains(pan);
  const ATTACK = 1.6;
  const hold = Math.max(0.2, end - start);
  const a = Math.max(0, Math.round(start * SR));
  const z = Math.min(b[0].length, Math.round((start + hold + RELEASE) * SR));
  for (const cents of detune) {
    const w = (2 * Math.PI * hz(midi) * 2 ** (cents / 1200)) / SR;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let c = Math.cos(rand() * 2 * Math.PI);
    let s = Math.sin(rand() * 2 * Math.PI);
    const phase = rand() * 2 * Math.PI;
    for (let i = a; i < z; i++) {
      const t = (i - a) / SR;
      const env =
        (t < ATTACK ? 0.5 - 0.5 * Math.cos((Math.PI * t) / ATTACK) : 1) *
        (t > hold ? 0.5 + 0.5 * Math.cos((Math.PI * (t - hold)) / RELEASE) : 1);
      const v =
        ((s + 0.44 * s * c + 0.06 * (3 * s - 4 * s * s * s)) *
          env *
          (1 + 0.06 * Math.sin(2 * Math.PI * lfoHz * t + phase)) *
          gain) /
        Math.sqrt(detune.length);
      b[0][i] += v * gl;
      b[1][i] += v * gr;
      const c2 = c * cw - s * sw;
      s = s * cw + c * sw;
      c = c2;
    }
  }
}

/** A soft mallet: sine with two quickly fading overtones. */
function addPluck(b: Bus, at: number, midi: number, vel: number, pan: number): void {
  const [gl, gr] = panGains(pan);
  const w = (2 * Math.PI * hz(midi)) / SR;
  const a = Math.round(at * SR);
  const z = Math.min(b[0].length, a + Math.round(1.4 * SR));
  for (let i = Math.max(0, a); i < z; i++) {
    const t = (i - a) / SR;
    const ph = w * (i - a);
    const env = Math.min(1, t / 0.005) * Math.exp(-t / 0.24);
    const v =
      (Math.sin(ph) +
        0.3 * Math.sin(2 * ph) * Math.exp(-t / 0.09) +
        0.1 * Math.sin(3 * ph) * Math.exp(-t / 0.05)) *
      env *
      vel;
    b[0][i] += v * gl;
    b[1][i] += v * gr;
  }
}

/** A bell: four partials, the highest one slightly sharp, each with its own decay. */
function addBell(b: Bus, at: number, midi: number, vel: number, pan: number): void {
  const [gl, gr] = panGains(pan);
  const f = hz(midi);
  const a = Math.round(at * SR);
  const z = Math.min(b[0].length, a + Math.round(5 * SR));
  const parts: [number, number, number][] = [
    [1, 1, 1.5],
    [2, 0.42, 1.0],
    [3, 0.18, 0.6],
    [4.2, 0.1, 0.3],
  ];
  for (let i = Math.max(0, a); i < z; i++) {
    const t = (i - a) / SR;
    let v = 0;
    for (const [mult, amp, tau] of parts)
      v += amp * Math.sin(2 * Math.PI * f * mult * t) * Math.exp(-t / tau);
    v *= Math.min(1, t / 0.008) * vel;
    b[0][i] += v * gl;
    b[1][i] += v * gr;
  }
}

/** The swell into a cut: high-passed noise that rises for `len` seconds and stops dead at `at`. */
function addRiser(b: Bus, at: number, len: number, gain: number, rand: () => number): void {
  const z = Math.min(b[0].length, Math.round(at * SR));
  const a = Math.max(0, z - Math.round(len * SR));
  let lp = 0;
  let hp = 0;
  for (let i = a; i < z; i++) {
    const k = (i - a) / (z - a);
    const n = rand() * 2 - 1;
    lp += 0.35 * (n - lp); // low-pass ~3 kHz
    hp += 0.04 * (lp - hp); // then remove the lows
    const v = (lp - hp) * k * k * k * gain;
    const side = (i % 2 ? 1 : -1) * 0.3 * k;
    b[0][i] += v * (1 - side);
    b[1][i] += v * (1 + side);
  }
}

/** The hit on a cut: a sine that falls from 72 Hz to 38 Hz and rings out. */
function addBoom(b: Bus, at: number, gain: number): void {
  const a = Math.round(at * SR);
  const z = Math.min(b[0].length, a + Math.round(2.6 * SR));
  let ph = 0;
  for (let i = Math.max(0, a); i < z; i++) {
    const t = (i - a) / SR;
    ph += (2 * Math.PI * (38 + 34 * Math.exp(-t / 0.12))) / SR;
    const v = Math.sin(ph) * Math.exp(-t / 0.7) * Math.min(1, t / 0.004) * gain;
    b[0][i] += v;
    b[1][i] += v;
  }
}

/** A feedback delay that bounces between the channels (a dotted eighth). */
function pingPong(b: Bus, seconds: number, feedback: number, wet: number): void {
  const d = Math.round(seconds * SR);
  const n = b[0].length;
  const dl = new Float32Array(n);
  const dr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const inL = i >= d ? dl[i - d] : 0;
    const inR = i >= d ? dr[i - d] : 0;
    dl[i] = b[0][i] + inR * feedback;
    dr[i] = b[1][i] + inL * feedback;
    b[0][i] += inL * wet;
    b[1][i] += inR * wet;
  }
}

/** A small Schroeder–Moorer reverb (eight damped combs and four all-passes per channel). */
function reverb(input: Bus, room: number, damp: number): Bus {
  const n = input[0].length;
  const out: Bus = bus(n);
  const k = SR / 44100;
  const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const PASSES = [556, 441, 341, 225];
  const fb = room * 0.28 + 0.7;
  for (let ch = 0; ch < 2; ch++) {
    const spread = ch ? 23 : 0;
    for (const len0 of COMBS) {
      const len = Math.round((len0 + spread) * k);
      const line = new Float32Array(len);
      let p = 0;
      let store = 0;
      for (let i = 0; i < n; i++) {
        const y = line[p];
        store = y * (1 - damp) + store * damp;
        line[p] = input[ch][i] + store * fb;
        out[ch][i] += y;
        if (++p === len) p = 0;
      }
    }
    for (const len0 of PASSES) {
      const len = Math.round((len0 + spread) * k);
      const line = new Float32Array(len);
      let p = 0;
      for (let i = 0; i < n; i++) {
        const buf = line[p];
        const x = out[ch][i];
        out[ch][i] = buf - x;
        line[p] = x + buf * 0.5;
        if (++p === len) p = 0;
      }
    }
  }
  return out;
}

/**
 * Writes the score for a film of `seconds` seconds to `file` (48 kHz, 16-bit stereo WAV). `sections`
 * are the title, the acts in order and the end card, with the second each begins at.
 */
export function renderScore(seconds: number, sections: Section[], file: string): void {
  const n = Math.round(seconds * SR);
  const rand = seeded(20261216);
  const pad = bus(n);
  const low = bus(n);
  const pluck = bus(n);
  const bell = bus(n);
  const fx = bus(n);
  let actNo = 0;
  for (const [i, sec] of sections.entries()) {
    const until = sections[i + 1]?.at ?? seconds;
    const plan =
      sec.kind === "open"
        ? { chords: ["Dm9"], pulse: 0 }
        : sec.kind === "title"
          ? { chords: ["Dm"], pulse: 0 }
          : sec.kind === "end"
            ? { chords: ["F"], pulse: 0 }
            : ACTS[actNo++ % ACTS.length];
    // The cold open stops dead on the cut to the title (only the reverb rings on); every other
    // section rings into the next.
    const release = sec.kind === "open" ? 0.04 : 2.4;
    const len = (until - sec.at) / plan.chords.length;
    plan.chords.forEach((name, j) => {
      const chord = CHORDS[name];
      const from = sec.at + j * len;
      chord.pad.forEach((note, v) => {
        addPad(
          pad,
          from,
          from + len,
          note,
          0.07,
          v % 2 ? 0.4 : -0.4,
          0.07 + 0.04 * v,
          rand,
          release,
        );
      });
      addPad(low, from, from + len, chord.bass, 0.24, 0, 0.05, rand, release, [0]);
      // The pulse: chord tones an octave up, on eighth notes, lighter between the beats.
      if (plan.pulse > 0) {
        const pattern = [0, 2, 1, 3, 2, 1, 3, 2];
        const accents = [1, 0.5, 0.7, 0.5, 0.85, 0.5, 0.7, 0.55];
        const first = Math.ceil(from / EIGHTH) * EIGHTH;
        for (let t = first, k = 0; t < from + len - 0.01; t += EIGHTH, k++) {
          // The question's first half holds its breath.
          const held = sec.kind === "act" && plan.pulse < 1 && t < sec.at + (until - sec.at) / 2;
          if (held) continue;
          const idx = Math.round(t / EIGHTH) % pattern.length;
          addPluck(
            pluck,
            t,
            chord.pad[pattern[idx]] + 12,
            0.085 * accents[idx] * plan.pulse,
            k % 2 ? 0.45 : -0.45,
          );
        }
      }
    });
    // The figure: the fifth, the root, the third, on an act's first beat and as the title comes
    // into focus; a rising major arpeggio under the end card.
    const first = CHORDS[plan.chords[0]];
    const figure = [first.pad[0] + 12, first.pad[1] + 12, first.pad[3] + 12];
    if (sec.kind === "act" || sec.kind === "title") {
      const at = sec.at + (sec.kind === "title" ? 1.1 : 0);
      figure.forEach((note, k) =>
        addBell(bell, at + k * EIGHTH * 2, note, 0.09, k % 2 ? 0.3 : -0.3),
      );
    } else if (sec.kind === "end") {
      [65, 69, 72, 77].forEach((note, k) => {
        addBell(bell, sec.at + 0.4 + k * EIGHTH * 1.5, note, 0.1, k % 2 ? 0.3 : -0.3);
      });
    }
    // Into each cut a swell; the title and the end card land on a hit, the acts only on the figure.
    if (sec.kind === "title") {
      addRiser(fx, sec.at, sec.at, 0.5, rand);
      addBoom(fx, sec.at, 0.42);
    } else if (sec.kind === "end") {
      addRiser(fx, sec.at, 1.8, 0.35, rand);
      addBoom(fx, sec.at, 0.3);
    } else if (sec.kind === "act") addRiser(fx, sec.at, 1.2, 0.18, rand);
  }
  pingPong(pluck, EIGHTH * 1.5, 0.36, 0.3);
  // The reverb takes the pad, the pulse and the bells; the bass and the hits stay dry.
  const send: Bus = bus(n);
  for (let ch = 0; ch < 2; ch++)
    for (let i = 0; i < n; i++) send[ch][i] = pad[ch][i] * 0.6 + pluck[ch][i] + bell[ch][i];
  const wet = reverb(send, 0.86, 0.35);
  const mix: Bus = bus(n);
  let peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    let dc = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const fade = Math.min(1, t / 0.4) * Math.min(1, Math.max(0, (seconds - t) / 2.4));
      const x =
        pad[ch][i] + low[ch][i] + pluck[ch][i] + bell[ch][i] + fx[ch][i] + wet[ch][i] * 0.05;
      dc += 0.003 * (x - dc); // remove anything below ~20 Hz
      const v = Math.tanh((x - dc) * 1.4) * fade;
      mix[ch][i] = v;
      const m = Math.abs(v);
      if (m > peak) peak = m;
    }
  }
  const gain = 0.7 / (peak || 1);
  const pcm = Buffer.alloc(44 + n * 4);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(36 + n * 4, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(2, 22);
  pcm.writeUInt32LE(SR, 24);
  pcm.writeUInt32LE(SR * 4, 28);
  pcm.writeUInt16LE(4, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++)
    for (let ch = 0; ch < 2; ch++) {
      const s = Math.max(-1, Math.min(1, mix[ch][i] * gain));
      pcm.writeInt16LE(Math.round(s * 32767), 44 + i * 4 + ch * 2);
    }
  fs.writeFileSync(file, pcm);
}
