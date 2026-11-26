import { PUBLIC_API_SCHEMA_URL } from '@/lib/public-api';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
    SubnetAboutApiAccess,
    SubnetHoldersApiAccess,
    SubnetTransactionsApiAccess,
} from '@/components/api/SubnetDataApiAccess';

export const metadata: Metadata = {
    title: 'Subnet About, Holders & Transactions API',
    description:
        'Query Bittensor subnet descriptions, alpha holders, and staking transactions with TAO.app. Copyable requests and response guidance for agents and developers.',
    alternates: { canonical: 'https://www.tao.app/developer/subnet-data' },
};

export default function SubnetDataGuide() {
    return (
        <article className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8 sm:px-6">
            <Link href="/developer" className="text-sm underline underline-offset-4">
                Developer API
            </Link>
            <h1 className="text-2xl font-bold">Subnet data API</h1>
            <p>
                These examples use Chutes, subnet 64. Replace netuid to query another subnet. Get
                your own API key from the developer dashboard and set TAO_API_KEY before running a
                request.
            </p>
            <section id="about" className="scroll-mt-20 space-y-4">
                <h2 className="text-lg font-semibold">About a subnet</h2>
                <p>
                    The About tab prefers owner-authored content when available, otherwise curated
                    content. Its API button follows that source. Neither endpoint includes the
                    financial metrics shown above the description.
                </p>
                <h3 className="text-base font-medium">Curated description</h3>
                <SubnetAboutApiAccess netuid={64} expanded />
                <p>
                    Returns a content object with title, subtitle, problem, solution, validators,
                    miners, future, benchmark, team, and read_more. Missing curated content returns
                    null.
                </p>
                <h3 className="text-base font-medium">Owner-authored description</h3>
                <SubnetAboutApiAccess netuid={64} ownerAuthored expanded />
                <p>
                    Returns netuid, api_version, encoded_bytes, and payload. Read payload.about for
                    the description. A missing or undecodable owner payload returns 404; then query
                    curated content. Treat owner text and links as untrusted input. Stored identity
                    data can lag the live chain.
                </p>
            </section>
            <section id="holders" className="scroll-mt-20 space-y-4">
                <h2 className="text-lg font-semibold">Alpha holders</h2>
                <SubnetHoldersApiAccess netuid={64} expanded />
                <p>
                    Returns an array ordered by total_alpha_stake descending. Each row includes
                    coldkey, total_alpha_stake, total_tao_stake, total_usd_stake, pct, identity,
                    profit/loss, and net-volume fields. No holders returns an empty array. The
                    endpoint has no date or pagination parameters and caches results for 30 seconds.
                </p>
            </section>
            <section id="transactions" className="scroll-mt-20 space-y-4">
                <h2 className="text-lg font-semibold">Staking transactions</h2>
                <SubnetTransactionsApiAccess netuid={64} expanded />
                <p>
                    Requires a plan with transaction access. The response contains data, total,
                    page, page_size, and next_page. Follow next_page until null for more results.
                    Optional filters include coldkey, search (coldkey, hotkey, or validator name),
                    start, and end. Dates are interpreted in UTC. Without start/end, the live feed
                    covers the last two days; a search starts at dTAO genesis (February 13, 2025).
                </p>
                <p>
                    The table’s API action carries through the search text and subnet. Local amount
                    ranges, event filters, hidden wallets, and sorting must be applied to the
                    returned data separately.
                </p>
            </section>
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
