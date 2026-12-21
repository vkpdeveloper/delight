# Prototypes

A prototype says how a design responds when people use it: which screen a
button opens, which dialog slides up, what a tab or a toggle changes. In
Delight a prototype is part of the design itself. Agents write it in the same
TSX they design in, the editor's Preview plays it, `read` returns it as a map
a later agent can build from, and the React export turns it into callbacks
and local state.

The contracts are in `crates/protocol/src/prototype.rs` and its TypeScript
mirror `packages/protocol/src/prototype.ts`. This page explains them.

## 1. The model

A prototype is data, never code. Markup is still never run.

- **Interaction.** A layer carries a list of interactions. Each is a
  **trigger** (what the person does), an **action** (what happens) and an
  optional **intent**: a few plain words that say what the interaction means
  for the product, such as "Pay and show the receipt". Interactions are
  stored on the node (`Node.interactions`), so they are versioned, undone,
  checkpointed and attributed like every other part of a layer.
- **Flow.** An artboard can start a flow (`Artboard.flow`, with a `name` and
  a `description`). A flow is a named path through the prototype that Preview
  can play from its first screen, such as "Checkout" or "Onboarding".
- **Screen.** Any artboard is a screen. One screen shows at a time; overlays
  show on top of it.

Interactions on a layer run in list order. Several may share a trigger: their
actions run one after another, so `closeOverlay` then `navigate` closes a
dialog and moves on.

### Triggers

| Trigger         | When it fires                                                                   |
| --------------- | ------------------------------------------------------------------------------- |
| `click`         | A click or tap, or Enter or Space on a focused control.                         |
| `whileHovering` | While the pointer is over the layer. The action is undone when it leaves.       |
| `whilePressing` | While the layer is pressed. The action is undone on release.                    |
| `pointerEnter`  | The pointer moves onto the layer.                                               |
| `pointerLeave`  | The pointer moves off the layer.                                                |
| `keyDown`       | A key or shortcut (`Escape`, `ArrowRight`, `Mod+K`) while the screen shows.     |
| `afterDelay`    | Some milliseconds after the layer's screen opens, such as a splash that moves on. |

### Actions

| Action             | What happens                                                                 |
| ------------------ | ---------------------------------------------------------------------------- |
| `navigate`         | Goes to another screen. Back returns.                                        |
| `back`             | Closes the top overlay, or returns to the previous screen.                   |
| `openOverlay`      | Opens a screen on top: a dialog, a sheet, a drawer or a menu (`position`).   |
| `swapOverlay`      | Replaces the top overlay with another screen.                                |
| `closeOverlay`     | Closes the top overlay.                                                      |
| `scrollTo`         | Scrolls a layer into view.                                                   |
| `openUrl`          | Opens an `https`, `http`, `mailto` or `tel` address in a new tab.            |
| `set`              | Sets a variant (`variant: active`) or a property (`checked: true`) of an instance. |
| `toggle`           | Flips a boolean property, or a variant axis with two options.                |
| `show`             | Shows a hidden layer.                                                        |
| `hide`             | Hides a layer.                                                               |
| `toggleVisibility` | Shows a hidden layer or hides a shown one.                                   |

`set` and `toggle` work on the interaction's own layer unless they name
another with `nodeId`. In-screen state (what is shown, set or toggled) lasts
while the screen shows. Going back to a screen brings back its state, the way
a browser's back button brings back a page.

### Transitions

Screen changes take an optional transition: `animation` (`dissolve`, `push`,
`slideIn`, `slideOut`, `moveIn`, `moveOut` or `smart`), `from` (the edge the
new screen comes from: `left`, `right`, `top` or `bottom`; directional
animations only, `right` by default), `durationMs` (300 by default) and
`easing` (`linear`, `easeIn`, `easeOut`, `easeInOut` or `spring`; `easeOut` by
default). No transition means the change is instant. `back` and
`closeOverlay` play the arrival in reverse unless they name their own.
`smart` moves and resizes layers that have the same name on both screens and
dissolves the rest.

### Overlays

`openOverlay` takes a `position`: `center` (a dialog), `top`, `bottom`,
`left` or `right` (a panel, sheet or drawer along that edge) or `anchor` (next
to the layer that opened it, like a menu). `backdrop` dims the screen behind
(on by default except for `anchor`) and `closeOnOutsideClick` closes the
overlay when people click outside it (on by default). Escape always closes the
top overlay in Preview, as a real dialog would.

## 2. Writing a prototype

### In TSX

`<Interaction>` is Delight's own element. It goes inside the layer people act
on and never becomes a layer of its own. Every attribute is a static literal.

```tsx
<Button data-id="n_0193f2a4c1d27640" label="Pay now">
  <Interaction on="click" navigate="ab_0193f2a4c1d27211" transition="push" intent="Pay and show the receipt" />
</Button>
```

- `on` names the trigger. `keyDown` takes `shortcut="Escape"`; `afterDelay`
  takes `delay={1500}`.
- Exactly one action attribute names the action and its target:
  `navigate="ab_…"`, `openOverlay="ab_…"`, `swapOverlay="ab_…"`, `back`,
  `closeOverlay`, `scrollTo="n_…"`, `openUrl="https://…"`, `show="n_…"`,
  `hide="n_…"`, `toggleVisibility="n_…"`, `set="variant"` with
  `value="active"`, or `toggle="checked"`. `set` and `toggle` take
  `target="n_…"` to change another instance.
- A screen can be named by its ID or by its exact name (`navigate="Receipt"`);
  `read` always prints the ID. A name that fits more than one artboard fails
  and lists them.
- Transitions: `transition="push"`, `from="right"`, `duration={250}`,
  `easing="spring"`. `transition="instant"` is the same as leaving it out.
- Overlays: `position="bottom"`, `backdrop={false}`,
  `closeOnOutsideClick={false}`.
- `intent="…"` says what the interaction means, in up to 120 characters.

An element that holds only text stays a text layer and keeps its interactions:
`<span>Terms<Interaction on="click" openUrl="https://example.com/terms" /></span>`.

`read` prints interactions the same way, so a read followed by an unchanged
`replaceTsx` changes nothing. Leaving `<Interaction>` out of a `replaceTsx`
for an element that had some removes them, exactly as leaving out its
`className` removes its styles.

### As ops

- `patchNode` with `interactions` replaces a layer's whole list (an empty list
  removes them all).
- `insertNodes` takes `interactions` on each new node.
- `updateArtboard` with `flow: {name, description}` starts or renames a flow
  at that artboard; `removeFlow: true` ends it.

### Rules the write engine keeps

- A layer has at most 32 interactions, no two the same.
- A new or changed interaction must name a screen or layer that exists, a
  `set` or `toggle` must name a variant axis or property the instance has
  (with a value it accepts), `openUrl` must use an allowed scheme, `keyDown`
  must name a real key, and `afterDelay` waits at most 60 seconds.
- An interaction that was already stored is never checked again on an
  unrelated edit, so a screen deleted later never blocks work on the layer
  that linked to it. Lint reports it as `prototype-broken-link` instead.
- Duplicating layers, an artboard or a page keeps the interactions; links to
  layers inside the copy point at the copies, a duplicated artboard's links to
  itself point at the copy, and a duplicated page's screens link to each
  other. A duplicated artboard does not start the original's flow again; a
  duplicated page keeps its flows.
- Undo, and restoring a layer from history, put interactions back only where
  they still fit: a link to a screen or layer that is gone stays out, and so
  does a `set` or `toggle` the instance's component no longer takes.

## 3. Reading a prototype

`context` lists every flow. `read` with `format: "prototype"` returns a
`PrototypeMap`:

- from an `artboardId`: that screen and every screen it reaches;
- from a `pageId`: that page's screens and where they lead;
- with neither: every flow.

Each screen lists the screens that reach it and every interaction on its
layers with the layer, its element, the interaction itself and a sentence
such as `Click “Pay now” → go to Receipt (push from the right). Means: Pay and
show the receipt`. A link whose screen or layer is gone is marked `broken`.

For a coding agent this map is the brief: flows are user journeys, screens
are routes or views, `navigate` and `back` are route changes, overlays are
dialogs, sheets, drawers and menus, and `set`, `toggle`, `show` and `hide` are
local component state.

## 4. Playing a prototype

Preview (Shift+P, or the Preview button) plays the prototype full window,
the way people will use it. It opens on the selected screen, or on the
page's first flow, or on its first screen. Leaving Preview throws the session
away, like every preview state.

**The player.** Preview runs every trigger, keeps a history for Back, stacks
overlays with their backdrop, and animates each change with its transition.
In-screen changes apply to the real rendered components. Keys reach only the
top screen or overlay, and an `afterDelay` on a screen covered by an overlay
waits until the overlay closes.

**Flows and screens.** The sidebar lists every flow with its description,
and "Every screen on" the page for designs that have no flow yet. Under it
are the flow's screens in the order people reach them: breadth first from
the flow's first screen, following `navigate` links, including links from
inside an overlay. Overlays aren't steps; they open on a screen. A page's
screens read in rows, left to right. Clicking a screen jumps there.

**Stepping through.** The footer has Back (the prototype's own history),
Previous and Next (the flow's order, sliding in from their side), the
screen's place in the flow and Restart, which goes back to the flow's first
screen.

**Devices.** The top bar picks what the prototype plays on:

- **Design size**: the first screen's own width, as tall as a real device of
  that width (a long page scrolls inside it), in a phone, tablet or browser
  frame that fits the width.
- **Responsive**: fills the room; drag either side (or focus a side and use
  the arrow keys) to try other widths.
- **Custom size**: a width and height people type.
- **A device**: iPhone 16, iPhone 16 Pro Max, iPhone SE, Pixel 9, Galaxy S24,
  iPad mini, iPad Pro 11″, Laptop or Desktop, at their CSS viewport sizes and
  in their frame. Phones and tablets turn to landscape.

On a phone or tablet, screens scroll the way they do on one: no scrollbar
takes width, a thin indicator shows over the edge only while scrolling, and
a screen can scroll a little past its end so nothing stays under the frame's
rounded corners. In a browser frame or on a desktop size, the browser's own
scrollbar shows and the page lays out beside it, as in a real window.

The size on screen is Fit to screen (the default: shrink to fit, never
enlarge), Fit width, Fill screen or Actual size. The design's modes (such as
Light and Dark) switch from the top bar. The options menu turns the device
frame and hotspot outlines on and off, sets the background (the editor's, or
light or dark), hides the controls and lists the keys. Preview remembers
these choices in the browser.

**Hotspots.** A click that hits nothing outlines every hotspot for a moment.
Show hotspots (H) keeps them outlined.

**Keys.** The prototype hears every key first: a `keyDown` interaction on
the showing screen wins, and Escape closes the top overlay. Keys it doesn't
use are Preview's:

| Key           | What it does                          |
| ------------- | ------------------------------------- |
| → , Space, N  | Next screen in the flow               |
| ←             | Previous screen in the flow           |
| ⌫             | Back                                  |
| R             | Restart                               |
| Z             | Next size on screen                   |
| D             | Device frame on or off                |
| H             | Show hotspots                         |
| S             | Flows sidebar                         |
| F             | Full screen                           |
| ⌘\ or Ctrl+\  | Hide or show the controls             |
| ?             | Preview's keys                        |
| Esc, Shift+P  | Close Preview                         |

The editor's own shortcuts (tools, panels, zoom) are off while Preview is
open; the command menu and the editor theme still work.

## 5. Checking a prototype

Lint reports, on the issue list everyone shares:

- `prototype-broken-link` (warning): an interaction names a screen or layer
  that no longer exists, or a variant or property its instance no longer has.
- `prototype-keyboard-access` (warning): a `click` or `whilePressing`
  interaction is on a layer a keyboard cannot reach: a plain element, or an
  instance of a component that is not a control. Use the library's Button,
  or another control component, so the exported code works for everyone.
  Preview still lets keyboard users reach such a layer, so it can be tried.

## 6. Exporting a prototype

The React export keeps the prototype's meaning:

- Screen changes (`navigate`, `back`, overlays) become typed callback props on
  the exported component, named after the intent (`onPayAndShowTheReceipt`)
  or the trigger layer, with the sentence as their doc comment. The app wires
  them to its router.
- In-screen changes become local React state: `show`, `hide` and
  `toggleVisibility` render the layer conditionally, `set` and `toggle` hold
  the instance's variant or property in `useState`. Layers hidden in the
  design that an interaction can show are exported with their condition.
- `scrollTo` becomes a ref and `scrollIntoView`; `openUrl` opens the address.
- The manifest lists every interaction with its sentence and the callback it
  became.
