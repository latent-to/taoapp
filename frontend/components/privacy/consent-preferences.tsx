'use client';

import { useEffect, useState } from 'react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { getEffectiveConsent, setConsent } from '@/lib/analytics-consent';

export function ConsentPreferences() {
    const [mounted, setMounted] = useState(false);
    const [checked, setChecked] = useState(false);

    useEffect(() => {
        setChecked(getEffectiveConsent());
        setMounted(true);
    }, []);

    function handleToggle(value: boolean) {
        setChecked(value);
        setConsent(value);
    }

    if (!mounted) {
        return (
            <div className="bg-muted/30 mt-4 flex items-center gap-3 rounded-lg border p-3">
                <div className="bg-muted h-6 w-11 animate-pulse rounded-full" />
                <span className="text-muted-foreground text-sm">Loading preference…</span>
            </div>
        );
    }

    return (
        <div className="bg-muted/30 mt-4 flex flex-wrap items-center gap-3 rounded-lg border p-3">
            <Switch id="analytics-consent" checked={checked} onCheckedChange={handleToggle} />
            <Label
                htmlFor="analytics-consent"
                className="text-muted-foreground cursor-pointer text-sm"
            >
                Allow analytics cookies (PostHog, Plausible)
            </Label>
        </div>
    );
}
