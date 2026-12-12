const { test } = require('@playwright/test');
const s = require('./browser-scenarios');
test('safe spacing, refresh focus and import controls @browser', async ({ browser }) =>
    s.safeActions(browser));
test('UI smoke @browser', async ({ browser }) => s.smoke(browser));
test('explicit allocation and PRN @browser', async ({ browser }) => s.quality(browser));
for (const width of [320, 390, 768, 1280])
    for (const theme of ['light', 'dark'])
        test(`responsive ${width} ${theme} @browser`, async ({ browser }) =>
            s.responsive(browser, width, theme));
test('real Core and Code full flow + fault recovery @browser', async ({ browser }) =>
    s.integration(browser));
test('normal QR images @qr', async ({ browser }) => s.qr(browser));
test('structured append images @qr', async ({ browser }) => s.structuredAppend(browser));
for (const theme of ['light', 'dark'])
    test(`axe ${theme} @a11y`, async ({ browser }) => s.accessibility(browser, theme));
test('rendering performance @performance', async ({ browser }) => s.benchmark(browser));
const generated = require('./generate-qr-fixtures').output;
test('generated normal QR images @qr', async ({ browser }) => s.qr(browser, generated));
test('generated structured append images @qr', async ({ browser }) =>
    s.structuredAppend(browser, generated));

test('stale inventory adjustment @browser', async ({ browser }) => s.staleAdjustment(browser));
test('initial load retry @browser', async ({ browser }) => s.initialRetry(browser));
test('QR image import through inventory @qr', async ({ browser }) => s.qrImport(browser));
test('access revocation denies saves and downloads @browser', async ({ browser }) =>
    s.accessRevocation(browser));
test('access revocation ignores late response @browser', async ({ browser }) =>
    s.accessLateResponse(browser));
test('access recovery confirms committed operation after reload @browser', async ({ browser }) =>
    s.accessRecovery(browser));
