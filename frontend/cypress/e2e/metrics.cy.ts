describe('Metrics Page (Skip in CI)', function () {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });

    it('displays dTAO Market Overview section', () => {
        cy.visit('/metrics');
        cy.waitForLoad();

        // Test TAO price display
        cy.contains('TAO').should('be.visible');
        cy.contains('$').should('be.visible'); // Price should show dollar sign

        // Test market cap and volume
        cy.contains('1D Vol').should('be.visible');
        cy.contains('MC').should('be.visible');
        cy.contains('FDV').should('be.visible');
        cy.contains('Circ. Supply').should('be.visible');
        cy.contains('Block').should('be.visible');

        // Test dTAO Market Overview heading
        cy.contains('dTAO Market Overview').should('be.visible');

        // Test Fear & Greed Index
        cy.contains('Fear & Greed Index').should('be.visible');
        cy.contains('Greed').should('be.visible');

        // Test Sum of Alpha Prices
        cy.contains('Sum of Alpha Prices').should('be.visible');

        // Median is the health read; the sum is dominated by the top subnets.
        cy.contains('Median Alpha Price').should('be.visible');

        // Test TAO metrics sections
        cy.contains('TAO Injected vs TAO Reserves').should('be.visible');
        cy.contains('Reserves Over Injected').should('be.visible');

        // // Find "Extrapolated Root APR (Hourly)" and validate percentage
        // cy.contains('Extrapolated Root APR (Hourly)').should('be.visible');

        // // Find the percentage value after "Extrapolated Root APR (Hourly)"
        // cy.contains('Extrapolated Root APR (Hourly)')
        //     .parent()
        //     .within(() => {
        //         cy.get('*')
        //             .contains(/\d+\.\d+%/)
        //             .invoke('text')
        //             .then(text => {
        //                 // Extract percentage value
        //                 const percentageMatch = text.match(/(\d+\.\d+)%/);
        //                 expect(percentageMatch).to.not.be.null;

        //                 if (percentageMatch) {
        //                     const percentage = parseFloat(percentageMatch[1]);
        //                     expect(percentage).to.be.greaterThan(1);
        //                     expect(percentage).to.be.lessThan(40);
        //                 }
        //             });
        //     });
    });
});

describe('Metrics Page X-Axis Ticks (Skip in CI)', function () {
    beforeEach(function () {
        if (Cypress.env('CI')) {
            this.skip();
        }
    });

    it('displays proper x-axis ticks for charts with start_date=2025-02-15 and end_date=2025-12-31', () => {
        const startDate = new Date('2025-02-15');
        const endDate = new Date('2025-12-31');

        // Calculate expected date range
        const startMonth = startDate.getMonth() + 1; // getMonth() is 0-indexed
        const endMonth = endDate.getMonth() + 1;
        const monthSpan = endMonth - startMonth + 1;

        // Expected minimum number of ticks (roughly one per month, but could be more)
        const expectedMinTicks = Math.max(3, Math.min(monthSpan, 10));

        cy.visit('/metrics?start_date=2025-02-15&end_date=2025-12-31');
        cy.waitForLoad();
        cy.wait(3000); // Additional wait for charts to render

        // Target the Sum of Alpha Prices chart container
        cy.contains('Sum of Alpha Prices').should('be.visible');

        // Look for x-axis ticks in the recharts structure (using tspan elements)
        cy.get('#tao-market-overview-charts .recharts-cartesian-axis-tick-value tspan')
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
});
