import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const standalone = join(root, '.next', 'standalone');
const server = join(standalone, 'server.js');

if (!existsSync(server)) {
    throw new Error('Standalone build is missing. Run `yarn build` before `yarn start`.');
}

cpSync(join(root, 'public'), join(standalone, 'public'), { recursive: true, force: true });
cpSync(join(root, '.next', 'static'), join(standalone, '.next', 'static'), {
    recursive: true,
    force: true,
});

// Public contains vendored development sources that are useful in the checkout
// but must not be shipped in the standalone runtime artifact.
const standalonePublic = join(standalone, 'public');
const forbiddenRuntimeSource = /\.(?:ts|tsx|map)$/;

function removeRuntimeSources(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) removeRuntimeSources(path);
        else if (forbiddenRuntimeSource.test(entry.name)) rmSync(path);
    }
}

removeRuntimeSources(standalonePublic);
