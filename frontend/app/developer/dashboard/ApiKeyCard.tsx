import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { FiBarChart2, FiMoreVertical, FiRefreshCw, FiGlobe } from 'react-icons/fi';
import { ApiKey, KeyStats } from './types';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { FiClock } from 'react-icons/fi';
import { isKeyExpired } from './hooks';
import { UsageDisplay } from './components';
import { CORSModal } from './modals';

interface ApiKeyCardProps {
    apiKey: ApiKey;
    isExpanded: boolean;
    selectedKey: string | null;
    stats: KeyStats | null;
    statsLoading: boolean;
    statsError: string | null;
    onToggleStats: (keyId: string) => void;
    onRegenerateKey: (keyId: string) => void;
    onUpdateCORSOrigins: (keyId: string, allowedOrigins: string[]) => Promise<boolean>;
}

export function ApiKeyCard({
    apiKey,
    isExpanded,
    selectedKey,
    stats,
    statsLoading,
    statsError,
    onToggleStats,
    onRegenerateKey,
    onUpdateCORSOrigins,
}: ApiKeyCardProps) {
    // Handle key regeneration with confirmation
    const handleRegenerateKey = () => {
        if (
            confirm(
                `Are you sure you want to regenerate this key? The old key will stop working immediately.`
            )
        ) {
            onRegenerateKey(apiKey.key_id);
        }
    };

    // CORS modal state
    const [showCORSModal, setShowCORSModal] = useState(false);

    return (
        <div className="border-border rounded-md border p-4">
            <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
                <div className="w-full space-y-1 sm:flex-grow">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{apiKey.name || apiKey.key_id}</span>
                        <span
                            className={`rounded-full px-2 py-1 text-xs ${
                                isKeyExpired(apiKey.expiry_date)
                                    ? 'bg-red-100 text-red-800'
                                    : apiKey.status === 'active'
                                      ? 'bg-green-100 text-green-800'
                                      : 'bg-red-100 text-red-800'
                            }`}
                        >
                            {isKeyExpired(apiKey.expiry_date) ? 'expired' : apiKey.status}
                        </span>
                        {apiKey.pending_plan_changes && apiKey.pending_plan_changes.length > 0 && (
                            <TooltipProvider>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <span
                                            className="ml-1 inline-flex cursor-help items-center"
                                            aria-label="Scheduled plan change"
                                        >
                                            <FiClock className="size-icon-md text-warning" />
                                        </span>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        <div className="space-y-1">
                                            {apiKey.pending_plan_changes.map((c, idx) => (
                                                <div
                                                    key={c.id || idx}
                                                    className="flex items-center gap-2"
                                                >
                                                    <span className="font-medium">
                                                        {c.change_type === 'downgrade'
                                                            ? 'Downgrade'
                                                            : 'Upgrade'}
                                                    </span>
                                                    <span className="text-xs">
                                                        to {c.new_rate_limit} rpm /{' '}
                                                        {c.new_monthly_quota.toLocaleString()} req
                                                    </span>
                                                    <span className="text-muted-foreground text-xs">
                                                        on{' '}
                                                        {new Date(
                                                            c.effective_date
                                                        ).toLocaleDateString()}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )}
                    </div>
                    <div className="text-muted-foreground text-sm break-all">
                        <span className="font-mono">{apiKey.key_id}</span>
                    </div>
                </div>

                {/* Dropdown menu for key actions */}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="outline" size="sm" className="w-full sm:w-auto">
                            <FiMoreVertical className="size-icon-md mr-2" /> Actions
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={handleRegenerateKey}>
                            <FiRefreshCw className="size-icon-md mr-2" /> Regenerate
                        </DropdownMenuItem>

                        <DropdownMenuItem onClick={() => setShowCORSModal(true)}>
                            <FiGlobe className="size-icon-md mr-2" /> Manage CORS
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div>
                    <span className="text-muted-foreground">Tier: </span>
                    <span>{apiKey.tier || 'free'}</span>
                </div>
                <div>
                    <span className="text-muted-foreground">Rate Limit: </span>
                    <span>{apiKey.rate_limit || 0} req/min</span>
                </div>
                <div>
                    <span className="text-muted-foreground">Expiry: </span>
                    <span>
                        {apiKey.expiry_date && apiKey.expiry_date !== '0001-01-01T00:00:00Z'
                            ? new Date(apiKey.expiry_date).toLocaleDateString()
                            : 'No Expiry'}
                    </span>
                </div>
            </div>

            {/* CORS Origins Display */}
            {apiKey.allowed_origins && apiKey.allowed_origins.length > 0 && (
                <div className="mt-3">
                    <span className="text-muted-foreground text-sm">CORS Origins: </span>
                    <div className="mt-1 flex flex-wrap gap-1">
                        {apiKey.allowed_origins.map((origin, index) => (
                            <Badge key={index} variant="outline" className="text-xs">
                                {origin}
                            </Badge>
                        ))}
                    </div>
                </div>
            )}

            {/* Compact usage display */}
            <div className="mt-4 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
                {/* Usage values */}
                <UsageDisplay usage={apiKey.usage_this_month || 0} quota={apiKey.monthly_quota} />

                {/* Billing cycle display */}
                {apiKey.key_created_at && (
                    <div className="text-xs whitespace-nowrap">
                        <span className="text-muted-foreground">Cycle: </span>
                        <span>{new Date(apiKey.key_created_at).toLocaleDateString()}</span>
                    </div>
                )}

                {/* Toggle for detailed stats */}
                <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2 ml-0 sm:mt-0 sm:ml-auto"
                    onClick={() => onToggleStats(apiKey.key_id)}
                >
                    {isExpanded ? (
                        <>
                            <FiBarChart2 className="size-icon-md mr-1" /> Hide
                        </>
                    ) : (
                        <>
                            <FiBarChart2 className="size-icon-md mr-1" /> Stats
                        </>
                    )}
                </Button>
            </div>

            {/* Detailed stats section (when expanded) */}
            {isExpanded && (
                <div className="mt-4 border-t pt-4">
                    {statsLoading && apiKey.key_id === selectedKey ? (
                        <div className="flex h-20 animate-pulse items-center justify-center">
                            Loading statistics...
                        </div>
                    ) : statsError && apiKey.key_id === selectedKey ? (
                        <div className="text-down py-2 text-sm">{statsError}</div>
                    ) : stats && apiKey.key_id === selectedKey ? (
                        <>
                            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div className="bg-muted rounded-md p-3">
                                    <div className="text-muted-foreground mb-1 text-xs">
                                        Total Requests
                                    </div>
                                    <div className="text-lg font-bold sm:text-xl">
                                        {stats.total_requests.toLocaleString()}
                                    </div>
                                </div>
                                <div className="bg-muted rounded-md p-3">
                                    <div className="text-muted-foreground mb-1 text-xs">
                                        Current Billing Cycle
                                    </div>
                                    <div className="text-lg font-bold sm:text-xl">
                                        {stats.monthly_usage.toLocaleString()}
                                    </div>
                                </div>
                                <div className="bg-muted rounded-md p-3">
                                    <div className="text-muted-foreground mb-1 text-xs">
                                        Today ({stats.current_day})
                                    </div>
                                    <div className="text-lg font-bold sm:text-xl">
                                        {stats.daily_usage.toLocaleString()}
                                    </div>
                                </div>
                            </div>

                            <div className="mt-4 overflow-x-auto">
                                {/* Import the ApiUsageChart component directly from the charts folder */}
                                <ApiUsageChart
                                    title={`API Usage Stats - ${apiKey.name || apiKey.key_id}`}
                                    minuteData={
                                        stats.minute_stats
                                            ? Object.entries(stats.minute_stats).map(
                                                  ([timestamp, requests]) => ({
                                                      timestamp,
                                                      requests: Number(requests),
                                                  })
                                              )
                                            : []
                                    }
                                    dailyData={
                                        stats.daily_stats
                                            ? Object.entries(stats.daily_stats).map(
                                                  ([timestamp, requests]) => ({
                                                      timestamp,
                                                      requests: Number(requests),
                                                  })
                                              )
                                            : []
                                    }
                                    monthlyData={
                                        stats.monthly_stats
                                            ? Object.entries(stats.monthly_stats).map(
                                                  ([timestamp, requests]) => ({
                                                      timestamp,
                                                      requests: Number(requests),
                                                  })
                                              )
                                            : []
                                    }
                                />
                            </div>
                        </>
                    ) : (
                        <div className="text-muted-foreground py-4 text-center text-sm">
                            No detailed statistics available for this key
                        </div>
                    )}
                </div>
            )}

            {/* CORS Origins Management Modal */}
            <CORSModal
                isOpen={showCORSModal}
                onClose={() => setShowCORSModal(false)}
                apiKey={apiKey}
                onUpdateCORSOrigins={onUpdateCORSOrigins}
            />
        </div>
    );
}

// Import the ApiUsageChart component to avoid TypeScript errors
// This is just a reference to the component that was already in use
import { ApiUsageChart } from '@/components/charts/ApiUsageChart';
