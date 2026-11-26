import { useRef, useState, useCallback, useEffect, memo } from 'react';
import { useRouter } from 'next/navigation';
import { FiMessageCircle, FiSend } from 'react-icons/fi';
import { PRIMARY_CHART_COLOR } from '@/components/charts/chart-utils';
import { RotatingScrambleText } from '@/components/ui/rotating-scramble-text';
import { generateSavantUrl } from '@/lib/savant-routing';

interface SavantQueryBoxProps {
    queries: string[];
    initialQuery: string;
}

/**
 * Savant AI chatbot query input box.
 *
 * Wrapped in React.memo for performance optimization.
 * Only re-renders when queries or initialQuery changes.
 */
function SavantQueryBoxInner({ queries, initialQuery }: SavantQueryBoxProps) {
    const router = useRouter();
    const [currentQuery, setCurrentQuery] = useState(initialQuery);
    const [isEditMode, setIsEditMode] = useState(false);
    const savantBoxRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    const handleQueryChange = useCallback((query: string) => {
        setCurrentQuery(query);
    }, []);

    const handleSubmit = useCallback(() => {
        const query = inputRef.current?.value || currentQuery;
        setCurrentQuery(query);
        setIsEditMode(false);
        router.push(generateSavantUrl({ query }));
    }, [currentQuery, router]);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (e.key === 'Enter') {
                handleSubmit();
            }
        },
        [handleSubmit]
    );

    // Handle clicking outside to exit edit mode
    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (
                isEditMode &&
                savantBoxRef.current &&
                !savantBoxRef.current.contains(event.target as Node)
            ) {
                setIsEditMode(false);
            }
        }

        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [isEditMode]);

    return (
        <div
            ref={savantBoxRef}
            className={`group flex items-center gap-3 overflow-hidden rounded-md border px-4 py-2.5 transition-all ${
                isEditMode ? 'bg-[rgb(28,28,28)]/40' : 'border-gray-800 bg-[rgb(28,28,28)]/20'
            }`}
            style={{
                borderColor: isEditMode ? `${PRIMARY_CHART_COLOR}80` : undefined,
            }}
            onMouseEnter={e => {
                if (!isEditMode) {
                    e.currentTarget.style.borderColor = `${PRIMARY_CHART_COLOR}80`;
                    e.currentTarget.style.backgroundColor = 'rgba(28, 28, 28, 0.4)';
                }
            }}
            onMouseLeave={e => {
                if (!isEditMode) {
                    e.currentTarget.style.borderColor = '';
                    e.currentTarget.style.backgroundColor = '';
                }
            }}
        >
            {isEditMode ? (
                <>
                    <button
                        onClick={handleSubmit}
                        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full transition-all"
                        style={{
                            backgroundColor: `${PRIMARY_CHART_COLOR}1A`,
                        }}
                        onMouseEnter={e => {
                            e.currentTarget.style.backgroundColor = `${PRIMARY_CHART_COLOR}33`;
                        }}
                        onMouseLeave={e => {
                            e.currentTarget.style.backgroundColor = `${PRIMARY_CHART_COLOR}1A`;
                        }}
                    >
                        <FiSend className="h-3.5 w-3.5" style={{ color: PRIMARY_CHART_COLOR }} />
                    </button>
                    <div className="flex flex-1 items-center gap-2">
                        <span className="text-sm font-medium text-gray-400">Ask Savant:</span>
                        <input
                            ref={inputRef}
                            type="text"
                            defaultValue={currentQuery}
                            maxLength={1000}
                            onKeyDown={handleKeyDown}
                            placeholder={currentQuery}
                            className="h-7 flex-1 border-0 bg-transparent px-2 text-sm text-gray-300 outline-none placeholder:text-gray-600"
                            autoFocus
                        />
                    </div>
                </>
            ) : (
                <>
                    <button
                        onClick={() => setIsEditMode(true)}
                        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full transition-all"
                        style={{
                            backgroundColor: `${PRIMARY_CHART_COLOR}1A`,
                        }}
                        onMouseEnter={e => {
                            e.currentTarget.style.backgroundColor = `${PRIMARY_CHART_COLOR}33`;
                        }}
                        onMouseLeave={e => {
                            e.currentTarget.style.backgroundColor = `${PRIMARY_CHART_COLOR}1A`;
                        }}
                    >
                        <FiMessageCircle
                            className="h-3.5 w-3.5"
                            style={{ color: PRIMARY_CHART_COLOR }}
                        />
                    </button>
                    <button
                        onClick={() => setIsEditMode(true)}
                        className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-left"
                    >
                        <span className="inline-block min-w-0 flex-1 truncate text-sm text-gray-400 group-hover:text-gray-300">
                            <span className="font-medium">Ask Savant:</span>{' '}
                            <RotatingScrambleText
                                queries={queries}
                                className="text-gray-500 group-hover:text-gray-400"
                                onQueryChange={handleQueryChange}
                            />
                        </span>
                    </button>
                </>
            )}
        </div>
    );
}

// Memoize for performance - only re-render when props change
export const SavantQueryBox = memo(SavantQueryBoxInner);
