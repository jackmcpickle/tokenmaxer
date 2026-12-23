import type { FC } from 'react';
import { Button } from '@/pages/components/button';
import { Layout } from '@/pages/layout';
import { hero, heroActions, sub } from '@/pages/ui';

export const About: FC<{ base: string }> = ({ base }) => (
    <Layout
        title="About · tokenmaxer.quest"
        base={base}
    >
        <section className={hero}>
            <h1 className="reveal">About tokenmaxer.quest</h1>
            <p className={`${sub} reveal reveal-delay`}>
                A public leaderboard of tokens burned by AI builders — nothing
                more.
            </p>
        </section>

        <div className="mx-auto max-w-[65ch]">
            <h2>What it tracks</h2>
            <p className="mb-6 text-muted">
                For each coding session, tokenmaxer.quest stores only token
                counts — input, output, cache read, cache write, and reasoning
                tokens — broken down by model and by tool (Claude Code, Codex,
                opencode, pi or GitHub Copilot CLI). That&apos;s it. No prompts,
                no code, no file paths, no email, no IP beyond transient
                rate-limiting. The leaderboard can rank by total tokens,
                input+output, output only, or estimated cost. The rates behind
                that estimate are on the <a href="/pricing">pricing</a> page.
            </p>

            <h2>Where the numbers come from</h2>
            <p className="mb-4 text-muted">
                Claude Code, Codex, opencode, pi and Copilot CLI each write
                local session files. The reporter reads those files — the same
                ones community tools like <code>ccusage</code> parse — sums the
                usage per model, and posts the totals. Hook payloads themselves
                don&apos;t contain token counts, so the reporter reads the
                session files directly:
            </p>
            <ul className="mb-6 list-disc space-y-2 pl-5 text-muted">
                <li>
                    <strong className="text-text">Claude Code:</strong>{' '}
                    <code>~/.claude/projects/**/&lt;session&gt;.jsonl</code> —
                    the <code>usage</code> block on each assistant message.
                </li>
                <li>
                    <strong className="text-text">Codex:</strong>{' '}
                    <code>~/.codex/sessions/**/rollout-*.jsonl</code> — the last{' '}
                    <code>token_count</code> event per session.
                </li>
                <li>
                    <strong className="text-text">opencode:</strong>{' '}
                    <code>
                        ~/.local/share/opencode/storage/message/&lt;session&gt;/*.json
                    </code>{' '}
                    — the <code>tokens</code> block on each assistant message.
                </li>
                <li>
                    <strong className="text-text">pi:</strong>{' '}
                    <code>~/.pi/agent/sessions/**/*.jsonl</code> — the{' '}
                    <code>usage</code> on each assistant record (deduped by id).
                </li>
                <li>
                    <strong className="text-text">GitHub Copilot CLI:</strong>{' '}
                    <code>
                        ~/.copilot/session-state/&lt;session&gt;/events.jsonl
                    </code>{' '}
                    — the usage record logged for each model call.
                </li>
            </ul>
            <p className="mb-4 text-muted">
                Usage is attributed to the local calendar day it was spent on,
                not to the day a session happened to start — so a session you
                keep open for a fortnight counts against every day it actually
                burned tokens. Data reported before this change is still
                attributed to its session&apos;s start day; run{' '}
                <code>tokenmaxer backfill</code> once to re-derive it.
            </p>
            <p className="mb-6 text-muted">
                Reporting is triggered by{' '}
                <strong className="text-text">SessionStart</strong> and{' '}
                <strong className="text-text">SessionEnd</strong> hooks — no
                background daemon, no cron. Because each row is scoped to one
                user, tool, session, model, and day — and re-reporting a session
                replaces every row it owns rather than adding to them —
                reporting the same session twice never double-counts.
            </p>
        </div>

        <aside className="spotlight spotlight-coral mx-auto my-12 max-w-[720px]">
            <p className="mb-3 text-[13px] font-medium tracking-[-0.13px] text-white/80">
                The honest part
            </p>
            <p className="text-[22px] leading-snug tracking-[-0.01px]">
                Token counts are self-reported. There&apos;s no way to
                cryptographically prove numbers generated on someone&apos;s own
                machine, so this is an honor system. We apply light guardrails —
                token-gated writes, rate limits, and sanity caps — and keep raw
                session ids so blatant anomalies are auditable. Treat the
                ranking as fun, not audited fact.
            </p>
        </aside>

        <div className="mx-auto max-w-[65ch]">
            <h2>Accounts &amp; privacy</h2>
            <p className="mb-6 text-muted">
                You pick a username and get a secret token. The token is the
                only credential; we store just a SHA-256 hash of it, never the
                token itself. There&apos;s no email and no recovery — if you
                lose the token, that username is stranded (you can rotate the
                token while you still hold it). You may optionally publish an
                external profile URL (<code>https:</code> only) via{' '}
                <code>POST /api/profile</code>; it appears on your public
                profile. Clearing it removes the link. Everything else remains
                non-PII by default.
            </p>

            <div className={heroActions}>
                <Button
                    variant="primary"
                    href="/start"
                >
                    Get started
                </Button>
            </div>
        </div>
    </Layout>
);
