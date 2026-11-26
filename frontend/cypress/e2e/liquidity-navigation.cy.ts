describe.skip('Liquidity Tab Navigation', () => {
    it('should navigate between subnet liquidity pages and verify data', () => {
        // Visit subnet 62 liquidity tab
        cy.visit('/subnets/62?active_tab=liquidity');
        cy.waitForLoad();

        cy.wait(3000);

        cy.contains('Liquidity Distribution').should('be.visible');
        cy.contains('Total Positions:').should('be.visible');
        cy.contains('Buckets:').should('be.visible');

        cy.get('table').scrollIntoView();

        // Find the specific row with coldkey '5HHD6m...shKe' and verify its ID is 45907
        cy.contains('5HHD6m')
            .should('be.visible')
            .parents('tr')
            .within(() => {
                // Verify the ID is 45907
                cy.contains('45907').should('be.visible');
            });

        // Navigate to subnet 51 liquidity tab
        cy.visit('/subnets/51?active_tab=liquidity');
        cy.waitForLoad();

        cy.wait(3000);

        cy.get('table').scrollIntoView();

        cy.contains('Liquidity Positions').should('be.visible');
    });

    it('should navigate to portfolio page when clicking on coldkey link', () => {
        // Visit subnet 62 liquidity tab
        cy.visit('/subnets/62?active_tab=liquidity');
        cy.waitForLoad();

        cy.wait(3000);

        cy.get('table').scrollIntoView();

        // Find and click on the coldkey link '5HHD6m'
        cy.contains('a', '5HHD6m').click();
        cy.waitForLoad();

        // Verify we navigated to the correct portfolio page
        cy.url().should('include', '/portfolio/5HHD6mThFnzXe68euC3aWK4BqnGN55kwvADaJ3AV1eFTshKe');
    });

    it('should navigate to root subnet and no data should be shown', () => {
        // Visit root subnet liquidity tab
        cy.visit('/subnets/0?active_tab=liquidity');
        cy.waitForLoad();

        cy.wait(3000);
        cy.contains('User liquidity provision has not been enabled by this subnet owner').should(
            'be.visible'
        );
    });
});
