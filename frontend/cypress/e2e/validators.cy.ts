describe('Validators Page', function () {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });

    it('should verify top 10 validators stake breakdown percentages add up to 100%', () => {
        cy.visit('/validators');
        cy.waitForLoad();

        cy.get('table tbody tr')
            .should('have.length.at.least', 10)
            .then($rows => {
                const top10 = $rows.slice(0, 10);

                top10.each((index, row) => {
                    const $row = Cypress.$(row);
                    const rootText = $row.find('.text-emerald-600').text();
                    const alphaText = $row.find('.text-red-600').text();

                    if (rootText && alphaText) {
                        const rootMatch = rootText.match(/Root\s+([\d.]+)%/);
                        const alphaMatch = alphaText.match(/Alpha\s+([\d.]+)%/);

                        if (rootMatch && alphaMatch) {
                            const rootPercent = parseFloat(rootMatch[1]);
                            const alphaPercent = parseFloat(alphaMatch[1]);
                            const total = rootPercent + alphaPercent;

                            expect(
                                total,
                                `Validator #${index + 1}: Root ${rootPercent}% + Alpha ${alphaPercent}% should equal 100%`
                            ).to.be.closeTo(100, 0.1);
                        }
                    }
                });
            });
    });

    it('should navigate to validator detail page when clicking on hotkey', () => {
        cy.visit('/validators');
        cy.waitForLoad();

        const hotkey = '5G3wMP3g3d775hauwmAZioYFVZYnvw6eY46wkFy8hEWD5KP3';

        cy.contains(hotkey).click();

        cy.waitForLoad();

        cy.url().should('include', `/validator/${hotkey}`);
    });

    it('should display multiple Child and Infra entries on validator detail page', () => {
        cy.visit('/validator/5E2LP6EnZ54m3wS8s1yPvD5c3xo71kQroBw7aUVK32TKeZ5u');
        cy.waitForLoad();

        cy.get('.animate-spin', { timeout: 15000 }).should('not.exist');

        cy.get('.text-red-400').filter(':contains("Child")').should('have.length.greaterThan', 1);

        cy.wait(5000);

        cy.get('.text-green-500').filter(':contains("Infra")').should('have.length.greaterThan', 1);
    });
});
