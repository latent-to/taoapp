// context/appkit-context.tsx
'use client';

// Must be first — patches fetch before wagmi/viem grab a reference
import '@/lib/rpc-circuit-breaker';

import React, { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider, cookieToInitialState, type Config } from 'wagmi';
import { createAppKit } from '@reown/appkit/react';
// Import config, networks, projectId, and wagmiAdapter from your config file
import { config, networks, projectId, wagmiAdapter, subevm } from '@/config';
import { getQueryClient } from '@/lib/query-client';

const metadata = {
    name: 'TAOApp',
    description: 'TAOApp Bridge',
    url: typeof window !== 'undefined' ? window.location.origin : 'https://tao.app', // Replace with your actual URL
    icons: ['https://www.tao.app/favicon.ico'], // Replace with your actual icon URL
};

// Initialize AppKit *outside* the component render cycle
// Add a check for projectId for type safety, although config throws error already.
if (!projectId) {
    console.error('AppKit Initialization Error: Project ID is missing.');
    // Optionally throw an error or render fallback UI
} else {
    createAppKit({
        adapters: [wagmiAdapter],
        // Use non-null assertion `!` as projectId is checked runtime, needed for TypeScript
        projectId: projectId!,
        // Pass networks directly (type is now correctly inferred from config)
        networks: networks,
        defaultNetwork: subevm, // Or your preferred default
        metadata,
        features: { analytics: true },
        themeMode: 'dark',
        themeVariables: {
            '--w3m-font-family':
                'var(--font-inter), -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
            '--w3m-accent': '#7c3aed',
            '--w3m-color-mix': '#1c1c1c',
            '--w3m-color-mix-strength': 20,
            '--w3m-font-size-master': '10px',
            '--w3m-border-radius-master': '4px',
            '--w3m-z-index': 9999,
        },
    });
}

export default function AppKitContextProvider({
    children,
    cookies,
}: {
    children: ReactNode;
    cookies: string | null; // Cookies from server for hydration
}) {
    // Calculate initial state for Wagmi SSR hydration
    const initialState = cookieToInitialState(config as Config, cookies);
    const [queryClient] = React.useState(getQueryClient);

    return (
        // Cast config as Config for WagmiProvider
        <WagmiProvider config={config as Config} initialState={initialState}>
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </WagmiProvider>
    );
}
