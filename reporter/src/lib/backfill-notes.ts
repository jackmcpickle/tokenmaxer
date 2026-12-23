import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { claudeDirs } from '../agents/claude';
import { asObject, toMs } from './parse-utils';
import type { ReporterRow } from './types';

// Shorter gaps are more likely a session that never called a model than usage
// lost to cleanup.
const MIN_GAP_MS = 7 * 86_400_000;

function isoDay(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

/** When Claude Code says its first session was; survives transcript cleanup. */
function claudeFirstSessionMs(): number | null {
    for (const dir of claudeDirs()) {
        try {
            const path = join(dirname(dir), 'stats-cache.json');
            const stats = asObject(JSON.parse(readFileSync(path, 'utf8')));
            const first = toMs(stats.firstSessionDate);
            if (first !== null) return first;
        } catch {
            /* no stats here */
        }
    }
    return null;
}

/**
 * Claude Code deletes old transcripts, so a full backfill can still miss most
 * of the history. Returns what to tell the user, or null when nothing is
 * missing. The stats file only dates the gap: its token counts include
 * streaming partials, so they cannot stand in for the missing rows.
 */
export function claudeCleanupNote(rows: ReporterRow[]): string | null {
    const first = claudeFirstSessionMs();
    if (first === null) return null;
    let oldest = Date.now();
    for (const row of rows) oldest = Math.min(oldest, row.started_at);
    if (oldest - first < MIN_GAP_MS) return null;
    const found =
        rows.length > 0
            ? `transcripts only go back to ${isoDay(oldest)}`
            : 'no transcripts are left';
    return (
        `Claude Code was first used on ${isoDay(first)}, but ${found}. ` +
        'It deletes old ones (after 30 days by default) and those cannot be ' +
        'backfilled; raise cleanupPeriodDays in ~/.claude/settings.json to ' +
        'keep them longer'
    );
}

/** A tool asked for by name that has nothing here is probably a wrong path. */
export function emptySourceNote(
    only: string | undefined,
    stored: number,
): string | null {
    // Cursor reads an API and reports its own reasons.
    if (!only || only === 'cursor' || stored > 0) return null;
    return `no ${only} usage found on this machine`;
}

export function printNote(note: string | null): void {
    if (note) process.stderr.write(`tokenmaxer: note: ${note}\n`);
}
