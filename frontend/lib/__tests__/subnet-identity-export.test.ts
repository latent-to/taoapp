import { describe, expect, it } from 'vitest';
import {
    EXPORT_FORMAT,
    buildBtcliSubnetIdentityCommand,
    buildSubnetIdentityExport,
    shellQuote,
} from '@/lib/subnet-identity/export';
import { emptySubnetIdentity } from '@/lib/subnet-identity/identity-fields';

describe('shellQuote', () => {
    it('wraps in single quotes and escapes embedded single quotes', () => {
        expect(shellQuote('plain')).toBe(`'plain'`);
        expect(shellQuote(`it's`)).toBe(`'it'\\''s'`);
        expect(shellQuote('')).toBe(`''`);
        expect(shellQuote('a "b" $c `d` \\e')).toBe(`'a "b" $c \`d\` \\e'`);
    });
});

describe('buildBtcliSubnetIdentityCommand', () => {
    it('passes every field explicitly in pallet order', () => {
        const fields = {
            ...emptySubnetIdentity(),
            subnetName: "Bob's Subnet",
            githubRepo: 'https://github.com/bob/subnet',
            additional: 'TAOAppv1:abc',
        };
        const command = buildBtcliSubnetIdentityCommand(7, fields);
        const flat = command.replace(/ \\\n\s+/g, ' ');
        expect(flat).toBe(
            `btcli subnets set-identity --netuid 7 --subnet-name 'Bob'\\''s Subnet' ` +
                `--github-repo 'https://github.com/bob/subnet' --subnet-contact '' --subnet-url '' ` +
                `--discord '' --description '' --logo-url '' --additional-info 'TAOAppv1:abc'`
        );
    });
});

describe('buildSubnetIdentityExport', () => {
    it('uses runtime argument names in pallet order and includes call data when given', () => {
        const fields = { ...emptySubnetIdentity(), subnetName: 'X', logoUrl: 'https://l/x.png' };
        const doc = buildSubnetIdentityExport(
            3,
            fields,
            '0xdead',
            new Date('2026-09-08T00:00:00Z')
        );
        expect(doc.format).toBe(EXPORT_FORMAT);
        expect(doc.call).toBe('subtensorModule.setSubnetIdentity');
        expect(doc.generatedAt).toBe('2026-09-08T00:00:00.000Z');
        expect(doc.callData).toBe('0xdead');
        expect(Object.keys(doc.args)).toEqual([
            'netuid',
            'subnet_name',
            'github_repo',
            'subnet_contact',
            'subnet_url',
            'discord',
            'description',
            'logo_url',
            'additional',
        ]);
        expect(doc.args.netuid).toBe(3);
        expect(doc.args.logo_url).toBe('https://l/x.png');
    });

    it('omits callData when unavailable', () => {
        const doc = buildSubnetIdentityExport(3, emptySubnetIdentity(), null);
        expect('callData' in doc).toBe(false);
    });
});

describe('coldkey identity export', () => {
    it('builds the btcli wallet command with every flag in pallet order', async () => {
        const { buildBtcliColdkeyIdentityCommand } = await import('@/lib/subnet-identity/export');
        const { emptyColdkeyIdentity } = await import('@/lib/subnet-identity/identity-fields');
        const fields = { ...emptyColdkeyIdentity(), name: 'Val Inc', image: 'https://i/x.png' };
        const flat = buildBtcliColdkeyIdentityCommand(fields).replace(/ \\\n\s+/g, ' ');
        expect(flat).toBe(
            `btcli wallet set-identity --id-name 'Val Inc' --web-url '' --github '' ` +
                `--image-url 'https://i/x.png' --discord '' --description '' --additional ''`
        );
    });

    it('exports runtime argument names in pallet order with the subject coldkey', async () => {
        const { buildColdkeyIdentityExport, COLDKEY_EXPORT_FORMAT } =
            await import('@/lib/subnet-identity/export');
        const { emptyColdkeyIdentity } = await import('@/lib/subnet-identity/identity-fields');
        const doc = buildColdkeyIdentityExport(
            { ...emptyColdkeyIdentity(), githubRepo: 'https://github.com/v' },
            '5Coldkey',
            '0xbeef',
            new Date('2026-09-08T00:00:00Z')
        );
        expect(doc.format).toBe(COLDKEY_EXPORT_FORMAT);
        expect(doc.call).toBe('subtensorModule.setIdentity');
        expect(doc.coldkey).toBe('5Coldkey');
        expect(doc.callData).toBe('0xbeef');
        expect(Object.keys(doc.args)).toEqual([
            'name',
            'url',
            'github_repo',
            'image',
            'discord',
            'description',
            'additional',
        ]);
        expect(doc.args.github_repo).toBe('https://github.com/v');
        const bare = buildColdkeyIdentityExport(emptyColdkeyIdentity(), null, null);
        expect('coldkey' in bare).toBe(false);
        expect('callData' in bare).toBe(false);
    });
});
