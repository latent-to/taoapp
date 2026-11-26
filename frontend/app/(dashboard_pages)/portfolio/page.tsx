import { pageMetadata } from '@/lib/site-metadata';
import { PortfolioContent } from '@/components/portfolio/PortfolioContent';
import { PortfolioProvider } from '@/context/portfolio-context';

export const metadata = pageMetadata({
    title: 'Portfolio',
    description:
        'Look up any Bittensor coldkey: stake positions by subnet and validator, trades, transfers, extrinsics and profit and loss over time.',
    path: '/portfolio',
});

export default function PortfolioPage() {
    return (
        <div className="space-y-4">
            <PortfolioProvider initialColdkey="">
                <PortfolioContent initialTab="positions" />
            </PortfolioProvider>
        </div>
    );
}
