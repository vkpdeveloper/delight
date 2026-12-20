# Delight design system

Last updated 18 December 2026.

## Overview

This is the design system for **Delight**: its look, tokens, type, spacing, components, layout and agent experience, written for our stack: React with TypeScript, Tailwind CSS v4 (CSS-first `@theme` tokens), shadcn/ui as the component source and Base UI for interactive primitives.

**What Delight is.** A self-hosted design tool. One Rust application serves the React editor, an MCP endpoint at `/mcp`, WebSocket live updates and document operations. Each project lives in one portable `.delight` file (a versioned SQLite database) holding designs, the component library and named checkpoints. Agents connect over MCP and edit the same artboards a person is watching. The editor has exactly two editor themes, Light and Dark.

**How to read this doc.** Every value is marked:

- **Confirmed** means it comes from the Delight spec.
- **Proposed** means Delight’s own design choice, a starting value to tune during the build.

### Delight’s character

Delight should feel calm, clear and quick: a tool that gets out of the way so the work is the only thing that stands out. It is simple to pick up, pleasant to look at for hours, and never flashy. Reserve gradients for the Delight mark and primary actions. Avoid glows, glassy panels and purely decorative animation. The one blur is a dialog’s backdrop, a light 2px softening of the editor behind it so the dialog is plainly the thing to answer.

Motion is part of the feel, not decoration: every surface arrives from where it belongs (a menu grows out of its button, a dialog scales up into place, an island glides in from its edge), every press is felt (buttons and tools press in slightly), and things leave faster than they arrive. Motion explains a change and then gets out of the way; when nothing is changing, nothing moves.

**The five things that define Delight’s look and feel (proposed)**

1. **Calm canvas, floating islands.** The canvas runs edge to edge. The layers panel, the inspector and the tool dock float above it as rounded white islands with a hairline border and one soft shadow, 8px in from the window edge. The canvas never feels boxed in by chrome.
2. **Warm stone neutrals.** Greys are slightly warm, like stone, never blue-grey or pure grey. Text is a soft near-black. The result reads friendly and quiet instead of clinical.
3. **One blue accent.** The selection handles on the Delight mark set the focus color. Selection, primary actions and active tools use the same family of blues. Every other color on screen belongs to the person’s design or to an agent.
4. **Agents are teammates you can see.** Each agent has its own color and a rounded-square avatar (people are circles). While it works, a small tag on the artboard says who it is and what it is doing, its writes land inside a dashed outline in its color, and a plain-language activity list sits in the inspector. Nothing about an agent glows or flashes.
5. **Readable, not cramped.** 13px panel text, 28px fields and 30px rows: compact enough for a pro tool, roomy enough that a first-time user is never squinting. Every control has a visible label or tooltip with its shortcut.

## Layout and shell

### What Delight needs (from the spec, confirmed)

- **Top bar items**: project and page, save state (Saved, Saving, clear failure), version history, preview, zoom.
- **Compact tool strip**: select, pan, artboard, frame, text, basic shapes.
- **Left panel**: switches between pages and layers, the component library, and assets. Search expands only the relevant branches of a large tree.
- **Canvas**: infinite; artboard names just outside their bounds; selection outlines and guides while editing; editor controls hidden in presentation.
- **Right inspector** follows the selection: geometry and layout for frames, type controls for text, properties, variants and Reset for linked instances. **Issues** opens on demand and can focus a layer.
- **Three contexts**:
  - Full browser: the full layout.
  - Agent browser pane (narrow, inside Codex, Claude Code or T3 Code): both panels collapse into drawers, one open at a time; Fit allows for the open drawer; selection and zoom survive the pane being resized; Issues, Follow agent and Edit/Preview all work without a second window.
  - Phone: open links, pan, pinch zoom, review, change preview modes, read findings, compare versions; details in a bottom sheet; precise authoring stays on desktop.
- No horizontal page scroll at any width, and every action has a keyboard route.

### Delight’s editor layout (proposed)

There is no full-width top bar. The canvas fills the window, and three islands float over it:

- **Left island (layers)**: its header holds the Delight mark and the project name, with the save state beside it as a quiet word (“Saved”, “Saving…”, or a red “Not saved, retry”). Under it, a segmented control switches Layers, Library and Assets. Then the Pages section and the Layers section, split by a hairline. Pages is collapsible, marks the open page with a check in the gutter and medium weight (never a fill, so it can't be mistaken for a selected layer), and names the open page beside its title while folded. Layers has a Find button in its header that opens the search field in place (⌘F does the same). There is no footer. (Changed in the sidebar redesign: the header's page dropdown repeated the page list, and the component and token counts were developer detail, so both went. The page dropdown stays in the narrow pane layout, which has no page list.)
- **Left island grid**: everything lines up on three edges. Boxes (row highlights, fields, buttons) sit 8px in from the island edge. A 16px gutter from 12 to 28px holds chevrons, the current page's check and the search glass. Section titles, page names, typed search text and layer icons start at 28px, and layer names start 6px after their 16px icon. The layer tree indents 16px per level, so a child's chevron sits under its parent's icon. Row controls on the right are 24px boxes that end 8px from the edge. Section headers are 32px; page and layer rows are 30px.
- **Right island (inspector)**: its header holds presence (people as circles, agents as rounded squares), version history, Preview and Share. Then the tabs Design, Prototype, Activity and Issues. Design holds collapsible sections that follow the selection: Layout, Auto layout, Appearance, Fill, Stroke, Text, Effects, Export. Prototype lists the selected layer's interactions as plain sentences and edits them, or starts a flow at the selected artboard; while it is open the canvas draws each link from its layer to the screen it opens (solid for screens, dashed for overlays, red when the screen is gone) and a flow badge above each flow's first screen. Activity lists what each agent is doing. Issues lists findings.
- **Tool dock**: a pill centered at the bottom of the canvas with the tools (select, pan, then a divider, artboard, frame, text, rectangle, ellipse, line), and the zoom percentage at its right end. Tools are 36px circles. The active tool sits on a solid iris disc with its icon in white, and the disc glides from the old tool to the new one on the layout spring. Tools press in slightly while held.
- **Canvas**: warm light stone. Artboards are white with a hairline ring, never a shadow. Artboard names sit just above the top-left corner in 12px muted text, and turn iris when the artboard is selected. Selection handles are 8px white squares with a 2px corner and an iris edge; the selection’s size (W × H) sits under it in a small iris pill.
- **Empty page**: a page with no artboards shows one card in the middle of the visible canvas: “This page is empty”, one line on what to do, an Add an artboard button and its A shortcut. Picking the artboard tool turns the card into “Click to place an artboard”. Only the card takes the pointer, and it goes with the first artboard.
- **Focus mode**: ⌘\\ hides both islands and leaves the dock, so the whole window is canvas. Presentation hides everything.

This covers every top bar item the spec asks for: project, page and save state in the left island header; version history and preview in the right island header; zoom in the dock.

### Delight shell sizes (proposed)

| Region        | Size                                         | Notes                                                                                       |
| ------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Island inset  | 8px from the window edge and between islands | The canvas shows through the gaps                                                           |
| Left island   | 248px, resizable 220 to 360                  | Collapses to a drawer under 1024px                                                          |
| Right island  | 264px, resizable 240 to 340                  | Collapses to a drawer under 1024px                                                          |
| Island header | 44px                                         | Project, page and save state on the left; presence, history, preview and share on the right |
| Tool dock     | 44px tall pill, 36px round buttons           | Bottom center, 12px above the window edge                                                   |
| Canvas        | the whole window                             | Never covered by more than one drawer at a time                                             |

Breakpoints for the editor chrome (not for artboards): drawers below 1024px; below 640px the islands become one bottom sheet and the dock stays.

### Projects home (proposed)

A left sidebar (account, search with ⌘K, Recent, Projects, Archive, Settings) and a grid of project cards on the warm canvas color. Each card is a white 16px-cornered tile with a hairline ring and 6px of padding, so its cover sits in a tinted 10px-cornered well, with the name and edit time under it. On hover a card lifts 2px, takes the island shadow and a slightly darker ring, and its cover leans in to 103%. On the first load the cards rise in one after another, 30ms apart; loading placeholders shimmer. “New project” is the one iris button at the top right, and N starts one from anywhere on the page.

## Color

Delight’s interface is quiet on purpose: warm stone neutrals for every surface, a soft near-black for text, and one accent, Delight iris, that only ever means selected, focused, active or primary. Agents bring their own colors, but only while they work. The person’s design is the most colorful thing on screen.

All text pairs below meet WCAG 2.2 AA (4.5:1 or better), checked when this doc was written.

The mark in `apps/editor/public/favicon.svg` is a tilted selection frame with four handles and two eyes. It uses a blue gradient from `#368AFF` to `#1D4CF8`. Primary buttons use the same direction with a darker first stop (`#2A66FF`) so white text stays legible in both themes.

### Light editor theme (proposed)

| Role          | Value   | Use                                                                        |
| ------------- | ------- | -------------------------------------------------------------------------- |
| Canvas        | #F1F0EC | Behind artboards, and the projects home background                         |
| Island        | #FFFFFF | Panels, popovers, menus, dock                                              |
| Field         | #F6F5F2 | Inputs and selects at rest                                                 |
| Hover         | #F0EFEB | Row and ghost button hover                                                 |
| Segment track | #EDECE8 | Segmented controls, the track behind the active item                       |
| Border        | #E6E4DF | The one hairline color                                                     |
| Text          | #1C1B19 | Main text and values (17:1 on white)                                       |
| Muted text    | #6B6862 | Labels, section icons, placeholders (5.5:1 on white)                       |
| Faint text    | #8A877F | Disabled text and decorative marks only; never text a person reads (3.6:1) |
| Iris          | #1D4CF8 | Selection, active tools and links (6.1:1 with white)                       |
| Focus ring    | #1F5DFF | Matches the selection handles on the mark                                  |
| Iris soft     | #EBF1FF | Selected layer row, active tool background                                 |
| Destructive   | #B91C1C | Delete and error text, white text on it (4.5:1 on its own 12% tint)        |

### Dark editor theme (proposed)

| Role                    | Value                            |
| ----------------------- | -------------------------------- |
| Canvas                  | #161615                          |
| Island                  | #1F1F1D                          |
| Popovers, menus         | #262624                          |
| Pressed segment, toggle | #3A3934, a step above its track  |
| Field                   | #2A2A27                          |
| Hover                   | #2C2C29                          |
| Segment track           | #2A2A27                          |
| Border                  | #34332F                          |
| Text                    | #EDECE8                          |
| Muted text              | #A3A19B                          |
| Faint text              | #77756F                          |
| Iris and focus ring     | #6B9BFF, with #0A1A4A text on it |
| Iris soft               | #1A2850                          |
| Destructive             | #F87171, with #161615 text on it |

### Agent colors (proposed)

Delight allows up to six agents, so each agent gets its own color. Iris is kept for the person’s own selection, so no agent ever uses it, and a person can always tell their selection from an agent’s work.

| Agent   | Light           | Dark    |
| ------- | --------------- | ------- |
| Agent 1 | Teal #0F766E    | #2DD4BF |
| Agent 2 | Amber #B45309   | #FBBF24 |
| Agent 3 | Rose #BE123C    | #FB7185 |
| Agent 4 | Sky #0369A1     | #38BDF8 |
| Agent 5 | Green #15803D   | #4ADE80 |
| Agent 6 | Fuchsia #A21CAF | #E879F9 |

The light values carry white text at 4.5:1 or better, so they work as avatar and tag fills. In dark, tags use the color as fill with #161615 text.

### Editor theme versus project tokens (confirmed)

Delight has exactly two editor themes, Light and Dark. Changing the editor theme never changes a project’s tokens or modes. A project’s own colors live in its token layers (primitive → semantic → component → instance), with modes such as Dark for color. So the editor palette above is chrome only and must never leak into artboards.

## Typography

### Principles (proposed)

- One family for the whole interface: **Geist** for UI and **Geist Mono** for numbers in code, token names, hex values and the names of an agent’s Delight tool calls (such as write or lint). Agent tools and models (Claude Code, Claude Opus 5.5) are names, not code, so they use Geist. Both are open source and self-hosted.
- Sentence case everywhere, including section titles. No uppercase labels.
- Weight and color do the work; sizes stay close together inside the editor.
- Tabular numbers in every numeric field, so values do not jump while scrubbing.
- No display face inside the editor; artboards always use the project’s own fonts.

### Scale (proposed)

| Token     | Size / line height | Weight      | Use                                                                |
| --------- | ------------------ | ----------- | ------------------------------------------------------------------ |
| text-2xs  | 11 / 14            | 500         | Field prefix letters, badges, shortcut hints                       |
| text-xs   | 12 / 16            | 400 and 500 | Field values, artboard names, captions                             |
| text-sm   | 13 / 18            | 400 and 500 | Panel body: layer rows, menus, buttons, tabs, section titles (500) |
| text-base | 14 / 20            | 400         | Dialog body, comments, activity sentences                          |
| text-lg   | 16 / 24            | 600         | Dialog titles                                                      |
| text-xl   | 20 / 28            | 600         | Projects home headings                                             |
| text-2xl  | 28 / 34            | 600         | Empty states and first run                                         |

Section titles in the inspector (Layout, Fill) are 13px medium in the main text color, so the panel reads as a clear list of headings with quieter muted labels under them.

## Spacing, radii, borders and shadows

### Spacing (proposed)

A 4px base grid (1 = 4, 2 = 8, 3 = 12, 4 = 16, 5 = 20, 6 = 24, 8 = 32). Inside islands: 12px horizontal padding, 8px between related fields, 16px between inspector sections. Sections are separated by space and a hairline, so the panel breathes without wasting width.

### Control heights (proposed)

| Control                                    | Height |
| ------------------------------------------ | ------ |
| Inspector field, select, segmented control | 28px   |
| Layer row, page row, menu item             | 30px   |
| Panel section header (Pages, Layers)       | 32px   |
| Button (editor default)                    | 28px   |
| Dock button                                | 36px   |
| Island header                              | 44px   |

### Radii (proposed)

| Token       | Value  | Use                                                      |
| ----------- | ------ | -------------------------------------------------------- |
| radius-sm   | 4px    | Checkboxes, swatches, small badges                       |
| radius-md   | 6px    | Fields, buttons, menu items, layer rows, tooltips        |
| radius-lg   | 10px   | Project card covers, the action card on the home sidebar |
| radius-xl   | 12px   | Islands, popovers and menus                              |
| radius-2xl  | 16px   | Dialogs, sheets, project cards, the empty page card      |
| radius-full | 9999px | Tool dock, people avatars, cursor name pills, agent tags |

Agent avatars use radius-md on a square, so agents and people never look alike.

### Borders and focus rings (confirmed)

**Every border and every focus ring is drawn inside the element's edge, never outside it.** A control's outline marks where the control is; a ring that spills past the edge makes the control look bigger than it is, crowds its neighbours and gets cut off by the panel around it.

- One hairline color for everything (#E6E4DF light, #34332F dark). Islands, popovers, menus, dialogs, cards, secondary buttons and keycaps get a 1px hairline drawn inside: `inset-ring inset-ring-border`, never `ring-1`.
- Where a picture fills the tile (project covers, thumbnails, artboards, swatches, slider tracks) the hairline is `hairline-over`: a 1px outline at −1px, which sits over the picture instead of under it.
- Fields have no border at rest; they sit on the island as a slightly darker fill. Hovering a field or select draws the hairline inside it (`hover:inset-ring hover:inset-ring-border`).
- Focus is one 2px iris ring inside the control: `focus-visible:focus-ring`, or `focus-within:focus-ring` / `has-focus-visible:focus-ring` on a field's wrapper. It is an outline with a −2px offset, so it paints over the control's content and still shows on a card whose cover fills it. Never `ring-2`, `ring-offset-*`, `outline-offset-2` or any other ring outside the edge.
- A control filled with iris (the primary button, the active dock tool) sets `--focus-ring` to its text color, so the ring reads on the fill.
- A checkbox shows focus on its whole row (`has-focus-visible:focus-ring`), since a ring inside a 14px box would vanish once it is ticked.
- The one exception is a halo: the 2px ring in the island color that cuts a status dot or a stacked avatar out of what it overlaps. It is a gap, not a border.

### Shadows (proposed)

Shadows are soft and few. Artboards never get one. Each is a tight contact shadow under a soft ambient one, so a surface reads as resting on the canvas rather than glued to it.

- shadow-island: 0 1px 1px rgb(28 27 25 / 0.03), 0 2px 6px rgb(28 27 25 / 0.04), 0 10px 28px rgb(28 27 25 / 0.06)
- shadow-popover: 0 1px 2px rgb(28 27 25 / 0.05), 0 4px 12px rgb(28 27 25 / 0.07), 0 18px 44px rgb(28 27 25 / 0.12)
- shadow-dialog: 0 2px 4px rgb(28 27 25 / 0.04), 0 12px 24px rgb(28 27 25 / 0.08), 0 32px 72px rgb(28 27 25 / 0.16)
- shadow-raised (active segment, buttons): 0 1px 2px rgb(28 27 25 / 0.08)
- In dark, shadows use black at about twice the opacity, every raised surface adds a faint 1px top highlight (white at 4 to 6%), and the hairline ring does most of the work.

## Iconography (proposed)

- lucide-react at 16px with a stroke of 1.5, imported one by one so the bundle only carries what is used, through a small `Icon` wrapper that sets size and stroke.
- Icons sit in the muted text color and darken to the main text color on hover or when active.
- Layer tree icons tell type at a glance: frame, image, text, component, instance. The component glyph is Delight’s own four-dot diamond, drawn to match lucide’s weight; instances use the same glyph outlined.
- Section actions in the inspector (add, more) appear on hover, so a quiet panel stays quiet.

## Components mapped to shadcn

The Delight spec fixes the stack: React with TypeScript, Tailwind v4, shadcn/ui on Base UI primitives, and CVA for variants. Components are restyled only through tokens and CVA variants, never with one-off classes, because the spec’s shadcn lint rules ban restyling, raw colors, arbitrary values, inline styles, unknown classes and non-static class names.

| Delight element                                   | shadcn / Base UI component                                                | Notes                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layers, Library, Assets; Design, Prototype, Activity, Issues | `Tabs` with `variant="segmented"`                                         | 28px, segment track, active item white with shadow-raised                                                                                                                                                                                                                                                                             |
| X, Y, W, H, gap and padding fields                | `Input` with a prefix slot (`InputGroup`)                                 | Prefix letter in muted text; drag the prefix to scrub (Shift ×10, Alt ÷10); tabular numbers; sums like `12*2`; arrows apply at once; focus selects all; Escape leaves the field                                                                                                                                                       |
| Fit or Fixed, blend mode                          | `Select`                                                                  | 28px                                                                                                                                                                                                                                                                                                                                  |
| Layer tree                                        | `Collapsible` rows in a virtualized list                                  | 30px rows; selected row in iris soft; search expands only matching branches                                                                                                                                                                                                                                                           |
| Tool dock                                         | `ToggleGroup` in a pill, `Tooltip` with the shortcut                      | Single select, 36px round items, active item on a solid iris disc that glides                                                                                                                                                                                                                                                         |
| Alignment grid, direction                         | `ToggleGroup`                                                             |                                                                                                                                                                                                                                                                                                                                       |
| Radius, opacity                                   | `Slider` beside an `Input`                                                |                                                                                                                                                                                                                                                                                                                                       |
| Checkboxes such as Clip content                   | `Checkbox` with a `Kbd` hint                                              |                                                                                                                                                                                                                                                                                                                                       |
| Right-click and layer menus                       | `ContextMenu`, `DropdownMenu` with `Kbd` on the right                     | 12px corner, 6px padding, 30px rows; highlighted item in hover color, never a solid fill; delete and remove rows read red; separators run edge to edge                                                                                                                                                                                |
| Tooltips                                          | `Tooltip`                                                                 | The one inverted surface: a near-black chip on light, a lifted grey chip on dark, 26px tall, label and shortcut keycap                                                                                                                                                                                                                |
| Shortcut hints                                    | `Kbd`                                                                     | A small keycap: hairline ring and a heavier bottom edge                                                                                                                                                                                                                                                                               |
| Color and token picker                            | `Popover` from the swatch, on Base UI `Slider` and `Tabs`                 | Custom tab: color area, hue and opacity sliders, eyedropper, hex and %. Tokens tab. Fields read pasted codes in any form (`ffda61`, `##ffda61`, `rgb()`, CSS names). Token names shown, never raw hex, in Guided and Strict modes                                                                                                     |
| Share, New project                                | `Button` (default = iris)                                                 | One primary button per view                                                                                                                                                                                                                                                                                                           |
| Secondary actions                                 | `Button variant="secondary"` and `variant="ghost"`                        |                                                                                                                                                                                                                                                                                                                                       |
| Presence                                          | `Avatar` group                                                            | People round, agents rounded square, agent dot while working                                                                                                                                                                                                                                                                          |
| Panels                                            | `ResizablePanelGroup` inside islands                                      | `Sheet` drawers in the agent pane; bottom `Drawer` on phone                                                                                                                                                                                                                                                                           |
| Long panels                                       | `ScrollArea` (`components/ui/scroll-area.tsx`)                            | The bar floats over the content's right edge and takes no width: 6px, hidden until the panel is hovered or scrolled. Tabs and headers stay pinned above it on the same 12px gutter as the content. Every scrolling panel, dialog body and the projects home use it; menus and select lists keep a thin native bar that shows on hover |
| Comments                                          | `Popover` with avatars, time, reply `Textarea`                            |                                                                                                                                                                                                                                                                                                                                       |
| Follow bar                                        | Small pill at top center with Stop and Esc hint                           | Ends on any manual pan, zoom or select                                                                                                                                                                                                                                                                                                |
| Agent tag on the artboard                         | Custom, built on `Badge`                                                  | See the agent section                                                                                                                                                                                                                                                                                                                 |
| Activity tab                                      | List of agent steps                                                       | See the agent section                                                                                                                                                                                                                                                                                                                 |
| Issues                                            | Inspector tab with a list of findings                                     | Each finding can focus its layer                                                                                                                                                                                                                                                                                                      |
| Version history, checkpoints                      | `Sheet` list; Preview, Compare, Restore; `AlertDialog` to confirm restore | Restore offers “Use current library” or “Preserve appearance”                                                                                                                                                                                                                                                                         |
| Save state                                        | Quiet text in the left island header                                      | Saved, Saving…, or a clear failure with Retry                                                                                                                                                                                                                                                                                         |
| Status                                            | `Badge`                                                                   |                                                                                                                                                                                                                                                                                                                                       |
| Confirmations                                     | `Dialog`, `AlertDialog`                                                   |                                                                                                                                                                                                                                                                                                                                       |
| Notifications                                     | `Sonner` toasts, bottom center above the dock                             | Short, no icons unless an error                                                                                                                                                                                                                                                                                                       |

### Button variants (CVA, proposed)

- `default` uses the blue gradient and white text, with a faint top highlight and a darker bottom edge so it reads as a raised key. One per view.
- `secondary`: white with a hairline ring.
- `ghost`: no fill until hover.
- `destructive`: red text on ghost; filled red only inside confirm dialogs.
- `link`: iris text, underline on hover.
- Sizes: `xs` 24px, `sm` 28px (editor default), `md` 32px, `lg` 36px for the projects home, `icon` 28px square.
- Every button presses in to 97% while held and springs back on release.

**Accessibility (confirmed).** WCAG 2.2 AA for the editor, axe-core in CI, every action reachable by keyboard, visible focus rings (2px iris drawn inside the control's edge, see Borders and focus rings), and reduced motion honored.

## Agent design experience and motion

Agents work beside the person, in plain view, like a teammate at the next desk. The person always knows which agent is working, where, and what it has done, and nothing an agent does ever moves their view or covers their work.

### Where prompts come from (confirmed)

The person types prompts in Codex, Claude Code or T3 Code, and the agent reaches Delight through its MCP server at `/mcp`. Delight has no chat box of its own in v1. In the agent browser pane, Delight is the canvas beside the terminal.

### Target flow, step by step (proposed)

1. **Start.** An empty canvas, the islands, nothing selected.
2. **The prompt.** In their coding tool the person types “build my playlist screen with real data”.
3. **The agent arrives.** Its teal rounded-square avatar joins the presence row in the right island. Activity shows “Codex is reading the selection”, then “Read the PlaylistView component”, then “Fetched 10 tracks”. Reading never changes the canvas.
4. **The agent creates an artboard.** A new artboard named “Playlist / Desktop” appears at its set size. A small teal tag sits on its top-right corner: the agent’s name and what it is doing, “Codex · Writing”, with three soft dots.
5. **Writes land in place.** Each element first shows as a dashed 1px teal outline at its final position, so nothing shifts. The content fades in inside it. The header, navigation, each track row, the player bar and the cover art fill in one by one. Once an element is filled, its outline turns solid, then fades away.
6. **Real copy.** The title and description switch from placeholder to real text with the same fade.
7. **Done.** The tag changes to “Codex · Done, 38 changes” for a few seconds, then fades. The avatar stays in presence, still, with no dot, until the agent disconnects. Activity keeps the steps, and “Compare with last checkpoint” sits at the bottom.
8. **Parallel work.** “now generate the mobile screens” creates three phone artboards side by side. Each gets its own tag and fills in at the same time.
9. **Back to code.** “let’s build this into my codebase” makes the agent read the layer tree and the JSX structure. Activity shows the reads; the canvas does not change.

Throughout, the person’s own viewport never moves unless they choose Follow.

### Delight’s agent rules (spec rules confirmed, visuals proposed)

- **Presence.** Up to six agents at once, each with a name and a color. Agents are rounded squares in the presence row, people are circles. An agent’s square shows the real logo of the tool it runs in (Claude Code, Codex, Cursor and so on), ringed in the agent’s color, so two agents in the same tool still look apart; an agent from a tool Delight doesn’t know shows its initials on its color. A small dot in the agent’s color shows while it works. Presence is never saved into the file.
- **Tool and model names.** Wherever an agent is named, its tool and model read as a person would say them: “Claude Code · Claude Opus 5.5”, “Codex · GPT-6.3 Astra”, never a raw ID such as claude-opus-5-5 and never a client version. Reasoning effort is stored but never shown. The details card on an agent’s avatar shows its logo, name, tool and model, all in the UI font.
- **Agent tag.** One tag per artboard an agent is writing to, on the artboard’s top-right corner, outside its bounds: a 22px full pill in the agent’s color with the tool’s logo as a round chip, its name in semibold and a one-word state (Reading, Writing, Checking, Done) after a small breathing dot. Clicking the tag opens that agent’s Activity.
- **Cursor.** Show a labelled cursor only when the agent has a real position, such as a selected layer. Never invent a moving cursor. The pointer is a soft, rounded arrowhead in the actor’s color with a white edge and a two-layer shadow. Its label sits against the pointer’s tail: a 22px pill in the same color whose corner nearest the pointer stays tight (4px), with the tool’s logo as a round chip, the name in semibold and the model at 75% opacity. While an agent writes, the write’s label shows as a second line and the pill becomes a 12px-radius card. Labels carry a faint inner highlight and the same two-layer shadow, so they read on both light and dark artboards.
- **Writes.** Outline first, at final bounds, dashed, immediately. Content fades in over 200ms. The outline turns solid and fades out about 600ms after the agent’s last write to that element.
- **Activity tab.** Plain sentences, newest at the bottom, grouped by agent: “Created artboard Playlist / Desktop”, “Set 12 text layers”, “Lint: 2 raw colors flagged”. Tool names and values in mono, everything else in the UI font. Each line that touched a layer can focus it.
- **Follow.** Follow on an agent’s avatar menu moves the viewport to where that agent works. A small pill at top center reads “Following Codex” with Stop and an Esc hint. Following ends on any manual pan, zoom or select.
- **Issues and checkpoints.** When an agent’s writes break a lint or accessibility rule, the finding goes to Issues, with a count on the tab, never a popup. Agents can create checkpoints; the person can Preview, Compare and Restore.
- **Enforcement level** (Explore, Guided, Strict) decides whether an agent’s raw values are allowed, flagged or refused, and Issues shows the result.
- **Calm when quiet.** When no agent is working, nothing animates and nothing redraws.

### Motion values (proposed)

| Motion                        | Duration                                                                        | Easing                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Hover and press color changes | 120ms                                                                           | Delight ease                                                                  |
| Button and tool press         | 75ms in to 97% (tools 92%), 120ms back                                          | Delight ease                                                                  |
| Popover and menu open         | 150ms: fade, 4px rise, scale from 96% at the anchor                             | Delight ease; close at 100ms on the exit curve                                |
| Tooltip open                  | 120ms: fade and scale from 95%; instant along a row once one shows              | Delight ease; close at 75ms                                                   |
| Dialog open                   | 260ms: fade, 8px rise, scale from 96%; backdrop fades over 200ms                | Emphasized, cubic-bezier(0.05, 0.7, 0.1, 1); close at 150ms on the exit curve |
| Sheet open                    | 280ms slide and fade from the right edge                                        | Emphasized; close at 180ms on the exit curve                                  |
| Island or drawer slide        | 280ms in, 200ms out                                                             | Emphasized in, exit curve out, cubic-bezier(0.4, 0, 1, 1)                     |
| Active tool disc              | glides between tools                                                            | Layout spring                                                                 |
| Toasts                        | rise 12px and scale from 96% in, fade out in 120ms; the rest glide into the gap | Panel spring in, exit curve out                                               |
| Project cards, first load     | rise 8px and fade, 320ms, 30ms apart (up to 12)                                 | Emphasized                                                                    |
| Project card hover            | lift 2px; cover leans in to 103% over 400ms                                     | Delight ease                                                                  |
| Loading placeholders          | a soft band of light sweeps across, 1.6s                                        | ease-in-out                                                                   |
| Save state                    | each word fades in over 160ms as it replaces the last                           | ease-out                                                                      |
| Home to project and back      | the pages cross-fade (cross-document view transition), 200ms                    | ease-out                                                                      |
| Agent outline appears         | immediate                                                                       | none                                                                          |
| Agent content fade-in         | 200ms                                                                           | ease-out                                                                      |
| Agent outline fade-out        | 200ms, after about 600ms idle                                                   | ease-in                                                                       |
| Agent working dots            | a soft three-dot breathe, 1.4s per cycle                                        | ease-in-out                                                                   |
| Selection, handles, guides    | no animation                                                                    | none                                                                          |

Direct manipulation (drag, resize, pan, zoom) is never animated: it follows the pointer on the next frame. With `prefers-reduced-motion`, or the editor’s own reduced motion setting, fades become instant, nothing rises, scales or glides, the shimmer and the working dots hold still, and pages swap without a cross-fade. A preference in the editor also turns agent animation off.

Every feature takes its timings, curves and springs from `apps/editor/src/motion` (the motion foundation), so the whole editor moves with one feel. The layers, pages, search, library, presence and preview features re-export those tokens rather than keeping copies of their own.

## Tailwind v4 tokens

Two token systems live side by side and must never mix:

- **Editor chrome tokens** (this section): the Light and Dark editor themes. They style islands, menus and the canvas background.
- **Project tokens** (confirmed): each `.delight` file’s own primitive → semantic → component layers, exported as CSS variables such as `--primary` and `--button-primary-fill` with modes for Dark color and Compact density. These render inside artboards, in an isolated preview surface, and in exports.

The chrome tokens below sit on `:root` and `.dark`. Artboards render inside their own scope (an isolated preview surface or a wrapper that redefines every project variable), so a project’s `--primary` never picks up the editor’s `--primary`, and switching the editor theme never changes an artboard.

### Editor chrome tokens, CSS-first (proposed values)

```css
@import "tailwindcss";

@custom-variant dark (&:where(.dark, .dark *));

:root {
  /* shadcn names */
  --background: #f1f0ec; /* canvas */
  --foreground: #1c1b19;
  --card: #ffffff; /* islands */
  --card-foreground: #1c1b19;
  --popover: #ffffff;
  --popover-foreground: #1c1b19;
  --primary: #1d4cf8; /* Delight iris */
  --primary-foreground: #ffffff;
  --secondary: #ffffff;
  --secondary-foreground: #1c1b19;
  --muted: #edece8;
  --muted-foreground: #6b6862;
  --accent: #f0efeb; /* hover */
  --accent-foreground: #1c1b19;
  --destructive: #b91c1c;
  --destructive-foreground: #ffffff;
  --border: #e6e4df;
  --input: #f6f5f2;
  --ring: #1f5dff;

  /* editor-only roles */
  --canvas: #f1f0ec;
  --island: #ffffff;
  --field: #f6f5f2;
  --segment: #edece8;
  --text-faint: #8a877f;
  --iris: var(--primary);
  --iris-soft: #ebf1ff;
  --agent-1: #0f766e;
  --agent-2: #b45309;
  --agent-3: #be123c;
  --agent-4: #0369a1;
  --agent-5: #15803d;
  --agent-6: #a21caf;
  --agent-foreground: #ffffff;

  --radius: 6px;
}

.dark {
  --background: #161615;
  --foreground: #edece8;
  --card: #1f1f1d;
  --card-foreground: #edece8;
  --popover: #262624;
  --popover-foreground: #edece8;
  --primary: #6b9bff;
  --primary-foreground: #0a1a4a;
  --secondary: #262624;
  --secondary-foreground: #edece8;
  --muted: #2a2a27;
  --muted-foreground: #a3a19b;
  --accent: #2c2c29;
  --accent-foreground: #edece8;
  --destructive: #f87171;
  --destructive-foreground: #161615;
  --border: #34332f;
  --input: #2a2a27;
  --ring: #6b9bff;

  --canvas: #161615;
  --island: #1f1f1d;
  --field: #2a2a27;
  --segment: #2a2a27;
  --text-faint: #77756f;
  --iris: var(--primary);
  --iris-soft: #1a2850;
  --agent-1: #2dd4bf;
  --agent-2: #fbbf24;
  --agent-3: #fb7185;
  --agent-4: #38bdf8;
  --agent-5: #4ade80;
  --agent-6: #e879f9;
  --agent-foreground: #161615;
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --background-image-brand: linear-gradient(160deg, #2a66ff, #1d4cf8);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);

  --color-canvas: var(--canvas);
  --color-island: var(--island);
  --color-field: var(--field);
  --color-segment: var(--segment);
  --color-faint: var(--text-faint);
  --color-iris: var(--iris);
  --color-iris-soft: var(--iris-soft);
  --color-agent-1: var(--agent-1);
  --color-agent-2: var(--agent-2);
  --color-agent-3: var(--agent-3);
  --color-agent-4: var(--agent-4);
  --color-agent-5: var(--agent-5);
  --color-agent-6: var(--agent-6);
  --color-agent-foreground: var(--agent-foreground);

  --radius-sm: 4px;
  --radius-md: var(--radius);
  --radius-lg: 10px;
  --radius-xl: 12px;
  --radius-2xl: 16px;

  --font-sans: "Geist", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, monospace;

  --text-2xs: 11px;
  --text-2xs--line-height: 14px;
  --text-xs: 12px;
  --text-xs--line-height: 16px;
  --text-sm: 13px;
  --text-sm--line-height: 18px;
  --text-base: 14px;
  --text-base--line-height: 20px;

  --spacing: 4px;

  --shadow-island:
    0 1px 2px rgb(28 27 25 / 0.04), 0 4px 16px rgb(28 27 25 / 0.06);
  --shadow-popover:
    0 2px 4px rgb(28 27 25 / 0.06), 0 12px 32px rgb(28 27 25 / 0.12);
  --shadow-raised: 0 1px 2px rgb(28 27 25 / 0.08);

  --ease-delight: cubic-bezier(0.2, 0.8, 0.2, 1);
  --animate-agent-in: agent-in 200ms ease-out both;
  --animate-agent-dots: agent-dots 1.4s ease-in-out infinite;

  @keyframes agent-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @keyframes agent-dots {
    0%,
    100% {
      opacity: 0.35;
    }
    50% {
      opacity: 1;
    }
  }
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --animate-agent-in: none;
    --animate-agent-dots: none;
  }
}
```

Agent colors are classes such as `outline-agent-1` and `bg-agent-1`, picked by a static class from a fixed map, which keeps the spec’s require-static-classes rule.

### Button with CVA

```tsx
import { cva, type VariantProps } from "class-variance-authority";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-md font-medium text-sm transition-colors duration-100 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4",
  {
    variants: {
      variant: {
        default: "bg-brand text-white hover:brightness-95",
        secondary:
          "bg-secondary text-secondary-foreground ring-1 ring-border hover:bg-accent",
        ghost: "text-foreground hover:bg-accent",
        destructive: "text-destructive hover:bg-destructive/10",
        link: "text-iris underline-offset-4 hover:underline",
      },
      size: {
        xs: "h-6 px-2 text-xs",
        sm: "h-7 px-2.5",
        md: "h-8 px-3",
        lg: "h-9 px-4 text-base",
        icon: "size-7",
      },
    },
    defaultVariants: { variant: "default", size: "sm" },
  },
);

export type ButtonVariants = VariantProps<typeof buttonVariants>;
```

### Project tokens (confirmed)

- Primitive `indigo.600 = #4F46E5` → semantic `action.primary` (indigo.600 in Light, indigo.300 in Dark) → component `button.primary.fill` → the instance.
- Exported as `--primary` / `bg-primary` and `--button-primary-fill` / `bg-button-primary-fill`, with paired foregrounds generated and contrast checked per mode, following shadcn’s semantic naming.
- Each artboard inherits the default mode and can choose Dark (color) and Compact (density) on its own, so two artboards can show the same component in two modes at once.
- Design system export also includes DTCG 2025.10 token data, Tailwind theme mappings, component source, CVA variants and lint contracts.

## Performance and perceived speed

### What makes Delight feel fast

- A quiet interface: few colors, no blur, no shadows on the canvas, so there is little to paint.
- Direct manipulation is never animated; only floating menus and agent content fade.
- Agent work appears where it will end up (outline first), so nothing shifts and the eye never has to search.
- The canvas is real HTML and CSS, so what you see is what exports.

### Delight rendering strategy (confirmed)

- Mount detailed artboards only near the viewport; show cached previews at a distance and plain bounds when zoomed far out.
- Release offscreen DOM.
- Coalesce paint at frame boundaries: many patches in one frame produce one paint.
- A hidden tab releases its subscriptions.
- A quiet project schedules no periodic redraws and no whole-project scans.
- Rendered inspection (screenshots, overflow, contrast) runs in an isolated surface that never moves the person’s camera; headless rendering is off by default on the small host.

### Front-end practices for the React editor (proposed)

- **Canvas outside React’s render loop.** Keep the document in a normalized store (by node id) and let the canvas subscribe per node with `useSyncExternalStore` selectors, so one patch re-renders one node, not the tree. Apply pan and zoom as a single CSS transform on the canvas root, updated in `requestAnimationFrame`, never through React state.
- **Islands do not repaint with the canvas.** Islands sit in their own compositing layer, so panning never repaints them.
- **Virtualize every long list.** Layer tree, pages, assets, tokens, issues, activity and version history, all virtualized (for example TanStack Virtual) with 30px fixed rows.
- **Optimistic local input.** Dragging, typing and value scrubbing apply locally on the same frame; the server acknowledgement only confirms. The save state shows Saving and Saved, and a clear failure if a write is rejected.
- **No layout shift.** Islands have fixed widths; agent writes reserve their bounds with an outline before content arrives; fonts preloaded with metric-matched fallbacks.
- **Small bundles.** Lazy-load rarely used surfaces (version compare, export, library authoring, Issues details). Import lucide icons one by one. Tailwind v4 generates only the classes used.
- **Interaction handlers.** Pointer events with pointer capture for drags; passive wheel listeners except the canvas zoom handler; `content-visibility: auto` on offscreen panel sections.
- **Measure from day one** with the spec’s metrics: commit-to-paint, frame times during pan and zoom, mounted layer count, tab memory, and retained memory after repeated navigation.

## Performance requirements

This section is kept open for Kuru’s own performance requirements. The targets already in the Delight spec are listed here so they sit next to the design rules. No benchmark results exist yet.

### Targets from the Delight spec (confirmed)

| Area                  | Target                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Small server gate     | 1 GB RAM total, 1 vCPU, local disk; 6 active external agents; 100,000 stored nodes per project; 8 hours after warmup |
| Write acknowledgement | p95 under 100 ms for ordinary writes; zero lost acknowledged writes or silent conflicts                              |
| Mac mini stretch      | 100 active agents, at least 100,000 nodes per project, 24 hours, p95 under 50 ms                                     |
| Live updates          | Commit-to-paint p95 under 100 ms locally                                                                             |
| Server memory         | Under 512 MiB resident at steady state, no out-of-memory, no swapping, no growth after warmup                        |
| CPU                   | Queue drains after bursts; a quiet project does no periodic redraws or whole-project scans                           |
| Browser               | 100,000-node page and a dense artboard at 60 fps pan and zoom on a declared reference desktop                        |
| History               | 200 checkpoints: report bytes, recovery time and growth compared with full copies                                    |

The synthetic load is one write batch every 2 seconds per client, a context read every 10 seconds, a named checkpoint every 10 minutes and a synchronized burst every minute. The write mix is 70% property or text edits, 20% subtree inserts of 10 to 50 nodes, 10% moves, duplicates and deletes.

### Kuru’s additional requirements

To be added.

## Sources

- The Delight product specification.
