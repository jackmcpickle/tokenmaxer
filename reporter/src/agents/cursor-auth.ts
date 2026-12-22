import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { asObject } from '../lib/parse-utils';
import type { JsonObject, ReporterConfig } from '../lib/types';

export interface CursorLogin {
    /** `{userId}::{jwt}`, the session cookie value; null when none is usable. */
    sessionToken: string | null;
    /** Why a login that exists cannot be used; null when there is none at all. */
    problem: string | null;
}

// Newer desktop builds on macOS encrypt the stored token with a Keychain key
// only the app may read. Decrypting it would raise a Keychain prompt, possibly
// from a background hook, so it is reported instead.
const ENCRYPTED_PREFIX = 'cursor-safe-storage:';

const SIGN_IN_HINT =
    'run `cursor-agent login`, or set "cursorCookie" (see the reporter README)';

function configHome(): string {
    const xdg = process.env.XDG_CONFIG_HOME;
    return xdg?.startsWith('/') ? xdg : join(homedir(), '.config');
}

// The desktop app kept its `Cursor` data directory when it became Grok Build.
function desktopDbPaths(): string[] {
    const tail = ['Cursor', 'User', 'globalStorage', 'state.vscdb'];
    const home = homedir();
    return [
        join(home, 'Library', 'Application Support', ...tail),
        join(home, '.config', ...tail),
        join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), ...tail),
    ];
}

// Older builds store the value JSON-quoted; later ones store the raw JWT.
function unquote(value: string): string {
    if (!value.startsWith('"')) return value;
    try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === 'string' ? parsed : value;
    } catch {
        return value;
    }
}

function desktopToken(path: string): string | null {
    try {
        const db = new DatabaseSync(path, { readOnly: true });
        try {
            const row = db
                .prepare(
                    "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'",
                )
                .get() as { value?: unknown } | undefined;
            return typeof row?.value === 'string' ? unquote(row.value) : null;
        } finally {
            db.close();
        }
    } catch {
        return null;
    }
}

// `cursor-agent login` keeps its own token: a file on Linux, Keychain on macOS.
function cliFileToken(): string | null {
    try {
        const raw = readFileSync(
            join(configHome(), 'cursor', 'auth.json'),
            'utf8',
        );
        const token = asObject(JSON.parse(raw)).accessToken;
        return typeof token === 'string' ? token : null;
    } catch {
        return null;
    }
}

function cliKeychainToken(): string | null {
    if (process.platform !== 'darwin') return null;
    try {
        return execFileSync(
            'security',
            [
                'find-generic-password',
                '-s',
                'cursor-access-token',
                '-a',
                'cursor-user',
                '-w',
            ],
            {
                encoding: 'utf8',
                timeout: 5000,
                stdio: ['ignore', 'pipe', 'ignore'],
            },
        ).trim();
    } catch {
        return null;
    }
}

function jwtClaims(jwt: string): JsonObject {
    try {
        return asObject(
            JSON.parse(
                Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString(
                    'utf8',
                ),
            ),
        );
    } catch {
        return {};
    }
}

function loginFromToken(token: string): CursorLogin {
    if (token.startsWith(ENCRYPTED_PREFIX)) {
        return {
            sessionToken: null,
            problem: `the Cursor / Grok Build app encrypts its login on this machine; ${SIGN_IN_HINT}`,
        };
    }
    const claims = jwtClaims(token);
    // sub looks like "auth0|user_xxx"; the cookie wants the trailing id part.
    const userId =
        typeof claims.sub === 'string' ? claims.sub.split('|').pop() : '';
    if (!userId) {
        return {
            sessionToken: null,
            problem: `the stored Cursor login is not readable; ${SIGN_IN_HINT}`,
        };
    }
    if (typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now()) {
        const day = new Date(claims.exp * 1000).toISOString().slice(0, 10);
        return {
            sessionToken: null,
            problem: `Cursor login expired on ${day}; ${SIGN_IN_HINT}`,
        };
    }
    return { sessionToken: `${userId}::${token}`, problem: null };
}

/**
 * First usable login: the desktop app's, then `cursor-agent`'s, then the
 * configured cookie. An expired or encrypted one falls through to the next.
 */
export function cursorLogin(cfg: ReporterConfig): CursorLogin {
    const sources = [
        ...desktopDbPaths().map((path) => () => desktopToken(path)),
        cliFileToken,
        cliKeychainToken,
    ];
    let problem: string | null = null;
    for (const read of sources) {
        const token = read();
        if (!token) continue;
        const login = loginFromToken(token);
        if (login.sessionToken !== null) return login;
        problem ??= login.problem;
    }
    if (cfg.cursorCookie) {
        return { sessionToken: cfg.cursorCookie, problem: null };
    }
    return { sessionToken: null, problem };
}
