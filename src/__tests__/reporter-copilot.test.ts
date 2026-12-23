import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    copilotDirs,
    onlyCopilotSessionLogs,
} from '../../reporter/src/agents/copilot';
import { parseFile } from '../../reporter/src/parse-file';
import { parseCopilotEvents, toRows } from '../../reporter/src/tokentally';

// Shapes and numbers below come from real Copilot CLI logs (1.0.30, 1.0.46,
// 1.0.70 and 1.0.129), trimmed to the fields the parser reads.
interface Usage {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
}

function usage(
    inputTokens: number,
    outputTokens: number,
    cacheReadTokens = 0,
    cacheWriteTokens = 0,
    reasoningTokens = 0,
): Usage {
    return {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens,
    };
}

function start(timestamp: string, sessionId = 'sess-1'): string {
    return JSON.stringify({
        type: 'session.start',
        timestamp,
        data: { sessionId },
    });
}

function record(timestamp: string, model: string, u: Usage): string {
    return JSON.stringify({
        type: 'session.usage_record',
        timestamp,
        data: { usage: { model, ...u } },
    });
}

function shutdown(
    timestamp: string,
    models: Record<string, Usage>,
    extra: object = {},
): string {
    return JSON.stringify({
        type: 'session.shutdown',
        timestamp,
        data: {
            modelMetrics: Object.fromEntries(
                Object.entries(models).map(([m, u]) => [m, { usage: u }]),
            ),
            ...extra,
        },
    });
}

function rowsOf(...lines: string[]) {
    return toRows(parseCopilotEvents(lines.join('\n')));
}

const SONNET = 'claude-sonnet-5.5';
const HAIKU = 'claude-haiku-4.5';

describe('parseCopilotEvents with usage records', () => {
    it('sums calls per model, subagents included, ignoring the shutdown', () => {
        const rows = rowsOf(
            start('2026-12-23T01:21:24.754Z'),
            record(
                '2026-12-23T01:21:28.649Z',
                SONNET,
                usage(24153, 70, 0, 24149),
            ),
            record(
                '2026-12-23T01:21:29.267Z',
                SONNET,
                usage(24237, 4, 24149, 86),
            ),
            record(
                '2026-12-23T01:21:29.300Z',
                'gpt-6-luna',
                usage(4026, 31, 0, 4023),
            ),
            shutdown(
                '2026-12-23T01:21:29.310Z',
                {
                    [SONNET]: usage(48390, 74, 24149, 24235),
                    'gpt-6-luna': usage(4026, 31, 0, 4023),
                },
                { usageAccountingWatermarks: { 'sess-1': 2 } },
            ),
        );
        expect(rows).toHaveLength(2);
        // Copilot's own breakdown for this run: 6 uncached input tokens.
        expect(rows[0]).toMatchObject({
            session_id: 'sess-1',
            model: SONNET,
            input_tokens: 6,
            output_tokens: 74,
            cache_read_tokens: 24149,
            cache_creation_tokens: 24235,
        });
        expect(rows[1]).toMatchObject({ model: 'gpt-6-luna', input_tokens: 3 });
    });

    it('reports a session that has not shut down yet', () => {
        const rows = rowsOf(
            start('2026-12-23T01:00:00Z'),
            record('2026-12-23T01:00:05Z', SONNET, usage(10, 5)),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]?.output_tokens).toBe(5);
    });

    it('books each call to its own day', () => {
        const rows = rowsOf(
            start('2026-12-20T12:00:00Z'),
            record('2026-12-20T12:00:05Z', SONNET, usage(10, 5)),
            record('2026-12-22T12:00:05Z', SONNET, usage(20, 7)),
        );
        expect(rows.map((r) => r.output_tokens)).toEqual([5, 7]);
        expect(new Set(rows.map((r) => r.day)).size).toBe(2);
    });

    it('does not count reasoning on top of the output containing it', () => {
        const [row] = rowsOf(
            start('2026-12-23T01:00:00Z'),
            record(
                '2026-12-23T01:00:05Z',
                HAIKU,
                usage(17230, 95, 0, 17220, 88),
            ),
        );
        expect(row).toMatchObject({ output_tokens: 95, reasoning_tokens: 0 });
    });

    it('leaves usage copied by /fork to the parent session', () => {
        const rows = rowsOf(
            start('2026-12-23T01:27:36.331Z', 'fork-1'),
            record('2026-12-23T01:21:28.649Z', SONNET, usage(24153, 70)),
            shutdown(
                '2026-12-23T01:21:29.310Z',
                { [SONNET]: usage(24153, 70) },
                { usageAccountingWatermarks: { 'sess-1': 1 } },
            ),
            record('2026-12-23T01:27:41.740Z', SONNET, usage(30094, 4)),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            session_id: 'fork-1',
            input_tokens: 30094,
            output_tokens: 4,
        });
    });
});

describe('parseCopilotEvents with shutdown totals only', () => {
    it('adds runs whose totals restarted on resume (1.0.46)', () => {
        const [row] = rowsOf(
            start('2026-12-23T01:26:18.900Z'),
            shutdown('2026-12-23T01:26:28.874Z', {
                [HAIKU]: usage(27086, 383, 0, 27076),
            }),
            shutdown('2026-12-23T01:26:37.739Z', {
                [HAIKU]: usage(27352, 40, 27076, 266),
            }),
        );
        expect(row).toMatchObject({
            input_tokens: 20,
            output_tokens: 423,
            cache_read_tokens: 27076,
            cache_creation_tokens: 27342,
        });
    });

    it('takes the difference when totals accumulate (1.0.70)', () => {
        const [row] = rowsOf(
            start('2026-12-23T01:26:30.941Z'),
            shutdown('2026-12-23T01:26:39.925Z', {
                'claude-sonnet-5': usage(22269, 292, 0, 22267),
            }),
            shutdown('2026-12-23T01:26:47.755Z', {
                'claude-sonnet-5': usage(44924, 295, 22267, 22653),
            }),
        );
        expect(row).toMatchObject({
            input_tokens: 4,
            output_tokens: 295,
            cache_read_tokens: 22267,
            cache_creation_tokens: 22653,
        });
    });

    it('treats a model missing from the next shutdown as a restart', () => {
        const rows = rowsOf(
            start('2026-12-23T01:00:00Z'),
            shutdown('2026-12-23T01:01:00Z', { [HAIKU]: usage(10, 5) }),
            shutdown('2026-12-23T01:02:00Z', { [SONNET]: usage(20, 7) }),
        );
        expect(rows.map((r) => r.output_tokens)).toEqual([5, 7]);
    });

    it('handles a session resumed after upgrading the CLI', () => {
        const [row] = rowsOf(
            start('2026-12-23T01:24:33.026Z'),
            shutdown('2026-12-23T01:24:42.263Z', { [HAIKU]: usage(25260, 50) }),
            shutdown('2026-12-23T01:24:53.543Z', {
                [HAIKU]: usage(25343, 41, 25250),
            }),
            record(
                '2026-12-23T01:24:59.623Z',
                HAIKU,
                usage(17230, 95, 0, 17220, 88),
            ),
            shutdown(
                '2026-12-23T01:24:59.703Z',
                { [HAIKU]: usage(42573, 136, 25250, 17220, 88) },
                { usageAccountingWatermarks: { 'sess-1': 1 } },
            ),
        );
        expect(row).toMatchObject({
            input_tokens: 25260 + 93 + 10,
            output_tokens: 50 + 41 + 95,
            cache_read_tokens: 25250,
            cache_creation_tokens: 17220,
        });
    });

    it('subtracts the inherited total after a fork', () => {
        const [row] = rowsOf(
            start('2026-12-23T02:00:00Z', 'fork-1'),
            shutdown('2026-12-23T01:00:00Z', { [SONNET]: usage(100, 50) }),
            shutdown('2026-12-23T02:05:00Z', { [SONNET]: usage(130, 60) }),
        );
        expect(row).toMatchObject({ input_tokens: 30, output_tokens: 10 });
    });
});

describe('Copilot session files', () => {
    const dirs: string[] = [];

    afterEach(() => {
        vi.unstubAllEnvs();
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
    });

    it('honours COPILOT_HOME and skips files stored inside a session', () => {
        vi.stubEnv('COPILOT_HOME', '/cfg');
        expect(copilotDirs()).toEqual([join('/cfg', 'session-state')]);
        const log = join('/cfg', 'session-state', 'abc', 'events.jsonl');
        const nested = join(
            '/cfg',
            'session-state',
            'abc',
            'files',
            'events.jsonl',
        );
        expect(onlyCopilotSessionLogs([log, nested])).toEqual([log]);
    });

    it('falls back to the directory name for the session id', () => {
        const root = mkdtempSync(join(tmpdir(), 'tokenmaxer-copilot-'));
        dirs.push(root);
        const dir = join(root, 'dir-id');
        mkdirSync(dir);
        const path = join(dir, 'events.jsonl');
        writeFileSync(
            path,
            record('2026-12-23T01:00:05Z', SONNET, usage(10, 5)),
        );
        expect(parseFile(path, 'copilot')[0]?.session_id).toBe('dir-id');
    });
});
