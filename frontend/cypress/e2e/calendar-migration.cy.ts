describe('DayPicker migration', () => {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });
    it('updates the Map start-date filter with keyboard focus and month navigation', () => {
        cy.clock(new Date(2026, 7, 13, 12).getTime(), ['Date']);
        cy.visit('/map');

        cy.contains('label', 'Start Date').parent().as('startDatePicker');
        cy.get('@startDatePicker').find('button').click();

        cy.focused().should('have.attr', 'aria-label').and('contain', 'August');
        cy.get('button[aria-label="Go to the Previous Month"]').click();
        cy.contains('July 2026').should('be.visible');
        cy.get('button[aria-label="Go to the Next Month"]').click();
        cy.contains('August 2026').should('be.visible');
        cy.get('button[aria-label="Go to the Previous Month"]').click();

        cy.get('button[aria-label*="July 29th, 2026"]').click();
        cy.get('@startDatePicker').find('button').should('contain', 'Jul 29');
    });
});
