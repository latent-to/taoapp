Cypress.on('uncaught:exception', err => {
    if (
        err.message.includes('Invalid or unexpected token') ||
        err.message.includes('Hydration failed')
    ) {
        return false;
    }
    return true;
});

describe('Portfolio Coldkey Selection', () => {
    const testColdkey = '5C5MthRcK2Nmb9hktZJbgjeaVXWjkJkbquUMveyfdXP9oz47';
    const secondTestColdkey = '5EuVfZ9jn3Wgk6xmctp9TonJ9x7RctLkoJ678uWDLUYW1wsC';
    const shortColdkey = '5C5Mth...oz47';
    const secondShortColdkey = '5EuVfZ...1wsC';

    // Helper to wait for loading to complete
    const waitForLoading = () => {
        cy.get('body').then($body => {
            if ($body.text().includes('Loading')) {
                cy.contains('Loading', { timeout: 25000 }).should('not.exist');
            }
        });
    };

    beforeEach(() => {
        // Clear storage for clean state
        cy.clearLocalStorage();
        cy.window().then(win => {
            win.sessionStorage.clear();
        });
    });

    describe('URL Synchronization', () => {
        it('should update URL immediately when coldkey is selected and have no query parameters (Skip in CI)', function () {
            if (Cypress.env('CI')) {
                this.skip();
            }
            cy.visit('/portfolio');
            cy.waitForLoad();
            cy.wait(2000);
            waitForLoading();

            // Enter coldkey and submit
            cy.get('input[placeholder="Search wallet by address (48 characters)"]').type(testColdkey, { force: true });
            cy.get('button').contains('Search').click();
            cy.wait(500);

            // Wait for loading to complete
            cy.wait(2000);
            waitForLoading();

            // URL should update
            cy.url({ timeout: 5000 }).should('include', `/portfolio/${testColdkey}`);
            cy.url().should('not.include', '?coldkey=');
        });

        it('should maintain URL structure when switching between coldkeys', () => {
            // Start with first coldkey
            cy.visit(`/portfolio/${testColdkey}`);
            cy.waitForLoad();
            cy.wait(2000);
            waitForLoading();

            // Verify first coldkey URL
            cy.url().should('eq', `${Cypress.config().baseUrl}/portfolio/${testColdkey}`);

            // Switch to second coldkey
            cy.get('button').contains(shortColdkey).click({ force: true });
            cy.wait(500);
            cy.get('[role="menuitem"]').contains('Search by address').click();
            cy.wait(500);
            cy.get('input[placeholder="Enter 48-character coldkey"]')
                .clear({ force: true })
                .type(secondTestColdkey, { force: true });
            cy.get('#inline-wallet-selector-search-button').click();

            // Wait for loading to complete
            cy.wait(2000);
            waitForLoading();

            // Verify second coldkey URL
            cy.url({ timeout: 5000 }).should('include', `/portfolio/${secondTestColdkey}`);
            cy.url().should('not.include', testColdkey);
        });
    });

    describe('Custom Input Validation', () => {
        it('should disable search button when input is not 48 characters', () => {
            cy.visit(`/portfolio/${testColdkey}`);
            cy.waitForLoad();

            // Open custom input
            cy.get('button').contains(shortColdkey).click({ force: true });
            cy.wait(500);
            cy.get('[role="menuitem"]').contains('Search by address').click();
            cy.wait(500);

            // Enter invalid length
            cy.get('input[placeholder="Enter 48-character coldkey"]').clear({ force: true }).type('invalid', { force: true });

            // Search button should be disabled
            cy.get('#inline-wallet-selector-search-button').should('be.disabled');
        });

        it('should enable search button when input is exactly 48 characters', () => {
            cy.visit(`/portfolio/${testColdkey}`);
            cy.waitForLoad();

            // Open custom input
            cy.get('button').contains(shortColdkey).click({ force: true });
            cy.wait(500);
            cy.get('[role="menuitem"]').contains('Search by address').click();
            cy.wait(500);

            // Enter valid coldkey
            cy.get('input[placeholder="Enter 48-character coldkey"]').clear({ force: true }).type(testColdkey, { force: true });

            // Search button should be enabled
            cy.get('#inline-wallet-selector-search-button').should('not.be.disabled');
        });
    });

    describe('Edge Cases', () => {
        it('should close custom input form when cancel button is clicked', () => {
            cy.visit(`/portfolio/${testColdkey}`);
            cy.waitForLoad();

            // Open custom input
            cy.get('button').contains(shortColdkey).click({ force: true });
            cy.wait(500);
            cy.get('[role="menuitem"]').contains('Search by address').click();
            cy.wait(500);

            // Verify custom input form is visible
            cy.get('input[placeholder="Enter 48-character coldkey"]').should('be.visible');
            // Verify wallet selector button is not visible
            cy.get('#inline-wallet-selector-button').should('not.exist');

            // Click cancel button (it's the last button in the form, after Search)
            cy.get('#inline-wallet-selector-search-button')
                .parent()
                .find('button')
                .last()
                .click({ force: true });

            // Custom input should be hidden
            cy.get('input[placeholder="Enter 48-character coldkey"]').should('not.exist');
            // Dropdown button should be visible again
            cy.get('#inline-wallet-selector-button').should('be.visible');

        });

        it('should handle empty portfolio page without errors', () => {
            cy.visit('/portfolio');
            cy.waitForLoad();

            // Should display without errors
            cy.get('body').should('be.visible');
            cy.get('input[placeholder="Search wallet by address (48 characters)"]').should('be.visible');
            cy.get('button').contains('Search').should('be.visible');

            // Title should be generic
            cy.title().should('eq', 'Portfolio | TAOApp | Your Gateway to Bittensor');
        });
    });
});
