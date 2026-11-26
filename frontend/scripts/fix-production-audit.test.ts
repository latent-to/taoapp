import { describe, expect, it } from 'vitest';

import {
    chooseFix,
    failedAuditStdout,
    parseAuditReport,
    readAgeGateMinutes,
    releasesFromRegistry,
    resolutionPackage,
    satisfies,
    updatePolicySource,
    upsertPackageJson,
    type Advisory,
} from './fix-production-audit';

const day = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-10-28T00:00:00Z');

function advisory(overrides: Partial<Advisory> = {}): Advisory {
    return {
        name: 'undici',
        id: '1243112',
        title: 'undici denial of service',
        url: 'https://github.com/advisories/GHSA-xjj6-f33q-929c',
        vulnerableRange: '>=8.0.0 <8.12.2',
        versions: ['8.11.2'],
        ...overrides,
    };
}

function published(versions: Array<[string, string]>) {
    return versions.map(([version, time]) => ({ version, time }));
}

describe('parseAuditReport', () => {
    it('reads one Yarn json tree node per advisory', () => {
        const stdout = [
            JSON.stringify({
                value: 'undici',
                children: {
                    ID: 1243112,
                    Issue: 'undici denial of service',
                    URL: 'https://github.com/advisories/GHSA-xjj6-f33q-929c',
                    Severity: 'high',
                    'Vulnerable Versions': '>=8.0.0 <8.12.2',
                    'Tree Versions': ['8.11.2'],
                    Dependents: ['node-gyp@npm:13.0.1'],
                },
            }),
            '{"type":"info","data":"ignored"}',
        ].join('\n');

        expect(parseAuditReport(stdout)).toEqual([advisory()]);
    });
});

describe('chooseFix', () => {
    const releases = published([
        ['8.11.2', '2026-09-24T00:00:00Z'],
        ['8.12.2', '2026-10-15T00:00:00Z'],
        ['8.12.3', '2026-10-27T00:00:00Z'],
    ]);

    it('sets a caret floor at the oldest patched release outside the age gate', () => {
        const decision = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: releases,
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: {},
        });

        expect(decision).toMatchObject({
            kind: 'fix',
            pins: [{ section: 'resolutions', name: 'undici', version: '^8.12.2' }],
        });
    });

    it('keeps an exact resolution exact', () => {
        const decision = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: releases,
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { undici: '8.11.2' },
        });

        expect(decision).toMatchObject({
            kind: 'fix',
            pins: [{ section: 'resolutions', version: '8.12.2' }],
        });
    });

    it('bumps an exact direct pin', () => {
        const decision = chooseFix({
            name: 'sharp',
            advisories: [
                advisory({
                    name: 'sharp',
                    vulnerableRange: '>=0.35.0 <0.35.5',
                    versions: ['0.35.4'],
                }),
            ],
            published: published([
                ['0.35.4', '2026-10-01T00:00:00Z'],
                ['0.35.5', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: { sharp: '0.35.4' },
            devDependencies: {},
            resolutions: {},
        });

        expect(decision).toMatchObject({
            kind: 'fix',
            pins: [{ section: 'dependencies', name: 'sharp', version: '0.35.5' }],
        });
    });

    it('leaves next for a person because packageExtensions are version-keyed', () => {
        const decision = chooseFix({
            name: 'next',
            advisories: [
                advisory({
                    name: 'next',
                    vulnerableRange: '>=16.4.0 <16.4.5',
                    versions: ['16.4.2'],
                }),
            ],
            published: published([
                ['16.4.2', '2026-10-01T00:00:00Z'],
                ['16.4.5', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: { next: '16.4.2' },
            devDependencies: { 'eslint-config-next': '16.4.2' },
            resolutions: {},
        });

        expect(decision).toMatchObject({
            kind: 'manual',
            reason: expect.stringContaining('packageExtensions'),
        });
    });

    it('preserves a tilde resolution', () => {
        const raised = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: releases,
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { undici: '~8.11.2' },
        });
        const alreadyAbove = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: releases,
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { undici: '~8.12.5' },
        });

        expect(raised).toMatchObject({
            kind: 'fix',
            pins: [{ section: 'resolutions', name: 'undici', version: '~8.12.2' }],
        });
        expect(alreadyAbove).toMatchObject({ kind: 'fix', pins: [] });
    });

    it('raises parent-scoped resolutions in place', () => {
        const decision = chooseFix({
            name: 'ws',
            advisories: [
                advisory({
                    name: 'ws',
                    vulnerableRange: '>=8.0.0 <8.18.0',
                    versions: ['8.17.1'],
                }),
            ],
            published: published([
                ['8.17.1', '2026-10-01T00:00:00Z'],
                ['8.18.0', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { 'viem/ws': '^8.17.0', 'engine.io-client/ws': '~8.17.1' },
        });

        expect(decision).toMatchObject({
            kind: 'fix',
            pins: [
                { section: 'resolutions', name: 'viem/ws', version: '^8.18.0' },
                { section: 'resolutions', name: 'engine.io-client/ws', version: '~8.18.0' },
            ],
        });
    });

    it('does not treat a scoped package name as a parent of its last segment', () => {
        const decision = chooseFix({
            name: 'core',
            advisories: [
                advisory({
                    name: 'core',
                    vulnerableRange: '>=1.0.0 <1.0.2',
                    versions: ['1.0.1'],
                }),
            ],
            published: published([
                ['1.0.1', '2026-10-01T00:00:00Z'],
                ['1.0.2', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { '@opentelemetry/core': '^2.10.0' },
        });

        expect(decision).toMatchObject({
            kind: 'fix',
            pins: [{ section: 'resolutions', name: 'core', version: '^1.0.2' }],
        });
    });

    it('raises a scoped package by its full name', () => {
        const decision = chooseFix({
            name: '@opentelemetry/core',
            advisories: [
                advisory({
                    name: '@opentelemetry/core',
                    vulnerableRange: '>=2.0.0 <2.10.0',
                    versions: ['2.9.0'],
                }),
            ],
            published: published([
                ['2.9.0', '2026-10-01T00:00:00Z'],
                ['2.10.0', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { '@opentelemetry/core': '^2.9.0' },
        });

        expect(decision).toMatchObject({
            kind: 'fix',
            pins: [{ section: 'resolutions', name: '@opentelemetry/core', version: '^2.10.0' }],
        });
    });

    it('leaves a vulnerable copy outside parent-scoped resolutions', () => {
        const outside = chooseFix({
            name: 'ws',
            advisories: [
                advisory({
                    name: 'ws',
                    vulnerableRange: '>=8.0.0 <8.18.0',
                    versions: ['8.17.1'],
                }),
            ],
            published: published([
                ['8.17.1', '2026-10-01T00:00:00Z'],
                ['8.18.0', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { 'viem/ws': '^8.18.0', 'engine.io-client/ws': '^8.18.0' },
        });
        const covered = chooseFix({
            name: 'ws',
            advisories: [
                advisory({
                    name: 'ws',
                    vulnerableRange: '>=8.0.0 <8.18.0',
                    versions: ['8.17.1'],
                }),
            ],
            published: published([
                ['8.17.1', '2026-10-01T00:00:00Z'],
                ['8.18.0', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { ws: '^8.18.0', 'viem/ws': '^8.18.0' },
        });

        expect(outside).toMatchObject({
            kind: 'manual',
            reason: 'resolved copies outside the scoped resolutions',
        });
        expect(covered).toMatchObject({ kind: 'fix', pins: [] });
    });

    it('leaves an npm alias resolution for a person', () => {
        const decision = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: releases,
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { undici: 'npm:^8.11.2' },
        });

        expect(decision).toMatchObject({
            kind: 'manual',
            reason: expect.stringContaining('npm alias'),
        });
    });

    it('leaves a caret advisory range for a person', () => {
        const decision = chooseFix({
            name: 'foo',
            advisories: [
                advisory({
                    name: 'foo',
                    vulnerableRange: '^1.0.0',
                    versions: ['1.2.3'],
                }),
            ],
            published: published([
                ['1.2.3', '2026-10-01T00:00:00Z'],
                ['1.2.4', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: {},
        });

        expect(decision).toMatchObject({
            kind: 'manual',
            reason: expect.stringContaining('unsupported advisory range'),
        });
    });

    it('leaves a prerelease advisory range for a person', () => {
        const decision = chooseFix({
            name: 'foo',
            advisories: [
                advisory({
                    name: 'foo',
                    vulnerableRange: '>=2.0.0-beta.1 <2.0.5',
                    versions: ['2.0.3'],
                }),
            ],
            published: published([
                ['2.0.3', '2026-10-01T00:00:00Z'],
                ['2.0.4', '2026-10-10T00:00:00Z'],
                ['2.0.5', '2026-10-20T00:00:00Z'],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: {},
        });

        expect(decision).toMatchObject({
            kind: 'manual',
            reason: expect.stringContaining('unsupported advisory range'),
        });
    });

    it('leaves a major jump for a person', () => {
        const decision = chooseFix({
            name: 'zod',
            advisories: [
                advisory({
                    name: 'zod',
                    vulnerableRange: '<4.6.6',
                    versions: ['3.25.76', '4.4.3'],
                }),
            ],
            published: published([['4.6.6', '2026-10-11T00:00:00Z']]),
            ageGateMinutes: 4320,
            now,
            dependencies: { zod: '3.25.76' },
            devDependencies: {},
            resolutions: {},
        });

        expect(decision).toMatchObject({
            kind: 'manual',
            reason: expect.stringContaining('more than one major'),
        });
    });

    it('does not lower a resolution floor that is already above the patch', () => {
        const decision = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: releases,
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: { undici: '^8.12.5' },
        });

        expect(decision).toMatchObject({ kind: 'fix', pins: [] });
    });

    it('waits when the only patched release is inside the age gate', () => {
        const decision = chooseFix({
            name: 'undici',
            advisories: [advisory()],
            published: published([
                ['8.11.2', '2026-09-24T00:00:00Z'],
                ['8.12.2', new Date(now - day).toISOString()],
            ]),
            ageGateMinutes: 4320,
            now,
            dependencies: {},
            devDependencies: {},
            resolutions: {},
        });

        expect(decision.kind).toBe('manual');
    });
});

describe('manifest edits', () => {
    it('raises an existing resolution and adds a missing one', () => {
        const source = `{
    "dependencies": {
        "zod": "3.25.76"
    },
    "resolutions": {
        "fast-uri": "^3.1.8"
    }
}`;
        const next = upsertPackageJson(source, [
            { section: 'resolutions', name: 'fast-uri', version: '^3.1.9' },
            { section: 'resolutions', name: 'undici', version: '^8.12.2' },
            { section: 'dependencies', name: 'zod', version: '4.6.7' },
        ]);

        expect(JSON.parse(next)).toMatchObject({
            dependencies: { zod: '4.6.7' },
            resolutions: { 'fast-uri': '^3.1.9', undici: '^8.12.2' },
        });
    });

    it('replaces a policy assertion and appends one for a new pin', () => {
        const source = `requirePolicy(
    packageJson.resolutions?.['fast-uri'] === '^3.1.8' &&
        packageJson.resolutions?.axios === '^1.20.0',
    'security resolutions inherited from main must remain enforced'
);
const appKitVersions = [];
`;
        const next = updatePolicySource(
            source,
            [
                { section: 'resolutions', name: 'fast-uri', version: '^3.1.9' },
                { section: 'resolutions', name: 'undici', version: '^8.12.2' },
            ],
            'undici 8.11.2 -> resolutions ^8.12.2 (GHSA-xjj6-f33q-929c)'
        );

        expect(next).toContain("packageJson.resolutions?.['fast-uri'] === '^3.1.9'");
        expect(next).toContain("packageJson.resolutions?.['undici'] === '^8.12.2'");
        expect(next.indexOf('undici must stay at 8.12.2')).toBeLessThan(
            next.indexOf('const appKitVersions')
        );
    });

    it('updates the version in a policy message, including a pin that spans two sections', () => {
        const source = `// The advisory range is >=8.0.0 <8.12.2.
requirePolicy(
    packageJson.resolutions?.undici === '^8.12.2',
    'undici must stay at 8.12.2 or newer'
);
requirePolicy(
    packageJson.dependencies?.next === '16.4.2' &&
        packageJson.devDependencies?.['eslint-config-next'] === '16.4.2',
    'Next.js and eslint-config-next must stay aligned on 16.4.2'
);
requirePolicy(
    packageJson.dependencies?.zod === '4.6.7' && packageJson.resolutions?.zod === '^4.6.6',
    'zod must stay at 4.6.6 or newer for GHSA-mrhx-c7xc-m3w5'
);
requirePolicy(
    packageJson.resolutions?.sharp === '^0.35.5',
    'sharp must stay at 0.35.5 or newer'
);
const appKitVersions = [];
`;
        const next = updatePolicySource(
            source,
            [
                { section: 'resolutions', name: 'undici', version: '^8.12.9' },
                { section: 'dependencies', name: 'next', version: '16.4.5' },
                { section: 'devDependencies', name: 'eslint-config-next', version: '16.4.5' },
                { section: 'dependencies', name: 'zod', version: '4.6.8' },
                { section: 'resolutions', name: 'zod', version: '^4.6.9' },
            ],
            'audit floors'
        );

        expect(next).toContain('// The advisory range is >=8.0.0 <8.12.2.');
        expect(next).toContain("packageJson.resolutions?.undici === '^8.12.9'");
        expect(next).toContain("'undici must stay at 8.12.9 or newer'");
        expect(next).toContain("packageJson.dependencies?.next === '16.4.5'");
        expect(next).toContain("packageJson.devDependencies?.['eslint-config-next'] === '16.4.5'");
        expect(next).toContain("'Next.js and eslint-config-next must stay aligned on 16.4.5'");
        expect(next).toContain("packageJson.dependencies?.zod === '4.6.8'");
        expect(next).toContain("packageJson.resolutions?.zod === '^4.6.9'");
        expect(next).toContain("'zod must stay at 4.6.9 or newer for GHSA-mrhx-c7xc-m3w5'");
        expect(next).toContain("'sharp must stay at 0.35.5 or newer'");
    });

    it('updates parent-scoped resolution assertions without adding a bare one', () => {
        const source = `requirePolicy(
    packageJson.resolutions?.['viem/ws'] === '^8.17.0' &&
        packageJson.resolutions?.['engine.io-client/ws'] === '~8.17.1',
    'security resolutions inherited from main must remain enforced'
);
const appKitVersions = [];
`;
        const next = updatePolicySource(
            source,
            [
                { section: 'resolutions', name: 'viem/ws', version: '^8.18.0' },
                { section: 'resolutions', name: 'engine.io-client/ws', version: '~8.18.0' },
            ],
            'ws 8.17.1 -> resolutions ^8.18.0'
        );

        expect(next).toContain("packageJson.resolutions?.['viem/ws'] === '^8.18.0'");
        expect(next).toContain("packageJson.resolutions?.['engine.io-client/ws'] === '~8.18.0'");
        expect(next).not.toContain("resolutions?.['ws']");
        expect(next).toContain('security resolutions inherited from main must remain enforced');
    });

    it('does not add a policy assertion for an exact direct pin', () => {
        const source = `requirePolicy(
    packageJson.dependencies?.wagmi === '2.19.5',
    'Wagmi must stay pinned to 2.19.5'
);
const appKitVersions = [];
`;
        const next = updatePolicySource(
            source,
            [{ section: 'dependencies', name: 'foo', version: '1.2.4' }],
            'foo 1.2.3 -> dependencies 1.2.4'
        );

        expect(next).toBe(source);
    });

    it('describes a new exact resolution as pinned', () => {
        const source = 'const appKitVersions = [];\n';
        const next = updatePolicySource(
            source,
            [{ section: 'resolutions', name: 'foo', version: '1.2.4' }],
            'foo 1.2.3 -> resolutions 1.2.4'
        );

        expect(next).toContain("packageJson.resolutions?.['foo'] === '1.2.4'");
        expect(next).toContain('foo must stay pinned to 1.2.4');
        expect(next).not.toContain('or newer');
    });
});

describe('ranges', () => {
    it('treats a comparator list as a conjunction and || as a disjunction', () => {
        expect(satisfies('8.11.2', '>=8.0.0 <8.12.2')).toBe(true);
        expect(satisfies('8.12.2', '>=8.0.0 <8.12.2')).toBe(false);
        expect(satisfies('3.25.76', '<4.6.6')).toBe(true);
        expect(satisfies('4.6.6', '<4.6.6')).toBe(false);
        expect(satisfies('1.2.3', '<1.0.0 || >=1.2.0 <1.2.4')).toBe(true);
        expect(satisfies('2.0.3', '>=2.0.0-beta.1 <2.0.5')).toBe(true);
        expect(satisfies('2.0.5', '>=2.0.0-beta.1 <2.0.5')).toBe(false);
        expect(satisfies('1.2.3', '^1.0.0')).toBe(true);
        expect(satisfies('1.2.3', '*')).toBe(true);
    });

    it('reads the age gate', () => {
        expect(readAgeGateMinutes('npmMinimalAgeGate: 4320\n')).toBe(4320);
    });

    it('treats a failed audit with no advisory as an error', () => {
        const report = JSON.stringify({
            value: 'undici',
            children: {
                ID: 1,
                Issue: 'undici denial of service',
                'Vulnerable Versions': '>=8.0.0 <8.12.2',
                'Tree Versions': ['8.11.2'],
            },
        });

        expect(failedAuditStdout(report, 'ignored when a report is present')).toBe(report);
        expect(() =>
            failedAuditStdout('', 'RequestError: connect ECONNREFUSED 127.0.0.1:9')
        ).toThrow(/failed without a report: RequestError: connect ECONNREFUSED 127\.0\.0\.1:9/);
    });

    it('ignores unpublished versions that remain in the registry time map', () => {
        expect(
            releasesFromRegistry({
                time: {
                    created: '2026-01-01T00:00:00Z',
                    modified: '2026-10-02T00:00:00Z',
                    '1.2.3': '2026-10-01T00:00:00Z',
                    '1.2.4': '2026-10-02T00:00:00Z',
                    '1.2.5': '2026-10-03T00:00:00Z',
                },
                versions: {
                    '1.2.3': {},
                    '1.2.5': { deprecated: 'botched publish' },
                },
            })
        ).toEqual([{ version: '1.2.3', time: '2026-10-01T00:00:00Z' }]);
    });

    it('reads the package a resolution descriptor targets', () => {
        expect(resolutionPackage('ws')).toBe('ws');
        expect(resolutionPackage('viem/ws')).toBe('ws');
        expect(resolutionPackage('engine.io-client/ws')).toBe('ws');
        expect(resolutionPackage('@opentelemetry/core')).toBe('@opentelemetry/core');
        expect(resolutionPackage('@scope/parent/ws')).toBe('ws');
        expect(resolutionPackage('@scope/parent/@other/child')).toBe('@other/child');
    });
});
