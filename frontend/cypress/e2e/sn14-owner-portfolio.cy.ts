describe('Portfolio Page with Coldkey', () => {
    it.skip('loads the portfolio page for a specific coldkey and displays wallet details', () => {
        // Visit the portfolio page with the specified coldkey
        cy.visit('/portfolio/5CKhH8nKAhXLmqxwaXzFtVFgxqwwnyckXG8qLpmGtzVJH9Ri');

        // Wait for page to load completely
        cy.waitForLoad();
        cy.wait(5000); // Extra wait for dynamic content

        // Test 1: 'Wallet' title should be there (h2 or h3)
        cy.get('#inline-wallet-selector-button').should('be.visible');

        // Test 2: Check for the coldkey display
        cy.contains('5CKhH8...H9Ri').should('be.visible');

        // Test 3: "Positions" section should exist (might be h2, h3, or other heading)
        cy.contains('Positions').should('be.visible');

        // Test 4: Table should exist
        cy.get('table').should('exist');

        // Test 5: "Positions" table should have at least 1 row
        cy.get('table tbody tr').should('have.length.at.least', 1);
    });
});
