'use client';

import { FiSearch } from 'react-icons/fi';
import { useOpenCommandPalette } from '@/components/layout/open-command-palette';

export function LiteSearch() {
    const onOpen = useOpenCommandPalette();

    return (
        <button
            type="button"
            onClick={onOpen}
            aria-label="Search"
            data-testid="lite-search"
            className="font-inter relative flex h-9 w-full items-center gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 text-sm text-neutral-400 backdrop-blur-sm transition-colors after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] hover:border-white/20 hover:text-neutral-200 sm:px-3"
        >
            <FiSearch className="size-3.5 shrink-0 opacity-70" />
            <span className="min-w-0 flex-1 truncate text-left">Subnets, addresses, blocks</span>
            <kbd className="ml-auto hidden rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] leading-none text-neutral-400 sm:inline sm:text-xs">
                /
            </kbd>
        </button>
    );
}
