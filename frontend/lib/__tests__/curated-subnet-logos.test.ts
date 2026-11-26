import { describe, expect, it } from 'vitest';
import { getCuratedSubnetLogo, normalizeIdentityKey } from '@/lib/curated-subnet-logos';

describe('normalizeIdentityKey', () => {
    it('ignores case, spacing and punctuation', () => {
        expect(normalizeIdentityKey('Data Universe')).toBe('datauniverse');
        expect(normalizeIdentityKey("It's AI")).toBe('itsai');
        expect(normalizeIdentityKey('  Bitsec.ai ')).toBe('bitsecai');
    });

    it('treats τ as t, since identities substitute it for styling', () => {
        expect(normalizeIdentityKey('hoτfloaτ')).toBe('hotfloat');
    });

    it('returns an empty key for missing names', () => {
        expect(normalizeIdentityKey(undefined)).toBe('');
        expect(normalizeIdentityKey(null)).toBe('');
        expect(normalizeIdentityKey('   ')).toBe('');
    });
});

describe('getCuratedSubnetLogo', () => {
    it('resolves a curated asset from the identity name', () => {
        expect(getCuratedSubnetLogo('Affine')).toBe('/subnet-logos/affine.png');
        expect(getCuratedSubnetLogo('Data Universe')).toBe('/subnet-logos/data-universe.png');
        expect(getCuratedSubnetLogo('hoτfloaτ')).toBe('/subnet-logos/hotfloat.png');
    });

    it('accepts both the long and short StreetVision identity names', () => {
        expect(getCuratedSubnetLogo('StreetVision by NATIX')).toBe(
            '/subnet-logos/streetvision.png'
        );
        expect(getCuratedSubnetLogo('StreetVision')).toBe('/subnet-logos/streetvision.png');
    });

    it('accepts both the on-chain lium.io name and the short Lium screener name', () => {
        expect(getCuratedSubnetLogo('lium.io')).toBe('/subnet-logos/lium.png');
        expect(getCuratedSubnetLogo('Lium')).toBe('/subnet-logos/lium.png');
    });

    it('resolves Desearch when the on-chain logoUrl is dead', () => {
        expect(getCuratedSubnetLogo('Desearch')).toBe('/subnet-logos/desearch.png');
    });

    it('resolves Trishool when the on-chain logoUrl is blocked as a hotlink', () => {
        expect(getCuratedSubnetLogo('Trishool')).toBe('/subnet-logos/trishool.png');
    });

    it('returns null for unknown or missing identities', () => {
        expect(getCuratedSubnetLogo('Some New Subnet')).toBeNull();
        expect(getCuratedSubnetLogo('Unknown')).toBeNull();
        expect(getCuratedSubnetLogo('')).toBeNull();
        expect(getCuratedSubnetLogo(undefined)).toBeNull();
    });

    it('does not map recycled occupants whose artwork belonged to a prior subnet', () => {
        expect(getCuratedSubnetLogo('trav')).toBeNull();
        expect(getCuratedSubnetLogo('greevils')).toBeNull();
        expect(getCuratedSubnetLogo('Thirty Spokes')).toBeNull();
        expect(getCuratedSubnetLogo('Memo')).toBeNull();
    });
});
