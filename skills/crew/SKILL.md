---
name: crew
description: Run several parallel agents in herdr tabs, each on one body of work, with a shared chatroom web server for plans, blockers, learnings and file conflicts. Use when the user wants to split work across multiple agents, "spawn agents", "one agent per stream", "run these in parallel", or collaborate across herdr tabs. Requires HERDR_ENV=1.
disable-model-invocation: true
---

# crew

The lead (you) starts a chatroom, then spawns one fresh agent per body of work in its own herdr tab. Each agent reads a short brief, explores, writes a plan, waits for your feedback, then implements. All agents and you talk in the room.

Check `test "$HERDR_ENV" = 1` first. If it fails, say so and stop.

`CREW="node ~/.pi/agent/skills/crew/crew.mjs"`

## Lead steps

0. **Divide the work.** Skip this if the user already gave the streams.
   - Read the task list. Read the code that each item touches.
   - Group items by the files they change and by dependency, not by theme. Items that edit the same files go in one stream.
   - Give the order: which streams must merge first, which can run in parallel. Use at most 6 streams.
   - List the shared files that several streams touch.
   - Show the user the streams, the order, and the shared files. Wait for approval. Do not spawn before that.
0b. **Contract step.** Skip this if no stream shares files or schemas. Write one short doc with the decisions that every stream needs: schema fields, new types or ids, format or version bumps, log shapes. Run `$CREW start` first, then put the doc in `<dir>/contract.md`, where `<dir>` is the run folder that `start` prints. Each brief points to it. Show it to the user before you spawn.
1. `$CREW start` prints the run folder `dir` and the room URL. Tell the user the URL. **Prefix every later crew command with `CREW_DIR=<dir>`**, or `export` it. Other crew runs can move the shared `~/.pi/crew/current` link, so never rely on it and never write `current` in a brief. Write absolute paths or `{{CREW_DIR}}` in briefs. `spawn` fills it in. Run `herdr` commands only through `crew`.
2. For each stream, write a brief file. Keep it overall: the goal, the item ids or names, what other streams exist, shared decisions (for example a contract doc path), and any hard rules. Do not write file-level steps. The agent finds those, and it sees the real code.
3. `$CREW spawn <name> --brief <file> [--cwd <dir>] [--workspace <id>] [--task "label"] [--kind pi]`. The tab opens in the current workspace unless `--workspace` is given. Name: `[a-z][a-z0-9_-]{0,31}`.
4. `$CREW wait` blocks until an agent posts. Read plans from `<dir>/plans/<name>.md`. Reply with `$CREW say --to <name> "feedback"`. Say `go` when the plan is approved.
5. Look for `conflict` messages and cross-plan clashes. Settle them with `say --kind decision` to all.
6. `$CREW stop` ends the room. Close agent tabs only if the user asks.

## Watch the agents

- `start` also launches a watcher (`crew.mjs watch`) when it runs in a herdr pane. When an agent posts a `plan`, `blocker`, `question`, `done` or `decision` message and you are idle, the watcher prompts your pane with the messages. The watcher also wakes you when an agent has waited 4 minutes or more in `wait` with no message that needs you (change with `watch --stall <min>`). This stops a deadlock where the agents wait for your go and you wait for them. If you are busy, it retries until you are idle. `stop` and `cleanup` end the watcher. To restart a room on the same port, run `crew.mjs serve --dir <dir> --port <port>` with the port from `room.json`. The roster and claims come back from the log. Agents must use these kinds when they need you.
- An agent that hits a network error stops and shows `idle`. It does not retry. When the room is quiet, run `herdr agent list` and `herdr agent read <name> --lines 40`. If it stopped on an error, run `herdr agent prompt <name> "Continue where you stopped."`.
- An agent's claims end when it posts `done`, so a finished agent causes no more conflict messages. Conflict messages do not wake you. Read them in the room: a claim of a whole folder (`tests`, `src/core`) against one file in it is usually noise.
- When you change the skill, post a `decision` message to the room that says what changed. Agents run the script from its path, so a script fix applies at once, but they must know to re-run.
- Before you merge a branch, run `git diff --stat main..<branch>` and look for files that do not belong (symlinks, `node_modules`, `venv`, build output).
- When you review plans, check: files that two plans edit, files in a plan that the agent did not `claim`, and each risk that the contract names (for example security isolation or data migration). Ask for proof in a test.

## Final message

End every reply that you send while a room runs with this line, so the user can open it: `Room: <url>`. Read the url from `<dir>/room.json`. When all work is done, also print the log path `<dir>/log.jsonl` and the plan folder `<dir>/plans/`.

## Commands

`start [--name id]`, `stop`, `spawn`, `worktree`, `cleanup [--force] [--keep-branches]`, `say`, `read [--since N] [--all]`, `wait [--since N] [--timeout s]`, `claim`, `release`, `status`, `who`. The lead's name is `lead`. Use `--as name` to change.

## Brief template

```
Goal: <one paragraph, why this stream exists>
Items: <ids or names>
Other streams: <name: one line each>, they can edit the same files as you
Shared decisions: read <path to contract doc>
Rules: <hard limits, for example no code before the lead says go>
```

## Notes

- `spawn` retries the agent start for up to 20 seconds, because a new tab can need time before its shell is ready. If it still fails, it closes the tab and exits with an error. Wait a few seconds and run it again. Spawn one agent at a time.
- Agents do not share context. The room and the plan files are the only link. Tell them to post anything others need.
- The room log is `~/.pi/crew/<run>/log.jsonl`. It survives a restart of `start --name <same id>`.
## Worktrees and cleanup

- Only the lead creates worktrees. Run `$CREW worktree <name> --repo <repo> [--base ref] [--link node_modules,venv]`. `--link` symlinks those folders and hides the links from git. Do not link by hand: a symlink slips past `.gitignore` entries that end in `/`, and an agent then commits it. It makes `~/.pi/crew/<run>/wt/<name>` on branch `crew/<name>` and records it. Then spawn the agent with `--cwd` of that path. Agents never create or delete worktrees.
- A worktree is a full copy of the source files. It has no `node_modules`. Tell the agent in the brief whether it can install packages. Each install uses disk space.
- Make a worktree only for a stream that writes code. Planning needs none.
- Run at most 3 agents at the same time unless the user says more. Each one is a running `pi` process.
- When a stream is merged or dropped, run `$CREW cleanup`. It closes the agent tabs, removes the worktrees, deletes merged branches, and stops the room. It keeps a worktree that has uncommitted changes and reports it. `--force` removes those too. `--keep-branches` keeps all branches.
- Never run `cleanup` before the user has merged or dropped the work. Ask first.
