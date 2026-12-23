# tokenmaxer

Reporter for [tokenmaxer.quest](https://tokenmaxer.quest) — a public leaderboard of
tokens burned with Claude Code, Codex, opencode, pi, GitHub Copilot CLI, Cursor and Grok Bot.

A single zero-dependency Node script (`tokentally.mjs`, esbuild-bundled from
strict TypeScript modules under `src/`). It parses your local session
transcripts, sums token usage per model and calendar day, and POSTs those
per-session-per-day totals to the tokenmaxer API on SessionStart/SessionEnd
hooks.

## What leaves your machine

Per-session **token counts, model names, session ids and timestamps** — never
prompts, code, file contents, file paths, or credentials. Verify yourself:

```sh
tokenmaxer backfill --dry-run     # prints the exact payloads, sends nothing
```

The Cursor session cookie (when used) is sent **only to cursor.com** to read your
own usage dashboard; it never reaches tokenmaxer servers.

## Install

```sh
npm install -g tokenmaxer
mkdir -p ~/.tokenmaxer
printf '%s' '{"apiBase":"https://tokenmaxer.quest","token":"tt_..."}' > ~/.tokenmaxer/config.json
```

Legacy installs that still use `~/.tokentally/config.json` (or `TOKENTALLY_*`
env vars) keep working; new setups should use `~/.tokenmaxer` and `TOKENMAXER_*`.

Get a token and hook config at <https://tokenmaxer.quest/start> (or
`curl https://tokenmaxer.quest/start.md`).

## Usage

```
tokenmaxer claude-sessionstart|claude-sessionend
tokenmaxer codex-sessionstart
tokenmaxer opencode-sessionstart
tokenmaxer pi-sessionstart
tokenmaxer copilot-sessionstart
tokenmaxer cursor-sync
tokenmaxer backfill [claude|codex|opencode|pi|copilot|cursor] [--dry-run]
tokenmaxer set-profile-url <https-url> [--dry-run]
tokenmaxer set-profile-url --clear [--dry-run]
tokenmaxer rotate [--dry-run]
tokenmaxer whoami [--dry-run]
tokenmaxer version        # also --version / -v
tokenmaxer <command> --help   # what one command does (also -h, or `tokenmaxer help <command>`)
```

Each row is scoped to one user, tool, session, model, and calendar day, and
re-reporting a session **replaces** every row it owns — so running the same
hook twice never double-counts. Source:
<https://github.com/jackmcpickle/tokenmaxer>.

If you were reporting before local-day attribution shipped, run `tokenmaxer
backfill` once — existing data keeps its old (session-start-day) attribution
until you do. Cursor backfill only reaches 90 days back
(`reporter/src/commands.ts`), so Cursor days older than that can't be
re-derived at all.

## Claude subagent sessions

Claude Code splits one session across a root `<sessionId>.jsonl` and subagent
transcripts under `<sessionId>/subagents/` (nesting deeper for workflow
subagents), all sharing the same session id. The reporter aggregates a
session's files into one row per model and calendar day — deduplicating
streamed message chunks across copies — before uploading, so the files can't
overwrite each other's totals on the server, and it never uploads a session's
rows unless every known contribution was readable. Because the aggregated
rows keep the same session ids, upgrading and re-running `tokenmaxer backfill
claude` repairs any previously collided history in place.

Claude Code deletes transcripts after 30 days by default, and deleted sessions can't be
backfilled. To keep them longer, raise `cleanupPeriodDays` in `~/.claude/settings.json`.

## Codex counting

Codex `token_count` events carry a per-turn delta and a cumulative counter,
and neither can be trusted alone: events get replayed, resumed and forked
sessions restart or interleave their counters, and subagent rollouts copy a
prefix of the parent's history. The parser uses the counting engine from
[CodexBar](https://github.com/steipete/CodexBar) (MIT): per-event
delta-vs-counter arbitration under a monotonic watermark, so replayed events
and interleaved fork lineages can never double-count; fork and subagent
children subtract the parent rollout's totals at the fork point, replayed
from the parent file **locally only** — nothing extra leaves your machine.
When the parent rollout is missing, the child is counted conservatively
rather than double-counting replayed parent history.

Corrected sessions still report zero-total rows for models whose usage was
all replay, so re-running `tokenmaxer backfill codex` overwrites any rows
that older reporter versions inflated.

## GitHub Copilot CLI

Reads `~/.copilot/session-state/<session>/events.jsonl` (or the same path under
`COPILOT_HOME`). Current CLIs log a `session.usage_record` for every model call,
subagents included. Versions without those records only write totals on
`session.shutdown`, after the sessionEnd hook, so their last session reports on
the next launch.

- Copilot counts cached tokens inside input; the reporter subtracts them so
  they aren't counted twice.
- `/fork` copies the parent's log into the new session. Usage from before the
  fork is reported by the parent only.
- Older CLIs restart shutdown totals on resume, later ones accumulate them. A
  total that went down is treated as a restart. If a resumed run on such a CLI
  exceeds the previous one on every count, it is under-counted.
- Only the terminal CLI is covered. Copilot Chat in VS Code doesn't log
  complete token counts.

## Grok Bot

Grok Bot is a Cursor product billed through your Cursor account, so its turns
arrive in the same dashboard feed `cursor-sync` already reads, as
`grok-bot-default` / `grok-bot-automation` / `grok-bot-cua` model rows. The
reporter uploads those rows as their own source (`grok_bot`, sessions
`grok-bot-YYYY-MM-DD`) and everything else as Cursor. There is no separate
command: `cursor-sync` and `backfill cursor` cover both. Grok models used
inside the editor (`grok-4.7-high`) stay under Cursor, as do cloud agents a bot
launches, which Cursor bills as ordinary usage.

## Cursor and The X Subscription

Cursor is now called Grok Build. Its usage comes from two cursor.com feeds:
the original one, and the billing feed that accounts moved to The X
Subscription use instead. `cursor-sync` reads both and counts the billing feed
only from where the original one ends, so no plan is counted twice. The
separate `grok` terminal app is not reported yet.

## Cursor login

`cursor-sync` uses the first login that works:

1. the desktop app's, from its local `state.vscdb`. Newer macOS builds encrypt
   it, and the reporter does not ask for the Keychain key;
2. `cursor-agent`'s. Run `cursor-agent login` to create it. On macOS it is read
   from the Keychain item `cursor-access-token`;
3. a cookie you supply: copy `WorkosCursorSessionToken` from cursor.com
   (DevTools → Application → Cookies) into `~/.tokenmaxer/config.json` as
   `"cursorCookie"`. It needs refreshing when it expires.

Whichever is used is sent only to cursor.com. These are unofficial endpoints.
