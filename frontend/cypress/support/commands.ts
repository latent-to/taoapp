import 'cypress-real-events/support';

Cypress.on('uncaught:exception', err => {
    if (err.message.includes('Hydration failed')) {
        return false;
    }
});

Cypress.Commands.add('waitForLoad', () => {
    cy.get('body').should('be.visible');
    cy.wait(1000); // Wait for animations or async loads
});
