# Privacy policy

_Last updated: December 30, 2026_

model-share is a Claude Code mod that runs entirely on your own computer. It collects no data about you, and it sends nothing anywhere.

## What it reads

- **Your Claude Code session files**, under `~/.claude/projects/` (or `$CLAUDE_CONFIG_DIR/projects/`). These files contain your conversations with Claude. The mod's script reads only the records of Claude's replies, and from each one uses only the model name, the token counts (and the price details recorded with them: cache-write length, speed, region and web search count), the timestamp and the reply's ID (to count each reply once). It does not keep, display or pass on any message text. It adds up tokens per model and per day, for this week and the week before (to compare the two), and prices them with a built-in table of Anthropic's API prices to show an estimated cost.
- **Your 5-hour and weekly limit figures and reset times**, and **this session's context usage** (estimated locally by Claude Code, with no API call), and **this session's cost estimate**, which Claude Code itself provides.
- **This session's list of agents**, from Claude Code: each one's type, status, start time and the short task or progress note Claude Code keeps for it, to show how many are running and what they're doing. It's shown on screen only and never stored.
- **Claude Code's Auto-compact setting**, to show whether it's on.

## What it stores

Four values, in Claude Code's own per-plugin storage on your computer:

- your auto-refresh setting,
- whether the In / out token split is shown, and
- the last weekly and 5-hour limit figures a session saw (so clients that don't receive them can still show them).

It keeps no usage history: totals are recounted from your session files each time and shown on screen only.

## What it changes

Only when you press its buttons: **Compact** compacts the current conversation the way `/compact` does, and **Auto compact** turns Claude Code's Auto-compact setting on or off the way `/config` does.

## What it sends

Nothing. The mod makes no network requests, has no analytics or telemetry, and shares no data with the author or anyone else.

## Removing it

Uninstalling the mod (`claude plugin uninstall model-share`) stops it from running. The stored values are part of Claude Code's plugin data on your computer.

## Contact

Questions or concerns: open an issue at https://github.com/shubhamverma8991/claude-model-share/issues
