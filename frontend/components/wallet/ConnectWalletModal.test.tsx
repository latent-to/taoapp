import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConnectWalletModal } from './ConnectWalletModal';
import { NOVA_WALLET_APP_LINK } from '@/lib/constants';
import type { ConnectedWalletAccount, WalletExtensionStatus } from '@/types/wallet';

const wallet = (
    key: string,
    overrides: Partial<WalletExtensionStatus> = {}
): WalletExtensionStatus => ({
    key,
    injectionKeys: [key],
    name: key === 'taoapp-wallet' ? 'TAOApp Wallet' : key,
    description: `${key} description`,
    installUrl: 'https://example.com/install',
    detected: true,
    connectable: true,
    connected: false,
    accounts: [],
    ...overrides,
});

const account = (name: string, address: string, visible = true): ConnectedWalletAccount => ({
    name,
    address,
    source: 'taoapp-wallet',
    signer: { address } as ConnectedWalletAccount['signer'],
    visible,
});

function renderModal(overrides: Partial<React.ComponentProps<typeof ConnectWalletModal>> = {}) {
    const primaryAccount = account('Primary', '5PrimaryAddress111111111111111111111111111111');
    const accounts = [
        primaryAccount,
        account('Secondary', '5SecondaryAddress222222222222222222222222222'),
        account('Hidden', '5HiddenAddress333333333333333333333333333', false),
    ];
    const props = {
        open: true,
        onClose: vi.fn(),
        extensions: [
            wallet('taoapp-wallet', {
                name: 'TAOApp Wallet',
                description: 'Bittensor-native wallet',
            }),
            wallet('polkadot-js', { name: 'Polkadot.js' }),
            wallet('bittensor-wallet', {
                name: 'TAO.com',
                description: 'Bittensor wallet',
            }),
            wallet('unknown:example-wallet', { name: 'Example Wallet' }),
        ],
        connecting: false,
        onConnect: vi.fn(),
        accounts,
        activeAccount: primaryAccount,
        onSelectAccount: vi.fn(),
        toggleAccountVisibility: vi.fn(),
        onDisconnectAll: vi.fn(),
        error: null,
        successMsg: null,
        onDisconnectExtension: vi.fn(),
        ...overrides,
    };
    render(<ConnectWalletModal {...props} />);
    return props;
}

describe('ConnectWalletModal', () => {
    it('renders errors with the readable destructive foreground token', () => {
        renderModal({ error: 'Wallet vault is not initialized.' });

        expect(screen.getByRole('alert')).toHaveClass(
            'bg-destructive/15',
            'text-destructive-foreground'
        );
    });

    it('shows Nova Wallet on mobile and retains the catalogue for desktop without providers', () => {
        renderModal({
            extensions: [
                wallet('taoapp-wallet', { detected: false }),
                wallet('polkadot-js', { detected: false }),
            ],
        });

        const mobileFallback = screen.getByTestId('mobile-nova-wallet');
        const novaLink = within(mobileFallback).getByRole('link', { name: 'Open in Nova Wallet' });
        const catalogue = screen.getByTestId('extension-catalogue');

        expect(mobileFallback).toHaveClass('md:hidden');
        expect(novaLink).toHaveAttribute('href', NOVA_WALLET_APP_LINK);
        expect(novaLink).not.toHaveAttribute('target');
        expect(catalogue).toHaveClass('hidden', 'md:block');
        expect(
            screen.getByText('Select an extension to connect. Click again to refresh accounts.')
        ).toHaveClass('hidden', 'md:block');
    });

    it('keeps the extension connection flow when a provider is detected', () => {
        const props = renderModal({
            extensions: [
                wallet('taoapp-wallet', { detected: false }),
                wallet('polkadot-js', { detected: true }),
            ],
        });

        expect(screen.queryByTestId('mobile-nova-wallet')).not.toBeInTheDocument();
        expect(screen.getByTestId('extension-catalogue')).not.toHaveClass('hidden');
        fireEvent.click(screen.getByRole('button', { name: 'Known Wallets' }));
        fireEvent.click(
            within(screen.getByTestId('wallet-row-polkadot-js')).getByRole('button', {
                name: 'Connect',
            })
        );
        expect(props.onConnect).toHaveBeenCalledWith('polkadot-js');
    });

    it('keeps the no-account modal narrow without an empty account section', () => {
        renderModal({ accounts: [], activeAccount: null });

        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveClass('sm:max-w-[560px]', 'md:transition-[max-width]');
        expect(dialog).not.toHaveClass('md:max-w-[700px]', 'lg:max-w-[840px]');
        expect(screen.queryByRole('region', { name: 'Accounts' })).not.toBeInTheDocument();
    });

    it('widens and animates the account section on desktop when accounts are present', () => {
        renderModal();

        const dialog = screen.getByRole('dialog');
        const accountsSection = screen.getByRole('region', { name: 'Accounts' });

        expect(dialog).toHaveClass(
            'md:max-w-[700px]',
            'lg:max-w-[840px]',
            'md:transition-[max-width]',
            'md:duration-300',
            'md:ease-out',
            'motion-reduce:transition-none'
        );
        expect(accountsSection).toHaveClass(
            'md:motion-safe:animate-in',
            'md:motion-safe:fade-in-0',
            'md:motion-safe:slide-in-from-right-2',
            'md:motion-safe:duration-300'
        );
        expect(accountsSection.parentElement).toHaveClass(
            'md:grid-cols-2',
            'lg:grid-cols-[minmax(0,1fr)_340px]'
        );
    });

    it('orders wallet sections and opens only detected wallets by default', () => {
        renderModal();

        const recommended = screen.getByRole('heading', { name: 'Recommended' });
        const knownWallets = screen.getByRole('button', { name: 'Known Wallets' });
        const detectedWallets = screen.getByRole('button', { name: 'Detected Wallets' });

        const taoAppRow = screen.getByTestId('wallet-row-taoapp-wallet');
        const taoAppName = within(taoAppRow).getByText('TAOApp Wallet');
        const taoAppDescription = within(taoAppRow).getByText('Bittensor-native wallet');
        const taoAppLogo = within(taoAppRow).getByRole('img', { name: 'TAOApp Wallet' });

        expect(taoAppRow).toBeVisible();
        expect(taoAppRow).toHaveClass(
            'items-center',
            'justify-between',
            'md:min-h-[53px]',
            'md:py-[7px]'
        );
        expect(taoAppRow).not.toHaveClass('flex-col');
        expect(screen.getAllByText('Recommended')).toHaveLength(1);
        expect(taoAppName).toHaveClass('text-wallet-action');
        expect(taoAppLogo.parentElement).not.toHaveClass('bg-muted');
        expect(taoAppDescription).not.toHaveClass('truncate');
        expect(taoAppDescription.className).not.toContain('line-clamp');
        expect(knownWallets).toHaveAttribute('aria-expanded', 'false');
        expect(detectedWallets).toHaveAttribute('aria-expanded', 'true');
        const unknownWalletRow = screen.getByTestId('wallet-row-unknown:example-wallet');
        expect(unknownWalletRow).toBeVisible();
        expect(unknownWalletRow.querySelector('img')).toBeNull();
        expect(unknownWalletRow.querySelector('svg')).toBeInTheDocument();
        expect(screen.getByText('unknown:example-wallet description')).toBeVisible();
        expect(recommended.compareDocumentPosition(knownWallets)).toBe(
            Node.DOCUMENT_POSITION_FOLLOWING
        );
        expect(knownWallets.compareDocumentPosition(detectedWallets)).toBe(
            Node.DOCUMENT_POSITION_FOLLOWING
        );

        const primaryConnect = within(taoAppRow).getByRole('button', { name: 'Connect' });
        const tabStops = Array.from(
            document.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]')
        ).filter(element => element.tabIndex >= 0);
        const knownWalletIndex = tabStops.indexOf(knownWallets);

        expect(tabStops[knownWalletIndex - 1]).toBe(primaryConnect);
        primaryConnect.focus();
        fireEvent.keyDown(primaryConnect, { key: 'Tab' });
        tabStops[knownWalletIndex].focus();
        expect(knownWallets).toHaveFocus();
        fireEvent.keyDown(knownWallets, { key: 'Enter' });
        fireEvent.keyUp(knownWallets, { key: 'Enter' });
        // jsdom does not perform the browser's native Enter-to-click default action.
        fireEvent.click(knownWallets);
        expect(knownWallets).toHaveAttribute('aria-expanded', 'true');
        const knownWalletRow = screen.getByTestId('wallet-row-polkadot-js');
        const taoComRow = screen.getByTestId('wallet-row-bittensor-wallet');
        expect(within(knownWalletRow).getByText('Polkadot.js')).toBeVisible();
        expect(
            within(knownWalletRow).queryByText('polkadot-js description')
        ).not.toBeInTheDocument();
        const taoComLogo = within(taoComRow).getByRole('img', { name: 'TAO.com' });
        expect(
            new URL(taoComLogo.getAttribute('src')!, 'http://localhost').searchParams.get('url')
        ).toBe('/other-logos/tao-com-wallet.png');
        expect(taoAppDescription).toBeVisible();
    });

    it('pins the active account without duplicating it in collapsed account lists', () => {
        renderModal();

        expect(screen.getByText('Active Account')).toBeVisible();
        expect(screen.getByText('Primary')).toBeVisible();
        expect(screen.getAllByText('Primary')).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'Other Accounts (1)' })).toHaveAttribute(
            'aria-expanded',
            'false'
        );
        expect(screen.getByRole('button', { name: 'Hidden Accounts (1)' })).toHaveAttribute(
            'aria-expanded',
            'false'
        );
    });

    it('pins the selected proxy while keeping wallet accounts in the collapsed list', () => {
        const signer = {
            ...account('Signer', '5SignerAddress1111111111111111111111111111111'),
            source: 'taoapp-wallet',
        };
        const proxy = {
            ...account('Proxy', '5ProxyAddress22222222222222222222222222222222'),
            source: 'taoapp-wallet',
            signer: signer.signer,
            proxy: { forceProxyType: 'Any', delay: 0 },
        };

        renderModal({ accounts: [signer], activeAccount: proxy });

        expect(screen.getByText('Active Account')).toBeVisible();
        expect(screen.getByText('Proxy')).toBeVisible();
        expect(screen.getAllByText('Proxy')).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'Other Accounts (1)' })).toHaveAttribute(
            'aria-expanded',
            'false'
        );
    });

    it('enforces the shared 300 heading weight and keeps help with the footer actions', () => {
        renderModal();

        const title = screen.getByRole('heading', { name: 'Connect Wallet' });
        const sectionLabels = [
            screen.getByRole('heading', { name: 'Recommended' }),
            screen.getByRole('button', { name: 'Known Wallets' }),
            screen.getByRole('button', { name: 'Detected Wallets' }),
            screen.getByText('Active Account'),
            screen.getByRole('button', { name: 'Other Accounts (1)' }),
            screen.getByRole('button', { name: 'Hidden Accounts (1)' }),
        ];
        const help = screen.getByText('Help — wallet not showing accounts?');
        const footer = help.closest('[data-slot="dialog-footer"]');
        const disconnectAll = screen.getByRole('button', { name: 'Disconnect All' });

        expect(title).toHaveClass('font-light!');
        expect(title.tagName).toBe('H2');
        sectionLabels.forEach(label => {
            expect(label).toHaveClass('font-light!');
        });
        expect(screen.getByRole('heading', { name: 'Recommended' }).tagName).toBe('H3');
        expect(screen.getByRole('heading', { name: 'Recommended' })).toHaveClass(
            'text-green-700',
            'dark:text-green-400'
        );
        expect(screen.getByText('Active Account').tagName).toBe('H3');
        expect(screen.getByRole('button', { name: 'Known Wallets' }).parentElement?.tagName).toBe(
            'H3'
        );
        expect(footer).toHaveClass(
            'flex-col',
            'sm:flex-row',
            'sm:items-start',
            'sm:justify-between'
        );
        expect(disconnectAll).toHaveClass(
            'border-0',
            'text-red-400',
            'hover:bg-red-500/10',
            'hover:text-red-300'
        );
        expect(disconnectAll.querySelector('svg')).toBeInTheDocument();
    });

    it('announces connection state and keeps long account sources contained and focusable', () => {
        const source = 'very-long-unrecognized-wallet-source-that-must-not-expand-the-modal';
        const primary = {
            ...account('Primary', '5PrimaryAddress111111111111111111111111111111'),
            source,
        };
        const pendingConnection = new Promise<void>(() => {});
        const onConnect = vi.fn(() => pendingConnection);

        renderModal({ accounts: [primary], activeAccount: primary, onConnect });

        const sourceBadge = screen.getByTitle(source);
        const accountButton = screen.getByRole('button', { name: /^Primary/ });
        expect(sourceBadge).toHaveClass('hidden', 'sm:block', 'max-w-28', 'truncate');
        accountButton.focus();
        expect(accountButton).toHaveFocus();
        expect(accountButton).toHaveClass('min-h-11', 'focus-visible:ring-[3px]');

        fireEvent.click(screen.getByRole('button', { name: 'Known Wallets' }));
        fireEvent.click(
            within(screen.getByTestId('wallet-row-polkadot-js')).getByRole('button', {
                name: 'Connect',
            })
        );
        expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('status')).toHaveTextContent('Connecting to Polkadot.js');
    });

    it('announces existing success messages politely', () => {
        renderModal({ successMsg: 'Wallet connected' });

        expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('status')).toHaveTextContent('Wallet connected');
    });

    it('uses green connected and active-account status treatments without borders', () => {
        renderModal({
            extensions: [
                wallet('taoapp-wallet', {
                    name: 'TAOApp Wallet',
                    connected: true,
                }),
                wallet('polkadot-js', { name: 'Polkadot.js' }),
                wallet('unknown:example-wallet', { name: 'Example Wallet' }),
            ],
        });

        const connectedRow = screen.getByTestId('wallet-row-taoapp-wallet');
        const connectedIndicator = within(connectedRow).getByLabelText('Connected');
        const refreshButton = within(connectedRow).getByRole('button', {
            name: 'Refresh TAOApp Wallet',
        });
        const activeRow = screen.getByRole('button', { name: /^Primary/ }).parentElement!;

        expect(connectedRow).toHaveClass('bg-green-500/10', 'hover:bg-green-500/15');
        expect(connectedIndicator).toHaveClass('bg-green-500', 'text-white');
        expect(refreshButton).toHaveClass('text-green-700', 'hover:bg-green-500/15');
        expect(refreshButton).toHaveClass('min-w-11', 'sm:min-w-0');
        expect(within(refreshButton).getByText('Refresh')).toHaveClass('sr-only', 'sm:not-sr-only');
        expect(activeRow).not.toHaveClass('bg-green-500/10', 'hover:bg-green-500/15');
        expect(activeRow.querySelector('svg')?.parentElement).toHaveClass('bg-green-500');
        expect(activeRow.querySelector('svg')).toHaveClass('text-white');
    });

    it('keeps row motion optional while preserving readable loading feedback', () => {
        const pendingConnection = new Promise<void>(() => {});
        renderModal({ onConnect: vi.fn(() => pendingConnection) });

        const walletRow = screen.getByTestId('wallet-row-taoapp-wallet');
        const accountRow = screen.getByRole('button', { name: /^Primary/ }).parentElement!;

        expect(walletRow).toHaveClass('transition-colors', 'motion-reduce:transition-none');
        expect(walletRow).not.toHaveClass('transition-all');
        expect(accountRow).toHaveClass('transition-colors', 'motion-reduce:transition-none');
        expect(accountRow).not.toHaveClass('transition-all');

        fireEvent.click(within(walletRow).getByRole('button', { name: 'Connect' }));
        expect(within(walletRow).getByLabelText('Loading')).toHaveClass(
            'animate-spin',
            'motion-reduce:animate-none'
        );
    });

    it('keeps wallet and account interaction callbacks wired to their controls', async () => {
        const props = renderModal({
            extensions: [
                wallet('taoapp-wallet', {
                    name: 'TAOApp Wallet',
                    connected: true,
                }),
                wallet('polkadot-js', { name: 'Polkadot.js' }),
                wallet('unknown:example-wallet', { name: 'Example Wallet' }),
            ],
        });

        fireEvent.click(screen.getByRole('button', { name: 'Known Wallets' }));
        fireEvent.click(
            within(screen.getByTestId('wallet-row-polkadot-js')).getByRole('button', {
                name: 'Connect',
            })
        );
        expect(props.onConnect).toHaveBeenCalledWith('polkadot-js');

        fireEvent.click(screen.getByRole('button', { name: 'Disconnect TAOApp Wallet' }));
        await waitFor(() => {
            expect(props.onDisconnectExtension).toHaveBeenCalledWith('taoapp-wallet');
        });

        fireEvent.click(screen.getByText('Primary'));
        expect(props.onSelectAccount).toHaveBeenCalledWith(props.accounts[0]);
        fireEvent.click(screen.getByRole('button', { name: 'Hide Primary' }));
        expect(props.toggleAccountVisibility).toHaveBeenCalledWith(props.accounts[0]);
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect All' }));
        expect(props.onDisconnectAll).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });
});
