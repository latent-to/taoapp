describe('Compare Subnets Page Interface', () => {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });
    it('should display all required UI elements for subnet comparison', () => {
        cy.visit('/compare');
        cy.waitForLoad();

        // Test main heading
        cy.contains('Compare Subnets').should('be.visible');

        // Test subnet selection elements
        cy.contains('Selected Subnets').should('be.visible');
        cy.contains('Add Subnet').should('be.visible');
        cy.contains('Watchlist').should('be.visible');

        // Test date selection elements
        cy.contains('Start').should('be.visible');
        cy.contains('End').should('be.visible');
        cy.contains('Update').should('be.visible');

        // Test chart sections
        cy.contains('Price').should('be.visible');
        cy.contains('Alpha Reserves').should('be.visible');
        cy.contains('TAO Reserves').should('be.visible');
        cy.contains('Price % Change').should('be.visible');
        cy.contains('Alpha In Emission').should('be.visible');
        cy.contains('TAO In Emission').should('be.visible');
    });

    it('should add 4 additional subnets and display 6 lines per chart after update (Skip in CI)', function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
        cy.visit('/compare');
        cy.waitForLoad();

        // Wait for initial load and ensure we have some default subnets
        cy.contains('Selected Subnets').should('be.visible');

        // Click "Add Subnet" button to open dropdown
        cy.contains('Add Subnet').click();

        // Wait for dropdown menu content to appear and verify it's visible
        cy.get('[data-radix-popper-content-wrapper]').should('be.visible');

        // Click on 4 subnets from the dropdown menu
        cy.get('[role="menuitem"]').then($menuItems => {
            const numToSelect = Math.min(4, $menuItems.length);
            for (let i = 0; i < numToSelect; i++) {
                cy.wrap($menuItems.eq(i)).click();
                // Small wait to ensure the subnet is added before selecting the next one
                cy.wait(200);
            }
        });

        // Close the dropdown by clicking outside or pressing escape
        cy.get('body').click(0, 0);

        // Verify we now have more selected subnets (should be 6 total: 2 default + 4 added)
        cy.contains('Selected Subnets (6/6)').should('be.visible');

        cy.waitForLoad();

        // Click "Update" button
        cy.get('button').contains('Update', { timeout: 10000 }).click();

        cy.wait(10000);

        // Verify that each chart has 6 lines (one for each subnet)
        const chartTitles = [
            'Price',
            'Alpha Reserves',
            'TAO Reserves',
            'Price % Change',
            'Alpha In Emission',
            'TAO In Emission',
        ];

        chartTitles.forEach(chartTitle => {
            cy.contains(chartTitle).should('be.visible');

            // there should be 36 lines (6 lines per chart)
            cy.get('.recharts-line-curve').should('have.length', 36);
        });
    });
});

describe('Compare Subnets Page Chart X-Axis Validation', () => {
    it('should display proper x-axis ticks for charts with start_date=2025-02-15 (Skip in CI)', function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
        const startDate = new Date('2025-02-15');
        const endDate = new Date('2025-12-31');

        // Calculate expected date range
        const startMonth = startDate.getMonth() + 1; // getMonth() is 0-indexed
        const endMonth = endDate.getMonth() + 1;
        const monthSpan = endMonth - startMonth + 1;

        // Expected minimum number of ticks (roughly one per month, but could be more)
        const expectedMinTicks = Math.max(3, Math.min(monthSpan, 10));

        cy.visit('/compare?start_date=2025-02-15&end_date=2025-12-31');
        cy.wait(7500);
        cy.waitForLoad();

        // Target the Price chart container
        cy.contains('Price').should('be.visible');

        // Look for x-axis ticks in the recharts structure (using tspan elements)
        cy.get('.recharts-cartesian-axis-tick-value tspan')
            .should('have.length.at.least', 6)
            .then($ticks => {
                const allTickTexts = Array.from($ticks)
                    .map(tick => tick.textContent)
                    .filter((text): text is string => text !== null);

                // Filter to only get M/D format ticks (excluding things like "25" which might be from other charts)
                const tickTexts = allTickTexts.filter(text => text.includes('/'));

                // Ensure we have some M/D format ticks
                expect(tickTexts.length).to.be.at.least(expectedMinTicks);

                // Verify each tick follows the M/D format (e.g., "3/4", "4/7", "5/11")
                tickTexts.forEach(text => {
                    expect(text).to.match(/^\d{1,2}\/\d{1,2}$/);
                });

                // Check that we have ticks spanning multiple months for the date range
                const months = new Set(tickTexts.map(text => text.split('/')[0]));
                expect(months.size).to.be.at.least(2); // At least 2 different months

                // Log the ticks for debugging
                cy.log('X-axis ticks found:', tickTexts.join(', '));
                cy.log(`Expected range: ${startMonth} to ${endMonth} (${monthSpan} months)`);

                // Verify we have a reasonable spread of dates based on current date
                const monthNumbers = Array.from(months)
                    .map(m => parseInt(m))
                    .sort();
                expect(monthNumbers[0]).to.be.at.least(startMonth); // Should start at or after February
                expect(monthNumbers[monthNumbers.length - 1]).to.be.at.most(endMonth); // Should not go beyond current month

                // If the date range spans multiple months, ensure we see multiple months
                if (monthSpan > 1) {
                    expect(monthNumbers[monthNumbers.length - 1]).to.be.greaterThan(startMonth);
                }
            });
    });

    it('should display proper x-axis ticks across all 6 chart types', () => {
        cy.visit('/compare?start_date=2025-02-15');
        cy.waitForLoad();
        cy.wait(3000); // Additional wait for charts to render

        // Test that multiple charts have proper x-axis ticks
        const chartTitles = [
            'Price',
            'Alpha Reserves',
            'TAO Reserves',
            'Price % Change',
            'Alpha In Emission',
            'TAO In Emission',
        ];

        chartTitles.forEach(chartTitle => {
            cy.contains(chartTitle).should('be.visible');
        });

        // Verify that we have multiple charts with tick marks
        cy.get('.recharts-cartesian-axis-tick-value tspan')
            .should('have.length.at.least', 18) // At least 3 ticks per chart × 6 charts
            .then($ticks => {
                const allTickTexts = Array.from($ticks)
                    .map(tick => tick.textContent)
                    .filter((text): text is string => text !== null);

                // Filter to only get M/D format ticks
                const tickTexts = allTickTexts.filter(text => text.includes('/'));

                // Should have ticks across multiple charts
                expect(tickTexts.length).to.be.at.least(18);

                // Log for debugging
                cy.log(`Total M/D format ticks found across all charts: ${tickTexts.length}`);
            });
    });
});
