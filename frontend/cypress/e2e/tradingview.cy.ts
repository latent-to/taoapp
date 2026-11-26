describe('Charts Page', () => {
    it('loads the charts page and verifies the default chart is TAO/USDT', () => {
        // The live embed injects scripts and stylesheets from TradingView that
        // can prevent window.load from firing within Cypress's pageLoadTimeout.
        cy.intercept('https://*.tradingview.com/**', { statusCode: 204, body: '' });
        cy.intercept('https://s3.tradingview.com/**', { statusCode: 204, body: '' });
        cy.intercept('https://s3.tradingview.com/tv.js', {
            statusCode: 200,
            headers: { 'content-type': 'application/javascript' },
            body: 'window.TradingView={widget:function Widget(){this.remove=function(){}}};',
        });

        cy.visit('/charts');
        cy.waitForLoad();

        cy.get('#tv_standard_MEXC_TAOUSDT').should('be.visible');
        cy.get('button[role="combobox"]').should('contain.text', 'TAO/USDT');
    });
});
