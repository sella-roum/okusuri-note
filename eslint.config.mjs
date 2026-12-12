import globals from 'globals';
const readOnly = (names) => Object.fromEntries(names.split(' ').map((name) => [name, 'readonly']));
const rules = {
    'no-undef': 'error',
    'no-unreachable': 'error',
    'no-dupe-keys': 'error',
    'no-duplicate-case': 'error',
    'no-constant-condition': ['error', { checkLoops: false }],
    'no-unsafe-finally': 'error',
    'no-invalid-regexp': 'error',
    'no-sparse-arrays': 'error',
    'no-self-assign': 'error',
    eqeqeq: ['error', 'always', { null: 'ignore' }]
};
export default [
    { ignores: ['node_modules/**', 'reports/**'] },
    {
        files: [
            'src/Core.js',
            'src/Code.js',
            'tests/**/*.js',
            'scripts/**/*.js',
            'playwright.config.js'
        ],
        languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: globals.node },
        rules
    },
    {
        files: ['tests/browser-scenarios.js', 'tests/generate-qr-fixtures.js'],
        languageOptions: {
            globals: { ...globals.browser, ...globals.node, ...readOnly('navigate decodeFile axe') }
        }
    },
    {
        files: ['src/Code.js'],
        languageOptions: {
            globals: readOnly(
                'Core HtmlService LockService PropertiesService DriveApp SpreadsheetApp Utilities CacheService MimeType Session'
            )
        }
    },
    {
        files: ['src/Client.embedded.js', 'src/QRSupport.embedded.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'script',
            globals: { ...globals.browser, ...readOnly('google QRSupport BarcodeDetector') }
        },
        rules
    },
    {
        files: ['eslint.config.mjs'],
        languageOptions: { sourceType: 'module', globals: globals.node },
        rules
    }
];
