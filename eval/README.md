# Agent evaluation: the billing reference task

A fresh agent gets only a project link and an authorized connection and is
asked to build Atom's billing page. This folder holds everything to run that
and score it on the Mac Mini:

| Path | What it is |
| --- | --- |
| `brief.md` | The task brief: the agent, the prompts for each turn, the intervention policy. |
| `rubric.md` | The scoring sheet, from the spec's rubric. |
| `inventory.md` | What a good result contains. Awaiting Kuru's sign-off. |
| `seed/` | `delight-eval-seed`: writes the seeded Atom file (existing-file path) or a new `Atom.delight` from the bundled starter (empty-file path). |
| `prompts/` | The scripted turns. |
| `scripts/start.sh`, `stop.sh` | Start Delight on a fresh copy of a path's file with an agent credential; stop it and revoke the credential. |
| `scripts/turn.sh` | Gives the agent one turn as a Codex CLI session and logs it. |
| `scripts/eval.ts` | Finds the payment action for the directed edit, and collects and scores a run. |
| `screens/`, `playwright.config.ts`, `scripts/screens.sh` | Screenshots of the agent's cursor and the attribution view. |
| `results/` | One folder of raw results per date and path, and `<date>.md` with the scores. |

## Setup (once)

After **S** from `docs/plan.md`, install Delight's MCP into Codex, which the
T3 Code session runs. In `~/.codex/config.toml`:

```toml
[mcp_servers.delight]
url = "http://127.0.0.1:7410/mcp"
bearer_token_env_var = "DELIGHT_AGENT_TOKEN"
```

or `codex mcp add delight --url http://127.0.0.1:7410/mcp --bearer-token-env-var DELIGHT_AGENT_TOKEN`,
then confirm with `codex mcp list`. The token comes from each run's
`env.sh`, so a Codex session without it set sees the server but cannot
authenticate; that is expected outside an evaluation run.

The agent under test doesn't use that global setup: `turn.sh` gives it its
own Codex home in `eval/.run/<path>/codex-home` with only Delight's MCP, its
tools approved, and the shell, web search, plugins and apps turned off. It
links the login from `~/.codex/auth.json` (or `EVAL_CODEX_SOURCE_HOME`)
rather than copying it, and writes `codex mcp list` for that home next to
each turn's log.

Playwright's Chromium (`bunx playwright install chromium`) is used both for
Delight's renders and for the screenshots.

## Run one path

Run the existing-file path first, then the empty-file path, one at a time
(both use port 7410).

```sh
eval/scripts/start.sh existing            # seeds the file, pairs "Codex eval", starts Delight
source eval/.run/existing/env.sh          # EVAL_*, DELIGHT_AGENT_TOKEN
eval/scripts/screens.sh existing cursor & # in the background: waits for the agent's cursor
eval/scripts/turn.sh existing 1           # the link and the brief
bun eval/scripts/eval.ts buttons existing # pick the compact option's payment action
export EVAL_NODE_LINK='<its link>'
eval/scripts/turn.sh existing 2           # the directed edit
eval/scripts/turn.sh existing 3           # checks
eval/scripts/turn.sh existing 4           # "Billing approved"
bun eval/scripts/eval.ts collect existing # results and summary
eval/scripts/screens.sh existing attribution
eval/scripts/stop.sh existing
```

The empty-file path is the same with `empty` and five turns: turn 1 is the
foundation, turn 2 the brief, turn 3 the directed edit, turn 4 the checks and
turn 5 "Billing approved".

If a turn ends before its ask is done, intervene only as `brief.md` says,
with `eval/scripts/turn.sh <path> say "<text>"`.

`turn.sh` uses `gpt-6.3-astra` at `high` effort; `EVAL_MODEL` and
`EVAL_EFFORT` override both the run and the scoring. Each turn's Codex events
stay in `eval/.run/<path>/` (not committed); `collect` writes the transcript
summary, tool-call counts, elapsed time, interventions, history, issues,
renders, checkpoint IDs and links and each artboard's TSX to
`eval/results/<date>/<path>/`.

## Hosts

This build runs T3 Code (Codex) on the Mac Mini. A plain browser, Claude Code
and the Codex app on its own are listed in `rubric.md` as not yet run.
