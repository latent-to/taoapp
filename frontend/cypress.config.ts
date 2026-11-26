import { defineConfig } from 'cypress';

export default defineConfig({
    e2e: {
        baseUrl: 'http://localhost:3000',
        viewportWidth: 1920,
        viewportHeight: 1080,
        // CI-specific settings
        video: false,
        screenshotOnRunFailure: true,
        setupNodeEvents(on, config) {
            // implement node event listeners here
        },
        env: {
            // Set API URL based on environment
            apiUrl: process.env.API_BASE_URL || 'http://localhost:8000',
            CI: process.env.CI || false,
        },
    },
});
