import { asObject } from '../lib/parse-utils';
import { cursorFetchEvents } from './cursor';
import { cursorFetchBilling } from './cursor-billing';

// The two feeds share no event id and may disagree slightly on timestamps, so
// billing only counts from this long after the newest legacy event. Losing up
// to a minute of usage once, when an account moves, beats counting it twice.
const FEED_GAP_MS = 60_000;

export interface CursorUsage {
    events: unknown[];
    /** The newest legacy day was held back because billing could not be read. */
    withheldDay: boolean;
}

function eventMs(event: unknown): number {
    return Number(asObject(event).timestamp);
}

function newestMs(events: unknown[]): number | null {
    let newest: number | null = null;
    for (const event of events) {
        const ms = eventMs(event);
        if (Number.isFinite(ms) && (newest === null || ms > newest)) {
            newest = ms;
        }
    }
    return newest;
}

/**
 * All usage since `sinceMs`: the legacy feed, continued by Billing V2 from
 * where it ends. An account still on a legacy plan has a current legacy feed,
 * so billing adds nothing; a moved account gets everything since the move.
 * Null when the window could not be read and nothing may be uploaded.
 */
export async function cursorFetchUsage(
    sessionToken: string,
    sinceMs: number,
): Promise<CursorUsage | null> {
    const legacy = await cursorFetchEvents(sessionToken, sinceMs);
    if (legacy === null) return null;
    const newest = newestMs(legacy);
    const billing = await cursorFetchBilling(
        sessionToken,
        newest === null ? sinceMs : newest + FEED_GAP_MS,
    );
    if (billing.status === 'ok') {
        return { events: [...legacy, ...billing.events], withheldDay: false };
    }
    if (newest === null) {
        // Not "no usage": the legacy feed is also empty for moved accounts.
        process.stderr.write(
            'tokenmaxer: cursor returned no usage and its billing feed could not be read\n',
        );
        return null;
    }
    if (billing.status === 'unavailable') {
        return { events: legacy, withheldDay: false };
    }
    // The move may have happened on the newest legacy day. Uploading that day
    // without its billing half would replace a fuller stored one.
    const dayStart = new Date(newest).setUTCHours(0, 0, 0, 0);
    process.stderr.write(
        'tokenmaxer: holding back the latest cursor day until the next sync\n',
    );
    return {
        events: legacy.filter((event) => eventMs(event) < dayStart),
        withheldDay: true,
    };
}
