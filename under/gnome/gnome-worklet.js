// SuperGnome web — audio engine (AudioWorkletProcessor).
// A port of sequencer_supergnome.jsfx @init/@block/@sample with the MIDI and
// 24-channel stem paths removed: everything sounds through the internal
// synths and sample voices, summed to stereo with per-part gains.
//
// The musical state lives in a flat Float64Array `m` using the SAME offsets
// as the JSFX serialized memory block (0..727), so code ports line-for-line
// and the UI thread can ship the whole block over in one message.

'use strict';

const LANES_CAP = 8, MAX_STEPS = 32, NROWS = 12, NSYN = 3;
// most steps one render quantum may schedule; a stalled/resumed audio thread
// must not be able to dump an entire pattern into a single block
const SCHED_MAX = 64;
// NUDGE is a range, not a fixed offset: each hit lands somewhere between the
// grid and the full nudge. This must be DETERMINISTIC per step occurrence --
// the scheduler scans a step of slack either side of the block, so a hit near a
// boundary is evaluated in two adjacent blocks. With Math.random() the two
// evaluations would disagree and the hit would double-fire or vanish.
function stepRand(n, seed) {
  const h = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

// ---- mem offsets (mirror of the JSFX block; keep in sync with gnome.js) ----
const PAT = 0, STEPS_A = 272, SPAN_A = 280, PUL_A = 288,
  VEL_A = 304, GATE_A = 312, MUTE_A = 320, LMODE_A = 336, PIT_A = 344,
  LPF_A = 352, BASS_ON = 360, BASS_DEG = 392, BASS_P = 424, MEL2_ON = 448,
  MEL2_DEG = 480, MEL_P = 512, LRATE_A = 536, LDEP_A = 544, LSHAPE_A = 552,
  FENV_A = 568, CHD_P = 576, CHD_ON = 608, CHD_DEG = 640, LPT_A = 672,
  SWG_A = 680, NDG_A = 688, VHM_A = 696, SSW_A = 704, SND_A = 708,
  SFL_A = 712, GKEY_NOTE = 716, GKEY_SCALE = 717, GKEY_PROG = 718,
  GKEY_SPD = 719, LOCK_A = 720, HML_A = 724;

// ---- web-only region (>= 728; extends the JSFX block, kept in gnome.js) ----
const MEM = 1072;
// per-synth engine: 0 classic osc, 1 plucked string, 2 blown glass (3 slots)
const ENG_A = 728;
// FX rack (delay -> avocado glitch -> clouds) fed by the full mix + sends
const FX_ON = 736, DLY_ON = 737, DLY_TIME = 738, DLY_FB = 739, DLY_TONE = 740,
  DLY_WOW = 741, FX_FEED = 742, AVO_ON = 743, AVO_AMT = 744, AVO_RATE = 745,
  AVO_CRUSH = 746, AVO_MIX = 747, DLY_PITCH = 748, DLY_REV = 749;
// legacy single-bus send (superseded by SND_MTX; kept for offset alignment)
const SEND_A = 752;
// per-synth glass harmonic-cycle rate (3 slots)
const GLC_A = 756;
// Clouds granular reverb
const CLD_ON = 760, CLD_MIX = 761, CLD_SIZE = 762, CLD_DENS = 763,
  CLD_PITCH = 764, CLD_SPREAD = 765, CLD_REVERB = 766, CLD_REVG = 767;
// routing matrix: part (0 drums,1 bass,2 melody,3 chords) × fx (0 delay,
// 1 glitch, 2 clouds) send = SND_MTX + part*3 + fx
const SND_MTX = 768;
// live-perform mute/solo (drum lanes reuse MUTE_A) + pre-fader send switch
const MUTE_SYN = 780, SOLO_LANE = 783, SOLO_SYN = 791, SND_PRE = 794;
// splice sampler (per synth): crop %, pitch mode, fine tune
const SPL_ST_A = 800, SPL_EN_A = 803, SPL_MODE_A = 806, SPL_TUNE_A = 809;
// synth drum voice (per lane): noise mix, pitch sweep, 30Hz sub, click
const DNSE_A = 812, DSWP_A = 820, DSUB_A = 828, DCLK_A = 836;
// global tempo wobble: amount (% depth) + period (beats per cycle)
const BPM_WOB = 844, BPM_WRT = 845;
// two assignable mod LFOs + 16 assignment slots (target offset, mask 1|2|3)
const MLFO_A = 846, MOD_TGT_A = 852, MOD_MSK_A = 868, MOD_SLOTS = 16;
// per-lane sample start % + per-part 3D space (azimuth deg, audio force)
const DCRP_A = 884, PAN_AZ_A = 896, PAN_FRC_A = 900;
// dome bounciness, XY-scope bass waveshaper (drive / skew), wheel spin
const PAN_BNC = 904, XY_DRV = 905, XY_SKW = 906, WHL_SPIN = 907;
// which parts follow the spin (bass, melody, chords)
const SPIN_P = 908;
// fractal fills: L-system arrangement (on / ruleset / depth / amount / parts)
const FRC_ON = 911, FRC_RULE = 912, FRC_DEPTH = 913, FRC_AMT = 914, FRC_PMASK = 915;
// per-part fill density 0..7 (drum lanes, then bass/melody/chords) + bend
const DFILL_A = 916, SFILL_A = 924, FRC_BEND = 927;
const FR_DEPTH_FIXED = 5;
// drone openness per synth, per-lane mixer volume, per-lane fx sends
const DRONE_OPEN_A = 928, DVOL_A = 931, DSND_A = 939;
// per-drum-lane 3D space (each lane is its own dome marble)
const DAZ_A = 976, DFRC_A = 984;
// golden ratio: phi-interval tuning, golden echo, PHI pad drift
const PHI_TUNE = 995, DLY_GLD = 996, BELL_STK_A = 997;
const PNO_A = 1000, PSND_A = 1003, PLSND_A = 1007;
const PRES_ON = 1015, PRES_MIX = 1016, PRES_DEC = 1017, PRES_TONE = 1018;
const XSRC_A = 1019, XAMT_A = 1022, XMODE_A = 1025;
const GLD_TIME = 1028;
const MBR_ON = 1029, MBR_FREQ = 1030, MBR_SPRD = 1031, MBR_Q = 1032;
const MBR_MODE = 1033, MBR_MIX = 1034, MBR_DRV = 1035;
const MBR_SND_A = 1036, MBR_LSND_A = 1040;   // 4 parts, then 8 drum lanes
const BPM_WSH = 1048;                       // tempo-wobble LFO shape
// GOLDEN METER: tempo, grid and step length are all untouched — what changes
// is HOW MANY STEPS the loop runs before it snaps back to step 0. The loop
// grows 1,1,2,3,5,8,13,21 steps and starts over (21 is the ceiling because the
// sequencer tops out at 32). A 16-step pattern therefore plays a fragment, then
// a longer fragment, then more than one lap of itself — same hits, landing in a
// different place every pass. n is a step counter, not a beat.
const GM_STEPS = [1, 1, 2, 3, 5, 8, 13, 21];
const GM_CUM = [0, 1, 2, 4, 7, 12, 20, 33];
const GM_TOTAL = 54;
function goldLoop(n) {
  const lap = Math.floor(n / GM_TOTAL), t = n - lap * GM_TOTAL;
  let i = 7;
  for (let k = 0; k < 8; k++) if (t < GM_CUM[k] + GM_STEPS[k]) { i = k; break; }
  return { i, local: t - GM_CUM[i], pass: lap * 8 + i };
}
// church-bell partial set: hum, prime, minor tierce, quint, nominal, then
// three phi-spaced upper partials (inharmonic shimmer, the golden character)
const BELL_R = [0.5, 1.0, 1.19, 1.5, 2.0, 3.236, 5.236, 8.472];
const PHI = 1.6180339887, LOG2PHI = 0.6942419136;
// L-systems (mirror of gnome.js) -> per-loop fill levels 0..3
const FRACTAL_RULES = [
  { axiom: 'A', rules: { A: 'AB', B: 'A' } },
  { axiom: 'A', rules: { A: 'AB', B: 'BA' } },
  { axiom: 'A', rules: { A: 'ABA', B: 'BBB' } },
  { axiom: 'A', rules: { A: 'BAB', B: 'ABA' } },
  { axiom: 'F', rules: { F: 'FF-[-F+F+F]+[+F-F-F]' }, bracket: true },
];
const FR_LEVMAX = 64;
function fractalLevels(rule, depth) {
  const R = FRACTAL_RULES[rule] || FRACTAL_RULES[0];
  let s = R.axiom;
  for (let i = 0; i < depth; i++) {
    let o = '';
    for (const c of s) o += (R.rules[c] !== undefined ? R.rules[c] : c);
    s = o;
    if (s.length > 6000) break;
  }
  const out = [];
  if (R.bracket) {
    let d = 0;
    for (const c of s) {
      if (c === '[') d++;
      else if (c === ']') d = Math.max(0, d - 1);
      else if (c === 'F') { out.push(Math.min(3, d)); if (out.length >= FR_LEVMAX) break; }
    }
  } else {
    for (const c of s) { out.push(c === 'A' ? 0 : 1); if (out.length >= FR_LEVMAX) break; }
  }
  if (!out.length) out.push(0);
  return out;
}

// ---- scale / progression tables (mirror of the JSFX; keep in sync) ----
const SCL = [
  [7, 0, 200, 400, 500, 700, 900, 1100],
  [7, 0, 200, 300, 500, 700, 800, 1000],
  [7, 0, 200, 300, 500, 700, 900, 1000],
  [7, 0, 100, 300, 500, 700, 800, 1000],
  [7, 0, 200, 400, 600, 700, 900, 1100],
  [7, 0, 200, 400, 500, 700, 900, 1000],
  [5, 0, 200, 400, 700, 900],
  [5, 0, 300, 500, 700, 1000],
  [6, 0, 300, 500, 600, 700, 1000],
  [7, 0, 200, 300, 500, 700, 800, 1100],
  [6, 0, 200, 400, 600, 800, 1000],
  [7, 0, 120, 270, 540, 670, 800, 1080],
  [5, 0, 240, 480, 720, 960],
  [7, 0, 200, 350, 500, 700, 900, 1050],
  // Golden φ: the pitch sunflower — degrees at multiples of the golden
  // angle (0.618 of an octave) wrapped and sorted, phyllotaxis-style
  [7, 0, 108.2, 283.3, 566.6, 741.6, 849.8, 1024.9],
];
const PROG = [
  [1, 0],
  [2, 0, 500],
  [4, 0, 500, 700, 500],
  [4, 0, 900, 500, 700],
  [4, 0, 700, 900, 500],
  [3, 200, 700, 0],
  [12, 0, 0, 0, 0, 500, 500, 0, 0, 700, 500, 0, 700],
  [4, 0, 1000, 800, 700],
  [12, 0, 500, 1000, 300, 800, 100, 600, 1100, 400, 900, 200, 700],
  [4, 0, 300, 600, 900],
  [3, 0, 800, 400],
  [6, 700, 0, 300, 800, 1100, 400],
  [5, 0, 702, 386, 969, 551],
  [8, 0, 204, 386, 551, 702, 841, 969, 1088],
];

function degCents(dg, scix) {
  const s = SCL[scix], cnt = Math.max(1, s[0]);
  const oc = Math.floor(dg / cnt);
  return oc * 1200 + s[1 + (dg - oc * cnt)];
}

function centsToDegshift(cc, scix) {
  if (cc <= 0) return 0;
  const s = SCL[scix], cnt = Math.max(1, s[0]);
  let best = 100000, bi = 0;
  for (let k = 0; k < cnt; k++) {
    const d = Math.abs(s[1 + k] - cc);
    if (d < best) { best = d; bi = k; }
  }
  if (Math.abs(1200 - cc) < best) bi = cnt; // closer to the octave
  return bi;
}

function harmRaw(tb, epr, espd) {
  const p = PROG[epr], hln = Math.max(1, p[0]);
  let hix = Math.floor(tb / Math.max(0.25, espd));
  hix = ((hix % hln) + hln) % hln;
  return p[1 + hix];
}

// catch NaN/inf - NaN fails both comparisons -> 0
function sane(x) { return (x > -100000 && x < 100000) ? x : 0; }

// legal mod-LFO targets and their ranges (mirror of gnome.js's modRange)
function modRange(off) {
  const within = (base, n) => off >= base && off < base + n;
  if (within(PIT_A, 8)) return [-24, 24];
  if (within(LPF_A, 8) || within(FENV_A, 8)) return [0, 100];
  if (within(VEL_A, 8)) return [1, 127];
  if (within(GATE_A, 8)) return [5, 200];
  if (within(SWG_A, 8)) return [0, 75];
  if (within(DNSE_A, 8) || within(DSWP_A, 8) || within(DSUB_A, 8) || within(DCLK_A, 8)) return [0, 100];
  for (const sp of [BASS_P, MEL_P, CHD_P]) {
    if (off === sp + 6) return [1, 127];
    if (off === sp + 7) return [5, 200];
    if (off === sp + 12 || off === sp + 13 || off === sp + 14 || off === sp + 19) return [0, 100];
  }
  if (within(SPL_ST_A, 3) || within(SPL_EN_A, 3)) return [0, 100];
  if (within(SPL_TUNE_A, 3)) return [-12, 12];
  if (off === DLY_TIME || off === AVO_RATE) return [0.0625, 2];
  if (off === DLY_FB || off === DLY_TONE || off === DLY_WOW || off === FX_FEED
    || off === AVO_AMT || off === AVO_CRUSH || off === AVO_MIX
    || off === CLD_MIX || off === CLD_SIZE || off === CLD_DENS
    || off === CLD_SPREAD || off === CLD_REVERB) return [0, 100];
  if (off === DLY_PITCH || off === CLD_PITCH) return [-24, 24];
  if (within(SND_MTX, 12) || within(GLC_A, 3)) return [0, 100];
  if (off === BPM_WOB) return [0, 100];
  if (within(DCRP_A, 8) || within(PAN_FRC_A, 4)) return [0, 100];
  if (within(PAN_AZ_A, 4)) return [-180, 180];
  if (off === PAN_BNC || off === XY_DRV) return [0, 100];
  if (off === XY_SKW) return [-50, 50];
  if (off === FRC_AMT || off === FRC_BEND) return [0, 100];
  if (within(DRONE_OPEN_A, 3) || within(DVOL_A, 8) || within(DSND_A, 24)) return [0, 100];
  if (within(DAZ_A, 8)) return [-180, 180];
  if (within(DFRC_A, 8)) return [0, 100];
  if (within(BELL_STK_A, 3) || within(PNO_A, 3)) return [0, 100];
  if (within(PSND_A, 4) || within(PLSND_A, 8)) return [0, 100];
  if (within(MBR_SND_A, 4) || within(MBR_LSND_A, 8)) return [0, 100];
  if (off === MBR_FREQ) return [40, 4000];
  if (off === MBR_SPRD || off === MBR_Q || off === MBR_MIX || off === MBR_DRV) return [0, 100];
  if (off === PRES_MIX || off === PRES_DEC || off === PRES_TONE) return [0, 100];
  if (within(XAMT_A, 3)) return [0, 100];
  return null;
}

const FEL_MULT = [1, 2 / 3, 1.5];

// warm-up length: enough blocks per setup to reach a few steps, enough setups
// for the feature toggles (which cycle at different periods) to mix
const WARM_SETUPS = 60, WARM_BLOCKS = 14, WARM_FRAMES = 32, WARM_MS = 400, NPROGS_W = 14;

// retrigger declick time: the leftover of a cut-off voice fades over ~2ms
const TAIL_SEC = 0.002;

class SuperGnomeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.warming = false;
    this.init();
    this.warmUp();
    this.init();   // forget everything the rehearsal did
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  post(d, xfer) { if (!this.warming) this.port.postMessage(d, xfer); }

  // Rehearse every branch of render() before the first real block. The browser
  // compiles render() for the paths it has seen; meeting a new one mid-song
  // (first fill, first mute, fx switched on) throws that code away and runs
  // several times slower for up to a second, which a phone hears as crackle.
  warmUp() {
    this.warming = true;
    const out = [[new Float32Array(WARM_FRAMES), new Float32Array(WARM_FRAMES)]];
    const mono = [[new Float32Array(WARM_FRAMES)]];
    const sp = [BASS_P, MEL_P, CHD_P];
    const smp = new Float32Array(2000).fill(0.1);
    try {
      for (let v = 0; v < WARM_SETUPS; v++) {
        const m = this.m, odd = v & 1, on = v % 3 !== 0;
        m.fill(0);
        this.numLanes = 4; this.haveState = true;
        for (let l = 0; l < LANES_CAP; l++) {
          m[STEPS_A + l] = 16; m[SPAN_A + l] = 4; m[LMODE_A + l] = odd; m[VEL_A + l] = 100;
          m[GATE_A + l] = v % 4 ? 20 : 0.5; m[LPF_A + l] = l & 1 ? 100 : 50; m[FENV_A + l] = 20;
          m[LRATE_A + l] = 1; m[LSHAPE_A + l] = v % 7; m[VHM_A + l] = 30; m[DFILL_A + l] = 5;
          m[SWG_A + l] = 10; m[DVOL_A + l] = 90; m[DFRC_A + l] = odd * 50; m[DCRP_A + l] = odd * 10;
          m[DSUB_A + l] = m[DNSE_A + l] = m[DCLK_A + l] = m[DSWP_A + l] = 50;
          m[PLSND_A + l] = m[MBR_LSND_A + l] = 50;
          for (let i = 0; i < 16; i++) m[PAT + l * MAX_STEPS + i] = 1 + ((i + v) % 3);
          this.onMessage({ type: 'sample', lane: l, synth: l === 1, data: l === 3 ? null : smp,
            nch: 1 + (l >> 1), sr: 44100, len: l > 1 ? 150 : 1000 });
        }
        for (let i = 0; i < 24; i++) m[DSND_A + i] = 50;
        for (let i = 0; i < 12; i++) m[SND_MTX + i] = 50;
        for (let si = 0; si < NSYN; si++) {
          const o = sp[si];
          m[o] = 48; m[o + 2] = 16; m[o + 3] = 4; m[o + 6] = 100; m[o + 7] = 50; m[o + 8] = v % 4 ? 0.5 : 3;
          m[o + 9] = v % 3 ? 200 : 5; m[o + 12] = v % 4 ? 60 : 100; m[o + 13] = v % 9 ? 40 : 100; m[o + 14] = v % 2 ? 60 : -90;
          m[o + 15] = odd; m[o + 16] = 1; m[o + 17] = 10; m[o + 18] = v % 7; m[o + 19] = odd * 90;
          m[o + 20] = v % 3; m[o + 21] = odd * 30; m[o + 22] = v % NPROGS_W; m[o + 24] = odd;
          m[ENG_A + si] = (v + si) % 7; m[SFILL_A + si] = 5; m[GLC_A + si] = odd * 50;
          m[SPL_EN_A + si] = v % 2 ? 100 : 5; m[SPL_MODE_A + si] = odd; m[PNO_A + si] = 50;
          m[BELL_STK_A + si] = 50; m[DRONE_OPEN_A + si] = 50;
          m[XSRC_A + si] = (v + si) % 5; m[XAMT_A + si] = 50; m[XMODE_A + si] = v % 3;
          m[SPIN_P + si] = odd;
          for (let i = 0; i < 16; i++) {
            m[this.ronOff(si) + i] = 1 + (i & 1); m[this.rdgOff(si) + i] = i % 7;
          }
          this.onMessage({ type: 'ssmp', si, data: v % 5 ? smp : null, sr: 44100, len: 2000 });
        }
        for (let i = 0; i < 4; i++) {
          m[PAN_FRC_A + i] = odd * 50; m[PSND_A + i] = m[MBR_SND_A + i] = 50;
        }
        m[MLFO_A] = m[MLFO_A + 3] = 1; m[MLFO_A + 1] = m[MLFO_A + 4] = 50;
        m[MOD_TGT_A] = XY_DRV; m[MOD_MSK_A] = 3; m[MOD_TGT_A + 1] = XAMT_A; m[MOD_MSK_A + 1] = 1;
        m[MOD_TGT_A + 2] = BASS_P + 12; m[MOD_MSK_A + 2] = odd * 2;
        m[LOCK_A + (v % 3)] = 1; m[GKEY_NOTE] = 48; m[HML_A + (v % 3)] = v % 3;
        m[SOLO_LANE] = v % 5 === 4 ? 1 : 0; m[SOLO_SYN] = v % 10 === 9 ? 1 : 0; m[MUTE_SYN] = v % 5 === 3 ? 1 : 0; m[MUTE_A + 2] = m[MUTE_SYN];
        m[SND_PRE] = odd; m[PHI_TUNE] = m[GLD_TIME] = v % 6 === 5 ? 1 : 0;
        m[WHL_SPIN] = v % 4; m[BPM_WOB] = odd * 30; m[BPM_WRT] = 4; m[BPM_WSH] = v % 7;
        m[FRC_ON] = v % 8 ? 1 : 0; m[FRC_RULE] = v % 3; m[FRC_AMT] = 100; m[FRC_BEND] = 30;
        m[XY_DRV] = odd * 60; m[XY_SKW] = odd * 10;
        m[FX_ON] = m[PRES_ON] = m[MBR_ON] = on ? 1 : 0;
        m[DLY_ON] = v % 7 !== 1 ? 1 : 0; m[AVO_ON] = v % 7 !== 2 ? 1 : 0;
        m[CLD_ON] = v % 5 !== 1 ? 1 : 0;
        if (v % 14 === 1) m[AVO_ON] = 0;
        m[DLY_TIME] = 0.1; m[DLY_FB] = m[DLY_TONE] = m[DLY_WOW] = m[FX_FEED] = 40;
        m[DLY_PITCH] = v % 4 === 1 ? 5 : 0; m[DLY_REV] = v % 8 === 1 ? 1 : 0; m[DLY_GLD] = v % 4 ? v % 3 : 0;
        m[AVO_AMT] = 60; m[AVO_RATE] = 0.05; m[AVO_CRUSH] = odd * 40; m[AVO_MIX] = 50;
        m[CLD_MIX] = m[CLD_DENS] = m[CLD_SPREAD] = m[CLD_REVERB] = 50; m[CLD_REVG] = odd;
        m[PRES_MIX] = m[PRES_DEC] = m[PRES_TONE] = 50;
        m[MBR_FREQ] = 200; m[MBR_SPRD] = m[MBR_Q] = m[MBR_MIX] = m[MBR_DRV] = 50; m[MBR_MODE] = v % 4;
                this.onMessage({ type: 'state', mem: m, numLanes: 4 });
        this.onMessage({ type: 'gains', drum: 0.8, bass: 0.8, mel: 0.8, chd: 0.8, master: 0.8 });
        this.onMessage({ type: 'transport', playing: true, bpm: 240 });
        this.onMessage({ type: 'record', on: v % 3 === 1, stems: odd });
        if (v % 8 === 0) this.onMessage({ type: 'fillNow', level: 2 });
        for (let b = 0; b < WARM_BLOCKS; b++) {
          // hop along the pattern so a step or a fill lands mid-block each time
          this.gBeat = (v * WARM_BLOCKS + b) * (odd ? 0.25 : 0.0625) - 0.001;
          this.wobPh = b & 1 ? 0.99999 : 0.5; this.dSubPh.fill(0.9999);
          this.blBeat.fill(0.99999); this.drVib.fill(0.99999);
          this.glShim.fill(6.2831); this.glShimC.fill(6.2831); this.dlyWow = 6.2831;
          this.render(b === 5 ? mono : out);
        }
        for (let b = 0; b < 4; b++) {                   // no hop: voices run out
          for (let si = 0; si < NSYN; si++) {
            if (b === 1) { this.svStage[si] = 3; this.svHold[si] = 0; this.svEnv[si] = 0.5; }
            if (b === 2) { this.svStage[si] = 2; this.svEnv[si] = 0.0001001; }
          }
          if (b === 2) { this.dEnv.fill(0.0007); this.dNzE.fill(b & v ? 0.0007 : 0.01); }
          this.render(out);
        }
        this.onMessage({ type: 'transport', playing: false, bpm: 240 });
        this.render(out);
        this.onMessage({ type: 'record', on: false });
      }
      // then run it in, so the compiler has finished before the first note
      this.onMessage({ type: 'transport', playing: true, bpm: 120 });
      const t0 = Date.now();
      for (let b = 0; b < 800 && Date.now() - t0 < WARM_MS; b++) this.render(out);
    } catch (e) { /* a rehearsal must never stop the show */ }
    this.warming = false;
  }

  init() {
    this.errSent = false;
    this.m = new Float64Array(MEM);
    this.numLanes = 3;
    this.haveState = false;

    this.playing = false;
    this.bpm = 120;
    this.gBeat = 0;
    this.wobPh = 0;   // tempo-wobble LFO phase
    this.wobCy = 0;   // ...and its cycle count, for S&H / spline / golden
    this.startFade = 1;   // transport-start ramp, kills the click on play

    // part gains: drums, bass, melody, chords + master (0..1)
    this.gPart = [1, 1, 1, 1];
    this.gMaster = 0.8;

    // per-lane sample slots: {data: Float32Array (interleaved), nch, sr, len} | null
    this.samples = new Array(LANES_CAP).fill(null);

    // ---- non-serialized scratch (names follow the JSFX) ----
    const F = n => new Float64Array(n);
    this.vDel = F(LANES_CAP); this.vPos = F(LANES_CAP); this.vOn = F(LANES_CAP);
    this.vGain = F(LANES_CAP); this.vRt = F(LANES_CAP);
    // synth drum voice (lanes set to SYN): amp env, noise env, body/sub phase,
    // per-hit decay coefs + control amounts, base freq
    this.dEnv = F(LANES_CAP); this.dNzE = F(LANES_CAP);
    this.dPh = F(LANES_CAP); this.dSubPh = F(LANES_CAP);
    this.dDecC = F(LANES_CAP); this.dNzDecC = F(LANES_CAP); this.dF0 = F(LANES_CAP);
    this.dNseA = F(LANES_CAP); this.dSwpA = F(LANES_CAP);
    this.dSubA = F(LANES_CAP); this.dClkA = F(LANES_CAP);
    // splice sampler: per-synth sample + play positions (0 bass, 1 melody,
    // 2..7 the chord voices)
    this.spl = [null, null, null];
    this.spPos = F(8);
    this.modSaves = [];   // [off, baseValue, ...] restored after each block
    // 3D space per part: back-of-head lowpass state, force physics
    // (angular velocity + accumulated offset), energy follower
    // 3D-space ENTITIES: 0..7 = drum lanes, 8..10 = bass/melody/chords —
    // every drum lane is its own marble now
    this.NENT = LANES_CAP + 3;
    this.emTmp = F(this.NENT); this.pLp = F(this.NENT);
    this.azVel = F(this.NENT); this.azOff = F(this.NENT);
    this.pEner = F(this.NENT); this.pEnerPrev = F(this.NENT);
    this.panGL = F(this.NENT); this.panGR = F(this.NENT);
    this.panSL = F(this.NENT); this.panSR = F(this.NENT);   // slewed gains
    this.panK = F(this.NENT); this.panBack = F(this.NENT);
    this.azE = F(this.NENT);               // effective azimuths (for the dome)
    this.scopeBuf = new Float32Array(512); // bass waveform tap for the XY scope
    this.scopeW = 0;
    this.xyDc = 0;                         // DC tracker for the XY waveshaper
    this.dlyLenS = 0;                      // smoothed delay length in samples
    // 4-band resonator: one state-variable filter per band, plus a slow
    // envelope per band (the multiply modes normalise by it) and output DC
    this.mbLo = F(4); this.mbBp = F(4);
    this.mbEnv = F(4); this.mbBnd = F(4); this.mbNrm = F(4); this.mbCoef = F(4);
    this.mbDcL = 0; this.mbDcR = 0;
    this.spSt = F(NSYN); this.spEnWin = F(NSYN);
    this.spFix = F(NSYN); this.spTrk = F(NSYN);
    this.fltLo = F(LANES_CAP); this.fltBp = F(LANES_CAP);
    this.fltLo2 = F(LANES_CAP); this.fltBp2 = F(LANES_CAP);
    this.fltF = F(LANES_CAP); this.fenv = F(LANES_CAP);
    this.shc = F(16); this.shv = F(16); this.shn = F(16);

    // declick: last raw output per voice, and the decaying offset that hides
    // the step when a retrigger cuts a sounding voice short
    this.vLast = F(LANES_CAP); this.vLast2 = F(LANES_CAP);
    this.vTail = F(LANES_CAP); this.vTail2 = F(LANES_CAP);
    this.svLast = F(NSYN); this.svTail = F(NSYN); this.svTrig = F(NSYN);
    // smoothed part gains (faders, mutes, solos) so a change never steps
    this.gLane = F(LANES_CAP); this.gSyn = F(NSYN); this.gPre = F(NSYN); this.xSelf = F(NSYN);
    this.drAmp = F(NSYN * 11); this.drCnt = new Int32Array(NSYN);

    this.svDel = F(NSYN); this.svNfreq = F(NSYN); this.svNgain = F(NSYN);
    this.svFreq = F(NSYN); this.svGain = F(NSYN); this.svStage = F(NSYN);
    this.svEnv = F(NSYN); this.svPh = F(NSYN); this.svPhs = F(NSYN);
    this.svLo = F(NSYN); this.svBp = F(NSYN); this.svAtk = F(NSYN);
    this.svDcm = F(NSYN); this.svCt = F(NSYN); this.svEa = F(NSYN);
    this.svDmp = F(NSYN); this.svFon = F(NSYN); this.svWv = F(NSYN);
    this.svGcoef = F(NSYN); this.svHold = F(NSYN); this.svTfreq = F(NSYN);
    this.ch4Freq = F(4); this.ch4Tfreq = F(4); this.ch4Nfreq = F(4);
    this.ch4Ph = F(4); this.chNv = 0;
    this.vlCents = F(4); this.vlHave = 0;

    // sounding pitch classes for the UI's pitch wheel (-1 = nothing yet)
    this.gsndB = -1; this.gsndM = -1; this.gsndC = F(4); this.gsndCn = 0;
    // fractal-fill arrangement: cached L-system level array + its config
    this.frLev = [0]; this.frRule = -1; this.frDepth = -1;
    // drone engine: slow throat-wobble phase + slewed harmonic seat per synth
    this.drVib = F(NSYN); this.drHsel = F(NSYN).fill(4);
    // BELL: 6 voice banks x 8 partials (phase, amp, per-partial decay coef)
    // + a strike-noise env and a slow warble phase per bank
    this.blPh = F(48); this.blAmp = F(48); this.blDec = F(48).fill(0.999);
    this.blNz = F(6); this.blNzD = F(6).fill(0.999); this.blBeat = F(6);
    this.blF = F(48);                       // per-partial frequency
    // PIANO: previous frame's summed voice output per synth (pedal coupling)
    this.pnoPrev = F(NSYN); this.pnoDc = F(NSYN); this.blDsc = F(NSYN).fill(1);
    // piano-string RESONATOR bus: 12 tuned comb strings, own ring buffer
    this.PR_N = 12; this.PR_MAX = 4096;
    this.prBuf = new Float64Array(this.PR_N * this.PR_MAX);
    this.prPos = new Int32Array(this.PR_N);
    this.prLen = new Int32Array(this.PR_N).fill(512);
    this.prLo = F(this.PR_N); this.prDc = 0; this.prIn = 0;
    // cross-routing: last frame's source values + envelope followers
    this.xSrc = F(5); this.xEnv = F(5);
    // branch-click one-shot: force this fill level until the beat passes
    this.fillForce = -1; this.fillForceUntil = 0;
    // per-lane sample gate (GATE truncates sample playback) + age counters
    this.vGateLen = F(LANES_CAP); this.vAge = F(LANES_CAP);

    // ---- engine state ----
    // plucked-string (Karplus-Strong) delay lines. Voice slots: bass=0,
    // melody=1, chord voices 0..3 -> 2..5. Each up to KS_MAX samples.
    this.KS_SLOTS = 6; this.KS_MAX = 2048;
    this.ksBuf = new Float64Array(this.KS_SLOTS * this.KS_MAX);
    this.ksLen = F(this.KS_SLOTS); this.ksPos = F(this.KS_SLOTS);
    this.ksActive = F(this.KS_SLOTS);
    // blown-glass shimmer LFO phase + onset breath env, per synth
    this.glShim = F(NSYN); this.glBreath = F(NSYN);
    this.glShimC = F(4); this.glBreathC = F(4); // per chord voice
    // per-synth engine coefficients, refreshed each block
    this.svEng = F(NSYN); this.ksDecay = F(NSYN);
    this.ksBright = F(NSYN); this.glMix = F(NSYN);
    // glass per-partial emphasis (5 partials x 3 synths), 1 = flat/off
    this.glEmph = new Float64Array(NSYN * 5).fill(1);

    // ---- FX rack state ----
    this.FX_DLY_MAX = 96000; // ~2s at 48k
    this.dlyL = new Float64Array(this.FX_DLY_MAX);
    this.dlyR = new Float64Array(this.FX_DLY_MAX);
    this.dlyW = 0; this.dlyLoL = 0; this.dlyLoR = 0; this.dlyWow = 0;
    this.AVO_MAX = 16384;
    this.avoL = new Float64Array(this.AVO_MAX);
    this.avoR = new Float64Array(this.AVO_MAX);
    this.avoFrzL = new Float64Array(this.AVO_MAX);
    this.avoFrzR = new Float64Array(this.AVO_MAX);
    this.avoW = 0; this.avoSlice = -1; this.avoStut = 0; this.avoLen = 1;
    this.avoRd = 0; this.avoHoldL = 0; this.avoHoldR = 0; this.avoHoldCnt = 0;
    // delay pitch shifter (two-grain resampler over the delay taps)
    this.dlyGrain = 0;
    // Clouds granular reverb: circular buffer + a pool of grains
    this.CLD_MAX = 96000;               // ~2s at 48k
    this.cldL = new Float64Array(this.CLD_MAX);
    this.cldR = new Float64Array(this.CLD_MAX);
    this.cldW = 0; this.cldSpawn = 0;
    this.CLD_GRAINS = 24;
    this.gPos = new Float64Array(this.CLD_GRAINS);   // fractional read pos
    this.gAge = new Float64Array(this.CLD_GRAINS);
    this.gLen = new Float64Array(this.CLD_GRAINS);
    this.gRate = new Float64Array(this.CLD_GRAINS);
    this.gPan = new Float64Array(this.CLD_GRAINS);
    this.gOn = new Float64Array(this.CLD_GRAINS);
    this.cldFbL = 0; this.cldFbR = 0;

    // ---- recording: stream the master output to the main thread as PCM ----
    this.rec = false; this.REC_CHUNK = 4096;
    this.recBufL = new Float32Array(this.REC_CHUNK);
    this.recBufR = new Float32Array(this.REC_CHUNK);
    // stems: drums / bass / melody / chords / fx, interleaved L,R per stem.
    // The four instrument stems are tapped after panning; the fx stem is
    // whatever the master has that they do not, so it needs no tapping at all
    // and can never drift out of sync with the rack.
    this.STEMS = 5;
    this.recStems = false;
    this.stemBuf = [];
    for (let i = 0; i < this.STEMS * 2; i++)
      this.stemBuf.push(new Float32Array(this.REC_CHUNK));
    this.recPos = 0;

    this.tickN = 0;
    this.decaying = [this.pLp, this.fltLo, this.fltBp, this.fltLo2, this.fltBp2,
      this.svLo, this.svBp, this.vTail, this.vTail2, this.svTail, this.xEnv,
      this.mbLo, this.mbBp, this.mbEnv, this.prLo];
  }

  onMessage(d) {
    if (d.type === 'state') {
      this.m.set(d.mem);
      this.numLanes = d.numLanes;
      this.haveState = true;
    } else if (d.type === 'transport') {
      if (d.playing && !this.playing) {
        this.gBeat = 0; // phase-locked to beat 0, like the plugin in REAPER
        this.startFade = 0;   // ramp up over ~15ms instead of slamming on
        this.vlHave = 0;
        for (let s = 0; s < this.KS_SLOTS; s++) this.ksActive[s] = 0;
      }
      if (!d.playing && this.playing) {
        // release: un-latch held voices so tails ring out instead of droning
        for (let si = 0; si < NSYN; si++) {
          if (this.svStage[si] === 3) this.svStage[si] = 2;
          this.svHold[si] = 0; this.svDel[si] = 0;
        }
      }
      this.playing = d.playing;
      if (d.bpm) this.bpm = d.bpm;
    } else if (d.type === 'gains') {
      this.gPart = [d.drum, d.bass, d.mel, d.chd];
      this.gMaster = d.master;
    } else if (d.type === 'ping') {
      this.post({
        type: 'pong', haveState: this.haveState, playing: this.playing,
        bpm: this.bpm, gBeat: this.gBeat, numLanes: this.numLanes,
        samples: this.samples.map(s => s ? s.len : null),
        pat0: Array.from(this.m.slice(0, 16)),
      });
    } else if (d.type === 'sample') {
      this.samples[d.lane] = d.synth ? { synth: true }
        : d.data ? { data: d.data, nch: d.nch, sr: d.sr, len: d.len } : null;
      this.vOn[d.lane] = 0;
      this.vPos[d.lane] = 0;
    } else if (d.type === 'ssmp') {
      // per-synth splice sample (mono)
      this.spl[d.si] = d.data ? { data: d.data, sr: d.sr, len: d.len } : null;
    } else if (d.type === 'record') {
      if (d.on) { this.rec = true; this.recPos = 0; this.recStems = !!d.stems; }
      else { this.rec = false; this.flushRec(true); }
    } else if (d.type === 'fillNow') {
      // a tree branch was clicked: force that fill level for the next bars
      this.fillForce = Math.max(1, Math.min(3, d.level | 0));
      this.fillForceUntil = this.gBeat + 4;
    } else if (d.type === 'flick') {
      // a dome marble was thrown: impart angular velocity (deg per block)
      const p = d.part | 0;
      if (p >= 0 && p < this.NENT)
        this.azVel[p] += Math.max(-25, Math.min(25, d.vel || 0));
    }
  }

  // ship the captured PCM so far to the main thread; done => recording ended
  flushRec(done) {
    if (this.recPos > 0) {
      const l = this.recBufL.slice(0, this.recPos);
      const r = this.recBufR.slice(0, this.recPos);
      const xfer = [l.buffer, r.buffer];
      let st = null;
      if (this.recStems) {
        st = this.stemBuf.map(b2 => b2.slice(0, this.recPos));
        for (const b2 of st) xfer.push(b2.buffer);
      }
      this.post({ type: 'rec', l, r, st }, xfer);
      this.recPos = 0;
    }
    if (done) this.post({ type: 'recdone', sr: sampleRate, stems: this.recStems });
  }

  sget(si, k) {
    const m = this.m;
    if (k === 25) return m[SSW_A + si];
    if (k === 26) return m[SND_A + si];
    if (k === 27) return m[SFL_A + si];
    return m[(si === 0 ? BASS_P : si === 1 ? MEL_P : CHD_P) + k];
  }
  ronOff(si) { return si === 0 ? BASS_ON : si === 1 ? MEL2_ON : CHD_ON; }
  rdgOff(si) { return si === 0 ? BASS_DEG : si === 1 ? MEL2_DEG : CHD_DEG; }

  // ---- master key resolution ----
  effScale(si) { return this.m[LOCK_A + si] ? this.m[GKEY_SCALE] : this.sget(si, 1); }
  effBase(si) {
    if (this.m[LOCK_A + si]) {
      const gb = this.m[GKEY_NOTE];
      return gb + 12 * Math.floor((this.sget(si, 0) - gb) / 12 + 0.5);
    }
    return this.sget(si, 0);
  }
  effProg(si) { return this.m[LOCK_A + si] ? this.m[GKEY_PROG] : this.sget(si, 22); }
  effSpd(si) {
    if (this.m[LOCK_A + si]) {
      const h = this.m[HML_A + si];
      return this.m[GKEY_SPD] * (h === 0 ? 2 : h === 2 ? 0.5 : 1);
    }
    return this.sget(si, 23);
  }

  // fire a drum lane's voice at sample offset `ofs` with velocity `vel`
  // (0..127). Shared by the main scan and the fractal-fill overlay.
  // gateSamp (optional): truncate sample playback after this many output
  // samples (short fade) — GATE finally shapes sample length, not just SYN.
  fireDrum(l, ofs, vel, gateSamp) {
    const m = this.m, s = this.samples[l];
    if (!s) return;
    this.vDel[l] = ofs; this.vPos[l] = 0;   // vOn 1 = pending onset, 2 = sounding
    if (!s.synth && s.len) this.vPos[l] = Math.floor(m[DCRP_A + l] / 100 * s.len * 0.95);
    this.vOn[l] = 1; this.vGain[l] = vel / 127; this.fenv[l] = 1;
    this.vGateLen[l] = gateSamp || 0; this.vAge[l] = 0;
    if (s.synth) {
      this.dEnv[l] = 1; this.dNzE[l] = 1; this.dPh[l] = 0; this.dSubPh[l] = 0;
      const tau = 0.02 + m[GATE_A + l] / 200 * 0.6;
      this.dDecC[l] = Math.exp(-1 / (tau * sampleRate));
      this.dNzDecC[l] = Math.exp(-1 / (0.03 * sampleRate));
      this.dF0[l] = 55 * Math.pow(2, m[PIT_A + l] / 12);
      this.dNseA[l] = m[DNSE_A + l] / 100; this.dSwpA[l] = m[DSWP_A + l] / 100;
      this.dSubA[l] = m[DSUB_A + l] / 100; this.dClkA[l] = m[DCLK_A + l] / 100;
    }
  }

  // ---- fractal fills ----
  // An L-system arrangement (FRC_RULE/DEPTH) yields a fill LEVEL per loop of
  // each part. A level > 0 sprays a self-similar fill into the tail of that
  // loop: the loop's own active steps, compressed and repeated (each repeat
  // transposed up a scale step for pitched parts = the tree's branches), so
  // the fill riffs on what's already there at a smaller time scale. FRC_AMT
  // ("fractality") scales how much of the loop fills and how many branches.
  emitFills(blkStart, blkEnd, spb, nframes, toOfs) {
    const m = this.m;
    const forcing = this.fillForce > 0 && blkStart < this.fillForceUntil;
    if (this.fillForce > 0 && blkStart >= this.fillForceUntil) this.fillForce = -1;
    if (!m[FRC_ON] && !forcing) return;
    const rule = m[FRC_RULE] | 0;
    if (rule !== this.frRule || FR_DEPTH_FIXED !== this.frDepth) {
      this.frLev = fractalLevels(rule, FR_DEPTH_FIXED);
      this.frRule = rule; this.frDepth = FR_DEPTH_FIXED;
    }
    const lev = this.frLev, llen = lev.length;
    const amt = forcing ? Math.max(0.6, m[FRC_AMT] / 100) : m[FRC_AMT] / 100;
    const bend = m[FRC_BEND] / 100;
    if (amt <= 0.001) return;

    // per-part fill: the L-system picks WHEN (level L per loop of the part),
    // the part's DENSITY D (0..7) picks HOW MUCH. F = strength 0..~3:
    //   D1 -> one soft extra hit at normal step rate (a tiny tail variation)
    //   D7 -> up to 4x subdivision and a long crescendo run (radical flurry)
    // Hits walk the part's own active steps in order (self-similar), rising
    // a scale degree per motif cycle; BEND swings every 2nd sub-slot.
    // Loop windows overlapping this block. Normally every loop is the pattern's
    // full span; under the golden meter the loop grows 1,1,2,3,5,8,13,21 steps,
    // so the fill lands at the end of whatever the current loop happens to be.
    const loopWins = (steps, stepdur) => {
      const w = [];
      if (m[GLD_TIME]) {
        let n0 = Math.floor(blkStart / stepdur);
        n0 -= goldLoop(n0).local;                 // back up to this loop's step 0
        while (n0 * stepdur < blkEnd) {
          const g = goldLoop(n0);
          w.push({ start: n0 * stepdur, len: GM_STEPS[g.i] * stepdur, k: g.pass });
          n0 += GM_STEPS[g.i];
        }
      } else {
        const lb = steps * stepdur;
        for (let k = Math.floor(blkStart / lb); k <= Math.floor(blkEnd / lb); k++)
          w.push({ start: k * lb, len: lb, k });
      }
      return w;
    };
    const fillPart = (D, steps, stepdur, active, fire) => {
      if (!D || steps <= 0 || stepdur <= 0 || !active.length) return;
      for (const win of loopWins(steps, stepdur)) {
        const k = win.k, loopBeats = win.len;
        const L = forcing ? this.fillForce : lev[((k % llen) + llen) % llen];
        const F = L * amt * (0.25 + D * 0.18);
        if (F < 0.1) continue;
        const div = 1 + Math.min(3, Math.floor(F));
        const nH = Math.min(10, Math.max(1, Math.round(F * 3.2)));
        const subdur = stepdur / div;
        if (nH * subdur >= loopBeats) continue;   // fill can't eat the loop
        // level >= 2 also drops a half-size run landing at the loop's middle
        const runs = L >= 2 ? [[1, nH], [0.5, Math.max(1, nH >> 1)]] : [[1, nH]];
        for (const [endFrac, cnt] of runs) {
          for (let h = 0; h < cnt; h++) {
            let tb = win.start + endFrac * loopBeats - (cnt - h) * subdur;
            if (h & 1) tb += subdur * 0.4 * bend;   // bent trees swing
            if (tb < blkStart || tb >= blkEnd) continue;
            const ofs = toOfs(tb);
            const src = active[h % active.length];
            const cyc = Math.floor(h / active.length); // motif cycle = branch up
            const velScale = 0.5 + 0.5 * (cnt < 2 ? 1 : h / (cnt - 1));
            fire(ofs, src, cyc, subdur, velScale);
          }
        }
      }
    };

    // drums: each lane fills from its own hits at its own density
    for (let l = 0; l < this.numLanes; l++) {
      const D = m[DFILL_A + l] | 0;
      if (!D || m[MUTE_A + l] || !this.samples[l]) continue;
      const steps = m[STEPS_A + l];
      const stepdur = m[LMODE_A + l] ? m[SPAN_A + l] / 16 : m[SPAN_A + l] / steps;
      const active = [];
      for (let i = 0; i < steps; i++) if (m[PAT + l * MAX_STEPS + i]) active.push({ p: i / steps });
      const vel = m[VEL_A + l];
      fillPart(D, steps, stepdur, active, (ofs, st, cyc, subdur, vs) =>
        this.fireDrum(l, ofs, Math.max(1, vel * vs * 0.9), subdur * spb * 0.9));
    }
    // pitched parts: replay the loop's degrees, each motif cycle a step up
    for (let si = 0; si < NSYN; si++) {
      const D = m[SFILL_A + si] | 0;
      const sp = si === 0 ? BASS_P : si === 1 ? MEL_P : CHD_P;
      if (!D || m[sp + 11]) continue;
      const ron = this.ronOff(si), rdg = this.rdgOff(si);
      const escale = this.effScale(si), ebase = this.effBase(si);
      const nst = m[sp + 2];
      const stepdur = (m[sp + 15] ? m[sp + 3] / 16 : m[sp + 3] / nst) * FEL_MULT[m[SFL_A + si]];
      const active = [];
      for (let i = 0; i < nst; i++) if (m[ron + i]) active.push({ p: i / nst, dg: m[rdg + i] });
      const gain = m[sp + 6] / 127 * 0.3 * 0.85;   // fills a touch softer
      fillPart(D, nst, stepdur, active, (ofs, st, cyc, subdur, vs) => {
        const hold = Math.floor(subdur * spb * 0.5);
        if (si < 2) {
          const cents = degCents(st.dg + cyc, escale);
          this.svNfreq[si] = Math.max(8, Math.min(12000,
            440 * Math.pow(2, (ebase - 69) / 12 + cents / 1200)));
          this.svNgain[si] = gain * vs; this.svDel[si] = ofs + 1; this.svHold[si] = hold;
        } else {
          // chord fill = a fast restrike of the current voicing (a stutter)
          this.svNgain[2] = gain * vs; this.svDel[2] = ofs + 1; this.svHold[2] = hold;
        }
      });
    }
  }

  // beat-synced LFO, phase-locked to beat 0. si = S&H state slot.
  lfoVal(rt, shp, si) {
    const phv = this.gBeat / Math.max(0.25, rt);
    return this.shapeAt(Math.floor(phv), phv - Math.floor(phv), shp, si);
  }
  // one LFO cycle's worth of shape, given the cycle index and phase. Split out
  // of lfoVal so the tempo wobble can drive it from its OWN phase — the wobble
  // must not read gBeat, which advances at the wobbled rate it is producing.
  shapeAt(cy, fr, shp, si) {
    if (shp === 3) {
      if (cy !== this.shc[si]) { this.shc[si] = cy; this.shv[si] = Math.random() * 2 - 1; }
      return this.shv[si];
    }
    if (shp === 5) {
      // spline drift: S&H targets, cosine-slewed — smooth wandering, no steps
      if (cy !== this.shc[si]) {
        this.shc[si] = cy;
        this.shv[si] = this.shn[si];
        this.shn[si] = Math.random() * 2 - 1;
      }
      const t = (1 - Math.cos(Math.PI * fr)) * 0.5;
      return this.shv[si] + (this.shn[si] - this.shv[si]) * t;
    }
    if (shp === 6) {
      // golden rise: an exponential staircase whose treads grow by x phi —
      // on a filter it opens 200, 324, 524, 848, 1372... then wraps
      const k = Math.min(6, Math.floor(fr * 7));
      const v = (Math.pow(PHI, k) - 1) / (Math.pow(PHI, 7) - 1);
      return v * 2 - 1;
    }
    if (shp === 0) return Math.sin(2 * Math.PI * fr);
    if (shp === 1) return 1 - 4 * Math.abs(fr - 0.5);
    if (shp === 4) return 2 * fr - 1;   // saw up (inverse of the default saw)
    return 1 - 2 * fr;                  // saw down
  }

  // pluck a Karplus-Strong string: fill its delay line with a noise burst
  exciteString(slot, freq) {
    let len = Math.round(sampleRate / Math.max(1, freq));
    if (len < 2) len = 2;
    if (len > this.KS_MAX - 1) len = this.KS_MAX - 1;
    const base = slot * this.KS_MAX;
    for (let i = 0; i < len; i++) this.ksBuf[base + i] = Math.random() * 2 - 1;
    this.ksLen[slot] = len;
    this.ksPos[slot] = 0;
    this.ksActive[slot] = 1;
  }

  // fractional, wrapped read from a circular buffer
  frd(buf, pos, size) {
    pos = ((pos % size) + size) % size;
    const i = pos | 0, fr = pos - i, j = i + 1 < size ? i + 1 : 0;
    return buf[i] + (buf[j] - buf[i]) * fr;
  }

  // one sample of a Karplus-Strong string. bright: loop-filter blend
  // (0.5 = dark/heavy averaging, ~0.05 = bright). decay: loop sustain (<1).
  ksStep(slot, decay, bright, inj) {
    if (!this.ksActive[slot]) return 0;
    const base = slot * this.KS_MAX, len = this.ksLen[slot], pos = this.ksPos[slot];
    const cur = this.ksBuf[base + pos];
    const nxt = this.ksBuf[base + (pos + 1 < len ? pos + 1 : 0)];
    this.ksBuf[base + pos] = (cur + bright * (nxt - cur)) * decay + (inj || 0);
    this.ksPos[slot] = pos + 1 < len ? pos + 1 : 0;
    return cur;
  }

  // one sample of a throat-song drone: a steady fundamental plus an overtone
  // that climbs the harmonic series with "mouth openness" (closed = low
  // harmonics, open = high), like sygyt overtone singing. The emphasis is a
  // narrow gaussian over harmonics 2..10, morphing smoothly between them, so
  // an LFO on OPEN sweeps the singing formant. si indexes the vibrato slot.
  // Golden Shepard pad: partials stacked x phi (not x2), a gaussian loudness
  // window in log-frequency, and a slow upward drift that wraps every phi-step
  // (833c). Because a phi-ladder maps onto itself under x phi, the wrap is
  // near-seamless: an endlessly unfolding harmonic cloud, not a clean loop.
  // bank = phase-bank base (x6), rise = cents of accumulated drift.
  // Strike a bell/gong. Register decides the character automatically: low
  // notes ring for many seconds with a heavy hum + prime (church bell, gong),
  // high notes decay fast and clangy with a noisy attack (kettle, hand bell).
  // stk = mallet hardness (brightness + attack noise); dec = ring-length scale.
  bellStrike(bank, f0, stk, decScale) {
    const b = bank * 8, sr = sampleRate;
    // 0 at ~55Hz (gong end), 1 at ~880Hz (kettle end)
    const reg = Math.max(0, Math.min(1, Math.log2(Math.max(20, f0) / 55) / 4));
    const bright = 0.2 + stk / 100 * 0.8;
    const tau0 = (0.5 + (1 - reg) * 7.5) * decScale;      // seconds of ring
    // the gaussian window rides up the partials with mallet hardness + register
    const centre = 1.1 + bright * 2.8 + reg * 1.4, wide = 2.2 + (1 - reg) * 2.2;
    let norm = 0;
    for (let k = 0; k < 8; k++) {
      const ratio = BELL_R[k], f = f0 * ratio;
      const d = k - centre;
      let amp = Math.exp(-d * d / wide);
      // the bottom partials stay solid so low bells feel massive, not airy
      if (k <= 1) amp = Math.max(amp, 1 - reg * 0.35);
      if (k === 2) amp = Math.max(amp, (1 - reg) * 0.5);
      if (f > sr * 0.45 || f < 15) amp = 0;
      this.blF[b + k] = f;
      this.blAmp[b + k] = amp;
      // higher partials always die first — the core bell cue
      const tau = Math.max(0.02, tau0 / Math.pow(ratio, 0.8));
      this.blDec[b + k] = Math.exp(-1 / (tau * sr));
      this.blPh[b + k] = k < 2 ? 0 : Math.random();
      norm += amp;
    }
    if (norm > 0.001) for (let k = 0; k < 8; k++) this.blAmp[b + k] /= norm;
    // the strike itself: a short noise chirp, brighter/louder on small bells
    this.blNz[bank] = (0.25 + stk / 100 * 0.75) * (0.35 + reg * 0.9);
    this.blNzD[bank] = Math.exp(-1 / ((0.004 + (1 - reg) * 0.03) * sr));
  }

  bellVoice(bank) {
    const TAU = 2 * Math.PI, b = bank * 8, sr = sampleRate;
    this.blBeat[bank] += 0.7 / sr;
    if (this.blBeat[bank] > 1) this.blBeat[bank] -= 1;
    const beat = TAU * this.blBeat[bank];
    let s = 0;
    for (let k = 0; k < 8; k++) {
      const a = this.blAmp[b + k];
      if (a < 1e-5) continue;
      this.blPh[b + k] += this.blF[b + k] / sr;
      if (this.blPh[b + k] >= 1) this.blPh[b + k] -= 1;
      // every partial warbles at its own rate: real bells shimmer and beat
      const warb = 1 + 0.14 * Math.sin(beat * (1 + k * 0.37) + k);
      s += a * warb * Math.sin(TAU * this.blPh[b + k]);
      this.blAmp[b + k] = a * this.blDec[b + k];
    }
    if (this.blNz[bank] > 1e-4) {
      s += (Math.random() * 2 - 1) * this.blNz[bank] * 0.5;
      this.blNz[bank] *= this.blNzD[bank];
    }
    return s * 2.2;
  }

  // wav (0..100) shapes the drone body like the classic osc: 0 = near-pure
  // fundamental + formant, 50 = tri-ish (1/h^2 partials), 100 = saw-ish (1/h)
  droneVoice(si, ph, open, wav) {
    const TAU = 2 * Math.PI;
    this.drVib[si] += 0.9 / sampleRate;
    if (this.drVib[si] > 1) this.drVib[si] -= 1;
    const tgt = 1.6 + open / 100 * 8.2 + Math.sin(TAU * this.drVib[si]) * 0.18;
    // slew the singing formant per-sample so LFO block-steps can't zipper
    this.drHsel[si] += (tgt - this.drHsel[si]) * 0.0008;
    const hSel = this.drHsel[si];
    const body = 0.04 + wav / 100 * 0.42;
    const roll = wav < 50 ? 2.4 - wav / 50 * 0.7 : 1.7 - (wav - 50) / 50 * 0.7;
    // harmonic levels move slowly: refresh them every 16 calls, not every
    // sample, and walk the harmonics with the sine recurrence
    // sin(hx) = 2cos(x)sin((h-1)x) - sin((h-2)x) instead of ten sines
    const A = this.drAmp, b = si * 11;
    if (--this.drCnt[si] <= 0) {
      this.drCnt[si] = 16;
      for (let h = 2; h <= 10; h++) {
        const d = h - hSel;
        A[b + h] = body / Math.pow(h, roll) + 1.9 * Math.exp(-d * d / 0.7) * 0.32;
      }
    }
    const x = TAU * ph, c2 = 2 * Math.cos(x);
    let s1 = Math.sin(x), s0 = 0, s = s1;             // the root drone
    for (let h = 2; h <= 10; h++) {
      const sh = c2 * s1 - s0;
      s += A[b + h] * sh;
      s0 = s1; s1 = sh;
    }
    return s * 0.42;
  }

  // one sample of a blown-glass voice: stretched partials + a slow shimmer on
  // the upper ones + a decaying breath-noise onset. chord = per-voice state.
  glassVoice(si, ph, mix, chord, vv) {
    const TAU = 2 * Math.PI;
    let sh, br;
    if (chord) {
      this.glShimC[vv] += 4.6 / sampleRate;
      if (this.glShimC[vv] > TAU) this.glShimC[vv] -= TAU;
      sh = 0.5 + 0.5 * Math.sin(this.glShimC[vv]);
      br = this.glBreathC[vv];
    } else {
      this.glShim[si] += 4.398 / sampleRate;
      if (this.glShim[si] > TAU) this.glShim[si] -= TAU;
      sh = 0.5 + 0.5 * Math.sin(this.glShim[si]);
      br = this.glBreath[si];
    }
    const E = this.glEmph, b = si * 5;
    let s = E[b] * Math.sin(TAU * ph)
      + E[b + 1] * 0.5 * Math.sin(TAU * ph * 2)
      + E[b + 2] * mix * 0.32 * (0.4 + 0.6 * sh) * Math.sin(TAU * ph * 3.01)
      + E[b + 3] * mix * 0.22 * Math.sin(TAU * ph * 4.18)
      + E[b + 4] * mix * 0.13 * (0.6 + 0.4 * sh) * Math.sin(TAU * ph * 5.43);
    if (br > 0.0001) {
      s += (Math.random() * 2 - 1) * br * 0.5;
      if (chord) this.glBreathC[vv] = br * 0.9990; else this.glBreath[si] = br * 0.9990;
    }
    return s * 0.5;
  }

  // a synth with no splice sample of its own borrows another part's, so
  // switching an engine to SPL always sounds once ANY sample is loaded
  effSpl(si) { return this.spl[si] || this.spl[0] || this.spl[1] || this.spl[2]; }

  // splice sampler: one voice reading the synth's cropped sample. TRK mode
  // repitches from the voice's live frequency (C4 plays the file as-is), FIX
  // plays at the file's own pitch shifted by TUNE. The crop window loops, so
  // HOLD/LATCH envelopes can sustain past the sample's end.
  spliceStep(si, vix, freq) {
    const s = this.effSpl(si);
    if (!s) return 0;
    const rate = this.spTrk[si]
      ? (freq / 261.6256) * (s.sr / sampleRate)
      : this.spFix[si];
    let p = this.spPos[vix];
    const st = this.spSt[si], en = this.spEnWin[si];
    if (p < st || p >= s.len) p = st;
    const ip = Math.floor(p), fr = p - ip;
    const d = s.data;
    const v = d[ip] + ((ip + 1 < s.len ? d[ip + 1] : 0) - d[ip]) * fr;
    p += rate;
    if (p >= en) p = st + (p - en) % Math.max(1, en - st);
    this.spPos[vix] = p;
    return v;
  }

  process(inputs, outputs) {
    // a throw here kills the node silently; report the first one to the UI
    try { return this.render(outputs); }
    catch (e) {
      if (!this.errSent) {
        this.errSent = true;
        this.post({ type: 'err', msg: String((e && e.stack) || e) });
      }
      return true;
    }
  }

  render(outputs) {
    // tolerate a mono output bus (some hosts / offline contexts hand us one)
    const outL = outputs[0][0], outR = outputs[0][1] || outputs[0][0];
    const nframes = outL.length;
    if (!this.haveState) return true;

    const m = this.m, srate = sampleRate;

    // ---- mod LFOs: overwrite each assigned target with its modulated value
    // for this block (swing = ±depth/2 of the target's range), remembering
    // the base values; they're restored at the end of render so the UI's
    // state pushes stay the source of truth.
    this.modSaves.length = 0;
    for (let k = 0; k < MOD_SLOTS; k++) {
      const t = m[MOD_TGT_A + k], msk = m[MOD_MSK_A + k];
      if (!t || !msk) continue;
      const r = modRange(t);
      if (!r) continue;
      let lv = 0;
      if (msk & 1) lv += this.lfoVal(Math.max(0.25, m[MLFO_A]), m[MLFO_A + 2], 12) * m[MLFO_A + 1] / 100;
      if (msk & 2) lv += this.lfoVal(Math.max(0.25, m[MLFO_A + 3]), m[MLFO_A + 5], 13) * m[MLFO_A + 4] / 100;
      const base = m[t];
      this.modSaves.push(t, base);
      let v = base + lv * 0.5 * (r[1] - r[0]);
      if (v < r[0]) v = r[0]; else if (v > r[1]) v = r[1];
      m[t] = v;
    }

    // A bad bpm poisons every downstream time, so pin it to something sane
    // before anything reads it.
    if (!(this.bpm > 0) || !isFinite(this.bpm)) this.bpm = 120;
    this.bpm = Math.max(20, Math.min(400, this.bpm));
    // tempo wobble: a slow sine breathes the effective bpm up and down
    // (depth up to ±12%, period in beats). The phase advances off the BASE
    // tempo, not the wobbled one — feeding effBpm back into its own phase made
    // the wobble self-referential, so a single non-finite value latched forever.
    let effBpm = this.bpm;
    if (m[BPM_WOB] > 0) {
      this.wobPh = sane(this.wobPh)
        + (nframes / (srate * 60 / this.bpm)) / Math.max(4, m[BPM_WRT]);
      if (this.wobPh >= 1) { this.wobPh -= 1; this.wobCy++; }
      // a real player's push and drag is not a tidy sine: S&H lurches, the saws
      // ramp and snap back, spline wanders, golden steps out by phi
      const wv = this.shapeAt(this.wobCy, this.wobPh, m[BPM_WSH] | 0, 14);
      effBpm = this.bpm * (1 + m[BPM_WOB] / 100 * 0.12 * sane(wv));
    }
    if (!(effBpm > 0) || !isFinite(effBpm)) effBpm = this.bpm;
    const bps = effBpm / 60;
    const spb = srate / bps;
    // FX timings stay on the BASE tempo. Deriving them from the wobbled tempo
    // modulated the delay line's length, and a delay line whose length moves is
    // a pitch shifter — the wobble was detuning the echoes and clicking the
    // read pointer every block. The groove breathes; the effects hold still.
    const spbFx = srate / (this.bpm / 60);
    if (!isFinite(this.gBeat)) this.gBeat = 0;
    const blkStart = this.gBeat;
    const blkEnd = blkStart + nframes / spb;
    const toOfs = (t) => Math.min(Math.max(0,
      Math.floor((t - blkStart) * spb)), nframes - 1);

    // sanitize state so any blow-up recovers instead of latching NaN silence
    for (let l = 0; l < LANES_CAP; l++) {
      this.fltLo[l] = sane(this.fltLo[l]); this.fltBp[l] = sane(this.fltBp[l]);
      this.fltLo2[l] = sane(this.fltLo2[l]); this.fltBp2[l] = sane(this.fltBp2[l]);
    }
    for (let si = 0; si < NSYN; si++) {
      this.svLo[si] = sane(this.svLo[si]); this.svBp[si] = sane(this.svBp[si]);
      this.svEnv[si] = sane(this.svEnv[si]); this.svFreq[si] = sane(this.svFreq[si]);
      this.svTfreq[si] = sane(this.svTfreq[si]);
      this.svPh[si] = sane(this.svPh[si]); this.svPh[si] -= Math.floor(this.svPh[si]);
      this.svPhs[si] = sane(this.svPhs[si]); this.svPhs[si] -= Math.floor(this.svPhs[si]);
    }
    for (let i = 0; i < 4; i++) {
      this.ch4Freq[i] = sane(this.ch4Freq[i]); this.ch4Tfreq[i] = sane(this.ch4Tfreq[i]);
      this.ch4Ph[i] = sane(this.ch4Ph[i]); this.ch4Ph[i] -= Math.floor(this.ch4Ph[i]);
      this.vlCents[i] = sane(this.vlCents[i]);
    }
    // decaying state heads for subnormal numbers, which some CPUs crawl on
    for (const st of this.decaying) for (let i = 0; i < st.length; i++)
      if (st[i] < 1e-15 && st[i] > -1e-15) st[i] = 0;
    this.dlyLoL = sane(this.dlyLoL); this.dlyLoR = sane(this.dlyLoR);

    // ---- per-lane coefficients ----
    const fdecMul = Math.exp(-nframes / (0.12 * srate));
    for (let l = 0; l < LANES_CAP; l++) {
      const lv = this.lfoVal(m[LRATE_A + l], m[LSHAPE_A + l], l);
      this.vRt[l] = Math.pow(2, (m[PIT_A + l] + lv * m[LPT_A + l]) / 12);
      this.fenv[l] = sane(this.fenv[l]) * fdecMul;
      if (m[LPF_A + l] >= 100) this.fltF[l] = 2;
      else {
        const eff = Math.max(0, Math.min(99,
          m[LPF_A + l] + lv * m[LDEP_A + l] + this.fenv[l] * m[FENV_A + l]));
        let fcut = 20 * Math.pow(400, eff / 100);
        if (fcut > srate / 8) fcut = srate / 8;
        this.fltF[l] = 2 * Math.sin(Math.PI * fcut / srate);
      }
    }

    // ---- per-synth coefficients ----
    for (let si = 0; si < NSYN; si++) {
      const sp = (si === 0 ? BASS_P : si === 1 ? MEL_P : CHD_P);
      const eng = m[ENG_A + si];
      if (eng === 1 || eng === 6) {
        // string / piano: fast hammer attack; ring length tied to RES. Both go
        // through the CUT low-pass like every engine (RES only sets sustain).
        this.svAtk[si] = 1 / (0.002 * srate);
        // the piano's pedal is what really holds the note (up to ~9s)
        const ringSec = 0.25 + m[sp + 13] / 100 * 4.0
          + (eng === 6 ? m[PNO_A + si] / 100 * 5 : 0);
        this.svDcm[si] = Math.exp(-1 / (ringSec * srate));
      } else if (eng === 5) {
        // bell: the partials carry their own decay, so the shared envelope
        // just opens fast and stays out of the way (DEC scales the ring)
        this.svAtk[si] = 1 / (0.001 * srate);
        this.svDcm[si] = Math.exp(-1 / (30 * srate));
      } else {
        this.svAtk[si] = 1 / (Math.max(m[sp + 8], 0.5) * 0.001 * srate);
        this.svDcm[si] = Math.exp(-1 / (Math.max(m[sp + 9], 5) * 0.001 * srate));
      }
      // every engine is now shaped by the CUT low-pass (string + glass too)
      this.svFon[si] = m[sp + 12] < 100 ? 1 : 0;
      this.svCt[si] = m[sp + 12] + this.lfoVal(m[sp + 16], m[sp + 18], 8 + si) * m[sp + 17];
      this.svEa[si] = m[sp + 14];
      this.svDmp[si] = 1.3 - m[sp + 13] / 100 * 1.15;
      this.svWv[si] = m[sp + 19];
      this.svGcoef[si] = m[sp + 21] <= 0 ? 1 : 1 - Math.exp(-1 / (m[sp + 21] * 0.001 * srate));
      this.svEng[si] = eng;
      // string: RES -> loop sustain (100 = lossless = infinite, for drones with
      // the LATCH envelope). CUT does the tone-shaping via the post low-pass,
      // so the loop filter stays a mild fixed damping.
      this.ksDecay[si] = m[sp + 13] >= 100 ? 1.0 : 0.965 + m[sp + 13] / 100 * 0.0349;
      this.ksBright[si] = 0.16;
      if (eng === 6) {
        // piano: stiffer, brighter strings that ring long — PNO is the
        // sustain pedal (longer ring + more sympathetic bleed between voices)
        const ped = m[PNO_A + si] / 100;
        this.ksDecay[si] = Math.min(0.99985, 0.9993 + ped * 0.00055 + m[sp + 13] / 100 * 0.0002);
        this.ksBright[si] = 0.34;
      }
      // bell ring-length scale from DEC (ms), so DEC still shapes the tail
      this.blDsc[si] = Math.max(0.12, m[sp + 9] / 600);
      // glass: WAV -> upper-partial richness
      this.glMix[si] = 0.25 + m[sp + 19] / 100 * 0.75;
      // splice: crop window in sample frames + the fixed-pitch rate. TRK mode
      // repitches per-sample from the voice's live frequency (C4 = original).
      const sspl = this.effSpl(si);
      if (sspl) {
        const st = Math.floor(m[SPL_ST_A + si] / 100 * sspl.len);
        const en = Math.floor(Math.max(m[SPL_ST_A + si] + 1, m[SPL_EN_A + si]) / 100 * sspl.len);
        this.spSt[si] = Math.min(st, sspl.len - 64);
        this.spEnWin[si] = Math.max(this.spSt[si] + 64, Math.min(en, sspl.len));
        this.spFix[si] = Math.pow(2, m[SPL_TUNE_A + si] / 12) * sspl.sr / srate;
        this.spTrk[si] = m[SPL_MODE_A + si] ? 0 : 1;
      }
      // glass harmonic cycle: sweep the emphasised partial for evolving drones
      if (eng === 2) {
        const amt = m[GLC_A + si] / 100;
        const period = amt <= 0 ? 1e12 : 34 - amt * 30;   // 34..4 beats / cycle
        const cyc = (this.gBeat / period) % 1;
        for (let p = 0; p < 5; p++) {
          const bump = 0.5 + 0.5 * Math.cos(2 * Math.PI * (cyc - p / 5));
          this.glEmph[si * 5 + p] = amt <= 0 ? 1 : 1 - amt + amt * bump * 2;
        }
      }
    }

    // ---- 3D space coefficients (per part: drums, bass, melody, chords) ----
    // azimuth -> equal-power L/R plus a back-of-head lowpass; FRC lets the
    // part's own energy (last block) shove its angle around with damping
    // pairwise repulsion: crowded parts shove each other apart (the balls in
    // the dome interact) - strength follows the larger FRC of the pair
    const bnc = Math.max(0, Math.min(1, m[PAN_BNC] / 100));
    // entity e: 0..7 drum lanes (DAZ/DFRC), 8..10 synths (PAN_AZ 1..3)
    const NE = this.NENT;
    const entAz = e => e < 8 ? m[DAZ_A + e] : m[PAN_AZ_A + (e - 7)];
    const entFrc = e => e < 8 ? m[DFRC_A + e] : m[PAN_FRC_A + (e - 7)];
    const entOn = e => e < 8 ? e < this.numLanes : true;
    for (let p = 0; p < NE; p++) this.azE[p] = entAz(p) + this.azOff[p];
    for (let p = 0; p < NE; p++) for (let q = p + 1; q < NE; q++) {
      if (!entOn(p) || !entOn(q)) continue;
      let dd = this.azE[p] - this.azE[q];
      while (dd > 180) dd -= 360; while (dd < -180) dd += 360;
      const near = 24 - Math.abs(dd);
      if (near > 0) {
        // each marble is moved only by its OWN force: FRC 0 = immovable by
        // neighbours (still throwable by hand)
        const fp = entFrc(p) / 100, fq = entFrc(q) / 100;
        const push = near * 0.015;
        const sg = dd >= 0 ? 1 : -1;
        this.azVel[p] += sg * push * fp; this.azVel[q] -= sg * push * fq;
        const rel = sane(this.azVel[p]) - sane(this.azVel[q]);
        if (rel * sg < 0 && (fp > 0 || fq > 0)) {
          const j = -(1 + bnc) * rel / 2;
          this.azVel[p] += j * fp; this.azVel[q] -= j * fq;
        }
      }
    }
    for (let p = 0; p < NE; p++) {
      const frc = entFrc(p) / 100;
      // BNC also eases the drag so bounced momentum carries further
      if (frc > 0) {
        const e = Math.min(1, this.pEnerPrev[p] / nframes * 3);
        this.azVel[p] = sane(this.azVel[p]) * (0.92 + bnc * 0.04) + (Math.random() * 2 - 1) * frc * e * 6;
      } else {
        // light drag so a thrown marble coasts with real inertia — BNC eases
        // it further — and only a whisper of homing back to the set azimuth
        this.azVel[p] = sane(this.azVel[p]) * (0.985 + bnc * 0.013);
        this.azOff[p] *= 0.9995;
      }
      this.azOff[p] = sane(this.azOff[p]) + this.azVel[p];
      if (this.azOff[p] > 180) this.azOff[p] -= 360;
      if (this.azOff[p] < -180) this.azOff[p] += 360;
      this.pEnerPrev[p] = this.pEner[p]; this.pEner[p] = 0;
      this.azE[p] = entAz(p) + this.azOff[p];
      const az = this.azE[p] * Math.PI / 180;
      const pan = Math.sin(az);
      const back = (1 - Math.cos(az)) / 2;
      const bg = 1 - 0.18 * back;
      this.panGL[p] = Math.cos((pan + 1) * Math.PI / 4) * bg;
      this.panGR[p] = Math.sin((pan + 1) * Math.PI / 4) * bg;
      const fc = 16000 - back * 13000;
      this.panK[p] = 1 - Math.exp(-2 * Math.PI * fc / srate);
      this.panBack[p] = back * 0.85;
      this.pLp[p] = sane(this.pLp[p]);
    }

    if (this.playing) {
      // ---- drum lanes ----
      for (let l = 0; l < this.numLanes; l++) {
        if (m[MUTE_A + l]) continue;
        const steps = m[STEPS_A + l];
        const stepdur = m[LMODE_A + l] ? m[SPAN_A + l] / 16 : m[SPAN_A + l] / steps;
        const seqStart = blkStart, seqEnd = blkEnd;
        // scan one step of slack either side so swing/nudge shifts stay caught
        let n = Math.ceil((seqStart - stepdur) / stepdur - 1e-9);
        let t = n * stepdur;
        // One render quantum is a handful of steps at any sane tempo. If the
        // clock ever jumps -- a stalled audio thread, a resumed context -- this
        // stops the block from firing the whole pattern at once, which is what
        // "zipping through the sequence" sounds like.
        let guard = SCHED_MAX;
        while (t < seqEnd + stepdur && guard-- > 0) {
          const gl = m[GLD_TIME] ? goldLoop(n) : null;
          const stepidx = gl ? gl.local % steps : ((n % steps) + steps) % steps;
          const pass = gl ? gl.pass : Math.floor(n / steps);
          const pv = m[PAT + l * MAX_STEPS + stepidx];
          if (pv && (pv !== 2 || pass % 2 !== 0)) {
            const tsh = t + (m[NDG_A + l] / 100 * stepRand(n, l + 1)
              + ((stepidx & 1) ? m[SWG_A + l] / 100 : 0)) * stepdur;
            const gate = stepdur * spb * (m[GATE_A + l] / 100) * 2;
            if (pv === 3) {
              // ghost-fill cell: two grace notes rolling into a soft hit
              const gd = stepdur / 6;
              for (let g = 0; g < 3; g++) {
                const tg = tsh - (2 - g) * gd;
                if (tg < seqStart || tg >= seqEnd) continue;
                this.fireDrum(l, toOfs(tg), Math.max(1, m[VEL_A + l] * [0.28, 0.36, 0.5][g]),
                  Math.min(gate, gd * spb * 0.9));
              }
            } else if (tsh >= seqStart && tsh < seqEnd) {
              const ofs = toOfs(tsh);
              let hvel = m[VEL_A + l];
              if (m[VHM_A + l] > 0)
                hvel = Math.max(1, Math.floor(hvel * (1 - Math.random() * m[VHM_A + l] / 100 * 0.7)));
              // GATE = playback length in steps x2 (50% = one step, 200% = 4)
              this.fireDrum(l, ofs, hvel, gate);
            }
          }
          n += 1;
          t = n * stepdur;
        }
      }

      // ---- synth sections: 0 bass, 1 melody, 2 chords (always internal) ----
      for (let si = 0; si < NSYN; si++) {
        const sp = (si === 0 ? BASS_P : si === 1 ? MEL_P : CHD_P);
        if (m[sp + 11]) continue;
        const ron = this.ronOff(si), rdg = this.rdgOff(si);
        const escale = this.effScale(si), ebase = this.effBase(si);
        const epr = this.effProg(si), espd = this.effSpd(si);
        const nst = m[sp + 2];
        const stepdur = (m[sp + 15] ? m[sp + 3] / 16 : m[sp + 3] / nst) * FEL_MULT[m[SFL_A + si]];
        const seqStart = blkStart, seqEnd = blkEnd;
        let n = Math.ceil((seqStart - stepdur) / stepdur - 1e-9);
        let t = n * stepdur;
        let guard = SCHED_MAX;
        while (t < seqEnd + stepdur && guard-- > 0) {
          const gl = m[GLD_TIME] ? goldLoop(n) : null;
          const stepidx = gl ? gl.local % nst : ((n % nst) + nst) % nst;
          const pass = gl ? gl.pass : Math.floor(n / nst);
          const sv2 = m[ron + stepidx];
          if (sv2 && (sv2 !== 2 || pass % 2 !== 0)) {
            const tsh = t + (m[SND_A + si] / 100 * stepRand(n, si + 17)
              + ((stepidx & 1) ? m[SSW_A + si] / 100 : 0)) * stepdur;
            if (tsh >= seqStart && tsh < seqEnd) {
              const ofs = toOfs(tsh);
              // harmony: diatonic degree shift for 12-TET progs, exact cents for JI
              let dsh = 0, hcents = 0;
              if (epr > 0) {
                const hc = harmRaw(t, epr, espd);
                if (epr >= 12) hcents = hc; else dsh = centsToDegshift(hc, escale);
              }
              // SPIN walks the part's root around the wheel: the offset
              // advances one scale degree every 4 / 2 / 1 beats. Which parts
              // follow is set by SPIN_P (bass, melody, chords).
              let spd2 = 0;
              if (m[WHL_SPIN] && m[SPIN_P + si]) {
                const per = [0, 4, 2, 1][m[WHL_SPIN]] || 4;
                const gc = Math.max(1, SCL[escale][0]);
                spd2 = ((Math.floor(t / per) % gc) + gc) % gc;
              }
              if (si < 2) {
                // ---- mono voice (bass / melody) ----
                let cents = degCents(m[rdg + stepidx] + dsh + spd2, escale) + hcents;
                if (m[PHI_TUNE]) cents *= LOG2PHI;   // octave (1200c) -> golden sixth (833c)
                const pc = ((ebase * 100 + cents) % 1200 + 1200) % 1200;
                if (si === 0) this.gsndB = pc; else this.gsndM = pc;
                this.svNfreq[si] = Math.max(8, Math.min(12000,
                  440 * Math.pow(2, (ebase - 69) / 12 + cents / 1200)));
                this.svNgain[si] = m[sp + 6] / 127 * 0.3;
                this.svDel[si] = ofs + 1;
                this.svHold[si] = m[sp + 20] === 1
                  ? Math.floor(stepdur * m[sp + 7] / 100 * spb)
                  : m[sp + 20] === 2 ? -1 : 0;
              } else {
                // ---- chord (paraphonic): diatonic stack + voice leading ----
                const nv = m[sp + 24] ? 4 : 3;
                for (let v = 0; v < nv; v++) {
                  let rcv = degCents(m[rdg + stepidx] + dsh + spd2 + v * 2, escale) + hcents;
                  if (m[PHI_TUNE]) rcv *= LOG2PHI;
                  let tc = rcv;
                  if (this.vlHave) {
                    // nearest-octave pull = inversion; anchor within an octave
                    // of the raw voicing so voices can't wander off register
                    tc -= 1200 * Math.floor((tc - this.vlCents[v]) / 1200 + 0.5);
                    if (tc - rcv > 1200) tc -= 1200 * Math.floor((tc - rcv) / 1200);
                    else if (rcv - tc > 1200) tc += 1200 * Math.floor((rcv - tc) / 1200);
                  }
                  this.vlCents[v] = tc;
                  this.gsndC[v] = ((ebase * 100 + tc) % 1200 + 1200) % 1200;
                  this.ch4Nfreq[v] = Math.max(8, Math.min(12000,
                    440 * Math.pow(2, (ebase - 69) / 12 + tc / 1200)));
                }
                this.vlHave = 1;
                this.gsndCn = nv;
                this.chNv = nv;
                this.svNgain[2] = m[sp + 6] / 127 * 0.3;
                this.svDel[2] = ofs + 1;
                this.svHold[2] = m[sp + 20] === 1
                  ? Math.floor(stepdur * m[sp + 7] / 100 * spb)
                  : m[sp + 20] === 2 ? -1 : 0;
              }
            }
          }
          n += 1;
          t = n * stepdur;
        }
      }

      // fractal-fill overlay: L-system-arranged self-similar fills
      this.emitFills(blkStart, blkEnd, spb, nframes, toOfs);

      this.gBeat = blkEnd;
    }

    // ---- render (@sample port) ----
    const gD = this.gPart[0] * this.gMaster;
    const gS = [this.gPart[1] * this.gMaster, this.gPart[2] * this.gMaster,
                this.gPart[3] * this.gMaster];

    // ---- FX rack coefficients ----
    const TAU = 2 * Math.PI;
    const fxOn = m[FX_ON] ? 1 : 0;
    const dlyOn = m[DLY_ON] ? 1 : 0;
    const avoOn = m[AVO_ON] ? 1 : 0;
    const DMAX = this.FX_DLY_MAX;
    const dlyTarget = Math.min(DMAX - 4, Math.max(2, m[DLY_TIME] * spbFx));
    // glide toward the target: a jump in delay length is a click and a pitch jolt
    if (!isFinite(this.dlyLenS) || this.dlyLenS <= 0) this.dlyLenS = dlyTarget;
    this.dlyLenS += (dlyTarget - this.dlyLenS) * 0.05;
    const dlyTimeSamp = this.dlyLenS;
    const dlyFb = Math.min(0.98, m[DLY_FB] / 100 * 0.98);
    const toneCoef = 0.04 + m[DLY_TONE] / 100 * 0.9;   // one-pole: higher = brighter
    const wowDepth = m[DLY_WOW] / 100 * 45;             // samples of pitch drift
    const wowInc = TAU * 0.27 / srate;
    const feed = m[FX_FEED] / 100;
    // XY-scope waveshaper on the bass: drive folds the sum into a tanh curve,
    // skew biases it asymmetric (even harmonics). Applied before the scope
    // tap, so the figure on screen is the shaped waveform you hear.
    const xyDrv = m[XY_DRV] / 100, xySkw = m[XY_SKW] / 50;
    const xyOn = xyDrv > 0.004 || Math.abs(xySkw) > 0.01;
    const xyG = 1 + xyDrv * 6, xyB = xySkw * 1.1;
    const xyTb = Math.tanh(xyB), xyN = 1 / Math.max(0.35, Math.tanh(xyG));
    // routing matrix as fractions: mtx[part][fx] (part 0 drums..3 chords)
    const mtx = [];
    for (let p = 0; p < 4; p++)
      mtx[p] = [m[SND_MTX + p * 3] / 100, m[SND_MTX + p * 3 + 1] / 100,
                m[SND_MTX + p * 3 + 2] / 100];
    // pre-fader sends: fx taps a fixed nominal level (the default 90% fader)
    // so pulling a part's volume down leaves its fx wash in place
    const sndPre = m[SND_PRE] ? 1 : 0;
    const PRE_G = 0.81;
    // live mute/solo: if any channel is soloed, only soloed channels sound
    let anySolo = 0;
    for (let l = 0; l < this.numLanes; l++) if (m[SOLO_LANE + l]) anySolo = 1;
    for (let si2 = 0; si2 < NSYN; si2++) if (m[SOLO_SYN + si2]) anySolo = 1;
    const laneAud = [], synAud = [];
    for (let l = 0; l < this.numLanes; l++)
      laneAud[l] = anySolo ? (m[SOLO_LANE + l] ? 1 : 0) : (m[MUTE_A + l] ? 0 : 1);
    for (let si2 = 0; si2 < NSYN; si2++)
      synAud[si2] = anySolo ? (m[SOLO_SYN + si2] ? 1 : 0)
        : ((m[MUTE_SYN + si2] || m[(si2 === 0 ? BASS_P : si2 === 1 ? MEL_P : CHD_P) + 11]) ? 0 : 1);
    const avoAmt = m[AVO_AMT] / 100;
    const avoRate = Math.max(0.03125, m[AVO_RATE]);
    const avoCrush = m[AVO_CRUSH];
    const avoMix = m[AVO_MIX] / 100;
    const AMAX = this.AVO_MAX;
    // delay pitch shifter: reverse flips playback direction, pitch resamples
    const dlyRate = Math.pow(2, m[DLY_PITCH] / 12);
    const dlyREff = m[DLY_REV] ? -dlyRate : dlyRate;
    const dlyPitching = m[DLY_PITCH] !== 0 || m[DLY_REV];
    // golden echo tap positions (cumulative phi intervals) + gains
    const gldMode = !dlyPitching && (m[DLY_GLD] | 0);
    const gldTaps = [], gldGains = [];
    if (gldMode) {
      // Each echo falls by 1/phi, and the six taps are normalised as a group
      // so the golden echo sits at the same level as the plain one instead of
      // stacking six full-gain copies (which burned out at high feedback).
      let acc = 0, iv = dlyTimeSamp, gsum = 0;
      for (let tp = 0; tp < 6; tp++) {
        acc += iv;
        gldTaps.push(Math.min(DMAX - 4, acc));
        const g = Math.pow(0.618, tp);
        gldGains.push(g); gsum += g;
        iv = gldMode === 1 ? iv / PHI : iv * PHI;   // compress or expand
      }
      for (let tp = 0; tp < 6; tp++) gldGains[tp] = gldGains[tp] / gsum * 1.25;
    }
    const PWIN = Math.min(6000, Math.max(512, Math.floor(dlyTimeSamp * 0.5)));
    // clouds granular reverb coefficients
    const cldOn = m[CLD_ON] ? 1 : 0;
    const cldMix = m[CLD_MIX] / 100;
    const cldGrainLen = Math.max(128, Math.floor((0.02 + m[CLD_SIZE] / 100 * 0.24) * srate));
    const cldDens = m[CLD_DENS] / 100;
    const cldRate = m[CLD_REVG] ? -Math.pow(2, m[CLD_PITCH] / 12) : Math.pow(2, m[CLD_PITCH] / 12);
    const cldSpread = m[CLD_SPREAD] / 100;
    const cldReverb = Math.min(0.94, m[CLD_REVERB] / 100 * 0.94);
    // density = how many grains overlap. Cap overlap under the pool size and
    // scale the interval to the grain length so grains stay continuous (no
    // gaps -> no drop-outs) and normalise the gain so louder overlap doesn't
    // just saturate. This is what fixes density 100% cutting out.
    const cldOverlap = 1 + cldDens * (this.CLD_GRAINS - 4);
    const cldInterval = Math.max(1, Math.floor(cldGrainLen / cldOverlap));
    const cldGain = 1.2 / Math.sqrt(cldOverlap);
    // The reverb tail is a feedback loop through the grain cloud whose gain
    // scales with how many grains overlap (~0.6*sqrt(overlap) per pass), so a
    // fixed CLD_REVERB goes unstable at high density: the buffer grows to
    // Infinity, a zero grain envelope makes 0*Inf = NaN, and the NaN poisons
    // the whole mix. Normalise the feedback by the overlap so TAIL means the
    // same decay at any density (and stays < 1).
    const cldFbG = cldReverb * Math.min(1, 1 / (0.6 * Math.sqrt(cldOverlap)));
    const CMAX = this.CLD_MAX;
    this.cldFbL = sane(this.cldFbL); this.cldFbR = sane(this.cldFbR);
    // recover a buffer already poisoned by Inf/NaN (old saves / mid-blowup)
    const lastW = (this.cldW - 1 + CMAX) % CMAX;
    if (!Number.isFinite(this.cldL[lastW]) || !Number.isFinite(this.cldR[lastW])) {
      this.cldL.fill(0); this.cldR.fill(0); this.cldFbL = 0; this.cldFbR = 0;
    }
    const fxActive = fxOn && (dlyOn || avoOn || cldOn);
    // ---- piano-string resonator: a rack of tuned strings with the sustain
    // pedal down. Anything sent into it makes the sympathetic strings ring.
    // The strings follow the chords part's key, two octaves of the scale.
    const presOn = m[PRES_ON] ? 1 : 0;
    const presMix = m[PRES_MIX] / 100;
    const presFb = Math.min(0.9995, 0.97 + m[PRES_DEC] / 100 * 0.0295);
    const presTone = 0.06 + m[PRES_TONE] / 100 * 0.85;
    if (presOn) {
      const psc = this.effScale(2), pbase = this.effBase(2) - 12;
      for (let i = 0; i < this.PR_N; i++) {
        const deg = i % 7, oct = Math.floor(i / 7);
        const cents = degCents(deg, psc) + oct * 1200;
        const f = 440 * Math.pow(2, (pbase - 69) / 12 + cents / 1200);
        const len = Math.round(srate / Math.max(20, f));
        this.prLen[i] = Math.max(8, Math.min(this.PR_MAX - 1, len));
        if (this.prPos[i] >= this.prLen[i]) this.prPos[i] = 0;
      }
    }
    // ---- 4-band resonator: bandpass bank whose outputs are summed or
    // multiplied. Multiplying band outputs is ring modulation by a signal
    // derived from the source itself, so the sidebands track the material:
    // gentle and formant-like on the SUM, wrecked on the MULT.
    const mbrOn = m[MBR_ON] ? 1 : 0;
    const mbrMix = m[MBR_MIX] / 100;
    const mbrMode = m[MBR_MODE] | 0;
    const mbrDrv = m[MBR_DRV] / 100;
    const mbrDamp = 1 / (0.7 + m[MBR_Q] / 100 * 29);       // Q 0.7 .. 29.7
    const mbrRatio = 1.25 + m[MBR_SPRD] / 100 * 2.75;      // band spacing
    const mbrF = this.mbCoef;
    {
      let fc = Math.max(20, Math.min(8000, m[MBR_FREQ] || 180));
      for (let k = 0; k < 4; k++) {
        mbrF[k] = 2 * Math.sin(Math.PI * Math.min(fc, srate * 0.44) / srate);
        fc *= mbrRatio;
      }
    }
    const mbrG = 1 + mbrDrv * 8, mbrNg = 1 / (1 + mbrDrv * 2);
    // SUM is the reference level. The multiply modes were measurably matched on
    // RMS but sound much louder, because their energy is concentrated in bright
    // intermodulation rather than spread across four resonant bands. Trim them
    // so switching mode changes the sound and not the volume you hear.
    const MBR_TRIM = [1, 0.5, 0.45, 0.4];
    const mbrTrim = MBR_TRIM[mbrMode] || 1;

    // cross-routing per synth (source, amount, mode) read once per block
    const xSrcI = [m[XSRC_A] | 0, m[XSRC_A + 1] | 0, m[XSRC_A + 2] | 0];
    const xAmtI = [m[XAMT_A] / 100, m[XAMT_A + 1] / 100, m[XAMT_A + 2] / 100];
    const xModeI = [m[XMODE_A] | 0, m[XMODE_A + 1] | 0, m[XMODE_A + 2] | 0];

    const gSlew = 1 - Math.exp(-1 / (0.004 * srate));     // ~4ms gain slew
    const tailMul = Math.exp(-1 / (TAIL_SEC * srate));

    for (let f = 0; f < nframes; f++) {
      let spl0 = 0, spl1 = 0, dIn = 0, aIn = 0, cIn = 0, pIn = 0, mbIn = 0;
      const pm = this.emTmp;
      pm.fill(0);

      // drum voices (samples, or the synthesized drum when a lane is SYN)
      for (let c = 0; c < this.numLanes; c++) {
        this.gLane[c] += (laneAud[c] * m[DVOL_A + c] / 100 - this.gLane[c]) * gSlew;
        const s = this.samples[c];
        if (this.vDel[c] > 0) this.vDel[c] -= 1;
        else if (this.vOn[c] === 1) {
          this.vOn[c] = 2;      // the hit starts here: cut the old one loose
          this.vTail[c] += this.vLast[c]; this.vTail2[c] += this.vLast2[c];
        }
        let smix = 0, smix2 = 0;
        if (this.vOn[c] === 1) {
          // onset still pending inside this block: hold the old voice's level
          smix = this.vLast[c]; smix2 = this.vLast2[c];
        } else if (!this.vOn[c]) {
          // idle: nothing to add, but the tail and the filter ring on below
        } else if (!s) this.vOn[c] = 0;
        else if (s.synth) {
          // synth drum: swept sine body + noise burst + click + 30Hz sub,
          // all gated by a fast decay (GATE) — then the shared lane filter
          const env = this.dEnv[c];
          if (env < 0.0008 && this.dNzE[c] < 0.0008) this.vOn[c] = 0;
          const f = this.dF0[c] * (1 + 4 * this.dSwpA[c] * env * env);
          this.dPh[c] += f / srate; if (this.dPh[c] >= 1) this.dPh[c] -= 1;
          this.dSubPh[c] += 30 / srate; if (this.dSubPh[c] >= 1) this.dSubPh[c] -= 1;
          const nse = this.dNseA[c];
          const body = Math.sin(2 * Math.PI * this.dPh[c]) * env * (1 - nse * 0.5);
          const nz = (Math.random() * 2 - 1) * this.dNzE[c] * nse;
          const clk = this.vPos[c] < 3 ? this.dClkA[c] * 0.9 : 0;
          const sub = Math.sin(2 * Math.PI * this.dSubPh[c]) * this.dSubA[c] * env;
          smix = (body + nz + clk + sub) * this.vGain[c] * 0.9;
          smix2 = smix;
          this.dEnv[c] *= this.dDecC[c];
          this.dNzE[c] *= this.dNzDecC[c];
          this.vPos[c] += 1;
        } else {
          const vp = this.vPos[c];
          const ended = vp >= s.len;
          if (ended) {
            this.vOn[c] = 0;
            this.vTail[c] += this.vLast[c]; this.vTail2[c] += this.vLast2[c];
          }
          const vrate = s.sr / srate * this.vRt[c];
          // past the end there is nothing to read: gain 0 at a safe index
          const ip = ended ? 0 : Math.floor(vp), frac = ended ? 0 : vp - ip;
          const vg = ended ? 0 : this.vGain[c];
          const d = s.data, nch = s.nch;
          const sa = d[ip * nch];
          const sb = ip + 1 < s.len ? d[(ip + 1) * nch] : 0;
          smix = (sa + (sb - sa) * frac) * vg;
          if (nch >= 2) {
            const sa2 = d[ip * nch + 1];
            const sb2 = ip + 1 < s.len ? d[(ip + 1) * nch + 1] : 0;
            smix2 = (sa2 + (sb2 - sa2) * frac) * vg;
          } else smix2 = smix;
          this.vPos[c] = vp + vrate;
          // GATE truncates sample playback: past the gate, a quick 20ms fade
          if (this.vGateLen[c] > 0) {
            const over = ++this.vAge[c] - this.vGateLen[c];
            if (over > 0) {
              const fadeN = 0.02 * srate;
              const g = Math.max(0, 1 - over / fadeN);
              if (g <= 0) this.vOn[c] = 0;
              smix *= g; smix2 *= g;
            }
          }
        }
        this.vLast[c] = smix; this.vLast2[c] = smix2;
        smix += this.vTail[c]; smix2 += this.vTail2[c];
        this.vTail[c] *= tailMul; this.vTail2[c] *= tailMul;
        { // shared lane filter + output (both drum voice kinds)
          if (this.fltF[c] < 1.99) {
            const fl2 = this.fltF[c] * 0.5;
            let hp;
            this.fltLo[c] += fl2 * this.fltBp[c];
            hp = smix - this.fltLo[c] - 0.8 * this.fltBp[c];
            this.fltBp[c] += fl2 * hp;
            this.fltLo[c] += fl2 * this.fltBp[c];
            hp = smix - this.fltLo[c] - 0.8 * this.fltBp[c];
            this.fltBp[c] += fl2 * hp;
            smix = this.fltLo[c];
            this.fltLo2[c] += fl2 * this.fltBp2[c];
            hp = smix2 - this.fltLo2[c] - 0.8 * this.fltBp2[c];
            this.fltBp2[c] += fl2 * hp;
            this.fltLo2[c] += fl2 * this.fltBp2[c];
            hp = smix2 - this.fltLo2[c] - 0.8 * this.fltBp2[c];
            this.fltBp2[c] += fl2 * hp;
            smix2 = this.fltLo2[c];
          }
          const la = this.gLane[c];   // per-lane mixer knob
          pm[c] += (smix + smix2) * 0.5 * gD * la;   // each lane = own marble
          const dc = (smix + smix2) * 0.5 * (sndPre ? PRE_G : gD) * la;
          // per-lane fx sends (the old all-drums row fans out on migration)
          const sb = DSND_A + c * 3;
          dIn += dc * m[sb] / 100; aIn += dc * m[sb + 1] / 100; cIn += dc * m[sb + 2] / 100;
          pIn += dc * m[PLSND_A + c] / 100;      // this lane -> piano strings
          mbIn += dc * m[MBR_LSND_A + c] / 100;  // this lane -> 4-band resonator
        }
      }

      // synth voices
      for (let si2 = 0; si2 < NSYN; si2++) {
        if (this.svDel[si2] > 0) {
          this.svDel[si2] -= 1;
          if (this.svDel[si2] === 0) {
            const eng = m[ENG_A + si2];
            if (si2 < 2) {
              this.svTfreq[si2] = this.svNfreq[si2];
              if (this.svGcoef[si2] >= 1 || this.svEnv[si2] < 0.001)
                this.svFreq[si2] = this.svNfreq[si2];
              if (eng === 1 || eng === 6) this.exciteString(si2, this.svNfreq[si2]);
              else if (eng === 2) this.glBreath[si2] = 1;
              else if (eng === 3) this.spPos[si2] = this.spSt[si2];
              else if (eng === 5)
                this.bellStrike(si2, this.svNfreq[si2], m[BELL_STK_A + si2], this.blDsc[si2]);
            } else {
              for (let vv = 0; vv < this.chNv; vv++) {
                this.ch4Tfreq[vv] = this.ch4Nfreq[vv];
                if (this.svGcoef[2] >= 1 || this.svEnv[2] < 0.001)
                  this.ch4Freq[vv] = this.ch4Nfreq[vv];
                if (eng === 1 || eng === 6) this.exciteString(2 + vv, this.ch4Nfreq[vv]);
                else if (eng === 2) this.glBreathC[vv] = 1;
                else if (eng === 3) this.spPos[2 + vv] = this.spSt[2];
                else if (eng === 5)
                  this.bellStrike(2 + vv, this.ch4Nfreq[vv], m[BELL_STK_A + 2], this.blDsc[2]);
              }
            }
            this.svGain[si2] = this.svNgain[si2];
            this.svStage[si2] = 1;
            this.svTrig[si2] = 1;
          }
        }
        if (this.svHold[si2] > 0) this.svHold[si2] -= 1;
        this.gSyn[si2] += (gS[si2] * synAud[si2] - this.gSyn[si2]) * gSlew;
        this.gPre[si2] += (PRE_G * synAud[si2] - this.gPre[si2]) * gSlew;
        if (!this.svStage[si2]) continue;

        if (this.svStage[si2] === 1) {
          this.svEnv[si2] += this.svAtk[si2];
          if (this.svEnv[si2] >= 1) {
            this.svEnv[si2] = 1;
            this.svStage[si2] = this.svHold[si2] !== 0 ? 3 : 2;
          }
        } else if (this.svStage[si2] === 3) {
          if (this.svHold[si2] === 0) this.svStage[si2] = 2;
        } else {
          this.svEnv[si2] *= this.svDcm[si2];
          if (this.svEnv[si2] < 0.0001) { this.svStage[si2] = 0; this.svEnv[si2] = 0; }
        }

        const wv = this.svWv[si2];
        const eng = this.svEng[si2];
        let so;
        if (si2 < 2) {
          this.svFreq[si2] += (this.svTfreq[si2] - this.svFreq[si2]) * this.svGcoef[si2];
          this.svPh[si2] += this.svFreq[si2] / srate;
          if (this.svPh[si2] >= 1) this.svPh[si2] -= 1;
          const ph = this.svPh[si2];
          let osc;
          if (eng === 1) {
            osc = this.ksStep(si2, this.ksDecay[si2], this.ksBright[si2]);
          } else if (eng === 2) {
            osc = this.glassVoice(si2, ph, this.glMix[si2], false, 0);
          } else if (eng === 3) {
            osc = this.spliceStep(si2, si2, this.svFreq[si2]);
          } else if (eng === 4) {
            osc = this.droneVoice(si2, ph, m[DRONE_OPEN_A + si2], wv);
          } else if (eng === 5) {
            osc = this.bellVoice(si2);
          } else if (eng === 6) {
            osc = this.ksStep(si2, this.ksDecay[si2], this.ksBright[si2], 0);
          } else {
            this.svPhs[si2] += this.svFreq[si2] * 0.5 / srate;
            if (this.svPhs[si2] >= 1) this.svPhs[si2] -= 1;
            const osin = (Math.sin(TAU * ph) * 0.8
              + Math.sin(TAU * this.svPhs[si2]) * 0.5
              + Math.sin(2 * TAU * ph) * 0.18) / 1.1;
            const otri = 1 - 4 * Math.abs(ph - 0.5);
            const osaw = 2 * ph - 1;
            osc = wv < 50 ? osin + (otri - osin) * (wv / 50)
                          : otri + (osaw - otri) * ((wv - 50) / 50);
          }
          so = osc * this.svEnv[si2] * this.svGain[si2];
        } else {
          let csum = 0;
          for (let vv = 0; vv < this.chNv; vv++) {
            this.ch4Freq[vv] += (this.ch4Tfreq[vv] - this.ch4Freq[vv]) * this.svGcoef[2];
            this.ch4Ph[vv] += this.ch4Freq[vv] / srate;
            if (this.ch4Ph[vv] >= 1) this.ch4Ph[vv] -= 1;
            const cph = this.ch4Ph[vv];
            if (eng === 1) {
              csum += this.ksStep(2 + vv, this.ksDecay[2], this.ksBright[2]);
            } else if (eng === 2) {
              csum += this.glassVoice(2, cph, this.glMix[2], true, vv);
            } else if (eng === 3) {
              csum += this.spliceStep(2, 2 + vv, this.ch4Freq[vv]);
            } else if (eng === 4) {
              csum += this.droneVoice(2, cph, m[DRONE_OPEN_A + 2], wv);
            } else if (eng === 5) {
              csum += this.bellVoice(2 + vv);
            } else if (eng === 6) {
              // sustain pedal: every string hears a little of all the others,
              // so held chords bloom the way an open piano does
              // Sympathetic coupling has to be LOSSY: a near-lossless comb
              // integrates any DC, so strip the mean and scale the bleed by
              // the loop's own losses. Strings share energy, never create it.
              this.pnoDc[2] += 0.0008 * (this.pnoPrev[2] - this.pnoDc[2]);
              const ac = this.pnoPrev[2] - this.pnoDc[2];
              // total bleed across the voices must stay under the loop loss,
              // or the coupled bank slowly self-oscillates
              const inj = ac * (m[PNO_A + 2] / 100) * (1 - this.ksDecay[2])
                * 0.6 / Math.max(1, this.chNv);
              csum += this.ksStep(2 + vv, this.ksDecay[2], this.ksBright[2], inj);
            } else {
              const osin = Math.sin(TAU * cph) + 0.15 * Math.sin(2 * TAU * cph);
              const otri = 1 - 4 * Math.abs(cph - 0.5);
              const osaw = 2 * cph - 1;
              csum += wv < 50 ? osin + (otri - osin) * (wv / 50)
                             : otri + (osaw - otri) * ((wv - 50) / 50);
            }
          }
          if (eng === 6) this.pnoPrev[2] = csum;
          so = csum * (eng === 1 || eng === 3 ? 0.5 : eng === 6 ? 1.7 : 0.35)
            * this.svEnv[2] * this.svGain[2];
        }

        if (this.svTrig[si2]) {
          // a retrigger restarts strings, bells and samples mid-swing: carry
          // the difference as an offset and fade it, so the join is seamless
          this.svTrig[si2] = 0;
          this.svTail[si2] = this.svLast[si2] - so;
        }
        so += this.svTail[si2];
        this.svTail[si2] *= tailMul;
        this.svLast[si2] = so;

        if (this.svFon[si2]) {
          let sct = this.svCt[si2] + this.svEa[si2] * this.svEnv[si2];
          if (sct < 0) sct = 0;
          if (sct > 100) sct = 100;
          let sfc = 20 * Math.pow(400, sct / 100);
          if (sfc > srate / 8) sfc = srate / 8;
          const sf = Math.sin(Math.PI * sfc / srate);
          let sHp;
          this.svLo[si2] += sf * this.svBp[si2];
          sHp = so - this.svLo[si2] - this.svDmp[si2] * this.svBp[si2];
          this.svBp[si2] += sf * sHp;
          this.svLo[si2] += sf * this.svBp[si2];
          sHp = so - this.svLo[si2] - this.svDmp[si2] * this.svBp[si2];
          this.svBp[si2] += sf * sHp;
          so = this.svLo[si2];
        }
        // cross-routing: another instrument rings, ducks or drives this one
        const xs = xSrcI[si2];
        if (xs) {
          const amt = xAmtI[si2], se = this.xEnv[xs];
          let sv = this.xSrc[xs];
          if (xs === si2 + 2) {
            // a part modulating ITSELF is a one-sample feedback loop, and the
            // XY drive gives it enough gain to oscillate at half the sample
            // rate: a constant harsh crackle. Rolling the tap off above ~1kHz
            // keeps the loop stable and the growl intact.
            this.xSelf[si2] = sane(this.xSelf[si2] + 0.12 * (sv - this.xSelf[si2]));
            sv = this.xSelf[si2];
          }
          // RING: amplitude-modulate, but around an offset so a source that
          // happens to be silent dims the part instead of erasing it
          if (xModeI[si2] === 0) so *= 1 - amt + amt * Math.max(0, 0.55 + sv * 4);
          else if (xModeI[si2] === 1) so *= Math.max(0, 1 - amt * Math.min(1.2, se * 7));
          else so = Math.tanh(so * (1 + amt * 12 * Math.min(1, se * 5)));
        }
        const ps = so * this.gSyn[si2];
        pm[8 + si2] += ps;
        const pt = si2 + 1;
        const px = so * (sndPre ? this.gPre[si2] : this.gSyn[si2]);
        dIn += px * mtx[pt][0]; aIn += px * mtx[pt][1]; cIn += px * mtx[pt][2];
        pIn += px * m[PSND_A + pt] / 100;         // this part -> piano strings
        mbIn += px * m[MBR_SND_A + pt] / 100;     // this part -> 4-band resonator
      }

      if (xyOn) {
        // Driving hard through an odd nonlinearity leaves DC behind whenever
        // the input is skewed (a drone is), and subtracting tanh(bias) only
        // recentres silence. Block it, or the offset eats headroom and thumps.
        const xw = (Math.tanh(xyG * pm[8] + xyB) - xyTb) * xyN;
        const xo = xw - this.xyDc;
        this.xyDc = sane(this.xyDc) + xo * 0.0004;   // ~3 Hz one-pole DC tracker
        pm[8] = xo;
      }
      this.scopeBuf[this.scopeW] = pm[8];   // bass tap for the XY scope
      this.scopeW = (this.scopeW + 1) & 511;

      // ---- 3D space: position each entity (lanes + synths), sum to master ----
      let stD0 = 0, stD1 = 0, stB0 = 0, stB1 = 0, stM0 = 0, stM1 = 0, stC0 = 0, stC1 = 0;
      for (let p = 0; p < NE; p++) {
        if (p < 8 && p >= this.numLanes) continue;
        let s = pm[p];
        this.pLp[p] += this.panK[p] * (s - this.pLp[p]);
        s = s + (this.pLp[p] - s) * this.panBack[p];
        this.panSL[p] += (this.panGL[p] - this.panSL[p]) * gSlew;
        this.panSR[p] += (this.panGR[p] - this.panSR[p]) * gSlew;
        const gl = s * this.panSL[p], gr = s * this.panSR[p];
        spl0 += gl; spl1 += gr;
        if (this.recStems) {
          if (p < 8) { stD0 += gl; stD1 += gr; }
          else if (p === 8) { stB0 += gl; stB1 += gr; }
          else if (p === 9) { stM0 += gl; stM1 += gr; }
          else { stC0 += gl; stC1 += gr; }
        }
        this.pEner[p] += s < 0 ? -s : s;
      }

      // ---- FX rack: dub delay -> glitch -> granulator ----
      // Each part routes to a stage's input (dIn/aIn/cIn); FEED taps the whole
      // mix into the head of the chain. Injections happen at each stage so an
      // instrument sent to CLOUDS only enters the granulator, etc.
      if (fxActive) {
        // PARALLEL stages: each fx hears ONLY its own sends (delay also takes
        // FEED), and each returns wet-only — glitching a snare no longer
        // glitches the mix, and the grain no longer swallows the dub delay
        dIn += (spl0 + spl1) * 0.5 * feed;
        let fxoL = 0, fxoR = 0;
        if (dlyOn) {
          let rL, rR;
          if (dlyPitching) {
            // two-grain resampler over the delay tap: pitch shifts (and can
            // reverse) the feedback, so repeats climb / fall / play backward
            this.dlyGrain += (1 - dlyREff);
            if (this.dlyGrain >= PWIN) this.dlyGrain -= PWIN;
            if (this.dlyGrain < 0) this.dlyGrain += PWIN;
            const ph1 = this.dlyGrain, ph2 = (ph1 + PWIN * 0.5) % PWIN;
            const e1 = Math.sin(Math.PI * ph1 / PWIN), e2 = Math.sin(Math.PI * ph2 / PWIN);
            const w1 = e1 * e1, w2 = e2 * e2;
            const c1 = this.dlyW - dlyTimeSamp - ph1, c2 = this.dlyW - dlyTimeSamp - ph2;
            rL = this.frd(this.dlyL, c1, DMAX) * w1 + this.frd(this.dlyL, c2, DMAX) * w2;
            rR = this.frd(this.dlyR, c1, DMAX) * w1 + this.frd(this.dlyR, c2, DMAX) * w2;
          } else if (gldMode) {
            // golden echo: six taps whose spacing compresses (or expands) by
            // x phi — ripples obeying a growth law instead of a metronome
            rL = 0; rR = 0;
            for (let tp = 0; tp < 6; tp++) {
              const dpos = this.dlyW - gldTaps[tp];
              rL += this.frd(this.dlyL, dpos, DMAX) * gldGains[tp];
              rR += this.frd(this.dlyR, dpos, DMAX) * gldGains[tp];
            }
          } else {
            this.dlyWow += wowInc;
            if (this.dlyWow > TAU) this.dlyWow -= TAU;
            const wm = Math.sin(this.dlyWow) * wowDepth;
            // L/R drift in opposite directions = stereo width
            rL = this.frd(this.dlyL, this.dlyW - dlyTimeSamp - wm, DMAX);
            rR = this.frd(this.dlyR, this.dlyW - dlyTimeSamp + wm, DMAX);
          }
          this.dlyLoL += toneCoef * (rL - this.dlyLoL);
          this.dlyLoR += toneCoef * (rR - this.dlyLoR);
          // FB still lengthens the tail, but the six taps multiply whatever
          // recirculates, so the loop gain is scaled to stay well under 1
          this.dlyL[this.dlyW] = dIn + this.dlyLoL * (gldMode ? dlyFb * 0.45 : dlyFb);
          this.dlyR[this.dlyW] = dIn + this.dlyLoR * (gldMode ? dlyFb * 0.45 : dlyFb);
          this.dlyW = this.dlyW + 1 < DMAX ? this.dlyW + 1 : 0;
          fxoL += rL; fxoR += rR;
        }
        if (avoOn) {
          // rolling capture of the glitch SEND bus only
          this.avoL[this.avoW] = aIn; this.avoR[this.avoW] = aIn;
          const beat = blkStart + f / spb;
          const slice = Math.floor(beat / avoRate);
          if (slice !== this.avoSlice) {
            this.avoSlice = slice;
            if (Math.random() < avoAmt) {
              this.avoStut = 1;
              const sliceSamp = avoRate * spbFx;
              let rl = Math.floor(sliceSamp * (0.5 - 0.4 * avoAmt));
              if (rl < 64) rl = 64; if (rl > AMAX - 1) rl = AMAX - 1;
              this.avoLen = rl;
              // freeze the most recent rl samples so the loop can't be overwritten
              for (let k = 0; k < rl; k++) {
                const src = (this.avoW - rl + k + AMAX) % AMAX;
                this.avoFrzL[k] = this.avoL[src]; this.avoFrzR[k] = this.avoR[src];
              }
              this.avoRd = 0;
            } else this.avoStut = 0;
          }
          this.avoW = this.avoW + 1 < AMAX ? this.avoW + 1 : 0;
          let gl = aIn, gr = aIn;
          if (this.avoStut) {
            gl = this.avoFrzL[this.avoRd]; gr = this.avoFrzR[this.avoRd];
            this.avoRd = this.avoRd + 1 < this.avoLen ? this.avoRd + 1 : 0;
          }
          if (avoCrush > 0) {
            const hold = 1 + Math.floor(avoCrush * 0.3);
            if (this.avoHoldCnt <= 0) {
              this.avoHoldL = gl; this.avoHoldR = gr; this.avoHoldCnt = hold;
            }
            this.avoHoldCnt--;
            gl = this.avoHoldL; gr = this.avoHoldR;
            const levels = Math.max(2, Math.round(64 - avoCrush * 0.6));
            gl = Math.round(gl * levels) / levels;
            gr = Math.round(gr * levels) / levels;
          }
          fxoL += gl * avoMix;
          fxoR += gr * avoMix;
        }
        if (cldOn) {
          // Clouds-style granulator: spray windowed grains from recent audio,
          // pitch-shiftable and reversible, with a feedback tail = reverb
          // tanh bounds the fed-back energy so the loop can never reach Inf
          this.cldL[this.cldW] = cIn + Math.tanh(this.cldFbL * cldFbG);
          this.cldR[this.cldW] = cIn + Math.tanh(this.cldFbR * cldFbG);
          if (--this.cldSpawn <= 0) {
            this.cldSpawn = cldInterval;
            for (let gi = 0; gi < this.CLD_GRAINS; gi++) {
              if (!this.gOn[gi]) {
                this.gOn[gi] = 1; this.gAge[gi] = 0; this.gLen[gi] = cldGrainLen;
                const off = 240 + Math.random() * (240 + cldSpread * srate * 0.5);
                this.gPos[gi] = (this.cldW - off + CMAX) % CMAX;
                this.gRate[gi] = cldRate; this.gPan[gi] = Math.random();
                break;
              }
            }
          }
          this.cldW = this.cldW + 1 < CMAX ? this.cldW + 1 : 0;
          let wetL = 0, wetR = 0;
          for (let gi = 0; gi < this.CLD_GRAINS; gi++) {
            if (!this.gOn[gi]) continue;
            const len = this.gLen[gi], age = this.gAge[gi];
            const e = Math.sin(Math.PI * age / len), env = e * e;
            const gs = (this.frd(this.cldL, this.gPos[gi], CMAX)
              + this.frd(this.cldR, this.gPos[gi], CMAX)) * 0.5 * env;
            const pan = this.gPan[gi];
            wetL += gs * (1 - pan); wetR += gs * pan;
            this.gPos[gi] += this.gRate[gi];
            if (++this.gAge[gi] >= len) this.gOn[gi] = 0;
          }
          // sane() maps NaN/Inf to 0 (NaN fails both comparisons), so a grain
          // that read a poisoned ring cell can't NaN the mix or the feedback;
          // the ring then heals as new finite writes overwrite the poison.
          wetL = sane(wetL * cldGain); wetR = sane(wetR * cldGain);
          this.cldFbL = wetL; this.cldFbR = wetR;
          fxoL += wetL * cldMix;
          fxoR += wetR * cldMix;
        }
        spl0 += fxoL;
        spl1 += fxoR;
      }

      // ---- piano-string resonator (parallel, wet-only) ----
      if (presOn && presMix > 0.001) {
        // block DC before the strings: a near-unity comb integrates it
        this.prDc += 0.0004 * (pIn - this.prDc);
        // strings are driven through a soundboard, not hit directly: soften
        // the excitation (~3kHz) so transients bloom instead of clicking
        this.prIn += 0.35 * ((pIn - this.prDc) - this.prIn);
        const pAc = this.prIn;
        let wL = 0, wR = 0;
        for (let i = 0; i < this.PR_N; i++) {
          const base = i * this.PR_MAX, len = this.prLen[i], pos = this.prPos[i];
          const v = this.prBuf[base + pos];
          this.prLo[i] = sane(this.prLo[i] + presTone * (v - this.prLo[i]));
          this.prBuf[base + pos] = pAc * 0.2 + this.prLo[i] * presFb;
          this.prPos[i] = pos + 1 < len ? pos + 1 : 0;
          if (i & 1) wR += v; else wL += v;
        }
        wL = sane(wL) * 0.3; wR = sane(wR) * 0.3;
        spl0 += Math.tanh(wL) * presMix;
        spl1 += Math.tanh(wR) * presMix;
      }

      // ---- 4-band resonator (parallel, wet-only) ----
      if (mbrOn && mbrMix > 0.001) {
        const bnd = this.mbBnd, nrm = this.mbNrm, env = this.mbEnv;
        let E = 0;
        for (let k = 0; k < 4; k++) {
          // state-variable filter; we keep the bandpass leg
          const hp = mbIn - this.mbLo[k] - mbrDamp * this.mbBp[k];
          this.mbBp[k] = sane(this.mbBp[k] + mbrF[k] * hp);
          this.mbLo[k] = sane(this.mbLo[k] + mbrF[k] * this.mbBp[k]);
          const b = this.mbBp[k];
          bnd[k] = b;
          // Multiplying raw bands collapses toward silence (each is well under
          // 1), and the product's level would swing with the square/fourth
          // power of the input. Normalise each band to roughly unit amplitude
          // first, so the modes differ in TIMBRE, not in loudness, then scale
          // the result by the bank's own energy so dynamics still track.
          env[k] += (Math.abs(b) - env[k]) * 0.002;
          nrm[k] = Math.max(-3, Math.min(3, b / Math.max(1e-4, env[k] * 1.4)));
          E += env[k];
        }
        let wL2, wR2;
        if (mbrMode === 0) {              // SUM: parallel bank, formant-ish
          wL2 = (bnd[0] + bnd[2]) * 0.7; wR2 = (bnd[1] + bnd[3]) * 0.7;
        } else if (mbrMode === 1) {       // RING: adjacent bands modulate
          wL2 = (nrm[0] * nrm[1] + nrm[2] * nrm[3]) * E * 0.5;
          wR2 = (nrm[1] * nrm[2] + nrm[2] * nrm[3]) * E * 0.5;
        } else if (mbrMode === 2) {       // PAIR: two independent ring pairs
          wL2 = nrm[0] * nrm[1] * E; wR2 = nrm[2] * nrm[3] * E;
        } else {                          // MULT: all four, the wrecking mode
          wL2 = wR2 = nrm[0] * nrm[1] * nrm[2] * nrm[3] * E;
        }
        wL2 = Math.tanh(sane(wL2) * mbrG) * mbrNg;
        wR2 = Math.tanh(sane(wR2) * mbrG) * mbrNg;
        // products are not zero-mean: block the DC they leave behind
        this.mbDcL = sane(this.mbDcL + 0.0004 * (wL2 - this.mbDcL));
        this.mbDcR = sane(this.mbDcR + 0.0004 * (wR2 - this.mbDcR));
        spl0 += (wL2 - this.mbDcL) * mbrMix * mbrTrim;
        spl1 += (wR2 - this.mbDcR) * mbrMix * mbrTrim;
      }

      // cross-routing sources: this frame's buses feed the next frame, so a
      // part can modulate one that renders before it (1-sample delay)
      {
        let ds = 0;
        for (let c = 0; c < this.numLanes; c++) ds += pm[c];
        this.xSrc[1] = ds; this.xSrc[2] = pm[8]; this.xSrc[3] = pm[9]; this.xSrc[4] = pm[10];
        for (let q = 1; q < 5; q++) {
          const a = Math.abs(this.xSrc[q]);
          this.xEnv[q] = a > this.xEnv[q] ? a : this.xEnv[q] * 0.9995;
        }
      }

      // gentle safety limiter (protects against delay-feedback runaway)
      if (this.startFade < 1) this.startFade = Math.min(1, this.startFade + 1 / (srate * 0.015));
      const oL = Math.tanh(spl0) * this.startFade, oR = Math.tanh(spl1) * this.startFade;
      outL[f] = oL; outR[f] = oR;
      if (this.rec) {
        this.recBufL[this.recPos] = oL;
        this.recBufR[this.recPos] = oR;
        if (this.recStems) {
          const sb = this.stemBuf, i = this.recPos, sf = this.startFade;
          // the same transport-start ramp the master gets, so the stems stay
          // consistent with it rather than carrying the click it hides
          sb[0][i] = stD0 * sf; sb[1][i] = stD1 * sf;
          sb[2][i] = stB0 * sf; sb[3][i] = stB1 * sf;
          sb[4][i] = stM0 * sf; sb[5][i] = stM1 * sf;
          sb[6][i] = stC0 * sf; sb[7][i] = stC1 * sf;
          // everything the master carries that the parts do not: the whole fx
          // rack, the piano strings and the 4-band, taken pre-limiter
          sb[8][i] = (spl0 - (stD0 + stB0 + stM0 + stC0)) * sf;
          sb[9][i] = (spl1 - (stD1 + stB1 + stM1 + stC1)) * sf;
        }
        if (++this.recPos >= this.REC_CHUNK) this.flushRec(false);
      }
    }

    // restore the mod-LFO targets' base values (see the top of render)
    for (let i = 0; i < this.modSaves.length; i += 2)
      m[this.modSaves[i]] = this.modSaves[i + 1];

    // UI heartbeat: beat position + sounding pitch classes, ~every 8 blocks
    if (++this.tickN >= 8) {
      this.tickN = 0;
      const sc = new Float32Array(256);
      for (let i = 0; i < 256; i++) sc[i] = this.scopeBuf[(this.scopeW + 256 + i) & 511];
      this.post({
        type: 'tick', beat: this.gBeat, playing: this.playing,
        gsndB: this.gsndB, gsndM: this.gsndM,
        gsndC: Array.from(this.gsndC), gsndCn: this.gsndCn,
        azv: Array.from(this.azE),
        ener: Array.from(this.pEnerPrev).map(e => Math.min(1, e / 128 * 3)),
        scope: sc,
      });
    }
    return true;
  }
}

registerProcessor('supergnome', SuperGnomeProcessor);
