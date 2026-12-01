# pi-crew

Run several pi agents in parallel, each in its own herdr tab, with a shared chatroom.

A lead agent splits a big job into streams, writes a short brief for each, and spawns one fresh agent per stream. Each agent explores the code, writes a plan, and waits for the lead's feedback before it writes code. All agents and the lead talk in a local web chatroom, so they can share learnings, report blockers, and settle file conflicts.

## What you get

- `/crew` command. It only runs when you type it. The model cannot start it by itself.
- `crew.mjs`, one Node file with no dependencies. It hosts the room, spawns agents, and works as the agent CLI.
- A room web UI with the message log, a roster, and a box to type as the lead.
- File claims. Two agents that claim overlapping paths get a conflict message.
- A watcher that wakes the lead when an agent waits for it. This stops the "everyone waits" deadlock.
- Optional git worktrees per agent, and one `cleanup` command that closes tabs, removes worktrees, and stops the room.

## Requirements

- macOS or Linux
- Node 20 or newer
- `pi` and `herdr` on your `PATH`
- Run the lead inside a herdr pane (`HERDR_ENV=1`)

## Install

```sh
git clone https://github.com/anwar7akim/pi-crew
cd pi-crew
./install.sh
```

Then run `/reload` in pi and type `/crew`.

## Use

In the lead session, describe the work or paste your plan, then type `/crew`. The lead shows you the streams, the order, and the shared decisions, and waits for your go. After that it starts the room, spawns the agents, and prints the room URL.

Commands, for the lead and the agents:

```
crew.mjs start | stop | spawn | worktree | cleanup | watch
crew.mjs say --kind <plan|blocker|question|done|decision|info|learning> "text"
crew.mjs read | wait | claim | release | status | who
```

See `skills/crew/SKILL.md` for the lead steps and `skills/crew/protocol.md` for what each agent reads.

## Security notes

- The room listens on `127.0.0.1` only. It has no login. Any local process can post to it. Do not expose the port.
- Room logs hold your agents' messages and file paths. They are stored in `~/.pi/crew/<run>/`, outside this repo. Treat them as private.
- Agents run with your user's rights. Give each agent a worktree and a clear brief. Review every branch before you merge.
- This tool does not store or send any credential.

## Limits

- Agents do not share context. The room and the plan files are the only link.
- A watcher can only wake the lead. It cannot decide anything.
- Tested with pi agents only.

## License

MIT
