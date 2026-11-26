import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const yarnConfig = readFileSync(new URL('../.yarnrc.yml', import.meta.url), 'utf8');
const yarnLock = readFileSync(new URL('../yarn.lock', import.meta.url), 'utf8');

const failures = [];
const requirePolicy = (condition, message) => {
    if (!condition) failures.push(message);
};

requirePolicy(
    packageJson.packageManager ===
        'yarn@4.18.0+sha512.fcb8716fe7cd0eece141ffc18b92193a9df9204c1ba83189c288835223fc0bbe64af473bab0d5e9927a7daeb5caf2bb07eb2787cc9338ca040ea125f2a1f2f7e',
    'Yarn must be pinned to 4.18.0 with its Corepack integrity hash'
);
requirePolicy(packageJson.engines?.node === '24.22.1', 'Node must be pinned to 24.22.1');
requirePolicy(
    /nodeLinker:\s*node-modules/.test(yarnConfig),
    'node-modules linker must be enabled so Turbopack can resolve next'
);
requirePolicy(
    !/nodeLinker:\s*pnp/.test(yarnConfig),
    'PnP must stay disabled: Turbopack cannot resolve next without node_modules'
);
requirePolicy(
    /checksumBehavior:\s*throw/.test(yarnConfig),
    'checksum mismatches must fail the install'
);
requirePolicy(/enableScripts:\s*false/.test(yarnConfig), 'lifecycle scripts must be default-deny');
requirePolicy(
    !/approvedGitRepositories:\s*[\s\S]*?\*\*/.test(yarnConfig),
    'wildcard Git approvals are forbidden'
);
requirePolicy(
    /npmMinimalAgeGate:\s*4320/.test(yarnConfig),
    'npm minimum age gate must stay at 4320 minutes'
);
requirePolicy(
    !/npmMinimalAgeGate:\s*0/.test(yarnConfig),
    'npm minimum age gate must not be disabled'
);
requirePolicy(
    !packageJson.dependencies?.['next-runtime-env'],
    'next-runtime-env is incompatible with Next 16'
);
requirePolicy(!packageJson.dependencies?.['next-pwa'], 'next-pwa must not be installed');
requirePolicy(!/next-pwa@/.test(yarnLock), 'next-pwa must not be present in yarn.lock');
requirePolicy(!/workbox-[^@\s"]+@/.test(yarnLock), 'Workbox must not be present in yarn.lock');
requirePolicy(!/next-pwa/.test(yarnConfig), 'next-pwa package extensions are forbidden');
requirePolicy(
    !/built:\s*true/.test(yarnConfig),
    'lifecycle scripts must not be allowlisted globally'
);

const connectorVersions = [...yarnLock.matchAll(/"@wagmi\/connectors@npm:([^"\s]+)"/g)].map(
    match => match[1]
);
requirePolicy(
    connectorVersions.length > 0 && connectorVersions.every(version => version.startsWith('6.')),
    `only @wagmi/connectors 6.x is allowed; found: ${connectorVersions.join(', ') || 'none'}`
);
// @polkadot/react-identicon requests ^5.1.0. Version 5.1.0 capped its React
// peer at 18; 5.1.1 corrects the manifest to >=15.3.0 and supports React 19.
requirePolicy(
    packageJson.resolutions?.['react-copy-to-clipboard'] === '5.1.1',
    'react-copy-to-clipboard 5.1.1 must stay pinned for its React 19 peer range'
);
requirePolicy(packageJson.dependencies?.wagmi === '2.19.5', 'Wagmi must stay pinned to 2.19.5');
requirePolicy(
    packageJson.dependencies?.['@wagmi/core'] === '2.22.1',
    '@wagmi/core must stay pinned to 2.22.1'
);
requirePolicy(packageJson.dependencies?.viem === '2.55.11', 'Viem must stay pinned to 2.55.11');
requirePolicy(
    packageJson.dependencies?.['@reown/appkit'] === '1.8.23' &&
        packageJson.dependencies?.['@reown/appkit-adapter-wagmi'] === '1.8.23',
    'AppKit and its Wagmi adapter must use the same pinned official release'
);
requirePolicy(
    !packageJson.dependencies?.['@reown/appkit-adapter-wagmi']?.startsWith('patch:'),
    'AppKit adapter must not depend on a local Yarn patch'
);
requirePolicy(
    !existsSync(new URL('../.yarn/patches', import.meta.url)),
    'local Yarn patches are forbidden for the target dependency graph'
);
requirePolicy(
    packageJson.resolutions?.['@reown/appkit'] === '1.8.23' &&
        packageJson.resolutions?.['@walletconnect/ethereum-provider'] === '2.23.10',
    'WalletConnect must resolve against the pinned AppKit release'
);
requirePolicy(
    packageJson.dependencies?.next === '16.4.2' &&
        packageJson.devDependencies?.['eslint-config-next'] === '16.4.2',
    'Next.js and eslint-config-next must stay aligned on 16.4.2'
);
requirePolicy(
    packageJson.resolutions?.['viem/ws'] === '^8.21.3' &&
        packageJson.resolutions?.['engine.io-client/ws'] === '^8.21.3' &&
        packageJson.resolutions?.postcss === '^8.5.26' &&
        packageJson.resolutions?.qs === '^6.16.0' &&
        packageJson.resolutions?.['serialize-javascript'] === '^7.1.0' &&
        packageJson.resolutions?.uuid === '^11.1.1' &&
        packageJson.resolutions?.['@opentelemetry/core'] === '^2.10.0' &&
        packageJson.resolutions?.['fast-uri'] === '^3.1.9' &&
        packageJson.resolutions?.axios === '^1.20.0',
    'security resolutions inherited from main must remain enforced'
);
// Next 16.4.2 requires sharp ^0.35.5. Keep the floor so a wider range cannot
// select a librsvg build from before GHSA-wq5f-xc86-pv6w.
requirePolicy(
    packageJson.resolutions?.sharp === '^0.35.5',
    'sharp must stay at 0.35.5 or newer for GHSA-wq5f-xc86-pv6w'
);
// posthog-js depends on dompurify ^3.3.1, which still resolves 3.4.16
// (GHSA-cq2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr).
requirePolicy(
    packageJson.resolutions?.dompurify === '^3.4.17',
    'dompurify must stay at 3.4.17 or newer for GHSA-cq2g-xh64-v4q7 and GHSA-mrv2-3pqr-j5jr'
);
// axios depends on follow-redirects ^1.16.0, which still resolves 1.16.1
// (GHSA-mrwp-f3q8-3g9p). The advisory range is >=1.16.0 <=1.16.1.
requirePolicy(
    packageJson.resolutions?.['follow-redirects'] === '^1.16.2',
    'follow-redirects must stay at 1.16.2 or newer for GHSA-mrwp-f3q8-3g9p'
);
// node-gyp depends on undici ^8.4.1, which still resolves 8.11.2
// (GHSA-xjj6-f33q-929c). The advisory range is >=8.0.0 <8.12.2.
requirePolicy(
    packageJson.resolutions?.undici === '^8.12.2',
    'undici must stay at 8.12.2 or newer for GHSA-xjj6-f33q-929c'
);
// Zod through 4.6.5 accumulates an issue per failing array element with no
// cap (GHSA-mrhx-c7xc-m3w5). AppKit Wallet still requests 3.22.4 and porto
// requests ^4.1.5, so the direct pin is not enough.
requirePolicy(
    packageJson.dependencies?.zod === '4.6.7' && packageJson.resolutions?.zod === '^4.6.6',
    'zod must stay at 4.6.6 or newer for GHSA-mrhx-c7xc-m3w5'
);
// @coinbase/cdp-sdk pins abitype 1.0.6, whose zod peer is ^3 only. Force the
// 1.2.x line that accepts zod 4 so the GHSA-mrhx-c7xc-m3w5 resolution can land.
requirePolicy(
    packageJson.resolutions?.abitype === '^1.2.3',
    'abitype must stay at 1.2.3 or newer so zod 4 satisfies its peer range'
);
const appKitVersions = [...yarnLock.matchAll(/"@reown\/appkit@npm:([^"\s]+)"/g)].map(
    match => match[1]
);
requirePolicy(
    appKitVersions.length > 0 && appKitVersions.every(version => version === '1.8.23'),
    `only AppKit 1.8.23 is allowed; found: ${appKitVersions.join(', ') || 'none'}`
);

try {
    const peerReport = execFileSync('yarn', ['explain', 'peer-requirements'], {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
    });
    const brokenPeers = peerReport.split('\n').filter(line => line.includes('→ ✘'));
    requirePolicy(
        brokenPeers.length === 0,
        `dependency graph has broken peer requirements:\n${brokenPeers.join('\n')}`
    );
} catch (error) {
    failures.push(`unable to validate peer requirements: ${error.message}`);
}

const iocFlagIndex = process.argv.indexOf('--malware-ioc');
if (iocFlagIndex !== -1) {
    const iocPath = process.argv[iocFlagIndex + 1];
    requirePolicy(Boolean(iocPath), '--malware-ioc requires a CSV path');

    if (iocPath) {
        const maliciousVersions = new Map();
        const lines = readFileSync(iocPath, 'utf8').trim().split(/\r?\n/).slice(1);
        for (const line of lines) {
            const separator = line.indexOf(',');
            if (separator === -1) continue;
            const name = line.slice(0, separator);
            const versions = line
                .slice(separator + 1)
                .replace(/^"|"$/g, '')
                .split(',')
                .map(version => version.trim());
            maliciousVersions.set(name, new Set(versions));
        }

        const resolvedPackages = [];
        for (const block of yarnLock.split(/\n(?=\S)/)) {
            const version = block.match(/^  version: ([^\n]+)$/m)?.[1]?.replaceAll('"', '');
            if (!version) continue;
            const header = block.split('\n', 1)[0];
            for (const match of header.matchAll(/((?:@[^/@,\s"]+\/)?[^@,\s"]+)@npm:/g)) {
                resolvedPackages.push([match[1], version]);
            }
        }

        const compromised = resolvedPackages
            .filter(([name, version]) => maliciousVersions.get(name)?.has(version))
            .map(([name, version]) => `${name}@${version}`);
        requirePolicy(
            compromised.length === 0,
            `known malicious package versions resolved: ${[...new Set(compromised)].join(', ')}`
        );
    }
}

if (failures.length) {
    console.error(failures.map(failure => `- ${failure}`).join('\n'));
    process.exit(1);
}

console.log('Dependency policy verified');
