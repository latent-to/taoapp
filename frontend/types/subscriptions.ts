export interface Subscription {
    id: string;
    name: string;
    apiCallsPerMonth: number;
    rateLimit: number;
    priceInTao: number;
    features: string[];
}

export type SubscriptionTier = 'free' | 'standard' | 'premium';

// Define subscription tiers as a single source of truth
export const subscriptions: Record<SubscriptionTier, Subscription> = {
    free: {
        id: 'free',
        name: 'Free',
        apiCallsPerMonth: 15000,
        rateLimit: 10,
        priceInTao: 0,
        features: ['Basic API access', 'Historical data up to past 2 days', 'Community support'],
    },
    standard: {
        id: 'standard',
        name: 'Standard',
        apiCallsPerMonth: 75000,
        rateLimit: 75,
        priceInTao: 0.1,
        features: ['Increased API limits', 'Full access to historical data', 'Priority support'],
    },
    premium: {
        id: 'premium',
        name: 'Premium',
        apiCallsPerMonth: 600000,
        rateLimit: 300,
        priceInTao: 0.35,
        features: ['Maximum API throughput', 'Full access to historical data', 'Premium support'],
    },
};

// Export subscriptions as an array for iteration
export const subscriptionsArray = Object.values(subscriptions);

// Payment address for subscription payments
export const SUBSCRIPTION_PAYMENT_ADDRESS = '5GTsP51SSsu62awbK1S4gBfrZUTwqSR9zt2TfzEHbbErM7cs';
