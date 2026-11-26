describe('Social Analytics Tab', function () {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });

    it('should load the social analytics tab and verify content', () => {
        cy.visit('/subnets/5?active_tab=social');
        cy.waitForLoad();

        cy.get('h2, h3').contains('Subnet 5:').should('be.visible');
        cy.get('button').contains('Social').should('be.visible');

        cy.contains('Daily Summaries').should('be.visible');
        cy.contains('AI summary').should('be.visible');
    });

    it('should display daily digests newest day first', () => {
        cy.visit('/subnets/5?active_tab=social');
        cy.waitForLoad();

        cy.get('[data-testid="digest-item"]')
            .should('have.length.at.least', 1)
            .then($items => {
                const days = $items.toArray().map(item => item.getAttribute('data-day') ?? '');
                days.forEach(day => expect(day).to.match(/^\d{4}-\d{2}-\d{2}$/));
                expect(days).to.deep.equal([...days].sort().reverse());
            });
    });

    it('should show a day and either a summary or no discussion for each digest', () => {
        cy.visit('/subnets/5?active_tab=social');
        cy.waitForLoad();

        cy.get('[data-testid="digest-item"]')
            .should('have.length.at.least', 1)
            .each($item => {
                cy.wrap($item).within(() => {
                    cy.contains(/[A-Z][a-z]{2} \d{1,2}/).should('exist');
                });
                const text = $item.text();
                if (text.includes('No discussion')) return;
                // A summarized day has points, each with at least one Discord source link.
                cy.wrap($item)
                    .find('li')
                    .should('have.length.at.least', 1)
                    .each($point => {
                        cy.wrap($point)
                            .find('a[href^="https://discord.com/channels/"]')
                            .should('have.length.at.least', 1);
                    });
            });
    });

    it('should display Discord feedback link', () => {
        cy.visit('/subnets/5?active_tab=social');
        cy.waitForLoad();

        cy.contains('Beta Feature').scrollIntoView();

        cy.contains('Beta Feature').should('be.visible');
        cy.contains('Share feedback on Discord').should('be.visible');
        cy.get('a[href*="discord.gg"]').should('exist');
    });
});
