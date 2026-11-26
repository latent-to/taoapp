// Both tests only read the loaded page, so share a single visit: in CI the
// second visit to /tokenomics intermittently never finishes loading data,
// which has repeatedly failed the second test regardless of its assertions.
describe('Tokenomics Page', { testIsolation: false }, () => {
    before(() => {
        // Clear localStorage to ensure clean state
        cy.clearLocalStorage();

        // Visit the page once and wait for data to load. The loading skeleton
        // echoes labels like "Total Issuance", so gate on "Max Supply", which
        // only renders once the data-loaded branch is shown.
        cy.visit('/tokenomics');
        cy.waitForLoad();
        cy.contains('Max Supply', { timeout: 30000 }).should('be.visible');
    });

    it('should validate all tokenomics metrics and UI elements', () => {
        // Verify all key metrics are present and visible
        cy.contains('Tokenomics').should('be.visible');
        cy.contains('Total Issuance').should('be.visible');
        cy.contains('Max Supply').should('be.visible');
        cy.contains('Staking Ratio').should('be.visible');
        cy.contains('Issuance Progress').should('be.visible');
        cy.contains('Block Emission').should('be.visible');

        // Verify pie chart is present (check for SVG container)
        cy.get('.recharts-surface').should('exist');

        // Verify center label shows "21M TAO"
        cy.contains('21M TAO').should('be.visible');

        // Verify pie chart slices exist
        cy.get('.recharts-pie-sector').should('have.length.at.least', 3);
    });

    it('should validate halving countdown and metric values', () => {
        // Check if halving countdown exists (it only shows if daysUntilHalving > 0)
        cy.get('body').then($body => {
            if ($body.text().includes('Days Until Halving')) {
                // Find the countdown container
                cy.contains('Days Until Halving').should('be.visible');

                // Verify countdown displays positive values
                cy.get('body').then($body => {
                    const bodyText = $body.text();

                    // Check for days pattern (e.g., "123 days")
                    const daysMatch = bodyText.match(/(\d+)\s*days?/i);
                    if (daysMatch) {
                        const days = parseInt(daysMatch[1]);
                        expect(days, 'Days should be greater than or equal to 0').to.be.at.least(0);
                    }

                    // Check for hours pattern (e.g., "23h", "23 hours")
                    const hoursMatch = bodyText.match(/(\d+)\s*h(?:ours?)?/i);
                    if (hoursMatch) {
                        const hours = parseInt(hoursMatch[1]);
                        expect(hours, 'Hours should be greater than or equal to 0').to.be.at.least(
                            0
                        );
                    }

                    // Check for minutes pattern (e.g., "45m", "45 minutes")
                    const minutesMatch = bodyText.match(/(\d+)\s*m(?:inutes?)?/i);
                    if (minutesMatch) {
                        const minutes = parseInt(minutesMatch[1]);
                        expect(
                            minutes,
                            'Minutes should be greater than or equal to 0'
                        ).to.be.at.least(0);
                    }

                    // Check for seconds pattern (e.g., "30s", "30 seconds")
                    const secondsMatch = bodyText.match(/(\d+)\s*s(?:econds?)?/i);
                    if (secondsMatch) {
                        const seconds = parseInt(secondsMatch[1]);
                        expect(
                            seconds,
                            'Seconds should be greater than or equal to 0'
                        ).to.be.at.least(0);
                    }
                });
            } else {
                cy.log('Halving countdown not displayed - may be at or past halving point');
            }
        });

        // Validate Issuance Progress > 48.13%
        cy.contains('Issuance Progress')
            .parent()
            .within(() => {
                cy.get('*')
                    .contains(/%/)
                    .invoke('text')
                    .then(text => {
                        const percentageMatch = text.match(/(\d+\.\d+)%/);
                        expect(percentageMatch, 'Should find percentage value').to.not.be.null;

                        if (percentageMatch) {
                            const percentage = parseFloat(percentageMatch[1]);
                            expect(
                                percentage,
                                'Issuance Progress should be greater than 48.12%'
                            ).to.be.greaterThan(48.12);
                        }
                    });
            });

        // Validate Staking Ratio > 0%
        cy.contains('Staking Ratio')
            .parent()
            .within(() => {
                cy.get('*')
                    .contains(/%/)
                    .invoke('text')
                    .then(text => {
                        const percentageMatch = text.match(/(\d+\.\d+)%/);
                        expect(percentageMatch, 'Should find percentage value').to.not.be.null;

                        if (percentageMatch) {
                            const percentage = parseFloat(percentageMatch[1]);
                            expect(
                                percentage,
                                'Staking Ratio should be greater than 0%'
                            ).to.be.greaterThan(0);
                        }
                    });
            });

        // Validate Block Emission is a valid halving value
        cy.contains('Block Emission')
            .parent()
            .within(() => {
                cy.get('*')
                    .contains(/TAO/)
                    .invoke('text')
                    .then(text => {
                        const taoMatch = text.match(/(\d+\.?\d*)\s*TAO/);
                        expect(taoMatch, 'Should find TAO value').to.not.be.null;

                        if (taoMatch) {
                            const taoValue = parseFloat(taoMatch[1]);
                            const validValues = [1, 0.5, 0.25, 0.125, 0.0625, 0.03125];
                            const isValidValue = validValues.some(
                                valid => Math.abs(taoValue - valid) < 0.001
                            );

                            expect(
                                isValidValue,
                                `Block Emission ${taoValue} TAO should be a valid halving value`
                            ).to.be.true;
                        }
                    });
            });
    });
});
