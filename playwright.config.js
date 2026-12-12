const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
    testDir: './tests',
    testMatch: 'browser.spec.js',
    timeout: 90000,
    fullyParallel: true,
    workers: process.env.CI ? 2 : 2,
    retries: 0,
    forbidOnly: true,
    reporter: [
        ['list'],
        ['html', { open: 'never' }],
        ['json', { outputFile: process.env.PW_REPORT_PATH || 'test-results/results.json' }]
    ],
    use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', timezoneId: 'Asia/Tokyo' },
    projects: ['chromium', 'firefox', 'webkit'].map((name) => ({
        name,
        use: {
            browserName: name,
            ...(name === 'chromium' && process.env.CHROMIUM_PATH
                ? { launchOptions: { executablePath: process.env.CHROMIUM_PATH } }
                : {})
        }
    }))
});
