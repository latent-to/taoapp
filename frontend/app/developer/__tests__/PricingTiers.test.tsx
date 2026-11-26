import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PricingTiers } from '../PricingTiers';
import { subscriptionsArray } from '@/types/subscriptions';

describe('PricingTiers', () => {
    it('renders every plan with public price and limits', () => {
        render(<PricingTiers />);

        for (const plan of subscriptionsArray) {
            expect(screen.getByRole('heading', { name: plan.name })).toBeInTheDocument();
            expect(
                screen.getByText(`${plan.apiCallsPerMonth.toLocaleString()}/month`)
            ).toBeInTheDocument();
            expect(screen.getByText(`${plan.rateLimit}/min`)).toBeInTheDocument();
        }

        expect(screen.getByText('0.1 TAO')).toBeInTheDocument();
        expect(screen.getByText('0.35 TAO')).toBeInTheDocument();
        expect(screen.getAllByText('per month')).toHaveLength(2);
        expect(screen.getByText('Basic API access')).toBeInTheDocument();
        expect(screen.getByText('Maximum API throughput')).toBeInTheDocument();
    });

    it('renders plan actions when provided', () => {
        render(<PricingTiers>{plan => <button>Choose {plan.name}</button>}</PricingTiers>);

        expect(screen.getByRole('button', { name: 'Choose Free' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Choose Standard' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Choose Premium' })).toBeInTheDocument();
    });
});
