describe('Pareto Page', () => {
    it('loads the pareto page and displays the main chart', () => {
        cy.visit('/pareto');
        cy.waitForLoad();

        // Test page title/heading
        cy.contains('Pareto').should('be.visible');

        cy.contains('Emission %').should('be.visible');
        cy.contains('24H Price Change').should('be.visible');
        cy.contains('7D Price Change').should('be.visible');
    });
});
