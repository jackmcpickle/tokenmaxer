const SITEVERIFY_URL =
    'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 2;

interface SiteverifyResponse {
    success?: boolean;
    'error-codes'?: string[];
}

export type TurnstileResult =
    | { ok: true }
    | { ok: false; status: 403 | 503; error: string };

async function siteverify(body: object): Promise<SiteverifyResponse | null> {
    try {
        const res = await fetch(SITEVERIFY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        return await res.json<SiteverifyResponse>();
    } catch {
        return null;
    }
}

/**
 * Check a Turnstile token with Cloudflare. A failure on Cloudflare's side is
 * retried once (the idempotency key lets the same token be checked again) and
 * reported apart from a rejected token. After any failure the claim form
 * resets the widget, which usually passes again by itself, so the messages
 * say to press the button again.
 */
export async function verifyTurnstile(
    secret: string,
    token: unknown,
    ip: string,
): Promise<TurnstileResult> {
    if (typeof token !== 'string' || token.length === 0) {
        return {
            ok: false,
            status: 403,
            error: 'Please complete the verification.',
        };
    }
    const body = {
        secret,
        response: token,
        idempotency_key: crypto.randomUUID(),
        ...(ip === 'unknown' ? {} : { remoteip: ip }),
    };
    let codes: string[] = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        // eslint-disable-next-line no-await-in-loop -- a retry follows a failure
        const data = await siteverify(body);
        if (data?.success === true) return { ok: true };
        codes = data?.['error-codes'] ?? ['unreachable'];
        const cloudflareFault =
            codes.includes('unreachable') || codes.includes('internal-error');
        if (!cloudflareFault) {
            // The reason is only known here; never log the token or the IP.
            console.warn(`turnstile rejected: ${codes.join(', ')}`);
            return {
                ok: false,
                status: 403,
                error: codes.includes('timeout-or-duplicate')
                    ? 'Verification expired. Wait for the check to pass, then claim again.'
                    : 'Verification failed. Wait for the check to pass, then claim again. If it keeps failing, turn off any VPN or ad blocker.',
            };
        }
    }
    console.warn(`turnstile unavailable: ${codes.join(', ')}`);
    return {
        ok: false,
        status: 503,
        error: 'Could not reach the verification service. Please claim again in a moment.',
    };
}
