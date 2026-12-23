export interface Env {
    DB: D1Database;
    RATE_LIMIT: KVNamespace;
    ENVIRONMENT: string;
    PUBLIC_BASE_URL: string;
    TURNSTILE_SECRET: string;
    INVITE_KEY?: string;
}

export type Source =
    | 'claude_code'
    | 'codex'
    | 'opencode'
    | 'pi'
    | 'copilot'
    | 'cursor'
    | 'grok_bot';

export const SOURCES: readonly Source[] = [
    'claude_code',
    'codex',
    'opencode',
    'pi',
    'copilot',
    'cursor',
    'grok_bot',
] as const;

export function isSource(v: unknown): v is Source {
    return (
        v === 'claude_code' ||
        v === 'codex' ||
        v === 'opencode' ||
        v === 'pi' ||
        v === 'copilot' ||
        v === 'cursor' ||
        v === 'grok_bot'
    );
}

/** A single row of cumulative usage for one (user, source, session, model). */
export interface SessionUsageInput {
    session_id: string;
    model: string;
    started_at: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_creation_tokens: number;
    reasoning_tokens: number;
    /** Local calendar day the usage was spent on, YYYYMMDD. */
    day: number;
}

export interface UserRow {
    id: string;
    username: string;
    username_lower: string;
    token_hash: string;
    created_at: number;
}

export type TimeWindow = 'today' | '7d' | '30d' | 'all';

export const TIME_WINDOWS: readonly TimeWindow[] = [
    'today',
    '7d',
    '30d',
    'all',
] as const;

export function isTimeWindow(v: unknown): v is TimeWindow {
    return v === 'today' || v === '7d' || v === '30d' || v === 'all';
}

export type Metric = 'total' | 'input' | 'output' | 'cached' | 'cost';

export const METRICS: readonly Metric[] = [
    'total',
    'input',
    'output',
    'cached',
    'cost',
] as const;

export function isMetric(v: unknown): v is Metric {
    return (
        v === 'total' ||
        v === 'input' ||
        v === 'output' ||
        v === 'cached' ||
        v === 'cost'
    );
}
