import { DotGridLazy } from '@/components/DotGridLazy';
import { pageMetadata } from '@/lib/site-metadata';
import { BridgePageClient } from './BridgePageClient';

export const metadata = pageMetadata({
    title: 'Bridge',
    description:
        'Bridge TAO between the Bittensor network and EVM chains with LayerZero. Connect a wallet, pick a direction and track the transfer.',
    path: '/bridge',
});

export default function BridgePage() {
    return (
        <>
            {/* Bridge Interface with Full Background */}
            <div className="relative min-h-screen">
                {/* Decorative dot background */}
                <div className="absolute inset-0 z-0 overflow-hidden">
                    <DotGridLazy
                        dotSize={5}
                        gap={15}
                        baseColor="#271E37"
                        style={{
                            width: '100%',
                            height: '100%',
                            margin: 0,
                            padding: 0,
                            position: 'absolute',
                            top: 0,
                            left: 0,
                        }}
                    />
                </div>

                {/* Bridge Interface */}
                <div className="relative z-10">
                    <BridgePageClient />
                </div>
            </div>
        </>
    );
}
