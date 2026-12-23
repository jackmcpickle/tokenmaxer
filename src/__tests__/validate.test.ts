import { describe, expect, it } from 'vitest';
import {
    MAX_HISTORY_SESSIONS,
    MAX_INGEST_SESSIONS,
    parseHistoryBody,
    parseIngestBody,
    validateCountry,
    validateProfileUrl,
    validateUsername,
} from '@/lib/validate';
import { isSource } from '@/types';

describe('validateUsername', () => {
    it('accepts valid handles', () => {
        expect(validateUsername('tokenlord')).toEqual({
            ok: true,
            value: 'tokenlord',
        });
        expect(validateUsername('a_b-1')).toEqual({ ok: true, value: 'a_b-1' });
    });
    it('rejects bad shapes', () => {
        expect(validateUsername('x').ok).toBe(false);
        expect(validateUsername('has space').ok).toBe(false);
        expect(validateUsername('a'.repeat(33)).ok).toBe(false);
        expect(validateUsername(42).ok).toBe(false);
    });
    it('rejects reserved names case-insensitively', () => {
        expect(validateUsername('API').ok).toBe(false);
        expect(validateUsername('admin').ok).toBe(false);
        expect(validateUsername('pricing').ok).toBe(false);
        expect(validateUsername('tokenmaxer').ok).toBe(false);
        expect(validateUsername('TokenTally').ok).toBe(false);
    });
});

describe('parseIngestBody', () => {
    const good = {
        source: 'claude_code',
        sessions: [
            {
                session_id: 's1',
                model: 'claude-opus-4-8',
                started_at: 1_700_000_000_000,
                input_tokens: 10,
                output_tokens: 20,
                cache_read_tokens: 5,
                cache_creation_tokens: 1,
                reasoning_tokens: 0,
            },
        ],
    };

    it('accepts a well-formed payload', () => {
        const r = parseIngestBody(good);
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions[0]?.input_tokens).toBe(10);
            expect(r.value.rejected).toEqual([]);
        }
    });

    it('rejects unknown source', () => {
        expect(parseIngestBody({ ...good, source: 'nope' }).ok).toBe(false);
    });
    it('accepts all supported sources', () => {
        for (const source of [
            'claude_code',
            'codex',
            'opencode',
            'pi',
            'copilot',
            'cursor',
            'grok_bot',
        ]) {
            const r = parseIngestBody({ ...good, source });
            expect(r.ok).toBe(true);
            if (r.ok) expect(r.value.source).toBe(source);
        }
    });
    it('accepts cursor source', () => {
        expect(parseIngestBody({ source: 'cursor', sessions: [] }).ok).toBe(
            false,
        ); // empty sessions still rejected
        expect(isSource('cursor')).toBe(true);
    });
    it('rejects empty sessions', () => {
        expect(parseIngestBody({ source: 'codex', sessions: [] }).ok).toBe(
            false,
        );
    });
    it('coerces negative/NaN counts to 0', () => {
        const r = parseIngestBody({
            source: 'codex',
            sessions: [
                {
                    session_id: 's',
                    model: 'm',
                    input_tokens: -5,
                    output_tokens: 'x',
                },
            ],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions[0]?.input_tokens).toBe(0);
            expect(r.value.sessions[0]?.output_tokens).toBe(0);
        }
    });
    it('accepts multi-billion token counts from long-running sessions', () => {
        // Issue #21: a legitimate 16-day Codex session reported 2.13B input.
        const r = parseIngestBody({
            source: 'codex',
            sessions: [
                { session_id: 's', model: 'm', input_tokens: 2_130_000_000 },
            ],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions[0]?.input_tokens).toBe(2_130_000_000);
            expect(r.value.rejected).toEqual([]);
        }
    });
    it('rejects rows beyond the safe integer range per-row', () => {
        const r = parseIngestBody({
            source: 'codex',
            sessions: [{ session_id: 's', model: 'm', input_tokens: 2 ** 53 }],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions).toEqual([]);
            expect(r.value.rejected).toEqual([
                { index: 0, error: 'token count exceeds safe integer range' },
            ]);
        }
    });
    it('rejects rows missing session_id or model per-row', () => {
        const r = parseIngestBody({
            source: 'codex',
            sessions: [{ model: 'm' }, { session_id: 's' }],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions).toEqual([]);
            expect(r.value.rejected).toEqual([
                { index: 0, error: 'session_id is required' },
                { index: 1, error: 'model is required' },
            ]);
        }
    });
    it('rejects a bad row without blocking the rest of the batch', () => {
        const rows: unknown[] = Array.from({ length: 5 }, (_, i) => ({
            session_id: `s${i}`,
            model: 'm',
            input_tokens: i,
        }));
        rows[2] = { session_id: 's2' }; // missing model
        const r = parseIngestBody({ source: 'codex', sessions: rows });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions).toHaveLength(4);
            expect(r.value.rejected).toEqual([
                { index: 2, error: 'model is required' },
            ]);
        }
    });
    it('rejects non-object entries per-row', () => {
        const r = parseIngestBody({
            source: 'codex',
            sessions: [{ session_id: 's0', model: 'm' }, 'not-an-object'],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions).toHaveLength(1);
            expect(r.value.rejected).toEqual([
                { index: 1, error: 'each session must be an object' },
            ]);
        }
    });

    it('drops synthetic model sessions', () => {
        const r = parseIngestBody({
            source: 'claude_code',
            sessions: [
                {
                    session_id: 's1',
                    model: 'claude-sonnet-5',
                    input_tokens: 10,
                    output_tokens: 20,
                },
                {
                    session_id: 's2',
                    model: '<synthetic>',
                    input_tokens: 0,
                    output_tokens: 0,
                },
            ],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions).toHaveLength(1);
            expect(r.value.sessions[0]?.model).toBe('claude-sonnet-5');
        }
    });

    it('accepts an all-synthetic payload as an empty session list', () => {
        const r = parseIngestBody({
            source: 'claude_code',
            sessions: [
                {
                    session_id: 's2',
                    model: '<synthetic>',
                    input_tokens: 0,
                    output_tokens: 0,
                },
            ],
        });
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.sessions).toEqual([]);
    });

    it('caps ingest at MAX_INGEST_SESSIONS', () => {
        const many = Array.from(
            { length: MAX_INGEST_SESSIONS + 1 },
            (_, i) => ({
                session_id: `s${i}`,
                model: 'm',
            }),
        );
        expect(parseIngestBody({ source: 'codex', sessions: many }).ok).toBe(
            false,
        );
    });
});

describe('parseHistoryBody', () => {
    function many(n: number) {
        return Array.from({ length: n }, (_, i) => ({
            session_id: `s${i}`,
            model: 'm',
        }));
    }

    it('accepts more sessions than the ingest cap', () => {
        const r = parseHistoryBody({
            source: 'claude_code',
            sessions: many(MAX_INGEST_SESSIONS + 1),
        });
        expect(r.ok).toBe(true);
    });

    it('accepts exactly the history cap', () => {
        const r = parseHistoryBody({
            source: 'claude_code',
            sessions: many(MAX_HISTORY_SESSIONS),
        });
        expect(r.ok).toBe(true);
    });

    it('rejects beyond the history cap', () => {
        const r = parseHistoryBody({
            source: 'claude_code',
            sessions: many(MAX_HISTORY_SESSIONS + 1),
        });
        expect(r.ok).toBe(false);
    });

    it('applies the same per-session validation', () => {
        expect(parseHistoryBody({ source: 'nope', sessions: many(1) }).ok).toBe(
            false,
        );
        const r = parseHistoryBody({
            source: 'codex',
            sessions: [{ model: 'm' }],
        });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.sessions).toEqual([]);
            expect(r.value.rejected).toEqual([
                { index: 0, error: 'session_id is required' },
            ]);
        }
    });
});

describe('validateProfileUrl', () => {
    it('accepts https URLs and returns href', () => {
        expect(validateProfileUrl('https://example.com/me')).toEqual({
            ok: true,
            value: 'https://example.com/me',
        });
    });

    it('trims whitespace', () => {
        expect(validateProfileUrl('  https://example.com/x  ')).toEqual({
            ok: true,
            value: 'https://example.com/x',
        });
    });

    it('clears on null or empty string', () => {
        expect(validateProfileUrl(null)).toEqual({ ok: true, value: null });
        expect(validateProfileUrl('')).toEqual({ ok: true, value: null });
        expect(validateProfileUrl('   ')).toEqual({ ok: true, value: null });
    });

    it('rejects http, javascript, relative, and non-strings', () => {
        expect(validateProfileUrl('http://example.com').ok).toBe(false);
        expect(validateProfileUrl('javascript:alert(1)').ok).toBe(false);
        expect(validateProfileUrl('/relative').ok).toBe(false);
        expect(validateProfileUrl('example.com').ok).toBe(false);
        expect(validateProfileUrl(42).ok).toBe(false);
    });

    it('rejects URLs with credentials', () => {
        expect(validateProfileUrl('https://user:pass@example.com').ok).toBe(
            false,
        );
    });

    it('rejects overlong URLs', () => {
        const long = `https://example.com/${'a'.repeat(2048)}`;
        expect(validateProfileUrl(long).ok).toBe(false);
    });
});

describe('validateCountry', () => {
    it('accepts and normalizes a valid code', () => {
        const r = validateCountry('au');
        expect(r).toEqual({ ok: true, value: 'AU' });
        expect(validateCountry(' Us ')).toEqual({ ok: true, value: 'US' });
    });

    it('rejects unknown codes', () => {
        expect(validateCountry('ZZ').ok).toBe(false);
        expect(validateCountry('AUS').ok).toBe(false);
    });

    it('rejects non-string / empty input', () => {
        expect(validateCountry(undefined).ok).toBe(false);
        expect(validateCountry('').ok).toBe(false);
        expect(validateCountry(42).ok).toBe(false);
    });
});

describe('parseIngestBody day handling', () => {
    const base = { session_id: 's0', model: 'claude-opus-5', input_tokens: 1 };

    it('does not throw on out-of-range started_at, and yields a valid day', () => {
        // Regression test: started_at outside ECMAScript time range must not
        // reach dayFromMs (which would throw RangeError on Invalid Date),
        // and must not crash the entire batch.
        expect(() => {
            parseIngestBody({
                source: 'claude_code',
                sessions: [{ ...base, started_at: 1e20 }],
            });
        }).not.toThrow();

        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [{ ...base, started_at: 1e20 }],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.sessions[0]?.started_at).not.toBe(1e20);
        expect(parsed.value.sessions[0]?.started_at).toBeGreaterThan(0);
        expect(parsed.value.sessions[0]?.day).toBeGreaterThan(0);
        expect(parsed.value.sessions[0]?.day).not.toBe(0);
    });

    it('keeps a reporter-supplied day verbatim', () => {
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [{ ...base, started_at: 1, day: 20260807 }],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.sessions[0]?.day).toBe(20260807);
    });

    it('derives the day from started_at (UTC) for pre-day reporters', () => {
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [
                { ...base, started_at: Date.parse('2026-08-07T23:47:00Z') },
            ],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.sessions[0]?.day).toBe(20260807);
    });

    it('rejects an out-of-range day by falling back to started_at', () => {
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [
                {
                    ...base,
                    started_at: Date.parse('2026-08-07T00:00:00Z'),
                    day: 42,
                },
            ],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.sessions[0]?.day).toBe(20260807);
    });

    it('falls back for a day that is in range but not a real date', () => {
        // In range numerically, impossible as a calendar date. Stored verbatim
        // these would sit in a bucket no window ever matches.
        for (const day of [20261399, 20260231, 20260000]) {
            const parsed = parseIngestBody({
                source: 'claude_code',
                sessions: [
                    {
                        ...base,
                        started_at: Date.parse('2026-08-07T00:00:00Z'),
                        day,
                    },
                ],
            });
            expect(parsed.ok).toBe(true);
            if (!parsed.ok) return;
            expect(parsed.value.sessions[0]?.day).toBe(20260807);
        }
    });

    it('keeps a real calendar day verbatim', () => {
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [
                {
                    ...base,
                    started_at: Date.parse('2026-01-01T00:00:00Z'),
                    day: 20260229,
                },
            ],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        // 2026 is not a leap year, so Feb 29 must NOT survive.
        expect(parsed.value.sessions[0]?.day).toBe(20260101);
    });

    it('defaults replace_sessions to empty', () => {
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [base],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.replaceSessions).toEqual([]);
    });

    it('passes replace_sessions through', () => {
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [base],
            replace_sessions: ['s0'],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.replaceSessions).toEqual(['s0']);
    });

    it('rejects a malformed replace_sessions list', () => {
        expect(
            parseIngestBody({
                source: 'claude_code',
                sessions: [base],
                replace_sessions: 's0',
            }).ok,
        ).toBe(false);
        expect(
            parseIngestBody({
                source: 'claude_code',
                sessions: [base],
                replace_sessions: [''],
            }).ok,
        ).toBe(false);
    });

    it('rejects the whole request when a replaced session has an invalid row', () => {
        // Honouring replace_sessions would delete s0's stored rows before
        // reinserting only the rows that passed validation, permanently
        // losing the rejected row's usage. Refuse instead.
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [{ ...base, session_id: 's0', input_tokens: 2 ** 53 }],
            replace_sessions: ['s0'],
        });
        expect(parsed.ok).toBe(false);
        if (parsed.ok) return;
        expect(parsed.error).toContain('replace_sessions');
    });

    it('still accepts per-row when the invalid row belongs to a different session', () => {
        // The invalid row's session ('other') is not in replace_sessions, so
        // only that row is rejected by index; s0's valid rows still land.
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [
                { ...base, session_id: 's0' },
                {
                    ...base,
                    session_id: 'other',
                    input_tokens: 2 ** 53,
                },
            ],
            replace_sessions: ['s0'],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.sessions).toHaveLength(1);
        expect(parsed.value.sessions[0]?.session_id).toBe('s0');
        expect(parsed.value.rejected).toEqual([
            { index: 1, error: 'token count exceeds safe integer range' },
        ]);
    });

    it('rejects the whole request when an invalid row has no usable session_id', () => {
        // An unattributable rejected row can't be proven safe against
        // replace_sessions, so it is treated as a collision.
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [
                { ...base, session_id: 's0' },
                { model: 'm', input_tokens: 1 }, // missing session_id
            ],
            replace_sessions: ['s0'],
        });
        expect(parsed.ok).toBe(false);
        if (parsed.ok) return;
        expect(parsed.error).toContain('replace_sessions');
    });

    it('keeps today’s per-row rejection behaviour when replace_sessions is empty', () => {
        // Backward compatibility: no replace_sessions means the collision
        // guard never engages, even with an invalid row present.
        const parsed = parseIngestBody({
            source: 'claude_code',
            sessions: [{ ...base, session_id: 's0', input_tokens: 2 ** 53 }],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.sessions).toEqual([]);
        expect(parsed.value.rejected).toEqual([
            { index: 0, error: 'token count exceeds safe integer range' },
        ]);
    });
});
