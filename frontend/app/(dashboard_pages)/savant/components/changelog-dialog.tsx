import { useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { FiAlertTriangle, FiInfo } from 'react-icons/fi';

export function ChangelogDialog() {
    const [open, setOpen] = useState(false);

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground hover:text-foreground ml-0 h-auto w-auto p-0 text-xs"
                >
                    <FiInfo size={13} className="mr-1" />
                    What's New
                </Button>
            </DialogTrigger>
            <DialogContent className="max-w-[calc(100%-2rem)] p-4 sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2 text-base">
                        <FiAlertTriangle className="text-yellow-500" size={18} />
                        <span className="font-bold">Savant Changelog</span>
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                        Recent changes and updates
                    </DialogDescription>
                </DialogHeader>

                <div className="mt-1 space-y-3">
                    {/* Current Version */}
                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="rounded bg-yellow-500/10 px-2 py-0.5 text-xs font-semibold text-yellow-500">
                                Alpha v0.12 (EXPERIMENTAL)
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>
                                Share conversations with a public link — similar to Grok and Claude
                                sharing.
                            </li>
                        </ul>
                    </div>

                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-xs font-medium">
                                Alpha v0.11
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>
                                Savant can now index and read Bittensor documentation for more
                                accurate answers.
                            </li>
                        </ul>
                    </div>

                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-xs font-medium">
                                Alpha v0.10
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>
                                Session Management: Your chat history is now securely saved for
                                continued access.
                            </li>
                        </ul>
                    </div>

                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-xs font-medium">
                                Alpha v0.9
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>
                                Savant can now read each subnet's GitHub commits and X (Twitter)
                                posts.
                            </li>
                        </ul>
                    </div>

                    {/* Previous Version */}
                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-xs font-medium">
                                Alpha v0.8
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>• Integrated Moonshot AI's Kimi-K2-Instruct model</li>
                            <li>• Added metagraph reading capabilities</li>
                        </ul>
                    </div>

                    {/* Previous Version */}
                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-xs font-medium">
                                Alpha v0.7
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>
                                • Savant can now execute trades on your behalf when your wallet is
                                connected
                            </li>
                            <li>
                                • Implemented trading recognition with automated transaction
                                confirmation workflows
                            </li>
                        </ul>
                    </div>

                    <div className="border-b pb-2">
                        <div className="mb-1 flex items-center gap-2">
                            <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-xs font-medium">
                                Alpha v0.6
                            </span>
                        </div>
                        <ul className="text-muted-foreground space-y-0.5 pl-4 text-xs break-words">
                            <li>
                                • Integrated{' '}
                                <a
                                    href="https://tao.app/subnets/4"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary inline-block break-all hover:underline"
                                >
                                    SN4 Targon
                                </a>{' '}
                                and{' '}
                                <a
                                    href="https://tao.app/subnets/64"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary inline-block break-all hover:underline"
                                >
                                    SN64 Chutes
                                </a>{' '}
                                deepseek-v3 models, complemented by Claude 4 Sonnet
                            </li>
                            <li>
                                • Smart routing system that selects the optimal model based on query
                                complexity and token requirements
                            </li>
                        </ul>
                    </div>

                    {/* Disclaimer */}
                    <div className="bg-muted/50 rounded p-2">
                        <div className="mb-1 flex items-center gap-1">
                            <FiAlertTriangle className="flex-none text-yellow-500" size={13} />
                            <span className="text-xs font-semibold">Important Disclaimer</span>
                        </div>
                        <div className="text-muted-foreground text-xs break-words">
                            TAOApp Savant is in experimental beta. Responses are informational only
                            and not financial advice. Always do your own research before making any
                            investment decisions.
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
