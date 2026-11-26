import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const keyFile = join(process.cwd(), '.next-server-actions-key');

function decodeKey(value) {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length !== 32 || decoded.toString('base64') !== value) {
        throw new Error('NEXT_SERVER_ACTIONS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
    }
    return value;
}

function getServerActionsKey() {
    const configured = process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY?.trim();
    if (configured) return decodeKey(configured);

    // CI and Docker produce one immutable artifact that is reused by every
    // runtime replica. The generated key is embedded in that artifact and must
    // not be persisted in the repository or Docker context.
    if (process.env.TAO_IMMUTABLE_BUILD === '1') {
        return randomBytes(32).toString('base64');
    }

    try {
        return decodeKey(readFileSync(keyFile, 'utf8').trim());
    } catch (error) {
        if (error instanceof Error && !('code' in error && error.code === 'ENOENT')) throw error;
    }

    const key = randomBytes(32).toString('base64');
    writeFileSync(keyFile, `${key}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(keyFile, 0o600);
    return key;
}

const nextBin = require.resolve('next/dist/bin/next');
const result = spawnSync(process.execPath, [nextBin, 'build', '--webpack'], {
    cwd: process.cwd(),
    env: {
        ...process.env,
        NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: getServerActionsKey(),
    },
    stdio: 'inherit',
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

await import('./prepare-standalone.mjs');
