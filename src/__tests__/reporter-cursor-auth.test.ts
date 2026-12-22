import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cursorLogin } from '../../reporter/src/agents/cursor-auth';
import { cursorSync } from '../../reporter/src/commands';

// Never read the developer's real Keychain.
vi.mock('node:child_process', async (original) => ({
    ...(await original<typeof import('node:child_process')>()),
    execFileSync: vi.fn(),
}));

const cfg = { apiBase: 'https://api.example', token: 'tt_test' };

function jwt(user: string, expiresInS: number): string {
    const claims = {
        sub: `auth0|${user}`,
        exp: Math.floor(Date.now() / 1000) + expiresInS,
    };
    return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}

describe('cursorLogin', () => {
    let home = '';

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), 'tm-cursor-auth-'));
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        vi.stubEnv('XDG_CONFIG_HOME', '');
        vi.stubEnv('APPDATA', join(home, 'AppData'));
        vi.mocked(execFileSync).mockImplementation(() => {
            throw new Error('not found');
        });
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        rmSync(home, { recursive: true, force: true });
    });

    function desktop(value: string): void {
        const dir = join(home, '.config', 'Cursor', 'User', 'globalStorage');
        mkdirSync(dir, { recursive: true });
        const db = new DatabaseSync(join(dir, 'state.vscdb'));
        db.exec('CREATE TABLE ItemTable (key TEXT, value BLOB)');
        db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run(
            'cursorAuth/accessToken',
            value,
        );
        db.close();
    }

    function cli(token: string): void {
        const dir = join(home, '.config', 'cursor');
        mkdirSync(dir, { recursive: true });
        writeFileSync(
            join(dir, 'auth.json'),
            JSON.stringify({ accessToken: token }),
        );
    }

    it('reports no problem when Cursor was never set up', () => {
        expect(cursorLogin(cfg)).toEqual({ sessionToken: null, problem: null });
    });

    it('prefers a valid desktop login, raw or JSON-quoted', () => {
        const token = jwt('user_d', 3600);
        desktop(JSON.stringify(token));
        expect(cursorLogin(cfg).sessionToken).toBe(`user_d::${token}`);
    });

    it.each([
        ['expired', () => jwt('user_d', -60)],
        ['encrypted', () => 'cursor-safe-storage:v1:djEwAAAA'],
    ])('falls back to cursor-agent when desktop is %s', (_name, make) => {
        const token = jwt('user_c', 3600);
        desktop(make());
        vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
        vi.mocked(execFileSync).mockReturnValue(`${token}\n`);
        expect(cursorLogin(cfg)).toEqual({
            sessionToken: `user_c::${token}`,
            problem: null,
        });
    });

    it('reads the cursor-agent login file', () => {
        const token = jwt('user_f', 3600);
        cli(token);
        expect(cursorLogin(cfg).sessionToken).toBe(`user_f::${token}`);
    });

    it('uses the configured cookie last', () => {
        desktop(jwt('user_d', -60));
        expect(cursorLogin({ ...cfg, cursorCookie: 'user::cookie' })).toEqual({
            sessionToken: 'user::cookie',
            problem: null,
        });
    });

    it.each([
        ['expired on', () => jwt('user_d', -60)],
        ['encrypts its login', () => 'cursor-safe-storage:v1:djEwAAAA'],
        ['not readable', () => 'garbage'],
    ])('explains a login that %s and fails the sync', async (text, make) => {
        desktop(make());
        expect(cursorLogin(cfg).problem).toContain(text);
        vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        expect(await cursorSync(cfg)).toEqual({ problems: 0, aborted: true });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
