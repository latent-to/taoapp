import { Button } from '@/components/ui/button';
import { useHorizontalDragScroll } from '@/hooks/use-horizontal-drag-scroll';
import { categoryKey } from '@/lib/subnet-identity/categories';
import { matchesSelectedCategory } from '../utils/categories';

interface SubnetTagsFilterProps {
    tags: string[];
    selectedTags: string[];
    onTagsChange: (tags: string[]) => void;
}

/**
 * Horizontal scrollable filter bar for subnet tags.
 *
 * "All" button is pinned outside the scroll container so it's always visible.
 * The remaining tags are drag-scrollable (mouse) and touch-scrollable (native).
 */
export function SubnetTagsFilter({ tags, selectedTags, onTagsChange }: SubnetTagsFilterProps) {
    const { ref } = useHorizontalDragScroll({ dragFromInteractive: true });

    if (tags.length === 0) {
        return null;
    }

    // Selection is compared by case-insensitive key so a chip stays selected
    // even if its display spelling changes between refreshes.
    const handleTagClick = (tagName: string) => {
        const key = categoryKey(tagName);
        if (matchesSelectedCategory(tagName, selectedTags)) {
            onTagsChange(selectedTags.filter(tag => categoryKey(tag) !== key));
        } else {
            onTagsChange([...selectedTags, tagName]);
        }
    };

    const handleClearAll = () => {
        onTagsChange([]);
    };

    return (
        <div className="mt-2 mb-2 flex items-center gap-2">
            {/* Pinned "All" button — always visible */}
            <Button
                onClick={handleClearAll}
                variant={selectedTags.length === 0 ? 'default' : 'outline'}
                size="sm"
                className="h-6 flex-shrink-0 rounded-full text-xs font-medium whitespace-nowrap"
            >
                All
            </Button>

            {/* Scrollable tag list */}
            <div
                ref={ref}
                className="cursor-grab overflow-x-auto pb-1 select-none active:cursor-grabbing"
                style={{
                    msOverflowStyle: 'none',
                    scrollbarWidth: 'none',
                }}
            >
                {/* Hide webkit scrollbar */}
                <style jsx>{`
                    div::-webkit-scrollbar {
                        display: none;
                    }
                `}</style>
                <div className="flex space-x-2 py-1">
                    {tags.map(tagName => (
                        <Button
                            key={tagName}
                            onClick={() => handleTagClick(tagName)}
                            variant={
                                matchesSelectedCategory(tagName, selectedTags)
                                    ? 'default'
                                    : 'outline'
                            }
                            size="sm"
                            className="h-6 rounded-full text-xs font-medium whitespace-nowrap"
                        >
                            {tagName}
                        </Button>
                    ))}
                </div>
            </div>
        </div>
    );
}
