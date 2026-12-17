# Spec: "Big Mama" off the lighthouse and clearer forecast → scene link

Source: feedback from Nazaré Waves (nazarewaves.com), e-mail of 2026-12-16, thread "Nazaré Waves Simulator":

1. *"In the interface, for me it's not very clear that when I choose a future date in the forecast, that it's reflected on the graphical scene."*
2. *"Your model is missing the big mama that breaks just in front of the lighthouse, the 30 meters one, with the extreme conditions."* (reference video: "O Gigante Invisível. Hugo Vau (primeira parte)", https://youtu.be/GfF4zJCkRI8)

Status: implemented 2026-12-17 (see "Implementation notes" at the end).

---

## 1. Findings from the current model

The field was solved offline (`computeWaveField` on `nazare-region.bin`) and the tallest
depth-limited breaker was found in the bay. The breaker height is min(Hs · gain · biggest set, breaker limit).

| Swell | At `PEAK` (-150, -450) | Tallest breaker in the bay |
|---|---|---|
| Extreme preset: Hs 9 m, 18 s, 305° | depth 14.3 m, gain 1.36 → capped at ~15–17 m | **26.5 m** at (-410, -240), depth 21.9 m, gain 1.96 |
| Hs 12 m, 18 s, 300° | depth 14.3 m, gain 1.28 | **28.5 m** at (-410, -210), depth 24.0 m |
| Hs 14 m, 20 s, 300° | depth 14.3 m, gain 1.24 | 27.5 m at (-260, -1140), outer canyon rim |

Biggest set factor (`max(SET_PEAKS)`) = 1.54 · Hs.

Conclusions:

- **The physics already makes a big mama.** Refraction focusing plus the wave reflected off the canyon
  rim (gain ≈ 2, crossing seas raise the breaker limit) gives a 26–29 m breaker about 390 m straight
  seaward of the fort (`FORT_POSITION` = (-335, 145)), i.e. *in front of the lighthouse*.
  No hand-placed amplification is needed, and none should be added (see CLAUDE.md / waveField.ts).
- **It is not seen** because:
  - the set clock is anchored on `PEAK` (`swellClockStart`), 600 m further north, where the 14 m
    depth caps waves at ~15–17 m;
  - only the biggest of 8 sets (one every ~30 min at 18 s) reaches it at Hs 9 m;
  - the `peak` camera looks at (-110, -315), north of the spot, and nothing points the user to it.
- The dense ocean mesh (4 × 2.5 m, x ∈ [-600, 800], z ∈ [-800, 350]) already covers the spot,
  so no new geometry is needed.

---

## 2. Big Mama

### 2.1 Locate it from the solved field (no hard-coded hotspot)
- New pure function in `waveField.ts`: `bigMamaSpot(field, near = FORT_POSITION, radius = 700)`.
  It scans the solved field cells within `radius` of the fort and returns the cell with the
  highest `min(gain · maxSet, limit(depth, crossing) / Hs)` (plus `depth`, `gain`, `crossing`).
  It runs once per solve (~1.5 k cells, negligible next to the ~250 ms solve). The field object
  gets an optional `bigMama: { x, z, depth, gain, crossing }`.
- `PEAK` stays as the outer peak; `BIG_MAMA_FALLBACK = { x: -410, z: -240 }` is used when the scan
  finds nothing (e.g. a southerly swell).

### 2.2 Make the biggest set arrive there
- Generalize `swellClockStart(field, anchor = PEAK)` to take the anchor point.
- On big days (Hs ≥ 8 m, period ≥ 15 s) WaveMesh anchors on `field.bigMama` and starts **one set
  before the biggest set of the cycle**, so the big mama arrives within ~3–4 min of loading or
  changing preset. The set statistics stay unchanged (Hs is still exact); only the start moment is chosen,
  as today.

### 2.3 Preset and camera
- New preset `bigMama` ("Big Mama"): Hs 12 m, 18 s, 300°, light offshore E wind (~5 kn), secondary
  swell 1.5 m, foam 1.0. With the model this gives ~28 m at the spot. The existing `extreme` preset is kept.
- New camera view `lighthouse`: from the headland just south-west of the fort, ~55 m up, looking
  WNW at the spot. This is the angle of the famous photos, with the red tower in frame. `presetViews.bigMama = 'lighthouse'`.
- The ControlPanel preset row gets the new button.

### 2.4 Rendering checks (no new systems)
- At ~28 m in 22 m of water, check in the browser that the face pitches cleanly
  (`swellSurface` shoal/lip terms), that foam and spray cover the break, and that sound gives a
  crash at the spot (Soundscape probes: add one probe line through `field.bigMama` if the current
  lines miss it).
- Surfers on tow-in days: allow the lineup to use the big-mama spot when it is the tallest
  breaker (`lineupZ` already looks for where set waves start breaking; verify only).

---

## 3. Forecast → scene clarity

### 3.1 Scenario state in App
`App` holds `scenario: { kind: 'live' } | { kind: 'forecast', entry } | { kind: 'custom' }`:
- startup / "NOW" → `live`; picking an hour → `forecast`; any ControlPanel change to swell/wind
  fields (or a preset) → `custom`.

### 3.2 Scene badge (always visible, also in the iframe embed)
A compact chip under the header, e.g.:
- `● LIVE · now · 4.5 m 14 s NW`
- `◆ FORECAST · Sat 20 Dec 14:00 · 8.5 m 17 s NW · wind 6 kn E` + **[Back to now]**
- `✎ CUSTOM` (preset name if a preset was picked) + **[Back to now]**

When the scenario changes, the chip briefly highlights (CSS pulse, ~1 s), so picking an hour
visibly changes something even when the panel covers most of the screen on mobile.

### 3.3 Forecast panel
- The hour button whose values are **in the scene** shows a "▶ in scene" marker. The panel can
  still show another day, so this is not the same as the button you last browsed.
- Under the details: "Applied to the scene", or "Not applied (custom settings)".
- On mobile, picking an hour closes the panel so the scene is visible. On desktop it stays open.
- For a forecast with Hs ≥ 6 m the camera flies to `peak` (Hs ≥ 8 m and period ≥ 15 s: to
  `lighthouse`), as the presets already do.

### 3.4 Model readout (links forecast numbers to what you see)
In the forecast details and the badge tooltip: **"Biggest set wave at the lighthouse ≈ X m"**,
computed as `min(Hs · gain · maxSet, limit)` at `field.bigMama`. Hs in the forecast is a
significant height. This shows why a 9 m forecast gives ~26 m faces.

---

## 4. Out of scope / open questions

- **"Additional improvements related to simulation precision"**: the 16 Dec e-mail has no
  further precision remarks beyond the two items above. If they came from somewhere else (another
  e-mail, a call, the Hope et al. paper thread of 25 Nov), they still need to be added here.
- Possible precision follow-ups of our own (not requested, not planned yet):
  - local re-solve near the fort on the 10 m `detailGrid` (the hotspot is ~3–4 cells of the
    30 m region grid, so its gain depends on few samples);
  - an automated regression script (like the probe used for §1) that prints the peak and big-mama
    heights per preset, so later tuning can't silently lose the big mama.
- CLAUDE.md describes `WaveMesh.tsx` as the 300 × 300 m CPU mesh. Today it only wraps FarOcean,
  Surfers and Soundscape. Update the description along with this change.

## 5. Acceptance

- Big Mama preset: within 5 min of selecting it, a breaker ≥ 27 m (crest-to-trough at break,
  verified by the probe script and visually) breaks 300–500 m seaward of the fort, framed by the
  `lighthouse` view.
- Extreme preset: the tallest set reaches ≥ 25 m at the same spot.
- Picking any forecast hour changes the scene badge immediately. "Back to now" restores live mode.
- `bun run build` and `bun run lint` pass. FarOcean shader and the CPU formulas stay in sync
  (only `swellClockStart` and the anchor change, and the shader is not touched).

---

## Implementation notes (2026-12-17)

- The scene caps heights softly at the depth limit (`swellSurface`), so the drawn biggest wave is
  ~15-20% below the hard min() in §1. `biggestWave()` uses the same soft cap. `bigMamaSpot()`
  takes Hs because a bigger sea breaks in deeper water, and it only considers cells where the
  biggest set actually breaks.
- Preset `bigMama`: Hs 12 m, 18 s, **315°** (not 300°: at 315° the spot is closest to the fort,
  (-410, -180), ~335 m out), wind 4 m/s from 80°. Readout ≈ 28 m.
- Simulated over 12 min at the spot (crest-to-trough, with side bands): Big Mama ≈ 30-32 m
  at t ≈ 3.3 min; Extreme ≈ 25-26 m at t ≈ 3.6 min.
- `lighthouse` view: camera (-250, 92, 420) on the Sítio ridge, target (-420, 10, -200).
- No Soundscape change was needed: the probe lane at x = -450 already runs through the spot.
  Surfers were left as they are.
- The field is solved in App (`useWaveField`) and passed to Scene → WaveMesh.
- `bun run lint` fails on its own: the repo has no `eslint.config.js` (ESLint 9). That predates
  this change.
