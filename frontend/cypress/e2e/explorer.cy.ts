describe('Explorer Page', () => {
    it('loads the explorer page and displays the subnet screener table', () => {
        cy.visit('/explorer');
        cy.waitForLoad();
        cy.get('table').should('exist');
        cy.get('th').contains('Price').should('be.visible');
        cy.get('th').contains('Name').should('be.visible');
        cy.get('th').contains('1D%').should('be.visible');
    });

    it('is the table sorted by price descending', () => {
        cy.visit('/explorer');
        cy.waitForLoad();
        cy.get('table tbody tr:first-child td')
            .eq(2)
            .invoke('text')
            .then(firstPriceText => {
                const firstPrice = parseFloat(firstPriceText.replace(/[$,]/g, ''));
                if (isNaN(firstPrice)) return;
                cy.get('table tbody tr:nth-child(2) td')
                    .eq(2)
                    .invoke('text')
                    .then(secondPriceText => {
                        const secondPrice = parseFloat(secondPriceText.replace(/[$,]/g, ''));
                        if (isNaN(secondPrice)) return;
                        expect(firstPrice).to.be.gte(secondPrice);
                    });
            });
    });

    it('sorts the table by FDV descending after clicking TAO button', () => {
        cy.visit('/explorer');
        cy.waitForLoad();
        cy.get('th').contains('FDV').click();
        cy.wait(500); // Wait for first sort to apply
        cy.get('th').contains('FDV').click();
        cy.wait(1000); // Wait for second sort (descending) to apply

        cy.get('th').then(headers => {
            const headerTexts = Array.from(headers).map(header => header.textContent);
            const fdvIndex = headerTexts.findIndex(text => text?.includes('FDV'));

            if (fdvIndex !== -1) {
                cy.get(`table tbody tr:first-child td:nth-child(${fdvIndex + 1})`)
                    .invoke('text')
                    .then(firstFdvText => {
                        const firstFdv = parseFloat(firstFdvText.replace(/[$,]/g, ''));
                        expect(
                            firstFdv,
                            'First FDV value should be greater than 0'
                        ).to.be.greaterThan(0);

                        cy.get(`table tbody tr:nth-child(2) td:nth-child(${fdvIndex + 1})`)
                            .invoke('text')
                            .then(secondFdvText => {
                                const secondFdv = parseFloat(secondFdvText.replace(/[$,]/g, ''));
                                expect(
                                    secondFdv,
                                    'Second FDV value should be greater than 0'
                                ).to.be.greaterThan(0);
                                expect(
                                    firstFdv,
                                    'FDV should be sorted in descending order'
                                ).to.be.gte(secondFdv);
                            });
                    });
            }
        });
    });

    it('sorts the table by Emission pct descending after clicking TAO button', () => {
        cy.visit('/explorer');
        cy.waitForLoad();
        cy.get('th').contains('Emission').click();
        cy.wait(500); // Wait for first sort to apply
        cy.get('th').contains('Emission').click();
        cy.wait(1000); // Wait for second sort (descending) to apply

        cy.get('th').then(headers => {
            const headerTexts = Array.from(headers).map(header => header.textContent);
            const emissionIndex = headerTexts.findIndex(text => text?.includes('Emission'));

            if (emissionIndex !== -1) {
                cy.get(`table tbody tr:first-child td:nth-child(${emissionIndex + 1})`)
                    .invoke('text')
                    .then(firstEmissionText => {
                        const firstEmission = parseFloat(firstEmissionText.replace(/[%,]/g, ''));
                        expect(
                            firstEmission,
                            'First Emission value should be greater than 0'
                        ).to.be.greaterThan(0);

                        cy.get(`table tbody tr:nth-child(2) td:nth-child(${emissionIndex + 1})`)
                            .invoke('text')
                            .then(secondEmissionText => {
                                const secondEmission = parseFloat(
                                    secondEmissionText.replace(/[%,]/g, '')
                                );
                                expect(
                                    secondEmission,
                                    'Second Emission value should be greater than 0'
                                ).to.be.greaterThan(0);
                                expect(
                                    firstEmission,
                                    'Emission should be sorted in descending order'
                                ).to.be.gte(secondEmission);
                            });
                    });
            }
        });
    });

    it('sorts the table by TAO Liq. descending after clicking TAO button', () => {
        cy.visit('/explorer');
        cy.waitForLoad();
        cy.get('th').contains('TAO Liq.').click();
        cy.wait(3000); // Wait for first sort to apply
        cy.get('th').contains('TAO Liq.').click();
        cy.wait(1000); // Wait for second sort (descending) to apply

        cy.get('th').then(headers => {
            const headerTexts = Array.from(headers).map(header => header.textContent);
            const taoLiqIndex = headerTexts.findIndex(text => text?.includes('TAO Liq.'));

            if (taoLiqIndex !== -1) {
                cy.get(`table tbody tr:first-child td:nth-child(${taoLiqIndex + 1})`)
                    .invoke('text')
                    .then(firstTaoLiqText => {
                        const firstTaoLiq = parseFloat(firstTaoLiqText.replace(/[$,]/g, ''));
                        expect(
                            firstTaoLiq,
                            'First TAO Liq. value should be greater than 0'
                        ).to.be.greaterThan(0);

                        cy.get(`table tbody tr:nth-child(2) td:nth-child(${taoLiqIndex + 1})`)
                            .invoke('text')
                            .then(secondTaoLiqText => {
                                const secondTaoLiq = parseFloat(
                                    secondTaoLiqText.replace(/[$,]/g, '')
                                );
                                expect(
                                    secondTaoLiq,
                                    'Second TAO Liq. value should be greater than 0'
                                ).to.be.greaterThan(0);
                                expect(
                                    firstTaoLiq,
                                    'TAO Liq. should be sorted in descending order'
                                ).to.be.gte(secondTaoLiq);
                            });
                    });
            }
        });
    });
});
