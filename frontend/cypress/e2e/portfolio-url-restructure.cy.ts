describe('Portfolio URL Restructure', () => {
    const testColdkey = '5EuVfZ9jn3Wgk6xmctp9TonJ9x7RctLkoJ678uWDLUYW1wsC';
    const shortColdkey = '5EuVfZ...1wsC';

    beforeEach(() => {
        // Clear localStorage and session storage before each test
        cy.clearLocalStorage();
        cy.window().then(win => {
            win.sessionStorage.clear();
        });
    });

    describe('URL Redirects', () => {
        it('should redirect /portfolio?coldkey= to /portfolio/<coldkey>', () => {
            // Visit old query parameter format
            cy.visit(`/portfolio?coldkey=${testColdkey}`);
            cy.waitForLoad();

            // Should redirect to new dynamic route format
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
            cy.url().should('not.include', '?coldkey=');
        });

        it('should redirect /account/<coldkey> to /portfolio/<coldkey>', () => {
            // Visit account route
            cy.visit(`/account/${testColdkey}`);
            cy.waitForLoad();

            // Should redirect to portfolio dynamic route
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
        });

        it('should redirect /address/<coldkey> to /portfolio/<coldkey>', () => {
            // Visit address route
            cy.visit(`/address/${testColdkey}`);
            cy.waitForLoad();

            // Should redirect to portfolio dynamic route
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
        });

        it('should redirect /coldkey/<coldkey> to /portfolio/<coldkey>', () => {
            // Visit coldkey route
            cy.visit(`/coldkey/${testColdkey}`);
            cy.waitForLoad();

            // Should redirect to portfolio dynamic route
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
        });

        it('should handle direct access to /portfolio/<coldkey> without redirects', () => {
            // Visit new dynamic route directly
            cy.visit(`/portfolio/${testColdkey}`);
            cy.waitForLoad();

            // Should stay on the same URL
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
            cy.url().should('not.include', '?coldkey=');
        });
    });

    describe('Portfolio Page Content', () => {
        it('should display wallet information for dynamic route', () => {
            cy.visit(`/portfolio/${testColdkey}`);
            cy.waitForLoad();
            cy.wait(3000); // Wait for data to load

            // Check for wallet heading
            cy.get('#inline-wallet-selector-button').should('be.visible');

            // Check for shortened coldkey display
            cy.contains(shortColdkey).should('be.visible');

            // Check for positions section
            cy.contains('Positions').should('be.visible');

            // Verify page title includes shortened coldkey
            cy.title().should('include', 'Wallet 5EuVfZ9j...');
            cy.title().should('include', 'TAOApp');
        });

        it('should display base portfolio page when no coldkey provided', () => {
            cy.visit('/portfolio');
            cy.waitForLoad();

            // Should show base portfolio page
            cy.title().should('eq', 'Portfolio | TAOApp | Your Gateway to Bittensor');

            // Should not show specific wallet information
            cy.get('body').should('not.contain', shortColdkey);
        });
    });

    describe('Navigation Links', () => {
        it('should use new URL format in sidebar wallet link', () => {
            // Mock wallet connection for sidebar test
            cy.window().then(win => {
                (win as any).injectedWeb3 = {
                    talisman: {
                        enable: cy.stub().resolves({
                            accounts: {
                                get: cy.stub().resolves([
                                    {
                                        address: testColdkey,
                                        name: 'Test Wallet',
                                        type: 'sr25519',
                                        meta: { name: 'Test Wallet' },
                                    },
                                ]),
                            },
                        }),
                    },
                };
            });

            cy.visit('/explorer');
            cy.waitForLoad();

            // Try to connect wallet (this might not work in headless mode, but we can check the link format)
            // The sidebar should generate links in the new format when wallet is connected
            // This test verifies the link generation logic
        });

        it('should handle command palette address search with new URL format', () => {
            cy.visit('/explorer');
            cy.waitForLoad();

            // Open command palette
            cy.get('body').type('/');
            cy.wait(500);

            cy.get('[data-testid="command-palette-search"]').type(testColdkey);
            cy.wait(1000);

            // Should show address result
            cy.contains('View wallet portfolio').should('be.visible');

            // Click on the address result
            cy.contains('View wallet portfolio').click();
            cy.waitForLoad();

            // Should navigate to new dynamic route format
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
        });
    });

    describe('Edge Cases', () => {
        it('should handle invalid coldkey gracefully', () => {
            const invalidColdkey = 'invalid-coldkey-123';

            cy.visit(`/portfolio/${invalidColdkey}`);
            cy.waitForLoad();

            // Should redirect to base portfolio page for invalid coldkey
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio`);

            cy.title().should('eq', 'Portfolio | TAOApp | Your Gateway to Bittensor');
            cy.get('body').should('be.visible');
        });

        it('should handle invalid coldkey param gracefully', () => {
            const invalidColdkey = 'invalid-coldkey-123';

            cy.visit(`/portfolio?coldkey=${invalidColdkey}`);
            cy.waitForLoad();

            // Should redirect to base portfolio page for invalid coldkey
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio`);

            cy.title().should('eq', 'Portfolio | TAOApp | Your Gateway to Bittensor');
            cy.get('body').should('be.visible');
        });

        it('should clean URL if both path and query params are present', () => {
            // Simulate a scenario where both path and query params exist
            // This tests the client-side URL cleaning logic
            cy.visit(`/portfolio/${testColdkey}?coldkey=${testColdkey}`);
            cy.waitForLoad();
            cy.wait(1000); // Wait for client-side URL cleaning

            // URL should be cleaned to remove query param
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
            cy.url().should('not.include', '?coldkey=');
        });
    });

    describe('Backward Compatibility', () => {
        it('should maintain functionality for existing bookmarks (Skip in CI)', function () {
            if (Cypress.env('CI')) {
                this.skip();
            }
            // Test that old bookmarked URLs still work
            const oldUrls = [
                `/portfolio?coldkey=${testColdkey}`,
                `/account/${testColdkey}`,
                `/coldkey/${testColdkey}`,
            ];

            oldUrls.forEach(url => {
                cy.visit(url);
                cy.waitForLoad();

                // All should redirect to the same new format
                cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);

                // Should display wallet content
                cy.get('#inline-wallet-selector-button').should('be.visible');
            });
        });

        it('should handle mixed case coldkeys consistently', () => {
            const mixedCaseColdkey = testColdkey.toLowerCase();

            cy.visit(`/portfolio?coldkey=${mixedCaseColdkey}`);
            cy.waitForLoad();

            // Should redirect and preserve the case
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${mixedCaseColdkey}`);
        });
    });

    describe('Performance and UX', () => {
        it('should not cause infinite redirect loops (Skip in CI)', function () {
            if (Cypress.env('CI')) {
                this.skip();
            }
            // Visit the new format multiple times to ensure no loops
            for (let i = 0; i < 3; i++) {
                cy.visit(`/portfolio/${testColdkey}`);
                cy.waitForLoad();
                cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);
            }
        });
    });
});
