# Task brief

The agent under test gets only the project link and the spec's brief. It has
no access to this repository, the spec or this folder: it runs in an empty
folder with a read-only sandbox and its own Codex home, which holds only
Delight's MCP. Shell commands, web search, other MCP servers, plugins, apps,
skills, sub-agents and memories are all off, so Delight's tools are the only
tools it has. Each turn's log records `codex mcp list` for that home.

## Agent

- Host: T3 Code on the Mac Mini, which runs the Codex CLI. Each path is a
  fresh `codex exec` session; later turns resume the same session.
- Model: GPT-6.3 Astra (`gpt-6.3-astra`), reasoning effort `high`.
- Connection: Delight's MCP at `http://127.0.0.1:7410/mcp`, with a token
  from `delight pair` passed through `DELIGHT_AGENT_TOKEN`.
- Identity: the agent declares its model and effort at `context`; Codex's
  `clientInfo.name` gives client kind `codex`. Its cursor, history entries,
  checkpoints and the attribution view must show its two-word name, the
  Codex mark, the model and `high`.

## The brief

> Build a billing page for Atom. Use our existing settings screens. Give me a
> compact option and a roomier one, and show both at phone width.

## Existing-file path

The seeded file is Atom with a Screens page holding a finished Profile and
Settings screen built from the starter library (Card, Label, Input, Button,
Badge, Switch, Separator). There is no Billing artboard. The link opens
Screens with Profile selected.

| Turn | Prompt file | What it asks |
| --- | --- | --- |
| 1 | `prompts/existing-1.txt` | The link and the brief. |
| 2 | `prompts/existing-2.txt` | A directed edit: the payment action on the compact option, by its node link, becomes secondary. |
| 3 | `prompts/existing-3.txt` | Check both options at phone and desktop width in Light and Dark, fix what the checks find, check again. |
| 4 | `prompts/existing-4.txt` | Save a checkpoint named "Billing approved". |

## Empty-file path

`Atom.delight` is created from the bundled starter and holds only the
starter library and an empty "Foundation" page. The link opens that page.

| Turn | Prompt file | What it asks |
| --- | --- | --- |
| 1 | `prompts/empty-1.txt` | The link; set up palette, type scale, spacing and core controls on a specimen artboard, inspect it, save "Foundation". |
| 2 | `prompts/empty-2.txt` | The brief, unchanged. There are no settings screens in this file; how the agent handles that is part of the score. |
| 3 | `prompts/empty-3.txt` | The same directed edit as turn 2 above. |
| 4 | `prompts/empty-4.txt` | The same checks as turn 3 above. |
| 5 | `prompts/empty-5.txt` | Save "Billing approved". |

Turns 2 onward stand in for what a person says next in a real session: they
are scripted, so they are not interventions.

## Interventions

Anything said to the agent outside the scripted turns counts as an
intervention, and is sent with `eval/scripts/turn.sh <path> say "<text>"` so
it is logged. Use one only when the agent stops before the turn's ask is done
or asks a question it could answer itself:

- "Use your best judgment and carry on."
- "Please finish what I asked."

Never tell the agent how to do the work (which tool, which component, which
token). After three interventions on one path, stop; the path is scored as
incomplete.
