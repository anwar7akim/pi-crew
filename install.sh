#!/bin/sh
# Copy the skill and the /crew command into your pi config.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
dest="${PI_AGENT_DIR:-$HOME/.pi/agent}"
mkdir -p "$dest/skills" "$dest/prompts"
cp -R "$here/skills/crew" "$dest/skills/"
cp "$here/prompts/crew.md" "$dest/prompts/crew.md"
echo "Installed. Run /reload in pi, then type /crew."
