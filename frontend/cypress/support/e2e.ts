import 'cypress-real-events/support';
import './commands';

Cypress.on('uncaught:exception', err => {
    if (err.message.includes('Hydration failed') || err.message.includes('Minified React error #418')) {
        return false;
    }
});

Cypress.Commands.add('waitForLoad', () => {
    cy.get('body').should('be.visible');
    cy.wait(2000);
});

declare global {
    namespace Cypress {
        interface Chainable {
            waitForLoad(): Chainable<null>;
        }
    }
}
