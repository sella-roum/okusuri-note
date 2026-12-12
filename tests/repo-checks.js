'use strict';
// The GAS templates are not ordinary HTML. Format/lint embedded JS and CSS
// without changing template include syntax or third-party decoder bytes.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
process.chdir(root);
const mode = process.argv[2];
const js = [
    'src/Code.js',
    'src/Core.js',
    'eslint.config.mjs',
    'playwright.config.js',
    ...fs
        .readdirSync('scripts')
        .filter((f) => f.endsWith('.js'))
        .map((f) => 'scripts/' + f),
    ...fs
        .readdirSync('tests')
        .filter((f) => f.endsWith('.js'))
        .map((f) => 'tests/' + f)
];
const embedded = ['src/Client.html', 'src/QRSupport.html', 'src/Styles.html'];
// Syntax-check templates independently of lint, including the GAS manifest.
JSON.parse(fs.readFileSync('src/appsscript.json', 'utf8'));
function unwrap(f) {
    const tag = f.endsWith('Styles.html') ? 'style' : 'script';
    const source = fs.readFileSync(f, 'utf8');
    const match = source.match(new RegExp('^<' + tag + '>\\s*([\\s\\S]*?)\\s*</' + tag + '>\\s*$'));
    if (!match) throw Error('Invalid embedded template: ' + f);
    return { tag, body: match[1] + '\n', source };
}
async function run() {
    if (mode === 'lint') {
        const { ESLint } = require('eslint');
        const eslint = new ESLint();
        const results = await eslint.lintFiles(js);
        for (const f of embedded.filter((f) => !f.endsWith('Styles.html')))
            results.push(
                ...(await eslint.lintText(unwrap(f).body, {
                    filePath: f.replace('.html', '.embedded.js')
                }))
            );
        console.log((await eslint.loadFormatter('stylish')).format(results));
        if (results.some((r) => r.errorCount || r.warningCount)) process.exitCode = 1;
        return;
    }
    if (!['format', 'format-check'].includes(mode)) throw Error('Unknown mode');
    const prettier = require('prettier');
    const options = JSON.parse(fs.readFileSync('.prettierrc.json', 'utf8'));
    for (const file of [
        ...js,
        ...embedded,
        'package.json',
        'src/appsscript.json',
        '.prettierrc.json',
        '.devcontainer/devcontainer.json',
        '.github/workflows/ci.yml',
        '.github/workflows/security-automerge.yml',
        '.github/dependabot.yml'
    ]) {
        const raw = fs.readFileSync(file, 'utf8');
        let formatted;
        if (embedded.includes(file)) {
            const { tag, body } = unwrap(file);
            formatted = `<${tag}>\n${await prettier.format(body, { ...options, parser: tag === 'style' ? 'css' : 'babel' })}</${tag}>\n`;
        } else
            formatted = await prettier.format(raw, {
                ...options,
                ...(file.endsWith('.yml') ? { tabWidth: 2 } : {}),
                filepath: file
            });
        if (formatted === raw) continue;
        console.log(`${mode}: ${file}`);
        if (mode === 'format') fs.writeFileSync(file, formatted);
        else process.exitCode = 1;
    }
}
run().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
