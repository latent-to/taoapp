'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { FiAlertCircle, FiRefreshCw, FiLayers, FiClock, FiMessageSquare } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { SAVANT_ENABLED } from '@/lib/constants';

export default function Error({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    useEffect(() => {
        console.error(error);
    }, [error]);

    return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4">
            <FiAlertCircle className="size-icon-3xl text-destructive" />
            <h2 className="text-lg font-semibold">Something went wrong</h2>
            <p className="text-muted-foreground max-w-md text-center text-sm">
                An error occurred while loading this page. You can try again or go back.
            </p>
            <div className="mt-2 grid grid-cols-4 gap-2">
                <Button variant="outline" onClick={() => window.location.reload()}>
                    <FiRefreshCw className="size-icon-md mr-1.5" />
                    Try again
                </Button>
                <Button asChild variant="outline">
                    <Link href="/explorer">
                        <FiLayers className="size-icon-md mr-1.5" />
                        Subnets
                    </Link>
                </Button>
                <Button asChild variant="outline">
                    <Link href="/tokenomics">
                        <FiClock className="size-icon-md mr-1.5" />
                        Tokenomics
                    </Link>
                </Button>
                {SAVANT_ENABLED && (
                    <Button asChild variant="outline">
                        <Link href="/savant">
                            <FiMessageSquare className="size-icon-md mr-1.5" />
                            Savant
                        </Link>
                    </Button>
                )}
            </div>
        </div>
    );
}
