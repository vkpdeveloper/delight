# Manual VoiceOver pass

The automated suite in this folder checks what a machine can check: axe at
WCAG 2.2 AA in Light and Dark, tab order, activation keys, dialog dismissal
and focus return, 200% zoom, reduced motion, visible focus, target sizes,
names and labels, and how agents are named. What it can't check is how the
editor actually sounds. This page records a person's pass with VoiceOver on
macOS.

Fill in the **Result** column with one of:

- **Pass**: heard as expected.
- **Fail**: what was heard instead, in a few words.
- **Not checked**: and why (no time, the feature isn't in this build, the
  machine couldn't run it). Never mark a row Pass without hearing it.

## Setup

- Machine:
- macOS version:
- Browser and version: (Safari is VoiceOver's reference browser; Chrome is
  what the automated suite uses)
- Commit tested:
- Date:
- Tester:

Start the server as in the PR's RUN block, open
`http://127.0.0.1:7410/p/prj_atom0000001?page=pg_screens0001&artboard=ab_profile0001`,
then turn VoiceOver on with Cmd+F5. VO means Control+Option.

To hear agents, connect two agents that declare a client (for example one
in Codex named Amber Falcon and one in Claude Code named Cobalt Heron) and
have each add a layer to Profile, or run
`bunx playwright test e2e/a11y/agents.spec.ts --headed --debug` and pause
after the writes.

## Checks

| #   | Where            | Do                                                        | Expect to hear                                                                                         | Result |
| --- | ---------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------ |
| 1   | Page load        | Load the editor                                           | The page title, then the first landmark; no unlabelled "group" or "frame"                              |        |
| 2   | Skip link        | Tab once from the address bar                             | "Skip to canvas, link"; Enter moves VoiceOver to "Canvas, main"                                        |        |
| 3   | Landmarks        | VO+U, Landmarks                                           | Layers, Canvas, Inspector, Tools, Notifications; nothing named twice                                   |        |
| 4   | Panel tabs       | Tab into Layers, arrows across tabs                       | Each tab's name, "selected" on the current one, "tab N of M"                                           |        |
| 5   | Layers rows      | Arrow through layers                                      | Layer name, kind, level, expanded or collapsed state                                                   |        |
| 6   | Tools            | Tab to the tool dock, arrows                              | "Select, toggle button, selected", then Pan, and so on; Zoom menu with its percentage                  |        |
| 7   | Command menu     | Cmd+K                                                     | "Search commands and layers, search field"; arrowing reads each result; Esc returns to where focus was |        |
| 8   | Shortcuts dialog | Shift+/                                                   | "Keyboard shortcuts, dialog"; Esc returns focus                                                        |        |
| 9   | Delight menu     | Tab to "Delight menu", VO+Space                           | "menu" with item count; items read with their shortcuts                                                |        |
| 10  | Delete page      | Add a second page, focus a page row, Delete               | "alert dialog" with the question read out; Cancel is focused; Esc returns to the row                   |        |
| 11  | Notifications    | Press Share                                               | "Link copied" announced without moving focus                                                           |        |
| 12  | Preview          | Shift+P                                                   | The change to Preview is announced or obvious from the next thing read; the preview frame has a title  |        |
| 13  | Agent cursor     | Tab to an agent's cursor on the canvas                    | "Amber Falcon, Codex, writing" (name, client, activity), then its details: model and reasoning effort  |        |
| 14  | Two agents       | Tab between two agents' cursors                           | Each reads its own name and client; they can be told apart without seeing them                         |        |
| 15  | Activity tag     | VO to the tag at an artboard's corner                     | Name, client and activity                                                                              |        |
| 16  | Here now         | Tab to the agents in the top bar                          | "Follow Amber Falcon, Codex, toggle button"; after pressing, "Stop following …, selected"              |        |
| 17  | Last edited by   | Select a layer an agent wrote                             | "Last edited by Amber Falcon, Codex" in the inspector and in the layer's row                           |        |
| 18  | Agent writes     | Let an agent add, move and delete a layer                 | No flood of announcements; focus is not taken away                                                     |        |
| 19  | Following        | Follow an agent, then Esc                                 | "Following Amber Falcon" announced; Esc stops it and says so or returns quietly                        |        |
| 20  | Rotor            | VO+U, Form controls and Headings                          | Inspector fields have labels; no "edit text" without a name                                            |        |
| 21  | Zoom             | Cmd+= to 200% in the browser with VoiceOver on            | Panels become drawers; VoiceOver still reaches every control                                           |        |
| 22  | Reduced motion   | System Settings, Accessibility, Display, Reduce motion on | Nothing slides or glides; agent cursors fade to new places                                             |        |

## What wasn't checked

List anything left as Not checked above and why, plus anything the pass
noticed that doesn't fit a row.

-

## Findings

Each Fail becomes a small `fix(a11y): …` change against the code that owns
it. Link it here once it's open.

-
