import { cacheLife } from 'next/cache';
import Link from 'next/link';
import Image from 'next/image';
import { FiGithub, FiArrowUpRight } from 'react-icons/fi';
import { RxDiscordLogo } from 'react-icons/rx';
import { FaXTwitter } from 'react-icons/fa6';
import SubnetSwap from '@/components/SubnetSwap';
import { WalletButton } from '@/components/wallet/wallet-button';
import { Button } from '@/components/ui/button';
import { LiteRocketEasterEgg } from '@/components/wallet-extension/lite-rocket-easter-egg';
import { NodeNetworkBackground } from './node-network-background';
import { LiteSearch } from './lite-search';
import { LiteTaoPriceSlot } from './lite-tao-price-slot';
import { defaultSubnetScreenerItem } from '@/lib/utils';

async function CopyrightYear() {
    'use cache';
    cacheLife('days');
    return new Date().getFullYear();
}

export function LandingPage() {
    return (
        <div className="bg-background relative flex min-h-screen flex-col" suppressHydrationWarning>
            {/* Animated node/star network background */}
            <NodeNetworkBackground className="pointer-events-none fixed inset-0 z-0 h-full w-full" />

            {/* Navbar — logo, centered search, and controls stay on one row */}
            <header className="relative z-10">
                <div className="flex items-center gap-2 pt-2 pr-2 pl-4 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-3 sm:pl-6">
                    <div className="flex shrink-0 items-center lg:w-full lg:min-w-0">
                        <Link
                            href="/"
                            aria-label="TAOApp"
                            className="flex h-9 shrink-0 items-center"
                        >
                            {/* Mobile: icon only — frees horizontal space for Switch to Pro */}
                            <Image
                                src="/icons/icon-192x192.png"
                                alt=""
                                width={28}
                                height={28}
                                className="h-7 w-7 sm:hidden"
                            />
                            <Image
                                src="/Logo.png"
                                alt=""
                                width={110}
                                height={28}
                                className="hidden h-6 w-auto sm:block"
                            />
                        </Link>
                        {/* Half of the header's sm:gap-3, so this sits midway between the logo and search. */}
                        <div className="hidden min-w-0 flex-1 translate-x-1.5 justify-center lg:flex">
                            <LiteTaoPriceSlot />
                        </div>
                    </div>

                    <div className="min-w-0 flex-1 sm:w-56 sm:flex-none md:w-80">
                        <LiteSearch />
                    </div>

                    <div className="flex shrink-0 items-center justify-end gap-2 sm:gap-3 sm:justify-self-end">
                        <WalletButton />
                        <Button
                            asChild
                            variant="walletAction"
                            size="walletAction"
                            className="group font-inter"
                        >
                            <Link href="/explorer">
                                Switch to Pro
                                <FiArrowUpRight className="size-icon-md opacity-70 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                            </Link>
                        </Button>
                    </div>
                </div>
            </header>

            {/* Centered Swap */}
            <LiteRocketEasterEgg>
                <div className="flex w-full flex-col items-center gap-4">
                    <div className="lg:hidden">
                        <LiteTaoPriceSlot />
                    </div>
                    <div className="w-full">
                        <SubnetSwap subnetInfo={defaultSubnetScreenerItem()} liteMode />
                    </div>
                </div>
            </LiteRocketEasterEgg>

            {/* Footer */}
            <footer className="relative z-10 border-t border-neutral-900 px-4 py-5 sm:px-6">
                <div className="mx-auto max-w-6xl">
                    <div className="flex flex-col items-center gap-3 text-center md:flex-row md:justify-between md:gap-10 md:text-left">
                        {/* Logo & Brand */}
                        <div className="flex flex-col items-center gap-3 md:items-start">
                            <div className="flex items-center gap-3 sm:gap-4">
                                <Image
                                    src="/Logo.png"
                                    alt="TAOApp"
                                    width={90}
                                    height={24}
                                    className="h-4 w-auto opacity-50 sm:h-5"
                                />
                                <span className="bg-card h-4 w-px" />
                                <span className="text-muted-foreground text-xs tracking-widest uppercase">
                                    Latent Holdings
                                </span>
                            </div>
                            <p className="font-inter text-muted-foreground text-xs">
                                © <CopyrightYear /> Latent Holdings. Stewards of Bittensor.
                            </p>
                        </div>

                        {/* Links */}
                        <div className="my-2 flex flex-wrap items-center justify-center gap-4 sm:gap-8">
                            <Link
                                href="https://wallet.tao.app"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-inter text-muted-foreground hover:text-foreground text-sm transition-colors"
                            >
                                Wallet
                            </Link>
                            <Link
                                href="https://api.tao.app/docs"
                                target="_blank"
                                className="font-inter text-muted-foreground hover:text-foreground text-sm transition-colors"
                            >
                                API
                            </Link>
                            <Link
                                href="https://learnbittensor.org"
                                target="_blank"
                                className="font-inter text-muted-foreground hover:text-foreground text-sm transition-colors"
                            >
                                LearnBittensor
                            </Link>
                            <Link
                                href="/tos"
                                className="font-inter text-muted-foreground hover:text-foreground text-sm transition-colors"
                            >
                                Terms
                            </Link>
                            <Link
                                href="/privacy"
                                className="font-inter text-muted-foreground hover:text-foreground text-sm transition-colors"
                            >
                                Privacy
                            </Link>
                        </div>

                        {/* Social */}
                        <div className="flex items-center gap-2">
                            <Link
                                href="https://discord.gg/WJuZU5jbRH"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-800 text-neutral-300 transition-all hover:border-neutral-700 hover:text-white"
                            >
                                <RxDiscordLogo size={18} />
                            </Link>
                            <Link
                                href="https://x.com/taoapp_"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-800 text-neutral-300 transition-all hover:border-neutral-700 hover:text-white"
                            >
                                <FaXTwitter size={16} />
                            </Link>
                            <Link
                                href="https://github.com/latent-to"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-800 text-neutral-300 transition-all hover:border-neutral-700 hover:text-white"
                            >
                                <FiGithub size={18} />
                            </Link>
                        </div>
                    </div>
                </div>
            </footer>
        </div>
    );
}
