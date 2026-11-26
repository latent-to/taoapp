// The UI contract below is intentionally independent of a live Subtensor websocket. Polkadot's
// WsProvider rejects with the browser Event object (not an Error) when that external socket is
// unavailable in hermetic CI. Do not suppress any typed application error.
Cypress.on('uncaught:exception', error => {
    if (error.message === 'An unknown error has occurred: [object Event]') return false;
});

describe('Bridge migration acceptance', () => {
    beforeEach(() => {
        cy.intercept('GET', '**/api/**', { statusCode: 200, body: {} });
        cy.visit('/bridge');
        cy.contains('From Bittensor', { timeout: 20_000 }).should('be.visible');
    });

    it('preserves the TAO bridge route and reverses the source network deterministically', () => {
        cy.contains('From Bittensor')
            .parent()
            .parent()
            .parent()
            .find('input[type="number"]')
            .type('1.25');
        cy.contains('To Bittensor (EVM)').should('be.visible');

        cy.contains('From Bittensor')
            .parents('.space-y-4')
            .first()
            .find('button.rounded-full')
            .click();

        cy.contains('From Bittensor (EVM)').should('be.visible');
        cy.contains('To Bittensor (Substrate)').should('be.visible');
        cy.contains('To Bittensor (Substrate)')
            .parent()
            .parent()
            .parent()
            .find('input[type="number"]')
            .should('have.value', '1.25');
    });

    it('blocks cross-chain routing behind the signed disclaimer and connected EVM wallet', () => {
        cy.contains('[role="tab"]', 'Bridge').click();

        cy.get('[role="dialog"]')
            .should('be.visible')
            .within(() => {
                cy.contains('Bridge Disclaimer').should('be.visible');
                cy.contains('Please connect your EVM wallet to continue.').should('be.visible');
                cy.contains('button', 'Sign & Accept').should('be.disabled');
                cy.contains('button', 'Cancel').click();
            });
        cy.contains('[role="tab"]', 'TAO EVM').should('have.attr', 'data-state', 'active');
    });
});
