import { z } from 'zod';
import { env } from '@/lib/env';

// API response schemas
export const statusResponseSchema = z.object({
    authenticated: z.boolean(),
    address: z.string().optional(),
});

export const keySchema = z.object({
    key_id: z.string(),
    name: z.string().optional(),
    status: z.string(),
    tier: z.string().optional(),
    monthly_quota: z.number().optional(),
    rate_limit: z.number().optional(),
    expiry_date: z.string().optional().nullable(),
    key_created_at: z.string().optional(),
    usage_this_month: z.number().optional(),
    allowed_origins: z
        .array(z.string())
        .nullable()
        .optional()
        .transform(val => val || []),
    // Optional plan-change preview data (from plan-status endpoint)
    next_billing_cycle: z.string().optional().nullable(),
    pending_plan_changes: z
        .array(
            z.object({
                id: z.string().optional(),
                new_rate_limit: z.number(),
                new_monthly_quota: z.number(),
                effective_date: z.string(),
                scheduled_at: z.string(),
                tx_hash: z.string().optional(),
                change_type: z.enum(['upgrade', 'downgrade']).optional(),
            })
        )
        .optional()
        .default([]),
});

export const keysResponseSchema = z.object({
    success: z.boolean(),
    keys: z.array(keySchema),
});

export const statsResponseSchema = z.object({
    success: z.boolean(),
    stats: z.object({
        total_requests: z.number(),
        monthly_usage: z.number(),
        daily_usage: z.number(),
        current_month: z.string(),
        current_day: z.string(),
        minute_stats: z.record(z.string(), z.number()).optional(),
        daily_stats: z.record(z.string(), z.number()).optional(),
        monthly_stats: z.record(z.string(), z.number()).optional(),
    }),
});

// Type definitions inferred from schemas
export type ApiKey = z.infer<typeof keySchema>;
export type KeysResponse = z.infer<typeof keysResponseSchema>;
export type StatsResponse = z.infer<typeof statsResponseSchema>;
export type KeyStats = StatsResponse['stats'];

// Payment status type
export type PaymentStatus =
    | 'idle'
    | 'preparing'
    | 'signing'
    | 'broadcasting'
    | 'inBlock'
    | 'finalized'
    | 'error';

// Subscription steps
export type SubscriptionStep = 'select' | 'showKey' | 'processing';

// Constants
export const AUTH_API_BASE_URL = env('NEXT_PUBLIC_AUTH_API_BASE_URL') || '/api/auth';
export const DEV_API_BASE_URL = env('NEXT_PUBLIC_DEV_API_BASE_URL') || '/api/developer';
