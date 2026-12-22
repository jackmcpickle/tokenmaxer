import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCursorEvents } from '../../reporter/src/agents/cursor';
import { cursorFetchUsage } from '../../reporter/src/agents/cursor-usage';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12);
const SINCE = Date.UTC(2026, 11, 14);

type Reply = { status?: number; body?: unknown } | Error;

function legacyEvent(ms: number, model = 'gpt-5'): unknown {
    return {
        timestamp: String(ms),
        model,
        tokenUsage: { inputTokens: 1, outputTokens: 1 },
    };
}

function billingItem(
    id: string,
    ms: number,
    over: Record<string, unknown> = {},
): Record<string, unknown> {
    return {
        billingItemId: id,
        eventTime: new Date(ms).toISOString(),
        product: 'cursor',
        chargeCategory: 'usage',
        usage: {
            'prompt-text-tokens': '1263',
            'completion-text-tokens': '312',
            'cached-prompt-text-tokens': '46400',
            'cache-write-text-tokens': '7',
        },
        displayExtras: { model: 'composer-2.5' },
        hasTokenMeters: true,
        ...over,
    };
}

function billingPage(data: unknown[], nextCursor?: string): Reply {
    return {
        body: { data, pagination: { hasMore: !!nextCursor, nextCursor } },
    };
}

// Replies are served in order per feed; the last one repeats.
function stubFeeds(legacy: Reply[], billing: Reply[]): { billingUrls: URL[] } {
    const billingUrls: URL[] = [];
    let legacyCalls = 0;
    vi.stubGlobal(
        'fetch',
        vi.fn((raw: string) => {
            const url = new URL(raw);
            const isBilling = url.pathname.endsWith('/query-billing-items');
            if (isBilling) billingUrls.push(url);
            else legacyCalls += 1;
            const list = isBilling ? billing : legacy;
            const n = isBilling ? billingUrls.length : legacyCalls;
            const reply = list[Math.min(n, list.length) - 1] ?? {};
            if (reply instanceof Error) return Promise.reject(reply);
            return Promise.resolve(
                Response.json(reply.body ?? {}, {
                    status: reply.status ?? 200,
                }),
            );
        }),
    );
    return { billingUrls };
}

function legacyPage(events: unknown[]): Reply {
    return { body: { usageEventsDisplay: events } };
}

describe('cursorFetchUsage', () => {
    let stderr = '';
    beforeEach(() => {
        stderr = '';
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
            stderr += String(chunk);
            return true;
        });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('reads a moved account from billing when the legacy feed is {}', async () => {
        const { billingUrls } = stubFeeds(
            [{ body: {} }],
            [billingPage([billingItem('a', SINCE + 1000)])],
        );
        const usage = await cursorFetchUsage('user::jwt', SINCE);
        expect(parseCursorEvents(usage?.events ?? []).cursor).toEqual([
            expect.objectContaining({
                session_id: 'cursor-2026-12-14',
                model: 'composer-2.5',
                input_tokens: 1263,
                output_tokens: 312,
                cache_read_tokens: 46400,
                cache_creation_tokens: 7,
            }),
        ]);
        const query = billingUrls[0]?.searchParams;
        expect(query?.get('scope')).toBe('user');
        expect(query?.get('startTime')).toBe(new Date(SINCE).toISOString());
        expect(query?.get('endTime')).toBe(new Date(NOW).toISOString());
    });

    it('only asks billing for what follows the newest legacy event', async () => {
        const newest = SINCE + DAY_MS;
        const { billingUrls } = stubFeeds(
            [legacyPage([legacyEvent(newest), legacyEvent(SINCE + 5)])],
            [billingPage([billingItem('a', newest + 3_600_000)])],
        );
        const usage = await cursorFetchUsage('user::jwt', SINCE);
        expect(billingUrls[0]?.searchParams.get('startTime')).toBe(
            new Date(newest + 60_000).toISOString(),
        );
        // The day of the move holds both halves.
        const day = parseCursorEvents(usage?.events ?? []).cursor.filter(
            (r) => r.session_id === 'cursor-2026-12-15',
        );
        expect(new Set(day.map((r) => r.model))).toEqual(
            new Set(['composer-2.5', 'gpt-5']),
        );
    });

    it('skips billing when the legacy feed is current', async () => {
        const { billingUrls } = stubFeeds(
            [legacyPage([legacyEvent(NOW - 1000)])],
            [{ status: 500 }],
        );
        const usage = await cursorFetchUsage('user::jwt', SINCE);
        expect(usage?.events).toHaveLength(1);
        expect(billingUrls).toHaveLength(0);
    });

    it('reports genuine inactivity as empty, not as a failure', async () => {
        stubFeeds([{ body: {} }], [billingPage([])]);
        expect(await cursorFetchUsage('user::jwt', SINCE)).toEqual({
            events: [],
            withheldDay: false,
        });
    });

    it.each<[string, Reply]>([
        ['an HTTP error', { status: 500 }],
        ['a network error', new TypeError('fetch failed')],
        ['an unrecognised body', { body: {} }],
        ['a missing endpoint', { status: 404 }],
        ['a bot challenge', { status: 403 }],
    ])('fails when legacy is empty and billing has %s', async (_n, reply) => {
        stubFeeds([{ body: {} }], [reply]);
        expect(await cursorFetchUsage('user::jwt', SINCE)).toBeNull();
        expect(stderr).toContain('billing feed could not be read');
    });

    it('keeps legacy usage when the account has no billing feed', async () => {
        stubFeeds(
            [legacyPage([legacyEvent(SINCE + DAY_MS)])],
            [{ status: 404 }],
        );
        const usage = await cursorFetchUsage('user::jwt', SINCE);
        expect(usage).toEqual({
            events: [legacyEvent(SINCE + DAY_MS)],
            withheldDay: false,
        });
    });

    it('holds back the newest legacy day when billing fails', async () => {
        stubFeeds(
            [
                legacyPage([
                    legacyEvent(SINCE + DAY_MS + 5),
                    legacyEvent(SINCE + 5),
                ]),
            ],
            [{ status: 403 }],
        );
        expect(await cursorFetchUsage('user::jwt', SINCE)).toEqual({
            events: [legacyEvent(SINCE + 5)],
            withheldDay: true,
        });
    });

    it('does not ask billing when the legacy feed fails', async () => {
        const { billingUrls } = stubFeeds([{ status: 401 }], [billingPage([])]);
        expect(await cursorFetchUsage('user::jwt', SINCE)).toBeNull();
        expect(billingUrls).toHaveLength(0);
    });

    it('follows page cursors and splits long ranges into windows', async () => {
        const since = NOW - 45 * DAY_MS;
        const edge = since + 30 * DAY_MS;
        const { billingUrls } = stubFeeds(
            [{ body: {} }],
            [
                billingPage([billingItem('a', since + 1)], 'p2'),
                billingPage([billingItem('b', edge)]),
                // The shared window edge serves `b` again.
                billingPage([billingItem('b', edge), billingItem('c', NOW)]),
            ],
        );
        const usage = await cursorFetchUsage('user::jwt', since);
        expect(usage?.events).toHaveLength(3);
        expect(billingUrls.map((u) => u.searchParams.get('cursor'))).toEqual([
            null,
            'p2',
            null,
        ]);
        expect(billingUrls[2]?.searchParams.get('startTime')).toBe(
            new Date(edge).toISOString(),
        );
    });

    it('fails rather than looping when a page cursor repeats', async () => {
        stubFeeds([{ body: {} }], [billingPage([], 'same')]);
        expect(await cursorFetchUsage('user::jwt', SINCE)).toBeNull();
        expect(stderr).toContain('did not advance');
    });

    it('files Grok Bot by product and names other products it skips', async () => {
        stubFeeds(
            [{ body: {} }],
            [
                billingPage([
                    billingItem('a', SINCE + 1, {
                        product: 'grok-bot',
                        displayExtras: { model: 'default' },
                    }),
                    billingItem('b', SINCE + 2, {
                        product: 'grok-bot',
                        displayExtras: { model: 'grok-bot-cua' },
                    }),
                    billingItem('c', SINCE + 3, { product: 'other-app' }),
                    billingItem('d', SINCE + 4, { chargeCategory: 'credit' }),
                    billingItem('e', SINCE + 5, { usage: {} }),
                    billingItem('f', SINCE + 6, {
                        displayExtras: {
                            model: 'Claude 4.5 Sonnet (Thinking)',
                        },
                    }),
                ]),
            ],
        );
        const usage = await cursorFetchUsage('user::jwt', SINCE);
        const rows = parseCursorEvents(usage?.events ?? []);
        expect(rows.grokBot.map((r) => r.model)).toEqual([
            'grok-bot-default',
            'grok-bot-cua',
        ]);
        expect(rows.cursor.map((r) => r.model)).toEqual([
            'claude-4.5-sonnet-thinking',
        ]);
        expect(stderr).toContain('usage not reported here: other-app');
    });
});
