import { z } from 'zod';

/** One validator's latest row from `/apy/alpha?latest=true`: the fields the stake panels read. */
export const latestAlphaApySchema = z.object({
    hotkey: z.string(),
    timestamp: z.string(),
    validator_name: z.string(),
    alpha_apy: z.number(),
    nominated_stake: z.number(),
});

export type LatestAlphaApy = z.infer<typeof latestAlphaApySchema>;
