/**
 * Raise production-audit floors that can be fixed inside the current major.
 *
 * A patched release is applied only when every vulnerable copy is already on
 * that major and the release is old enough for the npm age gate. The matching
 * assertion in verify-dependency-policy.mjs is updated in the same edit.
 * Anything else is printed as `MANUAL` and left untouched.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJsonPath = path.join(root, 'package.json');
const policyPath = path.join(root, 'scripts', 'verify-dependency-policy.mjs');
const yarnrcPath = path.join(root, '.yarnrc.yml');
const lockPath = path.join(root, 'yarn.lock');

type Section = 'dependencies' | 'devDependencies' | 'resolutions';

export type Advisory = {
    name: string;
    id: string;
    title: string;
    url?: string;
    vulnerableRange: string;
    versions: string[];
};

export type Pin = {
    section: Section;
    name: string;
    version: string;
};

export type Decision =
    | { kind: 'fix'; name: string; pins: Pin[]; summary: string }
    | { kind: 'manual'; name: string; reason: string };

type Release = { version: string; time: string };
type Version = { major: number; minor: number; patch: number };

const IDENTIFIER = /^[$A-Z_a-z][\w$]*$/;
const RELEASE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseAuditReport(stdout: string): Advisory[] {
    const advisories: Advisory[] = [];
    for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        let node: unknown;
        try {
            node = JSON.parse(trimmed);
        } catch {
            continue;
        }
        if (!isRecord(node) || typeof node.value !== 'string' || !isRecord(node.children)) continue;
        const versions = treeVersions(node.children['Tree Versions']);
        if (versions.length === 0) continue;
        const url = typeof node.children.URL === 'string' ? node.children.URL : undefined;
        advisories.push({
            name: node.value,
            id: node.children.ID === undefined ? '' : String(node.children.ID),
            title: typeof node.children.Issue === 'string' ? node.children.Issue : '',
            url,
            vulnerableRange: String(node.children['Vulnerable Versions'] ?? ''),
            versions,
        });
    }
    return advisories;
}

export function readAgeGateMinutes(yarnrc: string): number {
    const match = yarnrc.match(/npmMinimalAgeGate:\s*(\d+)/);
    if (!match) throw new Error('npmMinimalAgeGate is missing from .yarnrc.yml');
    return Number(match[1]);
}

export function chooseFix(input: {
    name: string;
    advisories: Advisory[];
    published: Release[];
    ageGateMinutes: number;
    now: number;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    resolutions: Record<string, string>;
}): Decision {
    const versions = [...new Set(input.advisories.flatMap(advisory => advisory.versions))];
    const parsed = versions.map(parseRelease).filter(release => release !== null);
    if (parsed.length !== versions.length) {
        return {
            kind: 'manual',
            name: input.name,
            reason: `resolved ${versions.join(', ')} is not a plain release`,
        };
    }
    const majors = new Set(parsed.map(release => release.major));
    if (majors.size !== 1) {
        return {
            kind: 'manual',
            name: input.name,
            reason: `resolved versions span more than one major (${versions.join(', ')})`,
        };
    }
    const major = [...majors][0];
    const ranges = input.advisories.map(advisory => advisory.vulnerableRange);
    if (
        input.name === 'next' ||
        input.name === 'eslint-config-next' ||
        input.name === '@next/eslint-plugin-next'
    ) {
        return {
            kind: 'manual',
            name: input.name,
            reason: 'packageExtensions in .yarnrc.yml are keyed to the exact next, eslint-config-next, and @next/eslint-plugin-next versions',
        };
    }
    if (ranges.some(range => !isSupportedRange(range))) {
        return {
            kind: 'manual',
            name: input.name,
            reason: `unsupported advisory range (${ranges.join(' and ')})`,
        };
    }
    const highest = versions.reduce((left, right) =>
        compareRelease(left, right) > 0 ? left : right
    );
    const ageCutoff = input.now - input.ageGateMinutes * 60 * 1000;
    const candidates = input.published
        .filter(release => {
            const parsedRelease = parseRelease(release.version);
            if (!parsedRelease || parsedRelease.major !== major) return false;
            if (compareRelease(release.version, highest) < 0) return false;
            if (ranges.some(range => satisfies(release.version, range))) return false;
            const publishedAt = Date.parse(release.time);
            return Number.isFinite(publishedAt) && publishedAt <= ageCutoff;
        })
        .map(release => release.version)
        .sort(compareRelease);

    if (candidates.length === 0) {
        return {
            kind: 'manual',
            name: input.name,
            reason: `no ${major}.x release clears ${ranges.join(' and ')} outside the ${input.ageGateMinutes}-minute age gate`,
        };
    }

    const floor = candidates[0];
    const pins: Pin[] = [];
    const direct = input.dependencies[input.name] ?? input.devDependencies[input.name];
    const hasOtherCopies = versions.some(version => version !== direct);
    const descriptors = resolutionDescriptors(input.resolutions, input.name);
    const alias = descriptors.find(descriptor => input.resolutions[descriptor]?.startsWith('npm:'));
    if (alias) {
        return {
            kind: 'manual',
            name: input.name,
            reason: `resolution ${alias} uses an npm alias (${input.resolutions[alias]})`,
        };
    }
    if (descriptors.length > 0) {
        for (const descriptor of descriptors) {
            const currentResolution = input.resolutions[descriptor];
            const nextResolution = raisedResolution(currentResolution, floor);
            if (nextResolution && nextResolution !== currentResolution) {
                pins.push({ section: 'resolutions', name: descriptor, version: nextResolution });
            }
        }
    } else if (hasOtherCopies || !direct) {
        const nextResolution = raisedResolution(undefined, floor);
        if (nextResolution) {
            pins.push({ section: 'resolutions', name: input.name, version: nextResolution });
        }
    }

    for (const section of ['dependencies', 'devDependencies'] as const) {
        const current =
            section === 'dependencies'
                ? input.dependencies[input.name]
                : input.devDependencies[input.name];
        if (current && isExactVersion(current) && ranges.some(range => satisfies(current, range))) {
            pins.push({ section, name: input.name, version: floor });
        }
    }

    if (pins.length === 0) {
        const stillVulnerable = versions.some(version =>
            ranges.some(range => satisfies(version, range))
        );
        // Parent-scoped resolutions do not cover a copy under another parent.
        // A bare resolution for this package does, so that case still refreshes
        // the lockfile.
        if (descriptors.length > 0 && !descriptors.includes(input.name) && stillVulnerable) {
            return {
                kind: 'manual',
                name: input.name,
                reason: 'resolved copies outside the scoped resolutions',
            };
        }
        return {
            kind: 'fix',
            name: input.name,
            pins: [],
            summary: `${input.name} floor already admits ${floor}; refresh the lockfile`,
        };
    }

    const moved = pins.map(pin => `${pin.section} ${pin.version}`).join(', ');
    return {
        kind: 'fix',
        name: input.name,
        pins,
        summary: `${input.name} ${versions.join(', ')} -> ${moved} (${advisoryLabel(input.advisories)})`,
    };
}

export function upsertPackageJson(source: string, pins: Pin[]): string {
    return pins.reduce(
        (current, pin) => upsertJsonProperty(current, pin.section, pin.name, pin.version),
        source
    );
}

export function updatePolicySource(source: string, pins: Pin[], summary: string): string {
    const missing: Pin[] = [];
    let next = source;
    for (const pin of pins) {
        const replaced = replaceAssertion(next, pin);
        if (replaced === null) missing.push(pin);
        else next = replaced;
    }
    // Exact dependency pins that are not already asserted stay out of the policy
    // file. Those checks are added by hand. A new resolution still gets one,
    // and an exact resolution says "pinned" because the check is ===.
    const added = missing.filter(pin => pin.section === 'resolutions');
    if (added.length === 0) return next;

    const checks = added
        .map(pin => `packageJson.${pin.section}?.['${pin.name}'] === '${pin.version}'`)
        .join(' &&\n        ');
    const message = added.map(policyPinMessage).join('; ');
    const block = [
        `// ${summary}`,
        'requirePolicy(',
        `    ${checks},`,
        `    '${message.replaceAll("'", "\\'")}'`,
        ');',
        '',
    ].join('\n');
    const anchor = 'const appKitVersions = ';
    const anchorAt = next.indexOf(anchor);
    if (anchorAt === -1) return `${next.trimEnd()}\n\n${block}`;
    return `${next.slice(0, anchorAt)}${block}\n${next.slice(anchorAt)}`;
}

function replaceAssertion(source: string, pin: Pin): string | null {
    const patterns = [
        new RegExp(
            `(packageJson\\.${pin.section}\\?\\.\\[['"]${escapeRegExp(pin.name)}['"]\\]\\s*===\\s*')[^']*(')`
        ),
    ];
    if (IDENTIFIER.test(pin.name)) {
        patterns.push(
            new RegExp(`(packageJson\\.${pin.section}\\?\\.${pin.name}\\s*===\\s*')[^']*(')`)
        );
    }
    for (const pattern of patterns) {
        const match = pattern.exec(source);
        if (!match) continue;
        const oldVersion = match[0].slice(match[1].length, match[0].length - match[2].length);
        const callStart = source.lastIndexOf('requirePolicy', match.index);
        if (callStart === -1) {
            return (
                source.slice(0, match.index) +
                match[1] +
                pin.version +
                match[2] +
                source.slice(match.index + match[0].length)
            );
        }
        const callEnd = indexAfterCall(source, callStart);
        const call = source.slice(callStart, callEnd);
        const localIndex = match.index - callStart;
        const updatedCall =
            call.slice(0, localIndex) +
            match[1] +
            pin.version +
            match[2] +
            call.slice(localIndex + match[0].length);
        return (
            source.slice(0, callStart) +
            replaceMessageVersion(updatedCall, oldVersion, pin.version) +
            source.slice(callEnd)
        );
    }
    return null;
}

function indexAfterCall(source: string, callStart: number): number {
    const open = source.indexOf('(', callStart);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
        if (source[index] === '(') depth += 1;
        else if (source[index] === ')') {
            depth -= 1;
            if (depth === 0) return index + 1;
        }
    }
    return source.length;
}

function replaceMessageVersion(call: string, oldVersion: string, newVersion: string): string {
    const literals = [...call.matchAll(/'(?:\\'|[^'])*'/g)];
    const message = literals.at(-1);
    if (!message) return call;
    const body = message[0].slice(1, -1);
    const nextBody = replaceVersionToken(body, oldVersion, newVersion);
    if (nextBody === body) return call;
    const start = message.index ?? 0;
    return `${call.slice(0, start)}'${nextBody}'${call.slice(start + message[0].length)}`;
}

function replaceVersionToken(message: string, oldVersion: string, newVersion: string): string {
    const oldBare = bareVersion(oldVersion);
    const newBare = bareVersion(newVersion);
    let next = message;
    if (oldVersion !== oldBare) next = replaceBounded(next, oldVersion, newVersion);
    if (oldBare !== newBare) next = replaceBounded(next, oldBare, newBare);
    return next;
}

function replaceBounded(text: string, from: string, to: string): string {
    return text.replace(new RegExp(`(?<![\\w.^~])${escapeRegExp(from)}(?![\\w.])`, 'g'), to);
}

function bareVersion(version: string): string {
    return version.replace(/^[\^~]/, '');
}

function policyPinMessage(pin: Pin): string {
    const version = bareVersion(pin.version);
    if (isExactVersion(pin.version)) return `${pin.name} must stay pinned to ${version}`;
    return `${pin.name} must stay at ${version} or newer`;
}

function upsertJsonProperty(
    source: string,
    objectKey: string,
    property: string,
    value: string
): string {
    const markerAt = source.indexOf(`"${objectKey}":`);
    if (markerAt < 0) throw new Error(`package.json is missing ${objectKey}`);
    const braceAt = source.indexOf('{', markerAt);
    let depth = 0;
    let end = braceAt;
    for (; end < source.length; end += 1) {
        if (source[end] === '{') depth += 1;
        else if (source[end] === '}') {
            depth -= 1;
            if (depth === 0) break;
        }
    }
    const body = source.slice(braceAt, end + 1);
    const keyPattern = new RegExp(`("${escapeRegExp(property)}"\\s*:\\s*")[^"]*(")`);
    const nextBody = keyPattern.test(body)
        ? body.replace(keyPattern, `$1${value}$2`)
        : insertProperty(body, property, value);
    return source.slice(0, braceAt) + nextBody + source.slice(end + 1);
}

function insertProperty(body: string, property: string, value: string): string {
    const withoutClose = body.slice(0, -1).replace(/\s*$/, '');
    const comma = withoutClose.trim().endsWith('{') ? '' : ',';
    return `${withoutClose}${comma}\n        "${property}": "${value}"\n    }`;
}

function treeVersions(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
        if (typeof item === 'string') return [item];
        if (isRecord(item) && typeof item.value === 'string') return [item.value];
        return [];
    });
}

function advisoryLabel(advisories: Advisory[]): string {
    const labels = advisories.map(advisory => {
        const ghsa = advisory.url?.match(/GHSA-[0-9a-z-]+/i)?.[0];
        return ghsa ?? (advisory.id ? `#${advisory.id}` : advisory.title);
    });
    return labels.filter(Boolean).join(', ') || 'production audit';
}

export function satisfies(version: string, range: string): boolean {
    return range.split('||').some(clause =>
        clause
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .every(comparator => matchesComparator(version, comparator))
    );
}

const COMPARATOR = /^(>=|<=|>|<|=)?\s*\d+\.\d+\.\d+$/;

export function isSupportedRange(range: string): boolean {
    const clauses = range
        .split('||')
        .map(clause => clause.trim())
        .filter(Boolean);
    return (
        clauses.length > 0 &&
        clauses.every(clause =>
            clause
                .split(/\s+/)
                .filter(Boolean)
                .every(comparator => COMPARATOR.test(comparator))
        )
    );
}

function matchesComparator(version: string, comparator: string): boolean {
    const match = /^(>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)$/.exec(comparator.trim());
    // An operator this parser does not understand, such as a prerelease bound,
    // a caret, or a wildcard, is treated as matching so the version stays
    // vulnerable. chooseFix refuses the whole range instead of guessing a floor.
    if (!match) return true;
    const operator = match[1] ?? '=';
    const compared = compareRelease(version, match[2]);
    if (operator === '>=') return compared >= 0;
    if (operator === '<=') return compared <= 0;
    if (operator === '>') return compared > 0;
    if (operator === '<') return compared < 0;
    return compared === 0;
}

function compareRelease(left: string, right: string): number {
    const a = parseRelease(left);
    const b = parseRelease(right);
    if (!a || !b) return left.localeCompare(right);
    return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function parseRelease(version: string): Version | null {
    const match = RELEASE_VERSION.exec(version);
    if (!match) return null;
    return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function isExactVersion(value: string): boolean {
    return RELEASE_VERSION.test(value);
}

function raisedResolution(current: string | undefined, floor: string): string | undefined {
    const next = raisedVersion(current, floor);
    if (!current || current === next) return current ? undefined : next;
    const currentFloor = bareVersion(current);
    if (parseRelease(currentFloor) && compareRelease(floor, currentFloor) < 0) return undefined;
    return next;
}

function raisedVersion(current: string | undefined, floor: string): string {
    if (current?.startsWith('~')) return `~${floor}`;
    if (current?.startsWith('^')) return `^${floor}`;
    if (current && isExactVersion(current)) return floor;
    return `^${floor}`;
}

export function resolutionPackage(descriptor: string): string {
    const segments = descriptor.split('/');
    // A scoped name is two segments (@opentelemetry/core). Anything after that
    // is a child (viem/ws, @scope/parent/ws), not part of the package name.
    if (descriptor.startsWith('@')) {
        if (segments.length <= 2) return descriptor;
        return segments.slice(2).join('/');
    }
    if (segments.length === 1) return descriptor;
    return segments.slice(1).join('/');
}

function resolutionDescriptors(resolutions: Record<string, string>, name: string): string[] {
    return Object.keys(resolutions).filter(descriptor => resolutionPackage(descriptor) === name);
}

function isDeprecated(meta: unknown): boolean {
    return isRecord(meta) && typeof meta.deprecated === 'string' && meta.deprecated.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function runAudit(): string {
    try {
        return execFileSync(
            'yarn',
            [
                'npm',
                'audit',
                '-A',
                '-R',
                '--environment',
                'production',
                '--severity',
                'high',
                '--json',
            ],
            {
                cwd: root,
                encoding: 'utf8',
                env: { ...process.env, FORCE_COLOR: '0' },
                // stderr is captured. A registry failure exits 1 with empty
                // stdout, the same exit as a report that found advisories.
                stdio: ['ignore', 'pipe', 'pipe'],
            }
        );
    } catch (error) {
        if (!isExecError(error) || typeof error.stdout !== 'string') throw error;
        return failedAuditStdout(error.stdout, error.stderr);
    }
}

export function failedAuditStdout(stdout: string, stderr: unknown): string {
    if (parseAuditReport(stdout).length > 0) return stdout;
    const detail = typeof stderr === 'string' ? stderr : stderr == null ? '' : String(stderr);
    throw new Error(`yarn npm audit failed without a report: ${detail.trim().slice(-2000)}`);
}

function isExecError(error: unknown): error is { stdout?: unknown; stderr?: unknown } {
    return isRecord(error) && ('stdout' in error || 'stderr' in error);
}

async function fetchPublished(name: string): Promise<Release[]> {
    // Publish times come from registry.npmjs.org. This repo leaves
    // npmRegistryServer at Yarn's default, so these are the versions Yarn installs.
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
    if (!response.ok) throw new Error(`registry returned ${response.status}`);
    const body = (await response.json()) as {
        time?: Record<string, string>;
        versions?: Record<string, unknown>;
    };
    return releasesFromRegistry(body);
}

export function releasesFromRegistry(body: {
    time?: Record<string, string>;
    versions?: Record<string, unknown>;
}): Release[] {
    // time keeps entries for versions that were unpublished. versions does not.
    // A deprecated entry is usually a botched publish of the oldest patched
    // release, which is the floor this job would otherwise pick.
    const listed = new Set(
        Object.entries(body.versions ?? {})
            .filter(([, meta]) => !isDeprecated(meta))
            .map(([version]) => version)
    );
    return Object.entries(body.time ?? {})
        .filter(([version]) => listed.has(version))
        .map(([version, time]) => ({ version, time }));
}

function readPackageJson(): {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    resolutions: Record<string, string>;
} {
    const source = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        resolutions?: Record<string, string>;
    };
    return {
        dependencies: source.dependencies ?? {},
        devDependencies: source.devDependencies ?? {},
        resolutions: source.resolutions ?? {},
    };
}

function snapshotFiles(): Record<string, string> {
    return {
        packageJson: readFileSync(packageJsonPath, 'utf8'),
        policy: readFileSync(policyPath, 'utf8'),
        lock: readFileSync(lockPath, 'utf8'),
    };
}

function restoreFiles(snapshot: Record<string, string>) {
    writeFileSync(packageJsonPath, snapshot.packageJson);
    writeFileSync(policyPath, snapshot.policy);
    writeFileSync(lockPath, snapshot.lock);
}

function yarnInstall() {
    try {
        execFileSync('yarn', ['install'], {
            cwd: root,
            encoding: 'utf8',
            maxBuffer: 20 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        if (!isExecError(error)) throw error;
        const detail = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim();
        throw new Error(detail.slice(-2000) || 'yarn install failed');
    }
}

function brokenPeers(): string[] {
    const report = execFileSync('yarn', ['explain', 'peer-requirements'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    return report.split('\n').filter(line => line.includes('→ ✘'));
}

function groupAdvisories(advisories: Advisory[]): Advisory[][] {
    const groups = new Map<string, Advisory[]>();
    for (const advisory of advisories) {
        const group = groups.get(advisory.name) ?? [];
        group.push(advisory);
        groups.set(advisory.name, group);
    }
    return [...groups.values()];
}

async function main() {
    const advisories = parseAuditReport(runAudit());
    if (advisories.length === 0) {
        console.log('CLEAN production audit');
        return;
    }

    const ageGateMinutes = readAgeGateMinutes(readFileSync(yarnrcPath, 'utf8'));
    const now = Date.now();

    for (const group of groupAdvisories(advisories)) {
        const name = group[0].name;
        let published: Release[];
        try {
            published = await fetchPublished(name);
        } catch (error) {
            const reason = error instanceof Error ? error.message : 'registry request failed';
            console.log(`MANUAL ${name} ${reason.replaceAll('\n', ' ')}`);
            continue;
        }
        const manifest = readPackageJson();
        const decision = chooseFix({
            name,
            advisories: group,
            published,
            ageGateMinutes,
            now,
            ...manifest,
        });
        if (decision.kind === 'manual') {
            console.log(`MANUAL ${decision.reason}`);
            continue;
        }

        const snapshot = snapshotFiles();
        try {
            if (decision.pins.length > 0) {
                writeFileSync(
                    packageJsonPath,
                    upsertPackageJson(snapshot.packageJson, decision.pins)
                );
                writeFileSync(
                    policyPath,
                    updatePolicySource(snapshot.policy, decision.pins, decision.summary)
                );
                execFileSync(
                    'yarn',
                    ['prettier', '--write', 'scripts/verify-dependency-policy.mjs'],
                    {
                        cwd: root,
                        stdio: ['ignore', 'ignore', 'inherit'],
                    }
                );
            }
            yarnInstall();
            const peers = brokenPeers();
            if (peers.length > 0) throw new Error(`broken peer requirements: ${peers.join('; ')}`);
            const remaining = parseAuditReport(runAudit()).some(advisory => advisory.name === name);
            if (remaining) throw new Error('still reported by the production audit');
            console.log(`FIX ${decision.summary}`);
        } catch (error) {
            restoreFiles(snapshot);
            const reason =
                error instanceof Error ? error.message.replaceAll('\n', ' ') : 'fix did not apply';
            try {
                yarnInstall();
            } catch (restoreError) {
                const restoreReason =
                    restoreError instanceof Error
                        ? restoreError.message.replaceAll('\n', ' ')
                        : 'restore install failed';
                console.log(`MANUAL ${name} ${reason}`);
                console.log(`MANUAL ${name} restore install failed: ${restoreReason}`);
                continue;
            }
            console.log(`MANUAL ${name} ${reason}`);
        }
    }
}

const entry = process.argv[1];
if (entry && path.resolve(entry) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
}
