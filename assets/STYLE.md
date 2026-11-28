# Foreman SVG style guide

How to make README images that look like Foreman's own status pane: terminal-native, calm, precise. Every image ships as a dark and a light file built from the same source.

## 1. Principles

- **It's a status pane, not a marketing diagram.** Monospace, flat panels, thin strokes. No gradients except the 07:00 sunrise, no shadows, no illustrations, no emoji.
- **Colour carries meaning.** Each accent has one job (see 3). If a colour doesn't mean something, use a neutral.
- **Readable with the sound off.** At most 4 words on any label inside an animation. Static diagrams can use two short lines under a title.
- **Calm motion.** Things ease into place. Nothing bounces, overshoots, shakes or flashes faster than ~0.3s.

## 2. Canvas

| Image type | viewBox | Notes |
| --- | --- | --- |
| Animated hero / story | `0 0 960 480` | Scales to phone width cleanly |
| Static diagram | `0 0 1280 800` | Room for 3 columns of boxes |

- Header bar: `foreman` in cyan bold + image name in muted, then a 1px divider line across the full width.
  - 960 wide: `foreman` 15px at (28, 29), divider at y=44.
  - 1280 wide: `foreman` 20px at (40, 44), divider at y=66.
- Outer margin: at least 24px (960) or 40px (1280). Align to an 8px grid where you can.
- Static diagrams may use the faint dot grid background (24px pattern, r=1.1, `dot` colour). Animations don't, because it competes with motion.

## 3. Colour

Tokens come from the Tokyo Night (moon) terminal theme. Never hardcode a hex outside the palette dict.

| Token | Dark | Light | Use for |
| --- | --- | --- | --- |
| `bg` | `#1e2030` | `#f4f5f9` | Canvas |
| `panel` | `#222436` | `#eaecf3` | Boxes, lanes, cards |
| `border` | `#2f334d` | `#c9cede` | Panel strokes, divider lines |
| `fg` | `#c8d3f5` | `#343b58` | Titles, primary text, "You" box stroke |
| `muted` | `#7a83b0` | `#6f7697` | Secondary text, connector labels |
| `dim` | `#444a73` | `#b4b9cf` | Arrows, connectors, idle placeholders |
| `dot` | `#262940` | `#e4e6ee` | Dot grid only |
| `cyan` | `#86e1fc` | `#0f7a99` | Foreman itself, active work, progress, task chips |
| `yellow` | `#ffc777` | `#9a6700` | Attention: retries, review loops, cost, "needs you" |
| `red` | `#ff757f` | `#c5384b` | Failure only, briefly (a stalled worker) |
| `green` | `#c3e88d` | `#4f7a28` | Low risk |
| `sun` / `sun2` | `#ff966c` / `#ffc777` | `#e0782f` / `#f2b33d` | The 07:00 morning moment only |

Rules:
- Cyan means "Foreman / working". Yellow means "look at this". Don't swap them.
- Red never stays on screen. If something is still wrong at the end, it's yellow ("needs you").
- The light palette is darker on accents on purpose so they pass contrast on the pale background. Don't reuse dark accents on light.
- Tinted fills are the stroke colour at 8-12% opacity (`fill-opacity=".08"`).

## 4. Typography

- One font stack, everywhere: `ui-monospace, SFMono-Regular, Menlo, monospace`. Set it once in CSS on `text`.
- No web fonts. GitHub blocks remote loads in README SVGs, and embedding a font bloats the file.
- Plan widths at ~0.6em per character (14px text ≈ 8.4px per char). Check the longest line fits its box with 16px padding each side.

| Role | 960 canvas | 1280 canvas | Weight | Colour |
| --- | --- | --- | --- | --- |
| Brand (`foreman`) | 15 | 20 | 700 | cyan |
| Box title | 12-14 | 20 | 700 | fg |
| Body / sub line | 11 | 14 | 400 | muted |
| Connector label | 10.5 | 14 | 400 | muted |
| Loop / attention note | 10 | 14 | 400 | yellow |
| Clock | 17 | n/a | 700 | fg (yellow or sun at key moments) |

Copy style:
- Labels and status words are lowercase: `up next`, `review`, `needs you`, `round 2`.
- Box titles and PR titles are sentence case: `Pull request`, `#41 Add teams`.
- IDs are always uppercase and bold: `T1`, `W2`, `#41`.
- Use a plain dash (-), never an em dash.

## 5. Shapes and lines

| Element | Spec |
| --- | --- |
| Panel / box | `rx="8"`, `panel` fill, `border` stroke 1.5px |
| "You" box | Same, but `fg` stroke 2px |
| Foreman box | `cyan` stroke 2px + cyan tint at 8% |
| Task chip | 56 x 30, `rx="5"`, stroke 1.2px in its accent, bold centred ID |
| Risk pill | Height 18-19, fully rounded, outline only in the risk colour |
| Progress bar | Height 5, `rx="2.5"`, `border` track, `cyan` fill |
| Connector | `dim`, 1.5px, orthogonal (H/V) paths |
| Arrowhead | Open chevron marker (`M1 1L9 5L1 9`), stroke not fill, round caps |
| Loop / feedback path | `yellow`, 1.5px, `stroke-dasharray="6 5"`, yellow chevron |
| Placeholder area | `dim`, `stroke-dasharray="4 4"`, no fill |

- Each arrow is its own `<path>`. A marker only attaches to the end of a path, so `M.. V.. M.. V..` in one path gives one arrowhead.
- Hand-write shapes. No traced or exported paths.

## 6. Motion

- CSS `@keyframes` only. No JavaScript (GitHub strips it). SMIL is allowed but CSS is preferred for consistency.
- One loop length for the whole file, set once as `animation-duration`. The night story is 16s.
- Easing: `cubic-bezier(.45,0,.25,1)` on everything. Never `ease-out-back` or any overshoot.
- Animate only `opacity`, `transform: translate / scaleX / rotate` and `stroke-dashoffset` (for drawing paths).
- Fades: 0.15-0.35s. Moves: 0.3-0.5s. Hold the final frame for at least 3s before the loop restarts, and fade it out over the last ~0.25s so the restart isn't a hard cut.
- Pace for one idea at a time. If two things move at once, they should be the same kind of thing (three chips dropping into three lanes).

### Reduced motion

- Put every keyframe and `animation-*` rule inside `@media (prefers-reduced-motion: no-preference) { ... }`.
- The un-animated base styles must show the final frame. Story-only elements get base `opacity:0`; final-frame elements are visible by default.
- Test it: delete the media block and the image should still make complete sense.

## 7. Technical checklist

- [ ] Pure SVG, no `<script>`, no `<image href="http...">`, no `@import`, no external fonts.
- [ ] `role="img"`, a `<title>` and an `aria-label` that tells the whole story in one sentence.
- [ ] `width` and `height` set to match the viewBox.
- [ ] Under 60 KB each (static diagrams should be under 10 KB).
- [ ] Generated from one script with a `PAL = {"dark": ..., "light": ...}` dict, so both files always match. Edit the script, not the SVG.
- [ ] Both files rendered and checked at several timestamps before committing.
- [ ] Served with `<picture>`:

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/NAME-dark.svg">
  <img src="assets/NAME-light.svg" alt="One-line description">
</picture>
```

## 8. Naming

`assets/<subject>-<variant>.svg`, for example `foreman-night-dark.svg`, `how-it-works-light.svg`.
