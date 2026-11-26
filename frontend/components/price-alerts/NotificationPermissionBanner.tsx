'use client';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FiBell, FiAlertTriangle, FiExternalLink } from 'react-icons/fi';
import Link from 'next/link';

interface NotificationPermissionBannerProps {
    permission: NotificationPermission;
    onEnable: () => void;
    isRegistering: boolean;
}

const macGuide = {
    label: 'macOS Guide',
    url: 'https://support.apple.com/guide/mac-help/notifications-settings-mh40583/mac',
};
const windowsGuide = {
    label: 'Windows Guide',
    url: 'https://support.microsoft.com/en-us/windows/notifications-and-do-not-disturb-in-windows-feeca47f-0baf-5680-16f0-8801db1a8466',
};
const chromeGuide = {
    label: 'Chrome Guide',
    url: 'https://support.google.com/chrome/answer/3220216?hl=en&co=GENIE.Platform%3DDesktop',
};

export function NotificationPermissionBanner({
    permission,
    onEnable,
    isRegistering,
}: NotificationPermissionBannerProps) {
    if (permission === 'denied') {
        return (
            <Card className="border-red-200 bg-red-50 shadow-sm">
                <CardContent className="px-6 py-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center">
                        <FiAlertTriangle className="h-6 w-6 text-red-600" />
                        <div className="flex-1">
                            <h3 className="text-base font-semibold text-red-900">
                                Notifications Blocked
                            </h3>
                            <p className="mt-1 text-sm text-red-700">
                                Push notifications are blocked. To receive price alerts, please
                                enable notifications in your browser settings.
                            </p>
                            <div className="mt-2 flex flex-wrap gap-2 text-xs text-red-700">
                                <span>
                                    For macOS, see
                                    <Link
                                        href={macGuide.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="ml-1 inline-flex items-center gap-1 underline hover:text-red-800"
                                    >
                                        {macGuide.label}{' '}
                                        <FiExternalLink className="inline h-3 w-3" />
                                    </Link>
                                </span>
                                <span>
                                    For Windows, see
                                    <Link
                                        href={windowsGuide.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="ml-1 inline-flex items-center gap-1 underline hover:text-red-800"
                                    >
                                        {windowsGuide.label}{' '}
                                        <FiExternalLink className="inline h-3 w-3" />
                                    </Link>
                                </span>
                                <span>
                                    For Chrome, see
                                    <Link
                                        href={chromeGuide.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="ml-1 inline-flex items-center gap-1 underline hover:text-red-800"
                                    >
                                        {chromeGuide.label}{' '}
                                        <FiExternalLink className="inline h-3 w-3" />
                                    </Link>
                                </span>
                            </div>
                        </div>
                    </div>
                </CardContent>
            </Card>
        );
    }

    return (
        <Card className="border-blue-300 bg-blue-200 shadow-md">
            <CardContent className="px-6 py-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-center">
                    <div className="flex w-full flex-col gap-1">
                        <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-100">
                                <FiBell className="h-5 w-5 text-blue-700" />
                            </div>
                            <h3 className="text-base font-semibold text-blue-900">
                                Enable Push Notifications
                            </h3>
                        </div>
                        <p className="mt-1 text-sm text-blue-900">
                            Get notified even when the app is closed. Enable push notifications to
                            receive real-time price alerts.
                            <br />
                            <span className="text-xs text-blue-800">
                                You may also need to enable notifications in your browser or system
                                settings.{' '}
                                <Link
                                    href={macGuide.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 underline hover:text-blue-900"
                                >
                                    {macGuide.label} <FiExternalLink className="inline h-3 w-3" />
                                </Link>
                                {' | '}
                                <Link
                                    href={windowsGuide.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 underline hover:text-blue-900"
                                >
                                    {windowsGuide.label}{' '}
                                    <FiExternalLink className="inline h-3 w-3" />
                                </Link>
                                {' | '}
                                <Link
                                    href={chromeGuide.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 underline hover:text-blue-900"
                                >
                                    {chromeGuide.label}{' '}
                                    <FiExternalLink className="inline h-3 w-3" />
                                </Link>
                            </span>
                        </p>
                    </div>
                    <Button
                        onClick={onEnable}
                        disabled={isRegistering}
                        className="mt-2 w-full border border-blue-400 bg-white font-mono text-blue-700 shadow-sm hover:bg-blue-50 md:mt-0 md:w-auto"
                    >
                        {isRegistering ? 'Enabling...' : 'Enable Notifications'}
                    </Button>
                </div>
            </CardContent>
        </Card>
    );
}
