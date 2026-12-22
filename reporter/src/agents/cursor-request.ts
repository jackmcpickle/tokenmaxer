import { asObject } from '../lib/parse-utils';
import type { JsonObject } from '../lib/types';

const REQUEST_TIMEOUT_MS = 30_000;

export type CursorResponse =
    | { ok: true; data: JsonObject }
    // `status` is null when no HTTP response arrived; `detail` is ready to
    // append to a message.
    | { ok: false; status: number | null; detail: string };

/**
 * The only place the Cursor session cookie is used: one dashboard request, to
 * cursor.com. POSTs when given a body, otherwise GETs. Never throws -- a
 * network-level rejection (DNS, connection refused) must take the same path as
 * an HTTP error, or the uncaught throw would ride the hook-safe exit(0) and
 * mask a lost sync as success. Redirects are failures: an invalid cookie is
 * answered with one, and following it would land on a login page.
 */
export async function cursorDashboardRequest(
    sessionToken: string,
    path: string,
    body?: string,
): Promise<CursorResponse> {
    try {
        const res = await fetch(`https://cursor.com/api/dashboard/${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: 'https://cursor.com',
                Cookie: `WorkosCursorSessionToken=${encodeURIComponent(sessionToken)}`,
            },
            body,
            redirect: 'manual',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) {
            return {
                ok: false,
                status: res.status,
                detail: ` (${res.status})`,
            };
        }
        const data: unknown = await res.json();
        return { ok: true, data: asObject(data) };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, status: null, detail: `: ${message}` };
    }
}
