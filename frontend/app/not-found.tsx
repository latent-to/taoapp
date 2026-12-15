'use client';

import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { FiCompass, FiLayers, FiClock, FiMessageSquare } from 'react-icons/fi';
import { SAVANT_ENABLED } from '@/lib/constants';

export default function NotFound() {
    return (
        <div className="flex h-full flex-col items-center justify-center px-4">
            <div className="w-full max-w-md">
                <div className="text-center">
                    {/* 404 Icon with Gradient */}
                    <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full border bg-gradient-to-br from-gray-900 to-gray-950">
                        <FiCompass className="size-icon-2xl text-foreground" />
                    </div>

                    {/* Error Code with Gradient Text */}
                    <h1 className="bg-gradient-to-r from-white to-gray-400 bg-clip-text text-6xl font-bold tracking-tight text-transparent">
                        404
                    </h1>

                    {/* Title */}
                    <h2 className="mt-3 text-xl font-semibold">Page Not Found</h2>

                    {/* Description */}
                    <p className="text-muted-foreground mx-auto mt-2 text-sm">
                        This page does not exist.
                    </p>

                    {/* Action Buttons */}
                    <div className="mt-6 grid grid-cols-3 gap-2">
                        <Button asChild variant="outline">
                            <Link href="/subnets">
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
            </div>
        </div>
    );
}
