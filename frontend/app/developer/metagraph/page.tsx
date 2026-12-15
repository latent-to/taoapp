import { PUBLIC_API_SCHEMA_URL } from '@/lib/public-api';
import type { Metadata } from 'next';
import Link from 'next/link';
import { MetagraphApiAccess } from '@/components/metagraph/MetagraphApiAccess';

export const metadata: Metadata = {
    title: 'Bittensor Miner Rankings & Coldkey API',
    description:
        'Retrieve subnet miners, hotkeys, coldkeys, incentives, emissions, and source blocks with the TAO.app metagraph API. Includes a Chutes subnet 64 example.',
    alternates: { canonical: 'https://www.tao.app/developer/metagraph' },
};

export default function MetagraphGuidePage() {
    return (
        <article className="max-w-reading mx-auto w-full space-y-6 px-4 py-8 sm:px-6">
            <Link href="/developer" className="text-sm underline underline-offset-4">
                Developer API
            </Link>
            <h1 className="text-2xl font-bold">Bittensor miner rankings and coldkey API</h1>
            <p>
                Retrieve a subnet metagraph from TAO.app to look up neuron hotkeys and coldkeys,
                compare incentives, and identify the source block. Change the subnet ID in the
                request to query another subnet.
            </p>
            <section className="space-y-3">
                <h2 className="text-lg font-semibold">Example: Chutes (subnet 64)</h2>
                <MetagraphApiAccess netuid={64} expanded />
                <p>
                    The response is a JSON array. Each entry includes <code>uid</code>,{' '}
                    <code>hotkey</code>, <code>coldkey</code>, <code>incentive</code>,{' '}
                    <code>dividend</code>, <code>emission</code>, and <code>block_number</code>.
                    Addresses are returned in full.
                </p>
            </section>
            <section className="space-y-3">
                <h2 className="text-lg font-semibold">Rank neurons by miner incentive</h2>
                <p>
                    This example defines “top” as the highest current miner incentive, not the
                    largest stake or historical earnings. After saving the API response to{' '}
                    <code>metagraph.json</code>, run this with jq:
                </p>
                <pre className="bg-muted overflow-x-auto rounded-md p-3 text-xs">
                    <code>{`jq '[.[] | select(.incentive > 0)]
  | sort_by([-.incentive, .uid])
  | .[0]
  | if . == null then null else
      {uid, hotkey, coldkey, incentive, block_number}
    end' metagraph.json`}</code>
                </pre>
                <p>
                    This includes neurons earning miner incentives even if they also earn validator
                    dividends. Ties use the lowest UID; no positive incentives returns null. A
                    subnet owner or burn destination can also receive incentives, so check the
                    subnet’s reward rules before interpreting the result as an independent miner’s
                    performance.
                </p>
            </section>
            <section className="space-y-3">
                <h2 className="text-lg font-semibold">Historical data and freshness</h2>
                <p>
                    Omit <code>timestamp</code> for the latest stored snapshot. To request history,
                    add a UTC timestamp such as <code>?timestamp=2026-10-01T12%3A00%3A00</code>. The
                    API selects the latest stored metagraph at or before the target block.
                    Historical requests start at February 14, 2025, subject to data availability.
                </p>
                <p>
                    Report <code>block_number</code> with your answer. Stored snapshots can lag the
                    live chain, and this endpoint does not apply the website’s search, sorting, or
                    mechanism filters.
                </p>
                <a href={PUBLIC_API_SCHEMA_URL} className="underline underline-offset-4">
                    Download the OpenAPI specification
                </a>
            </section>
            <p className="text-sm">
                <Link href="/developer/faq" className="underline underline-offset-4">
                    API FAQ: source blocks, freshness, units, and ranking definitions
                </Link>
            </p>
        </article>
    );
}
