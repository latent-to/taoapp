import { z } from 'zod';

/** Current TAO coin metrics. The schema is the type, so a parsed body has every field. */
export const taoMetricsSchema = z.object({
    timestamp: z.string(),
    price: z.number(),
    market_cap: z.number(),
    max_supply: z.number(),
    circulating_supply: z.number(),
    total_supply: z.number(),
    volume_24h: z.number(),
    volume_change_24h: z.number(),
    percent_change_24h: z.number(),
    fdv: z.number(),
    max_block_number: z.number(),
});

export type TaoMetrics = z.infer<typeof taoMetricsSchema>;
