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
            <FiAlertCircle className="text-destructive h-12 w-12" />
            <h2 className="text-lg font-semibold">Something went wrong</h2>
            <p className="text-muted-foreground max-w-md text-center text-sm">
                An error occurred while loading this page. You can try again or go back.
            </p>
            <div className="mt-2 grid grid-cols-4 gap-2">
                <Button variant="outline" onClick={() => window.location.reload()}>
                    <FiRefreshCw className="mr-1.5 h-4 w-4" />
                    Try again
                </Button>
                <Button asChild variant="outline">
                    <Link href="/explorer">
                        <FiLayers className="mr-1.5 h-4 w-4" />
                        Subnets
                    </Link>
                </Button>
                <Button asChild variant="outline">
                    <Link href="/tokenomics">
                        <FiClock className="mr-1.5 h-4 w-4" />
                        Tokenomics
                    </Link>
                </Button>
                {SAVANT_ENABLED && (
                    <Button asChild variant="outline">
                        <Link href="/savant">
                            <FiMessageSquare className="mr-1.5 h-4 w-4" />
                            Savant
                        </Link>
                    </Button>
                )}
            </div>
        </div>
    );
}
