# model-share

A [Claude Code](https://claude.com/claude-code) mod that shows **which models your weekly usage went to**, in a pane beside the chat.

Think of your week like distance driven: if you've driven 10 km, how much of it was by car, bike or truck? Here, everything you used this week is 100%, and each model gets its share.

<p align="center">
  <img src="assets/pane.gif?v=1.4.1" alt="The Model share pane, with its Agents running and API cost estimate boxes opened in turn: 2 agents running (Explore structure and frontend 2m, Check the tests under 1m), 5-hour limit at 17% (hits 100% in about 1h 15m), weekly limit at 66%, burning about 24% a day with about 8% a day left to last until the reset (Thursday 3%, Friday 24%, Saturday 27%, Sunday 12%), context at 44% split into messages, tools and other, this week's usage compared with last week +14%, split Opus 5.5 44% (+44%), Fable 5.2 29% (+9%), Sonnet 5.5 27% (-12%), and an API cost estimate: this session $2.84 (last reply +$0.21), today $31.20, this week $175 (Opus 5.5 $58.40, Fable 5.2 $96.10, Sonnet 5.5 $20.50), noted as not a charge" width="480">
</p>

```
/plugin install model-share --marketplace shubhamverma8991/claude-model-share
```

## What it shows

- **Agents running** — while this session has agents (subagents) at work, a box under the title says how many. Press **Show** to see what each one is doing and for how long. The box goes away when they're done.
- **5-hour limit** — how much of your 5-hour limit you've used, with where you'll land by its reset at this pace (e.g. "On pace for about 43% by reset · resets in 4h 52m").
- **Context** — how full this session's context window is, split into messages, tools and other, with how much is free.
- **Compact / Auto compact** — compact the conversation (same as `/compact`), or turn Claude Code's Auto-compact setting on or off.
- **Weekly limit used** — the same "7-day" figure Claude Code reports, as a bar colored by pace:
  green when you're using it no faster than the week is passing, amber when slightly ahead, red when you'd run out more than a day before the reset. The line under it says when you'd hit 100% at this rate.
- **Daily burn** — under the weekly bar, how much of the limit you've used per day on average so far, and how much you can spend per day to make it last until the reset (e.g. "Burning ~24%/day · budget to last: ~8%/day").
- **Usage per day** — each day of the window so far, with its share of the weekly limit (e.g. Thu 3% · Fri 24% · Sat 27% · Sun 12%, adding up to the 66% used), today in bold.
- **Your weekly window** — when it started and when it resets (it follows your plan's 7-day reset, e.g. Thursday 7:30 PM to Thursday 7:30 PM), and resets with it.
- **Share per model** — each model's share of everything you used this week (adding up to 100%), with its token count.
- **Compared with last week** — how much more or less you've used than by this time last week, overall under the weekly bar (e.g. +14%) and per model in a *vs last wk* column (+38%, -12%, or *new* for a model you hadn't used by then last week). It compares with the same point of last week, so it's fair mid-week. `/model-share` also shows last week's total.
- **API cost estimate** — closed to save room; press **Show** to open it. It shows roughly what your usage would cost if you paid per use with an API key, at Anthropic's published per-token prices: this session (and what the last reply added), today, this week, and per model. It's **not a charge**: on a Pro or Max plan you aren't billed per token, and your plan is limited by the 5-hour and weekly bars instead. It's a way to see how much work your plan is doing for you, and which models it goes to.
- **Input / output split** — press **In / out** to see each model's input, output and cached tokens (e.g. `in 2.2M · out 386k · cached 79.6M`), handy for spotting which model writes the most.
- **Status line** — a one-line summary under the prompt: `This week (59% used): Fable 37% · Sonnet 34% · Opus 29%`.

It works in the Claude Code terminal, the Claude desktop app's Code tab and the VS Code extension.

## Install

Requirements: a recent Claude Code with mod support (function hooks), and `python3` on your `PATH` (preinstalled on most macOS and Linux systems).

At the prompt of a Claude Code terminal session:

```
/plugin install model-share --marketplace shubhamverma8991/claude-model-share
```

Answer `y` to add the marketplace, then press Enter to install for your user. The pane opens in that session right away and in every session after.

From a shell instead:

```bash
claude plugin install model-share --marketplace shubhamverma8991/claude-model-share
```

In the Claude desktop app (where `/plugin` doesn't run): click **+** next to the prompt box → **Plugins** → **Add marketplace** → `shubhamverma8991/claude-model-share`, then **Add plugin**.

### Update

```bash
claude plugin update model-share
```

then run `/reload-plugins` in an open session (or start a new one).

### Uninstall

```bash
claude plugin uninstall model-share
```

## Use

- The **Model share** pane opens on its own when a session starts. Closed it? Type `/model-share`.
- **Refresh** recounts now.
- **Compact** compacts the conversation, like `/compact` (not while Claude is replying). **Auto compact: On/Off** flips Claude Code's own Auto-compact setting.
- **Show / Hide** in the *Agents running* box opens and closes the list of what each agent is doing. The box shows only while agents are running.
- **Show / Hide** in the *API cost estimate* box opens and closes the estimate. It starts closed in every session.
- **In / out** shows or hides each model's input, output and cached tokens. Remembered across sessions.
- **Auto refresh** picks how often it recounts while a session is open: 1, 3 (default), 5 or 10 minutes, or Off. Your choice is remembered across sessions.
- Or by command: `/model-share every 5m` (also `every 90s`, `every off`; 30 seconds at least).

It also recounts after every Claude reply and whenever your weekly limit figure changes.

## How it works

Claude Code saves each session as a file under `~/.claude/projects/` (or `$CLAUDE_CONFIG_DIR/projects/`), and every reply in it records the model and the tokens it used. The mod runs a small Python script ([`hooks/scan.py`](hooks/scan.py)) that reads this week's session files — all projects, subagents included — counts each reply once, and adds up the tokens per model. The weekly window and limit come from Claude Code itself.

- **No tokens used.** Refreshing only reads local files; it never calls a model.
- **Fast.** A recount takes a fraction of a second.
- **Cost estimate.** This session's figure is Claude Code's own (the one `/cost` shows). Today, this week and per model come from the same token counts priced in `hooks/scan.py`, with a price table built in (input, output, 5-minute and 1-hour cache writes, cache reads, fast mode, web searches), so it needs no network.

## Privacy and what the mod does on your computer

**The one program it runs.** The mod starts exactly one program, and only this command:

```
python3 -I <plugin folder>/hooks/scan.py <week start>
```

`hooks/scan.py` is the script in this repository. Its only argument is the start of your weekly window (a number, or `auto`), and it runs in Python's isolated mode (`-I`). The mod starts it when a session opens, after each Claude reply, when your weekly limit figure changes, on **Refresh**, and on the auto-refresh timer. It never runs any other program and never runs code it downloads.

**What it reads.** Your Claude Code session files under `~/.claude/projects/` (or `$CLAUDE_CONFIG_DIR/projects/`). These files hold your conversations. The script reads only the records of Claude's replies, and from each one keeps only the model name, the token counts (with the cache-write split, speed, region and web search count that set the price), the timestamp and the reply's ID (to count each reply once). It never keeps, prints or passes on message text. It prints one small JSON result: total tokens and estimated API cost per model, totals per day, and the number of files read. The mod also reads your 5-hour and weekly limit figures, this session's context usage (from Claude Code's local estimate, with no API call) this session's cost estimate, and its list of agents (type, status, start time, and the short task or progress note Claude Code keeps for each), from Claude Code.

**What it changes.** Only when you press its buttons: **Compact** runs Claude Code's own compaction (as `/compact` does), and **Auto compact** flips Claude Code's Auto-compact setting (as `/config` does). Nothing else.

**What it sends.** Nothing. The mod makes no network requests and sends no data anywhere. What it works out is shown only on your screen, in its pane and the status line.

**What it stores.** Four values in Claude Code's own per-plugin storage on your computer: your auto-refresh choice, whether the In / out split is shown, and the last weekly and 5-hour limit figures a session saw (so clients that don't receive them, like the VS Code extension, can still show them).

**What it hooks.** The mod adds a pane, a status line and one command. It doesn't change your prompts, Claude's replies or any tool call:

| Hook | What it does |
| --- | --- |
| `session.start` | Registers `/model-share`, opens the pane, starts the auto-refresh timer, counts once. |
| `session.measure` | Recounts when your weekly limit figure changes. |
| `turn.start` | When an agent starts, counts the running ones, then looks again every 3 seconds until they're done. The turn passes through unchanged. |
| `turn.complete` | Recounts after each reply, and notes what the reply added to the session's cost estimate. The reply passes through unchanged. |
| `command.run` (only `/model-share`) | Answers its own command: opens the pane, or sets the auto-refresh interval. Other commands pass through untouched. |
| `ui.render` (only its own pane) | Draws the Model share pane. |

## Limits

- **Claude Code only.** Chats on claude.ai, the Claude apps, or Claude Code on other computers live on Anthropic's servers and aren't counted.
- **Shares are of tokens, not of the limit.** Different models may use up your limit at different rates per token; Claude Code doesn't report the split by model. Cache reads count at 1/10 of a token, since they cost far less.
- **The limit % needs a plan with a weekly limit.** Without one, the pane shows the shares alone and the week runs Thursday 7:30 PM to Thursday 7:30 PM local time.
- **The cost is an estimate.** It uses Anthropic's list prices for the Claude API (first party) and leaves out models it has no price for (the pane names them), discounts, Batch pricing and cloud providers' own prices. It isn't what your plan costs or bills.
- **Agents running covers this session.** Agents in your other sessions, and those a workflow starts, aren't counted. What each one is doing is Claude Code's own short note, so it can be just the task the agent was given, not its latest step.
- Some clients (like the VS Code extension) don't receive the limit figures; the pane then shows the last ones any of your sessions saw, marked "Limits as of …".

## Develop

To work on the mod, clone this repository and start Claude Code with `--plugin-dir` pointing at the folder; edits reload when you save. Check your changes with `claude plugin validate` and `claude plugin test` on the same folder.

## License

[MIT](LICENSE)
