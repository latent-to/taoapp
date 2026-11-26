import { pageMetadata } from '@/lib/site-metadata';
import StandardTradingViewChart from '@/components/tradingview/StandardTradingViewChart';

export const metadata = pageMetadata({
    title: 'Charts',
    description:
        'TradingView price charts for TAO and every Bittensor subnet alpha token: candles, volume and indicators across multiple timeframes.',
    path: '/charts',
});

export default async function ChartsPage() {
    return (
        <>
            <div className="space-y-2">
                <div className="flex items-start justify-between space-y-2">
                    <div>
                        <h2 className="hidden text-2xl font-bold md:block">Charts</h2>
                        <h3 className="text-xl font-bold md:hidden">Charts</h3>
                    </div>
                </div>
                <div className="h-[600px] w-full">
                    <StandardTradingViewChart standardSymbol="MEXC:TAOUSDT" />
                </div>
            </div>
        </>
    );
}
