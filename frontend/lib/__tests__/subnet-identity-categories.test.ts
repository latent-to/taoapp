import { describe, expect, it } from 'vitest';

import {
    CATEGORY_PRESET_LABELS,
    categoryKey,
    formatCategoryLabel,
    isCategoryPreset,
} from '@/lib/subnet-identity/categories';
import { LIMITS, SUBNET_CATEGORY_PRESETS, ownerPayloadSchema } from '@/lib/subnet-identity/schema';

describe('category presets', () => {
    it('labels cover every preset exactly once', () => {
        expect(Object.keys(CATEGORY_PRESET_LABELS).sort()).toEqual(
            [...SUBNET_CATEGORY_PRESETS].sort()
        );
    });

    it('presets are recognised case-insensitively', () => {
        expect(isCategoryPreset('agents')).toBe(true);
        expect(isCategoryPreset(' Agents ')).toBe(true);
        expect(isCategoryPreset('desci')).toBe(false);
        expect(isCategoryPreset('')).toBe(false);
        expect(isCategoryPreset(undefined)).toBe(false);
    });

    it('keys collapse case and whitespace', () => {
        expect(categoryKey('  Real   World  ')).toBe('real world');
    });

    it('formats presets with their label and custom values by first letter', () => {
        expect(formatCategoryLabel('AGENTS')).toBe('Agents');
        expect(formatCategoryLabel('deSci')).toBe('DeSci');
        expect(formatCategoryLabel(' real  world ')).toBe('Real world');
    });
});

describe('ownerPayloadSchema.category', () => {
    it('accepts presets and custom text, rejects blank and over-long', () => {
        expect(ownerPayloadSchema.safeParse({ category: 'agents' }).success).toBe(true);
        expect(ownerPayloadSchema.safeParse({ category: 'DeSci' }).success).toBe(true);
        expect(ownerPayloadSchema.safeParse({ category: '   ' }).success).toBe(false);
        expect(
            ownerPayloadSchema.safeParse({ category: 'x'.repeat(LIMITS.category + 1) }).success
        ).toBe(false);
    });
});
