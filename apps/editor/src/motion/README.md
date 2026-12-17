# Motion

Every animation in the editor comes from this folder, so the whole app moves
with one set of timings and one feel. Nothing here knows about the canvas,
the document or the network: each helper takes plain values and callbacks,
so other features wire it in where they need it.

## What is here

| File                      | What it gives you                                                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.ts`, `motion.css` | Durations, easings, springs and agent timings, in TypeScript and as CSS custom properties. The two are kept equal by a test.                                |
| `spring.ts`               | Spring maths: progress, settle time, and a CSS `linear()` easing for a spring.                                                                              |
| `presets.ts`              | Ready transitions: `presenceMotion` for panels, drawers, sheets and popovers; `arrive` and `leave` for things that appear and go; `glide` for layout moves. |
| `presence.tsx`            | `<Presence>` mounts and unmounts a panel with its enter and exit motion, and makes it inert while it leaves.                                                |
| `root.tsx`                | `<MotionRoot>` tells every motion component whether reduced motion is on.                                                                                   |
| `layout.ts`               | FLIP helpers: capture a rect, then glide an element from where it was to where it is, scaled for canvas zoom.                                               |
| `cursor-spring.ts`        | `CursorSpring` and `useCursorSpring`: an agent cursor that glides to its target and lands in 160 to 260 ms without overshoot.                               |
| `sequence.ts`             | `createAgentWriteSequencer` and `useAgentWriteSequencer`: hold an agent's change until its cursor lands, or 80 ms after the patch, whichever comes first.   |
| `reduced-motion.ts`       | `useReducedMotion` and `useAgentMotion`, from the system setting and the `data-motion` and `data-agent-motion` attributes on `<html>`.                      |
| `probe.ts`                | A frame probe that counts dropped frames, for tests and for the browser console.                                                                            |
| `clock.ts`                | The clock every helper runs on. Tests pass `createManualClock()` to step time by hand.                                                                      |
| `dev/MotionLab.tsx`       | A page for trying every helper by hand.                                                                                                                     |

## Wiring it in

1. Import `motion/motion.css` once, next to the global styles.
2. Wrap the editor in `<MotionRoot>`.
3. For each sync subscription, create one sequencer with
   `useAgentWriteSequencer({ moveCursor, arrive })`. Feed it every
   `presenceUpserted` and every patch. `moveCursor(actorId, target)` sets the
   target that `useCursorSpring` follows; when the cursor's `onLand` fires,
   call `sequencer.cursorLanded(actorId)`. `arrive(patch)` is where
   the change is applied to the canvas.
4. Use `<Presence>` for panels and popovers, `arrive()` and `leave()` for
   nodes that appear and go, and `animateLayout` for nodes that move.

## Reduced motion

When the system asks for reduced motion, or `<html data-motion="reduced">` is
set, every helper becomes instant: panels and cards fade with no slide or
scale, layout moves jump, the cursor jumps to its target, and the sequencer
releases changes at once. `<html data-agent-motion="off">` turns off only the
agent cursor and its lead.

## Checking smoothness

`installFrameProbe()` puts the probe on `window.__delightFrameProbe`. Call
`start()`, do the thing, then `stop()` and read `report()`: `dropped` should
stay at 0 for normal editing.
