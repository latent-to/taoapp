describe('Load Swap Page', function () {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });

    it('should load the swap page with necessary buttons', () => {
        // Visit the page
        cy.visit('/subnets/14?active_tab=orders');
        cy.waitForLoad();

        cy.get('button').contains('Orders').click();

        cy.contains('TWAP Orders').should('be.visible');

        cy.get('button').contains('About').click();
        cy.waitForLoad();

        cy.contains('Subnet Info').should('be.visible');

        cy.get('button').contains('Social').click();
        cy.waitForLoad();

        cy.contains('Daily Summaries').should('be.visible');

        cy.get('button').contains('Metagraph').click();

        // Verify metagraph content is visible
        cy.get('[data-testid="metagraph-table-row"]').should('be.visible');

        cy.get('button').contains('Holders').click();
        cy.waitForLoad();

        cy.contains('Top Holders Distribution').should('be.visible');
        cy.contains('Identity Distribution by Alphas').should('be.visible');

        cy.get('button').contains('Transactions').click();
        cy.waitForLoad();

        cy.contains('Transactions').should('be.visible');

        cy.get('button').contains('Volume').click();
        cy.waitForLoad();

        cy.contains('Total Trading Volume (TAO)').should('be.visible');
        cy.contains('Trading Volume (TAO)').should('be.visible');
        cy.contains('Net Trading Volume (TAO)').should('be.visible');
    });
});
