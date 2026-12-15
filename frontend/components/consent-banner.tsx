'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { getConsentCookie, setConsent } from '@/lib/analytics-consent';
import type { Region } from '@/lib/regions';

export function ConsentBanner({ region }: { region: Region }) {
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        setVisible(region === 'eu' && getConsentCookie() === null);
    }, [region]);

    if (!visible) return null;

    function handleAccept() {
        setConsent(true);
        setVisible(false);
    }

    function handleDecline() {
        setConsent(false);
        setVisible(false);
    }

    return (
        <div
            className="animate-in slide-in-from-bottom fixed inset-x-0 bottom-0 z-50 p-4 duration-300"
            role="dialog"
            aria-label="Analytics consent"
        >
            <div className="border-border bg-background/95 container mx-auto max-w-4xl rounded-lg border p-4 shadow-lg backdrop-blur">
                <p className="text-muted-foreground text-sm">
                    We use cookies and similar technologies to understand how you use TAOApp and
                    improve your experience. You can change your preference anytime on our{' '}
                    <Link href="/privacy" className="text-foreground hover:underline">
                        Privacy Policy
                    </Link>{' '}
                    page.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={handleAccept}>
                        Accept
                    </Button>
                    <Button size="sm" variant="outline" onClick={handleDecline}>
                        Decline
                    </Button>
                </div>
            </div>
        </div>
    );
}
