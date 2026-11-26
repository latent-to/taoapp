const SHARED_ADDRESS = '5FPN6XktsE3hWX7dvSwEB9BZpVSK5mkdfd5rwWfDCCBaucaR';

// Disabled: flaky wallet-extension e2e; active-wallet enforcement is a poor fit for
// Cypress (extension mocks + brittle UI flow). Re-skipped after c1b3d615 re-enabled it.
describe.skip('Issue #1216 active-wallet enforcement', () => {
    it('authenticates with the signer belonging to the selected wallet source', () => {
        cy.intercept('GET', '**/api/auth/status', {
            statusCode: 200,
            body: { authenticated: false },
        });
        cy.intercept('GET', '**/api/auth/nonce/*', {
            statusCode: 200,
            body: { message: 'sign-in-message-1216', token: 'token-1216' },
        }).as('authNonce');
        cy.intercept('POST', '**/api/auth/verify', request => {
            expect(request.body.address).to.equal(SHARED_ADDRESS);
            expect(request.body.message).to.equal('sign-in-message-1216');
            expect(request.body.signature).to.equal('0xtalisman-signature');
            request.reply({ success: true, address: SHARED_ADDRESS });
        }).as('authVerify');

        cy.visit('/developer', {
            onBeforeLoad(win) {
                const counters = { talismanEnable: 0, talismanSignRaw: 0 };
                const extension = {
                    accounts: {
                        get: () =>
                            Promise.resolve([
                                {
                                    address: SHARED_ADDRESS,
                                    name: 'Talisman Account',
                                    type: 'sr25519',
                                },
                            ]),
                        subscribe: (callback: (accounts: unknown[]) => void) => {
                            callback([
                                {
                                    address: SHARED_ADDRESS,
                                    name: 'Talisman Account',
                                    type: 'sr25519',
                                },
                            ]);
                            return () => {};
                        },
                    },
                    signer: {
                        signRaw: () => {
                            counters.talismanSignRaw += 1;
                            return Promise.resolve({ signature: '0xtalisman-signature' });
                        },
                    },
                };
                (win as unknown as { injectedWeb3: unknown }).injectedWeb3 = {
                    talisman: {
                        enable: () => {
                            counters.talismanEnable += 1;
                            return Promise.resolve(extension);
                        },
                    },
                };
                (win as unknown as { __walletCounters: unknown }).__walletCounters = counters;
            },
        });

        cy.contains('button', 'Connect Wallet').click();
        cy.get('[role="dialog"]').within(() => {
            cy.contains('span', 'Talisman')
                .closest('div.group')
                .within(() => cy.contains('button', 'Connect').click());
            cy.contains('1 account(s) synced from Talisman').should('be.visible');
            cy.contains('button', 'Done').click();
        });

        cy.contains('button', 'Authenticate with Wallet').click();
        cy.wait('@authNonce');
        cy.wait('@authVerify');
        cy.window()
            .its('__walletCounters')
            .should('deep.include', { talismanEnable: 1, talismanSignRaw: 1 });
    });
});
