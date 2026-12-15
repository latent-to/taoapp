import { PUBLIC_API_DOCS_URL, PUBLIC_API_SCHEMA_URL } from '@/lib/public-api';
import type { Metadata } from 'next';
import Link from 'next/link';
import { FiCode, FiExternalLink } from 'react-icons/fi';
import { AuthCard } from './AuthCard';

export const metadata: Metadata = {
    title: 'Developer API',
    description: 'TAOApp API documentation and key management.',
};

export default function DeveloperPage() {
    return (
        <div className="w-full px-4 py-6 sm:px-6 md:py-8">
            <div className="mb-6 flex flex-col gap-2">
                <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                    <div className="flex items-start gap-4">
                        <div className="bg-foreground/10 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg">
                            <FiCode className="size-icon-xl text-foreground" />
                        </div>
                        <div>
                            <h2 className="text-xl font-bold sm:text-2xl">Developer API</h2>
                            <p className="text-muted-foreground mt-1 text-sm">
                                Authenticate to manage your existing API keys.
                            </p>
                        </div>
                    </div>
                    <Link
                        href={PUBLIC_API_DOCS_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-2 text-sm"
                    >
                        API Docs
                        <FiExternalLink className="size-icon-md" aria-hidden="true" />
                    </Link>
                </div>
            </div>

            <section className="mb-6" aria-labelledby="api-examples-heading">
                <h3 id="api-examples-heading" className="text-lg font-semibold">
                    API examples
                </h3>
                <Link
                    href="/developer/metagraph"
                    className="mt-2 block underline underline-offset-4"
                >
                    Find Bittensor miner rankings, hotkeys, and coldkeys
                </Link>
                <Link
                    href="/developer/subnet-data"
                    className="mt-2 block underline underline-offset-4"
                >
                    Query subnet descriptions, holders, and transactions
                </Link>
                <Link
                    href="/developer/portfolio"
                    className="mt-2 block underline underline-offset-4"
                >
                    Query wallet holdings and portfolio allocation
                </Link>
                <Link href="/developer/faq" className="mt-2 block underline underline-offset-4">
                    API FAQ: data freshness, units, and rankings
                </Link>
                <a href="/llms.txt" className="mt-2 block underline underline-offset-4">
                    Agent API index (llms.txt)
                </a>
                <a href={PUBLIC_API_SCHEMA_URL} className="mt-2 block underline underline-offset-4">
                    OpenAPI specification (JSON)
                </a>
            </section>

            <div className="mt-6 flex justify-center">
                <AuthCard />
            </div>
        </div>
    );
}
