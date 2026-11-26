import { SUBNET_CATEGORY_PRESETS, type SubnetCategoryPreset } from './schema';

/** Display label for each preset category. */
export const CATEGORY_PRESET_LABELS: Record<SubnetCategoryPreset, string> = {
    inference: 'Inference',
    training: 'Training',
    compute: 'Compute',
    data: 'Data',
    storage: 'Storage',
    agents: 'Agents',
    finance: 'Finance',
    media: 'Media',
    science: 'Science',
    other: 'Other',
};

const PRESET_SET = new Set<string>(SUBNET_CATEGORY_PRESETS);

/**
 * Case-insensitive key for grouping categories: `Agents`, `agents` and
 * ` AGENTS ` all collapse to `agents`. Internal whitespace is collapsed too.
 */
export function categoryKey(value: string): string {
    return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** True when the value is one of the presets, ignoring case and padding. */
export function isCategoryPreset(value: unknown): value is SubnetCategoryPreset {
    return typeof value === 'string' && PRESET_SET.has(categoryKey(value));
}

/**
 * Human label for a category value. Presets use their fixed label; custom
 * values are trimmed with the first character upper-cased, otherwise as the
 * owner typed them (`DeSci` stays `DeSci`).
 */
export function formatCategoryLabel(value: string): string {
    const key = categoryKey(value);
    if (PRESET_SET.has(key)) {
        return CATEGORY_PRESET_LABELS[key as SubnetCategoryPreset];
    }
    const trimmed = value.trim().replace(/\s+/g, ' ');
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}
