describe('Active Tab Persistence', () => {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
        // Clear localStorage before each test to ensure clean state
        cy.clearLocalStorage();
    });

    it('should maintain active tab when navigating between subnets', () => {
        // Visit subnet 5 and switch to metagraph tab
        cy.visit('/subnets/5');
        cy.waitForLoad();

        // Verify we're on subnet 5
        cy.get('h2, h3').contains('Subnet 5:').should('be.visible');

        // Click on metagraph tab — this is an explicit user change, so the URL updates
        cy.get('button').contains('Metagraph').click();
        cy.waitForLoad();
        cy.wait(3000);
        cy.url().should('include', 'active_tab=metagraph');

        // Verify metagraph content is visible
        cy.get('[data-testid="metagraph-table-row"]').should('be.visible');

        // Navigate to subnet 14 (without specifying active_tab in URL)
        cy.visit('/subnets/14');
        cy.waitForLoad();
        cy.wait(3000);

        // Verify we're on subnet 14
        cy.get('h2, h3').contains('Subnet 14:').should('be.visible');

        // Verify that metagraph tab is still active (localStorage persistence)
        cy.get('[data-testid="metagraph-table-row"]').should('be.visible');

        // Visiting a subnet without an explicit tab should not rewrite the URL
        cy.url().should('not.include', 'active_tab=');
    });

    it('should prioritize URL parameter over localStorage', () => {
        // First, set up localStorage by visiting a subnet and selecting a tab
        cy.visit('/subnets/5');
        cy.waitForLoad();

        // Click on social tab to set it in localStorage
        cy.get('button').contains('Social').click();
        cy.waitForLoad();
        cy.contains('Daily Summaries').should('be.visible');

        // Now visit subnet 14 with explicit active_tab=volume in URL
        cy.visit('/subnets/14?active_tab=volume');
        cy.waitForLoad();

        // Verify we're on subnet 14
        cy.get('h2, h3').contains('Subnet 14:').should('be.visible');

        // Verify that volume tab is active (URL parameter takes priority)
        cy.contains('Total Trading Volume (TAO)').should('be.visible');
        cy.contains('Trading Volume (TAO)').should('be.visible');
        cy.contains('Net Trading Volume (TAO)').should('be.visible');

        // Verify the URL still contains the active_tab parameter
        cy.url().should('include', 'active_tab=volume');
    });

    it('should persist tab selection across multiple subnet navigations', () => {
        // Start with subnet 5 and select holders tab
        cy.visit('/subnets/5');
        cy.waitForLoad();

        cy.get('button').contains('Holders').click();
        cy.waitForLoad();
        cy.get('button[data-state="active"]').should('contain.text', 'Holders');
        cy.contains('Top Holders Distribution').should('be.visible');

        // Navigate to subnet 14
        cy.visit('/subnets/14');
        cy.waitForLoad();

        // Should still be on holders tab
        cy.get('button[data-state="active"]').should('contain.text', 'Holders');
        cy.contains('Top Holders Distribution', { timeout: 10000 }).should('be.visible');

        // Navigate to subnet 1
        cy.visit('/subnets/10');
        cy.waitForLoad();

        // Should still be on holders tab
        cy.get('button[data-state="active"]').should('contain.text', 'Holders');
        cy.contains('Top Holders Distribution', { timeout: 10000 }).should('be.visible');

        // Switch to transactions tab
        cy.get('button').contains('Transactions').click();
        cy.waitForLoad();
        cy.contains('Transactions').should('be.visible');

        // Navigate back to subnet 5
        cy.visit('/subnets/5');
        cy.waitForLoad();

        // Should now be on transactions tab
        cy.contains('Transactions').should('be.visible');
    });

    it('should handle invalid tab names gracefully', () => {
        // Visit with an invalid tab name in URL
        cy.visit('/subnets/5?active_tab=invalid_tab');
        cy.waitForLoad();

        // Should fall back to default tab (about for subnets)
        cy.get('button[data-state="active"]').should('contain.text', 'About');
    });

    it('should work with different tab types across subnets', () => {
        // Test with valuation tab
        cy.visit('/subnets/5');
        cy.waitForLoad();

        cy.get('button').contains('Hyperparams').click();
        cy.waitForLoad();
        cy.contains('Consensus & Weights', { timeout: 10000 }).should('be.visible');

        // Navigate to different subnet
        cy.visit('/subnets/14');
        cy.waitForLoad();

        // Should maintain hyperparams tab from localStorage without rewriting the URL
        cy.contains('Consensus & Weights', { timeout: 10000 }).should('be.visible');
        cy.url().should('not.include', 'active_tab=');

        // Test with social tab
        cy.get('button').contains('Social').click();
        cy.waitForLoad();
        cy.url().should('include', 'active_tab=social');

        // Navigate to another subnet
        cy.visit('/subnets/10');
        cy.waitForLoad();

        // Should maintain social tab from localStorage without rewriting the URL
        cy.get('button[data-state="active"]').should('contain.text', 'Social');
        cy.url().should('not.include', 'active_tab=');
    });

    it('should save tab preference to localStorage', () => {
        cy.visit('/subnets/5');
        cy.waitForLoad();

        // Switch to transactions tab
        cy.get('button').contains('Transactions').click();
        cy.waitForLoad();

        // Check that localStorage was updated
        cy.window().then(win => {
            // We need to parse the localStorage item to avoid assertion errors
            expect(JSON.parse(win.localStorage.getItem('subnet-active-tab-v0')!)).to.equal('transactions');
        });
        // Switch to volume tab
        cy.get('button').contains('Volume').click();
        cy.waitForLoad();

        // Check that localStorage was updated again
        cy.window().then(win => {
            // We need to parse the localStorage item to avoid assertion errors
            expect(JSON.parse(win.localStorage.getItem('subnet-active-tab-v0')!)).to.equal("volume");
        });
    });
});
