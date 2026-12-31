# under/ — ReaPack repository for mima.chat/under

This folder is a hand-rolled [ReaPack](https://reapack.com/) repository served by
GitHub Pages. Friends import `https://mima.chat/under/index.xml` in REAPER
(Extensions → ReaPack → Import repositories…) and install from there.

- `index.xml` — the ReaPack index. Hand-edited, no generator needed.
- `index.html` — the secret landing page with install instructions (noindex'd).
- `supergnome/` — the actual files ReaPack downloads: the JSFX and the
  DR-55 starter samples.
- `gnome/` — the Web Audio port of SuperGnome (mima.chat/under/gnome).
  `gnome-worklet.js` is a line-for-line port of the JSFX @block/@sample
  sections (MIDI and stems removed, per-part volume added); `gnome.js` ports
  @gfx to canvas and owns the state, which mirrors the JSFX serialized memory
  layout exactly. The **desktop layout is that canvas** — dense, all on one
  page, drag-fields + live grids + the mixer knobs, plus a per-synth ENG
  button and a demarcated FX box drawn at the bottom (sends / delay / glitch
  / clouds). The **pocket layout** (`gnome-mobile.js`, auto-activated on
  coarse-pointer narrow screens) is a tabbed DOM UI built from the shared
  widget kit `gnome-ui.js` (steppers, segmented toggles, selects, grids,
  transport, section builders) via `createGnomeUI(window.gnome)`. A footer
  link switches layouts. If you change the plugin's sequencing/DSP, port the same
  change to the worklet; the tables (scales, progressions, euclid presets)
  are duplicated in both `gnome.js` and `gnome-worklet.js` and must stay in
  sync with the JSFX.

  Web-only additions beyond the JSFX live in the `>= 728` region of the
  shared memory block (so they persist and cross the worklet boundary like
  everything else):
  - per-synth **engine** (`ENG_A`): 0 classic osc, 1 plucked string
    (Karplus-Strong — RES = sustain, 100 = lossless/infinite for LATCH
    drones; CUT drives the shared post low-pass like every engine), 2 blown
    glass (stretched partials + shimmer + breathy onset, with a per-synth
    harmonic-cycle rate `GLC_A` that sweeps the emphasised partial for
    evolving drones — the GCY cell sits beside the ENG button now), 4 **throat
    drone** (`DRONE_OPEN_A`): a steady root plus an overtone that climbs the
    harmonic series with the OPN "mouth openness" cell — closed = low
    overtones, open = high, like sygyt overtone singing. OPN is an LFO target,
    so a slow sine literally makes it sing; pair with the LATCH envelope for
    endless drones.
  - a global **FX rack** (`FX_*`), dub delay → glitch → granulator (names
    are ours; the granular design is inspired by the open Mutable Instruments
    code but deliberately does not reuse Mutable module names), with a
    per-instrument → per-fx **routing matrix** (`SND_MTX`: part 0-3 drums/bass/
    melody/chords × fx 0-2 delay/glitch/clouds). Each fx stage has its own
    DR/BS/ML/CH sends, so any instrument can be dropped into just the delay,
    just the glitch, just the clouds, or any mix; `FX_FEED` still taps the
    whole mix into the head of the chain. The chain stays series, but sends
    inject at their stage (a part sent to CLOUDS only enters the granulator).
    Pre-routing (768-length) saves migrate their old single-bus sends onto the
    delay column. Drum sends are **per lane** (`DSND_A`): every drum lane has
    its own DLY/GLI/GRN mini-knob row in the SENDS matrix (LFO-able), so the
    snare can swim in delay while the kick stays dry; old all-drums sends fan
    out to every lane on migration.
    - dub delay with `DLY_PITCH` (repeats climb/fall — a two-grain
      resampler in the feedback path) and `DLY_REV` (reversed echoes); wow
      drift applies only when neither is engaged.
    - glitch (beat-synced stutter + bit/sample-rate crush).
    - granulator (`CLD_*`): a grain pool sprayed from recent
      audio, pitch-shiftable/reversible, with a feedback tail for the wash.
      Density maps to grain overlap (capped under the pool size) with a
      matched spawn interval + gain, so high density stays continuous.
  - **Perform mute/solo** (`MUTE_A` per drum lane, `MUTE_SYN`, `SOLO_LANE`,
    `SOLO_SYN`): the pocket KEY·MIX tab has a live mixer with M/S per channel.
    If any channel is soloed only soloed channels sound. Gated at the audio
    render so it responds instantly.
  - **Undo/redo** (canvas ⤺/⤼ buttons + Ctrl/Cmd+Z/Y, pocket transport
    chips): a burst of edits (one drag) coalesces into a single history entry
    committed shortly after you stop. **Named notes**: placing a roll note
    shows its note name (C#4, F6) or, on the chords part, the chord it builds
    (e.g. Bbm7) in the status line.
  - **Two generators, two buttons.** RND (per part, `synGenerate`) is purely
    random and key-independent — random rhythm + scale-degree scatter. GEN KEY
    (`synKeyGen`, on the canvas KEY row / "in key" in the pocket) writes a
    musical part that matches the master key and the **GEN style**
    (`GEN_STYLE`, `setStyle`): free / Appalachian / West African / Gamelan /
    Blues / Andalusian / Middle Eastern (each swaps the master scale to an
    idiomatic choice and steers the contour). GEN-KEY bass stays
    root/fifth-anchored and chords collapse to one held root chord while a
    progression is rotating the key.

  The canvas scales to fit the viewport width (no sideways scroll), so the
  mixer knobs (top-right) and the FX box (bottom) are always reachable, and
  drag-to-draw isn't swallowed by an overflow container. Drum lanes keep a
  per-lane sample picker (`SMP` field on the canvas; a Sample selector in the
  pocket drums tab), persisted per lane.
  Drum lanes are permanently paired with a sample via `LANE_SAMPLE` (no
  per-lane picker). Changing the memory layout or these offsets means bumping
  `MEM` and `STORE_KEY` in gnome.js and the mirrored constants in the worklet.

  **Sheet music (PDF)**: `gnome-score.js` renders the current pattern as staff
  notation — one system per pitched part (clef auto-picked from each part's
  pitch range so notes land on the staff, not stacks of ledger lines), plus a
  drum grid (x = hit, ◆ = accent).

  **The meter is derived, not guessed.** A signature `n/d` says: n notes of
  value 1/d to the bar, and a 1/d note lasts 4/d quarter notes. So let **one
  step be one unit of the signature**:

      d = 4 / stepdur        (the note value of one step)
      n = the step count

  This matches how you would work a signature out by ear: tap the pulse, find
  where the downbeat resets, count the beats between. **Reduction supplies the
  pulse** (halving until the quarter note is the beat, unless the numerator is
  odd or the meter is compound) and **the loop supplies the measure** — in a
  step sequencer the pattern restarting *is* the downbeat reset. A loop that is
  an exact multiple of the main pulse's bar is split into that many bars rather
  than printed as one enormous one: a 32-step sixteenth loop is **two bars of
  4/4**, not one bar of 8/4. A loop that doesn't divide by the reference keeps
  its own signature — that is real polymeter, not a mistake.

  What the rule does *not* do is read accents: it never inspects which hits are
  loud to find the downbeat, only the grid's geometry. In this sequencer that is
  almost always right, because the loop boundary is the strongest downbeat there
  is, but a pattern that internally groups against its own loop length will be
  barred by the loop rather than by the accent.

  SPAN never appears directly — it is what *sets* stepdur, and therefore the
  denominator. 16 steps on a sixteenth grid is 16/16, written **4/4**; 7 steps
  on an eighth grid is **7/8**; 8 steps of sixteenths (PM mode) is **2/4** —
  half a bar, which is what it really is. Reduction halves n and d together, so
  the bar length never changes; compound meters keep their eighth (**6/8**,
  **9/8**, **12/8** are not 3/4, 4½/4 and 6/4). The heading shows the **main
  pulse** — the first sounding drum lane, else the bass — and any part on a
  different grid carries its own signature, so genuine polymeter is notated as
  polymeter instead of being flattened to 4/4.

  Under the **golden loop** every part is written out over its whole 54-step
  cycle and the signature changes bar to bar — with a sixteenth grid that reads
  `1/16 · 1/16 · 1/8 · 3/16 · 5/16 · 2/4 · 13/16 · 21/16`. Parts on different
  grids reach the end of that cycle at different times, which is exactly what
  you hear. Long cycles get dense on the page: the renderer draws one
  unwrapped system per part, so a 54-beat melody is a very wide staff.

  A grid that doesn't divide into note values (a triplet feel, or a step count
  that doesn't divide the span) can't be given an honest simple signature, so
  the loop length is approximated and the page says so. `buildScoreModel` in
  gnome.js does the musical mapping (pitches match playback at the nearest
  semitone — microtonal scales are labelled as approximated). It's drawn as
  inline SVG into an on-screen preview and saved via the browser's
  print-to-PDF (`window.print`), so it works the same on desktop and iOS. The
  canvas has a ♪ PDF header button; the pocket has a "Sheet music (PDF)"
  action on the KEY·MIX tab.

  **Pocket navigation.** Both the FX tab and each part tab are **paged into
  sub-tabs**, on a wrapping two-row strip that sits directly under the main tabs
  so nothing needs scrolling to reach. FX: RACK · DELAY · GLITCH · GRAIN ·
  4-BAND · PIANO · CROSS · SPACE · FILLS · LFO. Each pitched part: **VOICE**
  (engine, wave shaping and motion — one decision about what it sounds like),
  **PATTERN** (the euclidean engine plus swing / nudge / humanise, since those
  are all about where hits land) and **KEY**. Drums get the same treatment with
  **SOUND** and **PATTERN** — "sound" rather than "voice", because a drum lane
  picks a sample rather than an instrument — and the sample chooser lives on the
  SOUND page. The **step grid stays pinned above the strip** in every case, with
  the lane picker above that on the drums tab, so the sequencer is what you see
  when you switch parts and the pages hang underneath it. The title and blurb are hidden in the
  pocket; they are landing-page furniture and on a phone they are just something
  to scroll past before you can play. **Long-press any control's label to cycle its LFO** — none →
  L1 → L2 → both — and a pulsing `∿1` / `∿2` / `∿12` badge shows what is driving
  it. The gesture is on the label rather than the +/− chips because those
  already use press-and-hold to auto-repeat. **GROW from the Game of Life** now
  sits on every sequencer tab beside the wheel-spin controls, with the life
  speed and seed / clear / step-once actions, so the colony can be driven
  without leaving the part you are editing. The colony itself is evolved on its
  **own animation loop**, not inside the canvas `draw()` — it drives sequencer
  content rather than pixels, and living in `draw()` meant it never advanced at
  all in the pocket layout.

  **Stems + packaging.** Arming **STEMS** (header button, or the ⚙ chip in the
  pocket transport) makes a take capture five extra stereo buses alongside the
  master: **drums / bass / melody / chords / fx**. The four instrument stems are
  tapped after panning; the fx stem is *derived by subtraction* — whatever the
  master carries that the parts do not — so the whole rack (delay, glitch,
  grain, piano strings, 4-band) lands in it and it can never drift out of sync
  with the routing. Stems are **pre master limiter**, which is what a DAW wants:
  `tanh(sum of stems) == master` to within 16-bit quantisation (measured 0.02%).

  **ZIP** packs the take into one archive — master.wav, a wav per stem, and the
  compressed copy — using a store-only zip writer (~40 lines with a CRC32
  table) rather than a vendored library, since WAV barely deflates anyway.

  **A compressed copy is recorded in parallel**, not re-encoded afterwards
  (re-encoding costs a second of wall clock per second of audio). Note:
  **browsers cannot encode MP3** — `MediaRecorder` supports AAC (`audio/mp4`)
  and Opus (`audio/webm`), never `audio/mpeg`, so takes come out as **.m4a**
  where AAC is available and .webm otherwise. A true .mp3 would need a
  JavaScript encoder vendored into the repo.

  **Tempo wobble** (`BPM_WOB` amount, `BPM_WRT` period, `BPM_WSH` shape) sits in
  the experimental strip with the golden-ratio toggles, because it moves the
  clock under everything. It takes **any of the seven LFO shapes**, not just a
  sine: a real player's push and drag is not a tidy period, so S&H lurches, the
  saws ramp and snap back, spline wanders and golden steps out by φ. The
  wobble's phase advances off the **base** tempo, never off its own output.

  **Timing robustness.** The beat clock is the one piece of state that, if it
  ever goes wrong, takes everything with it, so it is defended: `bpm` is pinned
  to 20-400 on arrival, `gBeat` and the wobble phase are checked for
  non-finiteness, and the wobble's phase advances off the **base** tempo rather
  than the wobbled one (feeding `effBpm` back into its own phase made it
  self-referential — one bad value would have latched forever). Each scheduler
  loop is capped at `SCHED_MAX` steps per render quantum, so a stalled or
  resumed audio thread cannot dump a whole pattern into one block.
  Backgrounding the tab **parks the context** rather than letting the audio
  thread fall behind and then race to catch up, and re-sends transport on the
  way back in.

  **FX timings run off the base tempo, not the wobbled one.** The delay line's
  length used to be `DLY_TIME × spb` with `spb` taken from the wobbled tempo —
  and a delay line whose length is moving is a pitch shifter, so tempo wobble
  was detuning the echoes and jolting the read pointer every block. The groove
  breathes; the effects hold still. Delay length also glides toward its target
  now, so changing TIME no longer snaps the read pointer.

  **NUDGE is a range, not a fixed offset** (`NDG_A`, `SND_A`): each hit picks
  its own amount between the grid and the full nudge, so a lane breathes instead
  of sitting exactly late. The amount is a deterministic hash of the absolute
  step index, *not* `Math.random()` — the scheduler scans a step of slack either
  side of each block, so a hit near a boundary is evaluated twice, and two
  different random values would make it double-fire or vanish.

  **A fresh gnome starts as a chill jam.** INIT (and a first-ever visit) no
  longer deals a neutral test groove — it opens playable: **90 bpm, A#
  Phrygian, I - IV**, with the parts generated in the **Ark** style. A **drone
  bass** whose opening is swept by LFO1 sits under a **glass pad** on the
  chords; the melody stays on the plain oscillator (a half-second swell with a
  long tail) so a fresh gnome never depends on a sample nobody has loaded yet.
  The drums swing (35/50) with the kick dragged 10% behind the grid, the rim
  runs its own 4-step loop on the 16th grid, and the parts sit in different
  feels — melody triplet, chords dotted. The **FX rack is already on** with a
  slow dotted delay carrying the chords, the **piano-string resonator** is lit
  with the kick playing into it, **fractal fills** are running, and LFO2 bends
  the tree while LFO1 breathes the drone. The rhythms and notes are still
  generated fresh every INIT — it's a mood, not a fixed song.

  **Presets** (A/B/C): full-groove slots stored in their own localStorage key,
  recallable live mid-playback (recall is a single undoable step). Canvas: tap
  A/B/C to recall, ALT/right-click to store, ⇩/⇧ save/load the current groove
  as a .json file. Pocket (KEY·MIX tab): per-slot load / save / ⇩ file / ⇧
  file. Groove files from the pre-routing layout migrate on import.

  **Solo/mute everywhere**: the canvas has an S button beside every lane and
  synth M (amber = soloed; any solo means only soloed channels sound); the
  pocket keeps the perform mixer. Sends can be switched **pre-fader** (PRE on
  the canvas FX row, "Sends tap" in the pocket rack): a part's fx wash then
  survives pulling its volume down. Live send cells glow in the FX box so the
  routing is visible at a glance.

  **Splice** (per-synth engine 4, `SPL_*`): a sampler voice for bass / melody
  / chords. Load a local audio file (ALT-tap ENG on the canvas, "load audio
  file" in the pocket) — it's persisted in IndexedDB — then crop it
  (`CRP◀/▶`; the window loops under HOLD/LATCH envelopes) and choose TRK
  (repitched per note, C4 = as recorded, glide works) or FIX + TUNE (plays at
  its own pitch, nudged ±12 semitones to sit with the tune). Chords play one
  splice voice per chord note.

  **Synth drums** (`SMP` = SYN, `D*_A` regions): a lane can synthesize its
  drum instead of playing a sample — swept-sine body (PIT = tuning, GATE =
  decay, sweep drops 808-style), noise mix, a fixed **30Hz sub** layer to
  beef up transients, and a click, all through the lane's filter. On the
  canvas the four LFO fields relabel to NSE/SWP/SUB/CLK for SYN lanes.

  **Crate digs**: WIKI pulls free audio from Wikimedia Commons (documented
  anonymous CORS; licence on each file's page), 78s pulls a public-domain
  78rpm snippet from the Internet Archive (1900–1922; the IA bot-blocks some
  networks, so this one may fail where WIKI works) — into a lane (USR) or a
  splice slot. Every import (file or dig) is peak-normalized. USR lanes get a
  `CRP` field (sample start %, LFO-able for slice motion).

  **3D space** (`PAN_AZ_A`, `PAN_FRC_A`): each part (drums/bass/melody/
  chords) has an azimuth — equal-power L/R plus a back-of-head lowpass so
  180° genuinely sounds behind you — on the SPACE cells / the pocket's
  "3D space" group. Azimuth is an LFO target (a saw orbits the part around
  your head); FRC uses the part's own energy as a physics force that shoves
  its angle around with damping, so loud hits send it wandering. Parts also
  **repel each other** when their angles crowd (scaled by the pair's FRC),
  and **BNC (bounciness)** sets how elastically a crowding pair trades
  momentum — 0 clumps, 100 is a full billiard bounce with less drag, so
  shoves carry the balls further around the head.

  **Two-column desktop canvas**: each synth section stacks its control rows
  with the piano roll directly beneath (left column), and the right column
  carries the captions plus a visual per section — an **XY oscilloscope** for
  the bass (the waveform plotted against a delayed copy of itself: sines make
  ellipses, saws make angular figures; fed by a worklet tap in the tick
  message), a paintable **Game of Life** for the melody (HighLife B36/S23 on
  a torus; the melody seeds cells as it plays, CLR clears, the ×N button sets
  the speed from ¼ to 4 generations per beat, and the GROW toggle lets the
  colony occasionally rewrite melody notes — undoably), and the **harmonic
  pitch wheel** for the chords. The scope is also **an instrument**: dragging
  the figure drives a tanh waveshaper on the bass (up = drive/fold, right =
  skew/asymmetric bias — even harmonics), right-click resets it clean, and
  because the worklet shapes the signal before the scope tap, the figure on
  screen is exactly the waveform you hear (drive and skew are LFO targets;
  the pocket exposes them as Shape drive / Shape skew on the bass).

  The chords band's right column is the **HARMONY panel** — the global key
  controls (master KEY / SCALE / PROGRESSION / SPEED, the B/M/C key-lock +
  harmony-speed toggles) live here, next to the wheel, instead of on the top
  KEY row (which now just shows the current key and points down to the panel).
  The wheel plots each part as a **draggable marble** — bass (outer), melody
  (middle), chord root (inner): drag one to retune that part in semitone
  steps. A key-locked part's marble drags the **master key** (everything
  moves together); an independent part's marble moves just that part's base
  note. **SPIN** (off / 4 / 2 / every beat) walks roots around the wheel as
  the pattern plays, and the **B / M / C chips** beside it pick which parts
  join the rotation (chords by default) — so you can orbit the bass and
  melody through the scale too, with voice leading smoothing the chord
  inversions (pocket: "Wheel spin" rate on the chords tab, a "Join wheel
  spin" toggle on each part).
  The FX band's right side holds the **3D dome** (top-down head view, one
  ball per part at its live azimuth, sized by energy, draggable to re-place a
  part) beside the SENDS mini-knob matrix and the SPACE / MOD cells. The
  header volume knobs stay where they were.

  **Ghost-fill cells**: right-clicking a drum step now cycles hit → 2nd-cycle
  → **ghost fill** (teal) → off; a ghost cell rolls two soft grace notes into a
  half-velocity hit — snare ghosts on demand, no fractal machinery required.
  Bigger L-system fills (level ≥ 2) also land a half-size run at the middle of
  the loop, not just the tail. The FX rack stages run **in parallel**: each fx
  hears only its own sends (delay also takes FEED) and returns wet-only, so
  glitching a snare no longer glitches the mix and the granulator no longer
  swallows the dub delay. Style + progression names use Earthsea island names
  wherever they used to reference real-world music.

  **Fractal fills** (`FRC_*`, `DFILL_A`/`SFILL_A`): a classic **L-system**
  decides WHEN fills land; a per-part **density** decides HOW MUCH. Pick a
  ruleset — ALGAE (Lindenmayer's original A→AB, B→A), THUE (Thue–Morse,
  evenly-spread fills), CANTOR (bursts), SIERP, or PLANT (a bracketed tree
  whose branch depth becomes the fill size); its expansion is read one symbol
  per pattern loop as a fill **level** (0 = play the base loop, 1–3 = grow a
  fill). Every drum lane and each of bass/melody/chords has its own density
  cell, **D0–D7**: D1 adds a single soft extra hit at normal step rate (a tiny
  tail variation), D7 subdivides up to 4× into a long crescendo run (the
  radical self-similar flurry) — so a snare can roll at D6 while the kick sits
  at D1 and the bass at D2 stays musical. Fill hits walk the part's own active
  steps in order, rising a scale degree per motif cycle, velocities cresting
  into the downbeat. **Fractality** (`FRC_AMT`, LFO-able) scales every fill
  the L-system asks for, and **bend** (`FRC_BEND`, LFO-able) bows the visual
  tree AND swings the fill timing — bent trees play crooked. Controls live in
  the CHORDS band's right column; the **combined visualizer** beside them puts
  the rotating turtle-drawn tree *inside* the harmonic wheel (scope-style: a
  sine-driven ring, breathing landmark circles, wobbling stroked part markers
  you can still drag to retune), with the **fill map** along the bottom (one
  bar per loop, taller = bigger fill, lit = now) and the SPIN chips in the
  box's footer. **Click a branch of the tree to play that branch's fill** over
  the next bars — deeper branches fire bigger fills. Fills are computed live
  in the worklet from the base pattern (no extra storage), so editing a part
  instantly reshapes its fills. Pocket: a "fractal fills" group on the FX tab
  with per-part density steppers.

  **Drag-and-drop chips**: the **GEN** chip (HARMONY panel — STYLE and GEN
  moved down from the top row) is dragged onto bass, melody or chords to write
  just that part in key, so it can't be mis-clicked; the **L1/L2 ARM** chips
  drag onto any assignable field to toggle it as an LFO target directly (a
  plain tap still arms the old way); and the **WIKI / 78s dig chips** drag
  onto a specific drum lane to dig into THAT lane (a tap keeps the old
  first-USR-lane behaviour). A ghost chip follows the pointer during the drag.
  **GATE now truncates sample playback** on drum lanes (50% = one step, 200% =
  four, with a short fade), not just the SYN voice — and fill hits are gated
  to their sub-step so flurries stay tight.

  **Mod LFOs** (`MLFO_A`, `MOD_TGT_A`/`MOD_MSK_A`): two global assignable
  LFOs with rate / depth / shape each. Canvas: ARM L1 or L2 on the FX box's
  MOD row, then tap any value field to toggle it as a target (tap again to
  remove; amber/teal corner ticks mark assigned fields); pocket: pick a
  target from the list and assign. Up to 16 assignments, stored in the
  shared memory block so they persist and ride presets/groove files. The
  worklet overwrites each target with its modulated value at block start
  (swing = ±depth/2 of the target's range) and restores the base afterwards,
  so the UI always shows and edits base values. Targets include lane
  pitch/filter/velocity/swing, synth cutoff/resonance/wave/velocity/gate,
  splice crop/tune, every fx parameter, the send matrix, and the tempo
  wobble. A **tempo wobble** (`BPM_WOB/BPM_WRT`) breathes the master bpm
  against a slow sine, and LFO shapes include an invertible saw (`SW↑`).

  **Header mixer extras**: the tempo-wobble AMT/period cells sit beside the
  mixer knobs now, and each drum lane gets a **mini volume knob** (`DVOL_A`,
  LFO-able) next to the part knobs. The 3D dome is drawn scope-style (sine-
  driven rings, wobbling stroked marbles) and marbles carry **inertia**: drag
  and release mid-swing to *throw* one — it coasts around the head with only
  light drag (BNC eases it further) and a whisper of homing. The tree's bend
  is gentler and every branch droops the way it already leans, so stem and
  leaves bow together.

  **Golden ratio** — φ woven in as *behaviour*, not proportion:
  - **Golden φ scale** (`SCL` last entry): seven degrees placed by the golden
    angle around the octave (0, 108, 283, 567, 742, 850, 1025 cents) — a pitch
    sunflower. Selectable like any scale.
  - **φ tuning** (`PHI_TUNE`, the gold φ chip on the fractal row / "φ tuning"
    in the pocket): scales every degree so the octave becomes a golden sixth
    (833c) — intervals lean toward φ-ratios, "always almost familiar, never
    settling." Note-name and wheel displays stay 1200-based (an approximation).
  - **BELL engine** (ENG 6th, `BELL_STK_A`): a struck bell / gong. Partials
    follow a church bell's inharmonic set (hum, prime, minor tierce, quint,
    nominal) with three **φ-spaced upper partials** for the shimmer, and every
    partial decays at its own rate — higher ones die first, which is the core
    bell cue. The register decides the character automatically: low notes toll
    for many seconds with a heavy hum (church bell, gong), high notes clang
    short and noisy (kettle drum, hand bell). **STK** beside ENG is mallet
    hardness (brightness + attack noise); DEC scales the ring; the partials
    warble slightly against each other so it breathes like real metal.
  - **PIANO engine** (ENG 7th, `PNO_A`): hammered strings that ring long.
    **PED** beside ENG is the sustain pedal — it lengthens the ring and lets a
    chord's strings bleed into each other (sympathetic resonance). The bleed is
    AC-coupled and scaled by the loop's own losses, so the coupled bank blooms
    without ever self-oscillating.
  - **Golden echo** (`DLY_GLD`, the GLD cell on the dub-delay row): six delay
    taps spaced by cumulative ×φ intervals, compressing (500→309→191…) or
    expanding — ripples obeying a growth law instead of a metronome. Each echo
    falls by 1/φ and the taps are normalised as a group, so it sits at the same
    level as the plain delay; the recirculation is scaled down because the six
    taps multiply whatever feeds back (otherwise it burns out past FB 50%).
  - **Two LFO shapes**: SPL (spline drift — cosine-slewed sample-and-hold, a
    smooth wander) and GLD (golden rise — an exponential staircase whose treads
    grow ×φ; on a filter it opens 200→324→524→848…).
  - **Fibonacci GROW**: the Game-of-Life colony picks cells to write by a
    golden-angle walk (each pick 0.618 around the colony — sunflower coverage,
    no clumping) with a φ-bias (61.8% place / 38.2% erase).

  **4-band resonator** (`MBR_*`, the 4-BAND row in the rack + the **4B** column
  in SENDS): the input is split by **four resonant bandpass filters**, then the
  band outputs are **summed or multiplied** according to the mode. Multiplying
  band outputs is ring modulation by a carrier derived from the signal itself,
  so the sidebands track the material rather than sitting at a fixed frequency
  — gentle and vocal on a synth pad, total wreckage on an acoustic loop.
  - `SUM` — the four bands added: a formant/resonator bank, the gentle end.
    It is *darker* than the dry signal (it is, after all, four bandpasses).
  - `RING` — neighbouring bands multiply each other: metallic but still pitched.
  - `PAIR` — two independent ring pairs, one per side: wide and hollow.
  - `MULT` — all four multiplied: intermodulation wreckage, the harsh end.
    This mode is mono by nature (multiplication is commutative, so there is no
    honest way to make the two sides differ); the dry path stays stereo.
  - `FREQ` sets the lowest band, `SPRD` the spacing between bands (packed into
    a formant, or fanned across the spectrum), `Q` the ringing, `DRV` the output
    saturation, `MIX` the return level. All are LFO targets.

  Each band is normalised by its own slow envelope before the multiply modes
  use it. Without that, multiplying four signals that are each well under 1
  collapses toward silence and the level swings with the *fourth power* of the
  input; with it, the modes differ in timbre rather than loudness (measured
  spread between the four modes: **1.45×**). The output is DC-blocked, because
  products are not zero-mean. It is parallel and wet-only like the piano
  strings, fed by its own per-lane and per-part sends.

  **The experimental strip** runs across the very bottom of the canvas, behind
  caution stripes: a snail (whose shell is a real logarithmic spiral, growing
  by φ per turn), two hazard signs, the word EXPERIMENTAL, and the only two
  controls that retune or re-time *everything* — **φ tuning** and **φ loop**.
  They used to sit up on the fractal-fills row, where they looked like ordinary
  per-part options; they are not. The strip lights amber when either is on, and
  reads out the live loop length. In the pocket both toggles carry a ⚠.

  **Golden loop** (`GLD_TIME`, the φT chip in the experimental strip): tempo,
  grid and step length are all **untouched** — what changes is **how many steps the loop runs
  before it snaps back to step 1**. The loop grows **1 · 1 · 2 · 3 · 5 · 8 ·
  13 · 21 steps** and starts over (21 is the ceiling because the sequencer tops
  out at 32 steps). A 16-step pattern therefore plays a one-step stutter, then a
  fragment, then most of itself, then more than a full lap — the same hits
  landing somewhere new every pass. It's the zoetrope idea made literal: a loop
  that grows. Each part loops in *its own* steps, so parts on different grids
  drift against each other in golden proportion. Fills follow the growing loop
  (they land at the end of whatever the current loop is); the Game of Life,
  wheel spin and the beat-synced effects stay on the real clock. A gold barline
  in the drum grid shows where the current pass wraps, and the panel reads out
  the loop length (`LOOP 5 steps`).

  **Piano-string resonator** (`PRES_*`, `PSND_A`/`PLSND_A`): a rack of strings
  with the sustain pedal down, tuned to two octaves of the chords part's key.
  It has its own **PNO column** in the SENDS matrix, so any drum lane or part
  can be played *into* the piano — the sympathetic strings ring in the key, the
  way playing into an open piano sounds. MIX / PED (decay) / TONE (string
  damping) live on the PIANO STR row of the FX box. The input is DC-blocked
  *and* softened (~3kHz) — strings are driven through a soundboard, so a
  transient blooms instead of clicking.

  **Cross-routing** (`XSRC_A`/`XAMT_A`/`XMODE_A`): each pitched part can pick
  another instrument as a modulator — **RING** (it amplitude-modulates this
  part, offset so a silent source dims rather than erases), **DUCK** (classic
  sidechain: drums duck the bass) or **DRV** (the source drives this part into
  distortion). One row per part on the FX box's CROSS strip; sources read the
  previous frame's bus, so any part can modulate any other.

  **Recording**: the worklet streams its master output (post-FX, post-limiter)
  to the main thread as PCM chunks; gnome.js encodes a 16-bit stereo WAV on
  stop and hands it off via the Web Share API (iOS "Save to Files") with a
  download-link fallback. Both layouts expose a REC button; the save button
  fires from a fresh user tap so mobile browsers allow the share/download.

  **Home screen**: the page is an installable web app — `manifest.webmanifest`,
  `icons/` (PNGs rendered from `icon.svg`), and `sw.js`, which precaches
  everything so it opens offline. `gnome-install.js` registers the worker and
  drives the pocket footer's "add to home screen" link. On every web release
  bump `APP_V` in `gnome.js` **and** the `?v=` tags in `index.html` together;
  a new script or bundled sample also has to be added to `FILES` in `sw.js`.

  **Crackle**: `gnome-worklet.js` has to stay inside its time budget on a phone.
  `warmUp()` rehearses every branch of `render()` when the engine loads, because
  the browser drops the compiled code (and runs several times slower for a
  while) the first time it meets a new one mid-song. When you add an engine, fx
  or mode, switch it on in some of the `warmUp()` setups too. Retriggered voices
  carry their cut-off level as a fading offset (`vTail`/`svTail`), and faders,
  mutes and panning are slewed, so neither clicks.

## Releasing an update

1. Edit `supergnome/sequencer_supergnome.jsfx` (or add/replace sample wavs).
2. In `index.xml`, add a **new** `<version>` block above nothing in particular —
   ReaPack picks the highest `name` — with a bumped version (e.g. `1.0.1`),
   fresh `time`, a changelog, and the same `<source>` lines (plus any new files).
   Keep old `<version>` blocks if you want downgrades to stay available;
   replacing the block also works.
3. Push to the default branch. Pages redeploys; users get the update on their
   next ReaPack synchronize.

Install targets (REAPER resource path): the JSFX lands in
`Effects/under/SuperGnome/`, the wavs in `Data/supergnome/` — the JSFX's
sample-picker sliders read `Data/supergnome/`, so that path must not change.
