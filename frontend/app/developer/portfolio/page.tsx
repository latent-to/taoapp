import { PUBLIC_API_SCHEMA_URL } from '@/lib/public-api';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PortfolioApiAccess } from '@/components/api/PortfolioApiAccess';

export const metadata: Metadata = {
    title: 'Wallet Holdings & Portfolio Allocation API',
    description:
        'Query Bittensor wallet holdings by coldkey, subnet, and validator with the TAO.app portfolio API. Includes stake values, source blocks, and P&L aggregation guidance.',
    alternates: { canonical: 'https://www.tao.app/developer/portfolio' },
};

export default function PortfolioGuide() {
    return (
        <article className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-6">
            <Link href="/developer" className="text-sm underline underline-offset-4">
                Developer API
            </Link>
            <h1 className="text-2xl font-bold">Wallet holdings and portfolio allocation API</h1>
            <p>
                Replace YOUR_COLDKEY with the wallet’s public Bittensor coldkey address. Set
                TAO_API_KEY to your own API key. No wallet signature or private key is needed to
                read holdings.
            </p>
            <PortfolioApiAccess coldkey="YOUR_COLDKEY" expanded />
            <section className="space-y-3">
                <h2 className="text-lg font-semibold">Interpret the allocation</h2>
                <p>
                    The documented endpoint returns a JSON array of positions with coldkey, hotkey,
                    validator_name, netuid, stake, tao_staked, block_number, and P&L fields.
                    Positions are reported by validator hotkey and subnet. No positions returns an
                    empty array.
                </p>
                <p>
                    Group rows by netuid and sum stake and tao_staked to consolidate validators.
                    Alpha stake belongs to its subnet; do not sum alpha amounts across different
                    subnets. A netuid of -1 represents free TAO, while 0 represents root stake.
                </p>
                <p>
                    Subnet P&L is repeated on every validator row for that subnet. Count each
                    subnet’s P&L once, rather than summing it across hotkeys. Only additive P&L
                    values should be summed across subnets; percentages and average purchase prices
                    require their own calculations.
                </p>
                <p>
                    The website uses a separate response shape and combines additional data for its
                    display. This public endpoint does not apply table search, sorting, hidden small
                    balances, or USD conversion. Stored data can lag the chain; report block_number
                    with results.
                </p>
            </section>
            <p>This route requires an API key with access to the allocation endpoint.</p>
            <a href={PUBLIC_API_SCHEMA_URL} className="inline-block underline underline-offset-4">
                OpenAPI specification
            </a>
            <p className="text-sm">
                <Link href="/developer/faq" className="underline underline-offset-4">
                    API FAQ: source blocks, freshness, units, and ranking definitions
                </Link>
            </p>
        </article>
    );
}
