import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { subscriptionsArray, type Subscription } from '@/types/subscriptions';
import { FiCheck } from 'react-icons/fi';
import type { ReactNode } from 'react';

interface PlanCardProps {
    plan: Subscription;
    children?: ReactNode;
}

export function PlanCard({ plan, children }: PlanCardProps) {
    return (
        <Card className={`${plan.id === 'premium' ? 'border-primary' : ''} h-full`}>
            <CardHeader className="pb-2">
                <CardTitle className="text-lg">{plan.name}</CardTitle>
                <CardDescription className="mt-1 flex items-baseline justify-between">
                    <span className="text-xl font-bold">
                        {plan.id === 'free' ? 'Free' : `${plan.priceInTao} TAO`}
                    </span>
                    <span>{plan.id !== 'free' ? 'per month' : ''}</span>
                </CardDescription>
            </CardHeader>
            <CardContent className="pt-2">
                <div className="space-y-3">
                    <div className="space-y-2">
                        <div className="flex justify-between text-sm">
                            <span>API Calls</span>
                            <span className="font-medium">
                                {plan.apiCallsPerMonth.toLocaleString()}/month
                            </span>
                        </div>
                        <div className="flex justify-between text-sm">
                            <span>Rate Limit</span>
                            <span className="font-medium">{plan.rateLimit}/min</span>
                        </div>
                    </div>
                    <div className="border-t pt-3">
                        <ul className="space-y-2 text-sm">
                            {plan.features.map(feature => (
                                <li key={feature} className="flex items-center">
                                    <FiCheck
                                        className="mr-2 h-4 w-4 flex-shrink-0 text-green-500"
                                        aria-hidden="true"
                                    />
                                    <span>{feature}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                    {children}
                </div>
            </CardContent>
        </Card>
    );
}

interface PricingTiersProps {
    plans?: Subscription[];
    children?: (plan: Subscription) => ReactNode;
}

export function PricingTiers({ plans = subscriptionsArray, children }: PricingTiersProps) {
    return (
        <div className="grid grid-cols-1 gap-4 py-4 sm:grid-cols-2 lg:grid-cols-3">
            {plans.map(plan => (
                <PlanCard key={plan.id} plan={plan}>
                    {children?.(plan)}
                </PlanCard>
            ))}
        </div>
    );
}
