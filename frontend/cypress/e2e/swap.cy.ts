describe('Load Swap Page', () => {
    it('should load the swap page with necessary buttons', () => {
        // Visit the page
        cy.visit('/subnets/14?active_tab=orders');
        cy.waitForLoad();
        cy.get('h2, h3').contains('Subnet 14:').should('be.visible');

        cy.get('button').contains('Trade').should('be.visible');
        cy.get('button').contains('Orders').should('be.visible');
        cy.get('button').contains('Metagraph').should('be.visible');
        cy.get('button').contains('Holders').should('be.visible');
        cy.get('button').contains('Transactions').should('be.visible');
        cy.get('button').contains('Volume').should('be.visible');
    });
});
