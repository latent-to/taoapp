import { categoryKey, formatCategoryLabel } from '@/lib/subnet-identity/categories';
import type { SubnetScreenerItem, SubnetTag } from '@/types';

/**
 * Per-subnet filter tags for the Explorer.
 *
 * A subnet whose owner set a category on chain (screener `category`, decoded
 * by the ETL from the TAOAppv1 payload) is tagged with that category only.
 * Every other subnet keeps its entry from the curated fallback list
 * (serving.subnet_tags), if any. Owner free-text `tags` are deliberately not
 * filter chips: they are unbounded vocabulary and would flood the bar.
 *
 * Labels are formatted per row and never depend on the order of `data`.
 * Matching a selected chip against a row is done by `categoryKey` (see
 * `matchesSelectedCategory`), so `Agents`, `agents` and `AGENTS` are one
 * category regardless of how each row spells it.
 *
 * Only subnets present in `data` are returned, so the filter bar never shows
 * a chip that cannot match a visible row.
 */
export function resolveSubnetTags(data: SubnetScreenerItem[], fallback: SubnetTag[]): SubnetTag[] {
    const fallbackByNetuid = new Map<number, SubnetTag>();
    for (const entry of fallback) {
        fallbackByNetuid.set(entry.netuid, entry);
    }

    const resolved: SubnetTag[] = [];
    for (const item of data) {
        if (typeof item.category === 'string' && categoryKey(item.category) !== '') {
            resolved.push({
                netuid: item.netuid,
                name: item.subnet_name ?? '',
                tags: [formatCategoryLabel(item.category)],
            });
            continue;
        }
        const entry = fallbackByNetuid.get(item.netuid);
        if (!entry) continue;
        const seen = new Set<string>();
        const tags: string[] = [];
        for (const raw of entry.tags) {
            const key = categoryKey(raw);
            if (key === '' || seen.has(key)) continue;
            seen.add(key);
            tags.push(formatCategoryLabel(raw));
        }
        if (tags.length > 0) {
            resolved.push({ netuid: entry.netuid, name: entry.name, tags });
        }
    }
    return resolved;
}

/** True when `tag` names the same category as any entry in `selected`. */
export function matchesSelectedCategory(tag: string, selected: readonly string[]): boolean {
    const key = categoryKey(tag);
    return selected.some(candidate => categoryKey(candidate) === key);
}

/**
 * Chip labels for the filter bar: one per category key, selected chips first,
 * the rest alphabetical. When rows spell a custom category differently, the
 * chip shows the lexicographically smallest spelling so the label does not
 * change with sort order or refresh; the selection itself is key-based and
 * survives a relabel.
 */
export function uniqueCategoryChips(
    subnetTags: SubnetTag[],
    selected: readonly string[]
): string[] {
    const labelByKey = new Map<string, string>();
    for (const subnet of subnetTags) {
        for (const tag of subnet.tags) {
            const key = categoryKey(tag);
            if (key === '') continue;
            const current = labelByKey.get(key);
            if (current === undefined || tag < current) {
                labelByKey.set(key, tag);
            }
        }
    }
    return Array.from(labelByKey.values()).sort((a, b) => {
        const aSelected = matchesSelectedCategory(a, selected);
        const bSelected = matchesSelectedCategory(b, selected);
        if (aSelected && !bSelected) return -1;
        if (!aSelected && bSelected) return 1;
        return a.localeCompare(b);
    });
}
