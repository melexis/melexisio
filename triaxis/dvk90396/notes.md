# DVK90396 — notes on the Joystick Calibration tab

Review of how the tab calibrates today, and what could make it better. Nothing here is
implemented yet.

## What the tab does today

It is manual tuning, not a calibration. The tab shows live angles; the gains, k1/k2,
o11–o22 and the zero are typed or clicked in by hand. Nothing measures the stick and
works those numbers out.

Where each setting lives:

| Setting | Where it goes | How long it lasts |
|---|---|---|
| Gains (1-pixel, 2-pixel) | Register 0x00 on the chip (the RAM copy, not NVRAM) | Until power-off, Reset chip (RT) or Recall (HR). Store (HS) makes it permanent. |
| k1, k2, o11–o22, formula, pixel pitch | This browser's storage | Across reloads, this browser only. The chip never sees them. |
| Zero Position | Page memory | Until the page reloads. |

The angle and tilt maths (`../angle_calib.js`) runs in the page. The chip only sends raw
field values.

## How a joystick like this is usually calibrated

Once per unit:

1. **Centre.** Stick released: record each channel's resting value and subtract it in the
   field domain, before the angles are computed. This removes the chip offset, the magnet's
   placement error and, for the 1-pixel side, stray fields. The page today only subtracts a
   zero from the final angle.
2. **Sweep.** Move the stick slowly around its full circle at the end stop for a few
   seconds and fit an ellipse to the points. The fit gives the gain per axis (k1, k2), the
   cross-coupling (o terms) and the true centre. Scaling the fitted circle to radius 1 makes
   the end stop the rim in every direction. Today the rim is a fixed 60° of angle change,
   whatever the stick's real travel.
3. **Save** the result as a per-device profile, so it is only redone when the hardware
   changes.

Then a deadzone at the centre and, if needed, a linearity table.

## Problems in the current formulas and code

Most important first.

1. **Press detection can mistake tilt for a press.** It uses `hypot(Z02, Z13)` against a
   fixed 10 mT/mm (`ui/calibration.js`, `process`). The bench notes in `angle_calib.js`
   (`calculateSfiDifferentialAngles`) say Z02/Z13 are the channels that follow the tilt
   direction, so a hard tilt can show PUSHED. A press brings the magnet closer: every
   gradient grows while their ratios stay about the same. Better: the total gradient
   magnitude against its resting value from the Centre step.
2. **The 1-pixel mT values are about 3× high at gain 37.** The conversion uses 20 LSB/mT,
   which holds only at the factory 1-pixel gain (9). With gain 37 the "no magnet" threshold
   of 2 mT really triggers around 0.7 mT. The angles are ratios and are not affected; the
   thresholds and the displayed mT are. Fix: scale the conversion by the gain in use.
3. **The display tilt scaling is confusing.** The tilt command is ±1 at 60° of angle change,
   the display multiplies it by 90 against a 60° radar, so the rim is reached at 40° of real
   angle change. Copied from the voxdale page so both match. The sweep (step 2) would
   replace it with the stick's measured travel.
4. **One frame mixes three moments in time.** Each frame is three separate single
   measurements (pixels 0–1, pixels 2–3, the gradients), because one measurement holds at
   most six channels. While the stick moves they come from different moments. The green
   radar only needs the four gradients, which fit in one measurement. Averaging fewer
   pixels for the red side, or burst mode, would make frames consistent and faster.
5. **The smoothing depends on the frame rate.** The factor is 0.35 per frame, so the lag
   changes with the bus (SPI against I²C at 100 kHz). Base it on elapsed time instead.

Worth keeping:

- The ratio-based atan2 maths largely cancels the magnet's temperature drift.
- The tilt is clamped by its length, so diagonals do not snap to 45°.
- The 2-pixel gradients cancel uniform stray fields.

## Proposed: guided calibration

A **Calibrate** button that runs:

1. Release the stick: record the resting values and the resting magnitude.
2. Rotate at the end stop for 5 s: fit k1/k2, the o terms, the centre and the full-scale.

The result is saved as a profile that can be exported and imported as JSON. Along with it:
press detection relative to the resting magnitude, the mT scale following the gain, a
deadzone, and a time-based smoothing. The manual fields stay so the fitted values can be
adjusted by hand.

Items 1, 2 and 5 of the problem list are small fixes that can be done on their own.
