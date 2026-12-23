import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { localDay } from '../lib/day';
import { asObject, jsonlObjects, toMs } from '../lib/parse-utils';
import {
    accumulateModelDayUsage,
    emptyTotals,
    usageFromFields,
} from '../lib/totals';
import type {
    DayTotals,
    JsonObject,
    ParseOpts,
    ParsedTranscript,
    ReporterTotals,
    TotalsKey,
} from '../lib/types';
import { COPILOT_USAGE_FIELDS } from '../lib/usage-fields';

export const COPILOT_EVENTS_FILE = 'events.jsonl';

type ModelTotals = Map<string, ReporterTotals>;

interface CopilotParseState {
    sessionId: string | null;
    startedAt: number | null;
    // Totals carried by the previous shutdown event.
    lastShutdown: ModelTotals;
    // Whether per-call records were logged since the previous shutdown.
    sawRecords: boolean;
    models: Map<string, DayTotals>;
}

const TOTALS_KEYS = Object.keys(emptyTotals()) as TotalsKey[];

// Copilot's inputTokens include cache reads and writes. Rows carry distinct
// buckets, otherwise the leaderboard total would count cached tokens twice.
function copilotTotals(usage: JsonObject): ReporterTotals {
    const t = usageFromFields(usage, COPILOT_USAGE_FIELDS);
    return {
        ...t,
        input_tokens: Math.max(
            0,
            t.input_tokens - t.cache_read_tokens - t.cache_creation_tokens,
        ),
    };
}

function shutdownTotals(data: JsonObject): ModelTotals {
    const out: ModelTotals = new Map();
    for (const [model, metrics] of Object.entries(
        asObject(data.modelMetrics),
    )) {
        out.set(model, copilotTotals(asObject(asObject(metrics).usage)));
    }
    return out;
}

// Shutdown totals restart on every resume in older CLIs (seen in 1.0.30 and
// 1.0.46) and accumulate across resumes in later ones (1.0.70). A total that
// moved backwards can only be a restart.
function continuesFrom(current: ModelTotals, previous: ModelTotals): boolean {
    for (const [model, before] of previous) {
        const now = current.get(model);
        if (!now) return false;
        if (TOTALS_KEYS.some((key) => now[key] < before[key])) return false;
    }
    return true;
}

function subtract(
    now: ReporterTotals,
    before: ReporterTotals | undefined,
): ReporterTotals {
    const out = { ...now };
    if (before) for (const key of TOTALS_KEYS) out[key] -= before[key];
    return out;
}

function addTotals(
    state: CopilotParseState,
    model: string,
    at: number | null,
    totals: ReporterTotals,
): void {
    if (TOTALS_KEYS.every((key) => totals[key] === 0)) return;
    const day = localDay(at ?? state.startedAt);
    accumulateModelDayUsage(state.models, model, day, totals);
}

// `/fork` copies the parent's whole log, original timestamps included, behind
// a new session.start stamped at fork time. The parent reports that usage.
function isInherited(state: CopilotParseState, at: number | null): boolean {
    return at !== null && state.startedAt !== null && at < state.startedAt;
}

function processRecord(
    state: CopilotParseState,
    data: JsonObject,
    at: number | null,
): void {
    state.sawRecords = true;
    if (isInherited(state, at)) return;
    const usage = asObject(data.usage);
    const model =
        typeof usage.model === 'string' && usage.model
            ? usage.model
            : 'unknown';
    addTotals(state, model, at, copilotTotals(usage));
}

function processShutdown(
    state: CopilotParseState,
    data: JsonObject,
    at: number | null,
): void {
    const current = shutdownTotals(data);
    // When this run logged its calls, the shutdown only repeats them.
    const recorded =
        state.sawRecords || data.usageAccountingWatermarks !== undefined;
    if (!recorded && !isInherited(state, at)) {
        const continues = continuesFrom(current, state.lastShutdown);
        for (const [model, totals] of current) {
            const before = continues
                ? state.lastShutdown.get(model)
                : undefined;
            addTotals(state, model, at, subtract(totals, before));
        }
    }
    state.lastShutdown = current;
    state.sawRecords = false;
}

/**
 * Parse a GitHub Copilot CLI session log (events.jsonl).
 *
 * Current CLIs append a `session.usage_record` per model call, subagents
 * included, so usage lands on the day it was spent and is on disk before the
 * sessionEnd hook runs. Older ones only write per-model totals in
 * `session.shutdown`, after that hook, and those are used as the fallback.
 */
export function parseCopilotEvents(
    text: string,
    opts: ParseOpts = {},
): ParsedTranscript {
    const state: CopilotParseState = {
        sessionId: opts.sessionId ?? null,
        startedAt: null,
        lastShutdown: new Map(),
        sawRecords: false,
        models: new Map(),
    };
    for (const event of jsonlObjects(text)) {
        const data = asObject(event.data);
        const at = toMs(event.timestamp);
        if (event.type === 'session.start') {
            state.startedAt ??= at;
            if (typeof data.sessionId === 'string' && data.sessionId) {
                state.sessionId = data.sessionId;
            }
        } else if (event.type === 'session.usage_record') {
            processRecord(state, data, at);
        } else if (event.type === 'session.shutdown') {
            processShutdown(state, data, at);
        }
    }
    return {
        session_id: state.sessionId,
        started_at: state.startedAt ?? opts.fallbackStartedAt ?? null,
        models: state.models,
    };
}

/** `COPILOT_HOME` replaces the whole ~/.copilot directory. */
export function copilotDirs(): string[] {
    const home = process.env.COPILOT_HOME || join(homedir(), '.copilot');
    return [join(home, 'session-state')];
}

/** The log is always events.jsonl; its directory is named after the session. */
export function copilotSessionIdFromPath(path: string): string {
    return basename(dirname(path));
}

/** Keep `<session-state>/<id>/events.jsonl`, not files a session stored. */
export function onlyCopilotSessionLogs(files: string[]): string[] {
    const roots = new Set(copilotDirs());
    return files.filter((file) => roots.has(dirname(dirname(file))));
}
