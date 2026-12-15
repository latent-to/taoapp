import { PUBLIC_API_DOCS_URL } from '@/lib/public-api';
import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
    title: 'Bittensor API FAQ: Rankings, Wallet Holdings & Data Freshness',
    description:
        'How to find miner coldkeys, interpret TAO and alpha balances, check source blocks, and avoid double-counting portfolio P&L with the TAO.app API.',
    alternates: { canonical: 'https://www.tao.app/developer/faq' },
};

const questions = [
    {
        id: 'subnet-name',
        question: 'How do I find a subnet’s netuid from its name?',
        answer: 'Request GET /api/beta/subnet_screener and compare the returned subnet_name values with the name you are looking for. Use the matching row’s netuid for subsequent requests; Chutes is the subnet 64 example used in these guides. Names can change or be ambiguous, so inspect candidate rows instead of assuming the first partial match is correct. Keep the numeric netuid with your result so the lookup can be reproduced.',
        href: PUBLIC_API_DOCS_URL,
        link: 'Subnet screener API reference',
    },
    {
        id: 'address-types',
        question: 'What is the difference between a coldkey, a hotkey, a miner, and a validator?',
        answer: 'A coldkey is the ownership and funds-management identity used for wallet holdings queries. A hotkey is an operational identity used by a neuron, such as a miner or validator. A wallet can hold stake associated with several hotkeys and subnets. Use a coldkey for portfolio allocation and the metagraph to look up neuron hotkeys and their associated coldkeys. Miner and validator describe roles, not different address formats; a neuron can earn both miner incentives and validator dividends. Public addresses are sufficient for data lookups; never send a private key to an analytics endpoint.',
        href: '/developer/metagraph',
        link: 'Metagraph addresses and neuron fields',
    },
    {
        id: 'top-miner',
        question: 'How do I find the top miner’s coldkey on Chutes?',
        answer: 'Request the metagraph for netuid 64. Our example defines top as the highest positive miner incentive, breaking ties by the lowest UID. Return that row’s coldkey, hotkey, incentive, and block_number. This is not a ranking by stake or historical earnings. Owner or burn destinations can receive incentives too, so check subnet reward rules before describing the result as an independent miner.',
        href: '/developer/metagraph',
        link: 'Metagraph request and executable ranking example',
    },
    {
        id: 'source-block',
        question: 'What does block_number tell me, and how should I cite a result?',
        answer: 'The metagraph and portfolio allocation responses include block_number to identify the source block associated with a row. Include the endpoint, subnet or coldkey queried, ranking or filter rules, returned source block, and your retrieval time when reporting a result. Retrieval time is not the same as the chain’s block timestamp. If rows have different source blocks, preserve that distinction; do not invent a single snapshot block.',
        href: '/developer/metagraph',
        link: 'Source blocks and historical metagraph queries',
    },
    {
        id: 'freshness',
        question: 'Is the API live, and how fresh is the data?',
        answer: 'TAO.app serves stored analytics that can lag the live chain. Freshness depends on the endpoint and its data pipeline; there is no single freshness guarantee for every response. The holders endpoint caches results for 30 seconds, which is a cache duration rather than a maximum chain lag. Use source blocks or timestamps when returned. If an endpoint does not expose them, say that the source time is unavailable rather than treating the request time as proof of freshness.',
        href: '/developer/subnet-data#holders',
        link: 'Holders response and caching behavior',
    },
    {
        id: 'units',
        question: 'Are holdings measured in TAO, subnet alpha, or USD?',
        answer: 'Check each endpoint’s field definitions. For subnet holders, total_alpha_stake is subnet alpha, total_tao_stake is its TAO value, and total_usd_stake is its USD value. Portfolio allocation reports stake and tao_staked; alpha stake belongs to its subnet, while root stake and free balances are TAO. Do not sum alpha token quantities across different subnets. Display currency changes on the website do not change an API field’s units.',
        href: '/developer/portfolio',
        link: 'Portfolio fields and aggregation guidance',
    },
    {
        id: 'wallet-holdings',
        question: 'How do I retrieve a Bittensor wallet’s holdings?',
        answer: 'Call GET /api/beta/portfolio/allocation with the public wallet address in the coldkey query parameter and your API key in the X-API-Key header. The documented endpoint returns a flat array of positions by subnet and validator hotkey. Group position amounts by netuid to consolidate validators. A netuid of -1 represents free TAO and 0 represents root stake. You do not need the wallet’s private key or a wallet signature to read these holdings.',
        href: '/developer/portfolio',
        link: 'Copyable wallet holdings request',
    },
    {
        id: 'portfolio-pnl',
        question: 'Why can summing portfolio rows overstate profit and loss?',
        answer: 'The documented allocation endpoint repeats subnet-level P&L on each validator row for that subnet. Count each subnet’s P&L once per netuid before aggregating. Stake amounts can be grouped across validators within a subnet, but repeating the same P&L per hotkey double-counts it. Percentages and average purchase prices must not be summed as though they were additive P&L amounts.',
        href: '/developer/portfolio',
        link: 'Avoid double-counting portfolio P&L',
    },
    {
        id: 'table-differences',
        question: 'Why can an API response differ from the table on the website?',
        answer: 'Tables can apply search, sorting, hidden-wallet or small-balance filters, grouping, and currency conversion after fetching data. The API examples explain which filters are included in the request and which must be applied separately. The portfolio table also combines additional data and uses a different response shape from the documented allocation endpoint. Compare the same address, subnet, date range, and source time before treating a difference as an error.',
        href: '/developer/subnet-data',
        link: 'Endpoint behavior and table filters',
    },
    {
        id: 'historical-data',
        question: 'How do I request historical data, and which dates are supported?',
        answer: 'For the metagraph, supply timestamp as a UTC date and time; the historical range starts February 14, 2025, subject to stored data availability. The API selects the latest stored metagraph at or before the target block. Subnet transactions accept start and end bounds; use explicit UTC dates and keep them fixed across pages. The holders and current portfolio allocation examples do not accept a historical date filter. Do not add timestamp to every route and assume it changes the result.',
        href: '/developer/metagraph',
        link: 'Historical metagraph request example',
    },
    {
        id: 'pagination',
        question: 'How do I retrieve every transaction in a date range?',
        answer: 'For GET /api/beta/analytics/subnets/transactions, set netuid, explicit UTC start/end bounds, page=1, and page_size=100. Read data from the response, then request the returned next_page with the same filters until next_page is null. A page covers only part of the result, not necessarily the whole range. Keep the same page_size across requests. For large histories, use smaller date windows and deduplicate by event identity if windows overlap. Fixed dates do not guarantee an immutable snapshot while stored data is updating.',
        href: '/developer/subnet-data#transactions',
        link: 'Transaction filters and pagination',
    },
    {
        id: 'errors',
        question: 'What do empty results and API errors mean?',
        answer: 'Check the HTTP status before interpreting the body. A successful empty holders or allocation array means no rows were returned; transaction results use an empty data array. Missing curated About content returns null, while missing owner content can return 404. These do not all mean the subnet or wallet does not exist. A 401 can mean an API key is required; 403 can indicate an invalid or expired key, restricted origin, plan restriction, or exhausted monthly quota. Read the error body. For 400 or 422, check parameters. For 429, respect Retry-After when present and back off. Treat 5xx as a service failure, not zero holdings.',
        href: PUBLIC_API_DOCS_URL,
        link: 'API reference and error responses',
    },
];

export default function DeveloperFaq() {
    return (
        <article className="max-w-reading mx-auto w-full space-y-8 px-4 py-8 sm:px-6">
            <Link href="/developer" className="text-sm underline underline-offset-4">
                Developer API
            </Link>
            <header className="space-y-3">
                <h1 className="text-2xl font-bold">Bittensor API frequently asked questions</h1>
                <p className="text-muted-foreground">
                    Use TAO.app data to answer questions about miners, wallets, and subnets with
                    clear units, source blocks, and calculation rules.
                </p>
            </header>
            <nav aria-label="FAQ questions" className="rounded-xl border p-4">
                <ul className="space-y-2 text-sm">
                    {questions.map(({ id, question }) => (
                        <li key={id}>
                            <a href={`#${id}`} className="underline underline-offset-4">
                                {question}
                            </a>
                        </li>
                    ))}
                </ul>
            </nav>
            {questions.map(({ id, question, answer, href, link }) => (
                <section
                    key={id}
                    id={id}
                    aria-labelledby={`${id}-heading`}
                    className="scroll-mt-20 space-y-3"
                >
                    <h2 id={`${id}-heading`} className="text-lg font-semibold">
                        {question}
                    </h2>
                    <p className="text-muted-foreground leading-7">{answer}</p>
                    <Link href={href} className="inline-block text-sm underline underline-offset-4">
                        {link}
                    </Link>
                </section>
            ))}
        </article>
    );
}
