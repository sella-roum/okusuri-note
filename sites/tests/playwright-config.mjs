import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const outputDir = fileURLToPath(new URL('../test-results/', import.meta.url));

export default defineConfig({
    testDir: '.',
    testMatch: ['playwright-browser.spec.mjs', 'playwright-ux.spec.mjs'],
    timeout: 90000,
    expect: { timeout: 15000 },
    forbidOnly: true,
    retries: 0,
    workers: 1,
    fullyParallel: false,
    outputDir,
    reporter: [
        ['list'],
        ['json', { outputFile: fileURLToPath(new URL('../test-results/results.json', import.meta.url)) }]
    ],
    use: {
        timezoneId: 'Asia/Tokyo',
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure'
    },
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
