import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WalletCard } from '../WalletCard';
import { TooltipProvider } from '@/components/ui/tooltip';
import { formatAddress } from '@/lib/wallet-utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/useGlobalSettings', () => ({
    useGlobalSettings: () => ({ showInUSD: false }),
}));
vi.mock('@/lib/relay-client', () => ({
    useRelayConfig: () => ({ data: undefined }),
    relayAvailable: () => false,
    relayFeeCopy: () => '',
}));

const account = {
    name: 'Savings',
    address: '5GrwvaEF5zXb26Fz9rcQpDWS64yD1tNH1hx4UTcX1Y6mZ6Zq',
};

function setup(isCollapsed: boolean) {
    const onNavigate = vi.fn();
    render(
        <TooltipProvider>
            <WalletCard
                selectedAccount={account}
                accounts={[account]}
                onSelectAccount={vi.fn()}
                onNavigate={onNavigate}
                onConnect={vi.fn()}
                isLoading={false}
                error={null}
                isCollapsed={isCollapsed}
            />
        </TooltipProvider>
    );
    return { onNavigate };
}

for (const isCollapsed of [false, true]) {
    describe(isCollapsed ? 'collapsed wallet card' : 'expanded wallet card', () => {
        it('opens the account menu from a button that keeps the identicon out of the click path', () => {
            setup(isCollapsed);
            const trigger = screen.getByRole('button', {
                name: isCollapsed
                    ? 'Switch wallet or manage accounts'
                    : `${account.name} ${formatAddress(account.address)}, switch wallet or manage accounts`,
            });
            expect(trigger.tagName).toBe('BUTTON');
            expect(trigger).toHaveAttribute('aria-expanded', 'false');
            // The identicon copies the address on click. jsdom cannot hit-test CSS,
            // so assert the identicon is excluded from pointer targets; a real click
            // then lands on the button, which only toggles the menu.
            const icon = trigger.querySelector('.ui--IdentityIcon');
            expect(icon).not.toBeNull();
            expect(icon?.parentElement).toHaveClass('pointer-events-none');
            fireEvent.click(trigger);
            expect(trigger).toHaveAttribute('aria-expanded', 'true');
            expect(screen.getByRole('dialog')).toBeVisible();
        });

        it('uses the same three destinations and names in shortcuts and the menu', () => {
            const { onNavigate } = setup(isCollapsed);
            const shortcuts = within(screen.getByRole('group', { name: 'Wallet shortcuts' }));
            const actions = [
                ['View Portfolio', `/portfolio/${account.address}`],
                ['Transfer Alpha', '/transfer-alpha'],
                ['Stake to Root', '/subnets/0?active_tab=transactions'],
            ];
            expect(shortcuts.getAllByRole('link')).toHaveLength(3);
            fireEvent.click(screen.getByRole('button', { name: /switch wallet/i }));
            const menu = within(screen.getByRole('dialog'));
            for (const [name, href] of actions) {
                expect(shortcuts.getByRole('link', { name })).toHaveAttribute('href', href);
                expect(menu.getByRole('link', { name })).toHaveAttribute('href', href);
            }
            const portfolioLink = shortcuts.getByRole('link', { name: 'View Portfolio' });
            portfolioLink.addEventListener('click', event => event.preventDefault());
            fireEvent.click(portfolioLink);
            expect(onNavigate).toHaveBeenCalledOnce();
        });
    });
}
