describe('Hyperparams Tab (Skip in CI)', function () {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });

    const randomNetuids = Array.from({ length: 5 }, () => Math.floor(Math.random() * 128) + 1);

    randomNetuids.forEach(netuid => {
        it(`should verify hyperparams for subnet ${netuid}`, () => {
            cy.visit(`/subnets/${netuid}?active_tab=hyperparams`);
            cy.waitForLoad();

            cy.contains('Commit Reveal').scrollIntoView();

            cy.contains('Consensus & Weights').should('exist');
            cy.contains('Alpha & Consensus Mechanism').should('exist');
            cy.contains('Registration & Difficulty').should('exist');
            cy.contains('Network Features').should('exist');
            cy.contains('Liquidity & Advanced Features').should('exist');

            cy.get('.bg-card.rounded-lg.border.p-3').should('have.length', 32);

            cy.contains('h3', 'Kappa')
                .parent()
                .parent()
                .within(() => {
                    cy.get('.text-foreground.text-lg')
                        .invoke('text')
                        .then(text => {
                            const kappaValue = parseFloat(text.trim());
                            expect(kappaValue).to.be.at.least(0);
                            expect(kappaValue).to.be.at.most(1);
                        });
                });

            cy.contains('h3', 'Tempo')
                .parent()
                .parent()
                .within(() => {
                    cy.get('.text-foreground.text-lg')
                        .invoke('text')
                        .then(text => {
                            const tempoValue = parseFloat(text.trim());
                            expect(tempoValue).to.be.greaterThan(0);
                        });
                });
        });
    });
});
