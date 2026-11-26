const TEST_ADDRESS = '5FPN6XktsE3hWX7dvSwEB9BZpVSK5mkdfd5rwWfDCCBaucaR';

type WalletCounters = {
    enable: number;
    accountReads: number;
    subscriptions: number;
    unsubscriptions: number;
};

function installTalisman(win: Cypress.AUTWindow) {
    const counters: WalletCounters = {
        enable: 0,
        accountReads: 0,
        subscriptions: 0,
        unsubscriptions: 0,
    };
    const account = {
        address: TEST_ADDRESS,
        name: 'Migration Test Wallet',
        type: 'sr25519',
    };
    const extension = {
        accounts: {
            get: () => {
                counters.accountReads += 1;
                return Promise.resolve([account]);
            },
            subscribe: (callback: (accounts: typeof account[]) => void) => {
                counters.subscriptions += 1;
                callback([account]);
                return () => {
                    counters.unsubscriptions += 1;
                };
            },
        },
        signer: {
            signRaw: () => Promise.resolve({ signature: '0xmigration-test-signature' }),
        },
    };

    (win as unknown as { injectedWeb3: unknown }).injectedWeb3 = {
        talisman: {
            enable: () => {
                counters.enable += 1;
                return Promise.resolve(extension);
            },
        },
    };
    (win as unknown as { __walletCounters: WalletCounters }).__walletCounters = counters;
}

// A single click can land before React hydration attaches the button's
// handler, silently doing nothing; re-click until the dialog appears.
function openWalletDialog(attempt = 0) {
    cy.contains('button', 'Connect Wallet').click();
    cy.wait(500);
    cy.get('body').then($body => {
        if ($body.find('[role="dialog"]').length === 0 && attempt < 5) {
            openWalletDialog(attempt + 1);
        }
    });
}

function connectTalisman() {
    openWalletDialog();
    cy.get('[role="dialog"]')
        .should('be.visible')
        .within(() => {
            cy.contains('button', 'Known Wallets').click();
            cy.contains('span', 'Talisman')
                .closest('div.group')
                .within(() => cy.contains('button', 'Connect').click());
            cy.contains('1 account(s) synced from Talisman').should('be.visible');
            cy.contains('button', 'Done').click();
        });
    cy.contains('Migration Test Wallet').should('be.visible');
}

describe('Wallet migration acceptance', () => {
    beforeEach(() => {
        cy.intercept('POST', '**/api/auth/logout', { statusCode: 204 });
    });

    it('connects an injected wallet and persists the selected account', () => {
        cy.visit('/wallet', { onBeforeLoad: installTalisman });
        connectTalisman();

        cy.window()
            .its('__walletCounters')
            .should((counters: WalletCounters) => {
                expect(counters.enable).to.equal(1);
                expect(counters.accountReads).to.be.greaterThan(0);
                expect(counters.subscriptions).to.equal(1);
            });
        cy.window()
            .its('localStorage')
            .invoke('getItem', 'taoapp-saved-accounts')
            .should('contain', TEST_ADDRESS);
        cy.window()
            .its('localStorage')
            .invoke('getItem', 'taoapp-selected-account')
            .should('contain', TEST_ADDRESS);
    });

    it('disconnects all wallets and clears persisted direct accounts', () => {
        cy.visit('/wallet', { onBeforeLoad: installTalisman });
        connectTalisman();

        cy.contains('button', 'Disconnect All').click();

        cy.contains('button', 'Connect Wallet').should('be.visible');
        cy.window()
            .its('localStorage')
            .invoke('getItem', 'taoapp-saved-accounts')
            .should(value => expect(JSON.parse(value ?? 'null')).to.deep.equal([]));
        cy.window()
            .its('localStorage')
            .invoke('getItem', 'taoapp-selected-account')
            .should(value => expect(JSON.parse(value ?? 'null')).to.equal(null));
    });

    it('restores the selected account and re-subscribes its signer after reload', () => {
        cy.visit('/wallet', {
            onBeforeLoad(win) {
                installTalisman(win);
                win.localStorage.setItem(
                    'taoapp-saved-accounts',
                    JSON.stringify([
                        {
                            address: TEST_ADDRESS,
                            name: 'Migration Test Wallet',
                            signer: TEST_ADDRESS,
                            source: 'talisman',
                        },
                    ])
                );
                win.localStorage.setItem(
                    'taoapp-selected-account',
                    JSON.stringify({
                        address: TEST_ADDRESS,
                        name: 'Migration Test Wallet',
                        signerAddress: TEST_ADDRESS,
                        source: 'talisman',
                    })
                );
            },
        });

        cy.contains('Migration Test Wallet').should('be.visible');
        cy.window()
            .its('__walletCounters')
            .should((counters: WalletCounters) => {
                expect(counters.enable).to.equal(1);
                expect(counters.accountReads).to.be.greaterThan(0);
                expect(counters.subscriptions).to.equal(1);
            });
    });
});
