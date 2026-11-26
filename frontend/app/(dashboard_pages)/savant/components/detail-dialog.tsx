import { FiX } from 'react-icons/fi';
import { AddressDisplay } from '@/components/ui/address-display';
import { SessionMemorySnapshot } from '@/lib/mcp-types';

export interface DetailDialogProps {
    isOpen: boolean;
    onClose: () => void;
    messageId: string;
    messageContent: string;
    metadata?: {
        toolsUsed?: any;
        paramsUsed?: any;
        modelUsed?: string;
        sessionMemory?: SessionMemorySnapshot;
        [key: string]: any;
    };
}

export function DetailDialog({
    isOpen,
    onClose,
    messageId,
    messageContent,
    metadata,
}: DetailDialogProps) {
    if (!isOpen) return null;

    const toolsUsed = metadata?.toolsUsed;
    const paramsUsed = metadata?.paramsUsed;
    const modelUsed = metadata?.modelUsed;
    const sessionMemory = metadata?.sessionMemory;

    const hasSessionMemory =
        (sessionMemory?.turnCount ?? 0) > 0 ||
        (sessionMemory?.entities?.netuids?.length ?? 0) > 0 ||
        (sessionMemory?.entities?.coldkeys?.length ?? 0) > 0;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-background border-border flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border shadow-lg">
                <div className="flex flex-shrink-0 items-center justify-between border-b p-4">
                    <h3 className="text-lg font-semibold">Message Details</h3>
                    <button
                        onClick={onClose}
                        className="text-muted-foreground hover:text-foreground"
                    >
                        <FiX size={20} />
                    </button>
                </div>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                    {/* Session Memory */}
                    {hasSessionMemory && (
                        <div>
                            <div className="mb-2 text-sm font-medium">Session Memory:</div>
                            <div className="bg-secondary/20 space-y-2 rounded-lg p-3">
                                {(sessionMemory?.turnCount ?? 0) > 0 && (
                                    <div className="text-sm">
                                        <span className="text-muted-foreground">Turn:</span>{' '}
                                        {sessionMemory?.turnCount}
                                        {sessionMemory?.hasSummary && (
                                            <span className="text-muted-foreground ml-2">
                                                (summarized at turn {sessionMemory?.lastSummaryTurn}
                                                )
                                            </span>
                                        )}
                                    </div>
                                )}
                                {(sessionMemory?.entities?.netuids?.length ?? 0) > 0 && (
                                    <div className="text-sm">
                                        <span className="text-muted-foreground">Subnets:</span>{' '}
                                        {sessionMemory?.entities?.netuids
                                            ?.map(n => `SN${n}`)
                                            .join(', ')}
                                    </div>
                                )}
                                {(sessionMemory?.entities?.coldkeys?.length ?? 0) > 0 && (
                                    <div className="flex flex-wrap items-center gap-x-1 text-sm">
                                        <span className="text-muted-foreground">Coldkeys:</span>
                                        {sessionMemory?.entities?.coldkeys?.map((ck, idx) => (
                                            <span
                                                key={`${ck}-${idx}`}
                                                className="inline-flex items-center"
                                            >
                                                <AddressDisplay
                                                    address={ck}
                                                    href={null}
                                                    head={8}
                                                    tail={4}
                                                />
                                                {idx <
                                                    (sessionMemory?.entities?.coldkeys?.length ??
                                                        0) -
                                                        1 && ','}
                                            </span>
                                        ))}
                                    </div>
                                )}
                                {sessionMemory?.summary?.user_intent && (
                                    <div className="text-sm">
                                        <span className="text-muted-foreground">Intent:</span>{' '}
                                        <span className="text-foreground">
                                            {sessionMemory.summary.user_intent}
                                        </span>
                                    </div>
                                )}
                                {(sessionMemory?.summary?.turn_summaries?.length ?? 0) > 0 && (
                                    <div className="text-sm">
                                        <span className="text-muted-foreground">
                                            Previous Turns:
                                        </span>
                                        <ul className="mt-1 ml-4 list-disc space-y-1">
                                            {sessionMemory?.summary?.turn_summaries?.map(
                                                (summary, idx) => (
                                                    <li key={idx} className="text-foreground">
                                                        {summary}
                                                    </li>
                                                )
                                            )}
                                        </ul>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Tools Used */}
                    <div>
                        <div className="mb-2 text-sm font-medium">Tools Used:</div>
                        <div className="bg-secondary/20 max-h-48 overflow-x-hidden overflow-y-auto rounded-lg p-3">
                            {toolsUsed ? (
                                Array.isArray(toolsUsed) && toolsUsed.length > 0 ? (
                                    <ul className="space-y-1">
                                        {toolsUsed.map((tool: any, idx: number) => (
                                            <li
                                                key={idx}
                                                className="text-foreground font-mono text-xs break-words"
                                            >
                                                {typeof tool === 'string'
                                                    ? tool
                                                    : JSON.stringify(tool)}
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <pre className="text-muted-foreground font-mono text-xs break-words whitespace-pre-wrap">
                                        {typeof toolsUsed === 'string'
                                            ? toolsUsed
                                            : JSON.stringify(toolsUsed, null, 2)}
                                    </pre>
                                )
                            ) : (
                                <div className="text-muted-foreground text-sm italic">
                                    No tools information available
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Parameters Used */}
                    <div>
                        <div className="mb-2 text-sm font-medium">Parameters Used:</div>
                        <div className="bg-secondary/20 max-h-48 overflow-x-hidden overflow-y-auto rounded-lg p-3">
                            {paramsUsed ? (
                                Array.isArray(paramsUsed) && paramsUsed.length > 0 ? (
                                    <div className="space-y-2">
                                        {paramsUsed.map((params: any, idx: number) => (
                                            <div
                                                key={idx}
                                                className="border-border bg-background/50 overflow-hidden rounded border p-2"
                                            >
                                                <pre className="text-muted-foreground font-mono text-xs break-words whitespace-pre-wrap">
                                                    {typeof params === 'string'
                                                        ? params
                                                        : JSON.stringify(params, null, 2)}
                                                </pre>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <pre className="text-muted-foreground font-mono text-xs break-words whitespace-pre-wrap">
                                        {typeof paramsUsed === 'string'
                                            ? paramsUsed
                                            : JSON.stringify(paramsUsed, null, 2)}
                                    </pre>
                                )
                            ) : (
                                <div className="text-muted-foreground text-sm italic">
                                    No parameters information available
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Model Used */}
                    <div>
                        <div className="mb-2 text-sm font-medium">Model Used:</div>
                        <div className="bg-secondary/20 rounded-lg p-3">
                            <div className="text-muted-foreground text-sm">{modelUsed}</div>
                        </div>
                    </div>
                </div>

                <div className="flex flex-shrink-0 justify-end border-t p-4">
                    <button
                        onClick={onClose}
                        className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-4 py-2 text-sm transition-colors"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}
