import { isGrokBotModel } from '../lib/grok-bot';
import { asObject } from '../lib/parse-utils';
import type { JsonObject } from '../lib/types';
import { CURSOR_USAGE_FIELDS } from '../lib/usage-fields';
import { cursorDashboardRequest } from './cursor-request';

// The API rejects windows longer than 31 days.
const WINDOW_MS = 30 * 86_400_000;
const PAGE_SIZE = 500;
const MAX_REQUESTS = 400;

// Statuses that mean the account has no billing feed, rather than that the
// request failed this time. Not 403: a bot challenge answers with that too.
const UNAVAILABLE_STATUSES = new Set([400, 404]);

export type CursorBillingResult =
    | { status: 'ok'; events: JsonObject[] }
    | { status: 'unavailable' | 'failed' };

const REPORTED_PRODUCTS = new Set<unknown>(['cursor', 'grok-bot']);

const BILLING_METERS = {
    [CURSOR_USAGE_FIELDS.input]: 'prompt-text-tokens',
    [CURSOR_USAGE_FIELDS.output]: 'completion-text-tokens',
    [CURSOR_USAGE_FIELDS.cache_read]: 'cached-prompt-text-tokens',
    [CURSOR_USAGE_FIELDS.cache_creation]: 'cache-write-text-tokens',
} as const;

// Billing can give display names ("Composer 2.5 Fast", "Claude 4.5 Sonnet
// (Thinking)") where the legacy feed and the price table use ids.
function billingModelId(item: JsonObject): string {
    const name = asObject(item.displayExtras).model;
    const id =
        typeof name === 'string'
            ? name
                  .toLowerCase()
                  .split(/[\s()]+/u)
                  .filter(Boolean)
                  .join('-')
            : '';
    return id || 'unknown';
}

/**
 * One billing item as a legacy usage event, so both feeds share a parser. Null
 * for items that are not Cursor or Grok Bot token usage.
 */
function billingItemToEvent(item: JsonObject): JsonObject | null {
    const { product } = item;
    if (!REPORTED_PRODUCTS.has(product)) return null;
    if (item.chargeCategory !== 'usage') return null;
    const timestamp = Date.parse(String(item.eventTime));
    if (!Number.isFinite(timestamp)) return null;
    const usage = asObject(item.usage);
    const tokenUsage: JsonObject = {};
    for (const [field, meter] of Object.entries(BILLING_METERS)) {
        if (usage[meter] !== undefined) tokenUsage[field] = usage[meter];
    }
    if (Object.keys(tokenUsage).length === 0) return null;
    const id = billingModelId(item);
    // Billing names the product outright, while the rest of the pipeline tells
    // Grok Bot apart by model name.
    const model =
        product === 'grok-bot' && !isGrokBotModel(id) ? `grok-bot-${id}` : id;
    return { timestamp: String(timestamp), model, tokenUsage };
}

function billingPath(startMs: number, endMs: number, cursor: string): string {
    const query = new URLSearchParams({
        scope: 'user',
        startTime: new Date(startMs).toISOString(),
        endTime: new Date(endMs).toISOString(),
        pageSize: String(PAGE_SIZE),
    });
    if (cursor) query.set('cursor', cursor);
    return `v2/query-billing-items?${query.toString()}`;
}

// The feed covers the whole subscription. Say which products were left out, so
// a new one is noticed instead of silently going uncounted.
function isOtherProductUsage(item: JsonObject): boolean {
    return (
        !REPORTED_PRODUCTS.has(item.product) &&
        item.chargeCategory === 'usage' &&
        item.hasTokenMeters === true
    );
}

function noteSkipped(products: Set<string>): void {
    if (products.size === 0) return;
    process.stderr.write(
        `tokenmaxer: cursor billing also lists usage not reported here: ${[...products].join(', ')}\n`,
    );
}

function warn(message: string): { status: 'failed' } {
    process.stderr.write(`tokenmaxer: ${message}\n`);
    return { status: 'failed' };
}

/**
 * Usage from Cursor's Billing V2 feed, oldest window first. Accounts moved to
 * The X Subscription get their usage here; the legacy feed answers them with
 * `200 {}` or stops at the day they moved.
 */
export async function cursorFetchBilling(
    sessionToken: string,
    sinceMs: number,
): Promise<CursorBillingResult> {
    const now = Date.now();
    // Keyed by item id: adjoining windows both include their shared edge.
    const events = new Map<string, JsonObject>();
    const skipped = new Set<string>();
    let start = sinceMs;
    let cursor = '';
    if (start >= now) return { status: 'ok', events: [] };
    for (let request = 1; request <= MAX_REQUESTS; request += 1) {
        const end = Math.min(start + WINDOW_MS, now);
        // eslint-disable-next-line no-await-in-loop -- pagination is inherently sequential
        const res = await cursorDashboardRequest(
            sessionToken,
            billingPath(start, end, cursor),
        );
        if (!res.ok) {
            if (res.status !== null && UNAVAILABLE_STATUSES.has(res.status)) {
                return { status: 'unavailable' };
            }
            return warn(`cursor billing fetch failed${res.detail}`);
        }
        const { data } = res.data;
        if (!Array.isArray(data)) {
            return warn('cursor billing response not recognised');
        }
        for (const raw of data) {
            const item = asObject(raw);
            const event = billingItemToEvent(item);
            const id = item.billingItemId ?? JSON.stringify(item);
            if (event) events.set(String(id), event);
            else if (isOtherProductUsage(item)) {
                skipped.add(String(item.product));
            }
        }
        const pagination = asObject(res.data.pagination);
        const next =
            typeof pagination.nextCursor === 'string'
                ? pagination.nextCursor
                : '';
        if (next ? next === cursor : pagination.hasMore === true) {
            return warn('cursor billing pagination did not advance');
        }
        cursor = next;
        if (!next) {
            if (end >= now) {
                noteSkipped(skipped);
                return { status: 'ok', events: [...events.values()] };
            }
            start = end;
        }
    }
    return warn('cursor billing pagination exceeded the request budget');
}
