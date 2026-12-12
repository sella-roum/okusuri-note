'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gasScriptSource } = require('./gas-script-source');

test('extracts only the wrapper from a repository GAS script partial', () => {
    const body = '\r\nconst marker = "</script>";\r\n';
    for (const [open, close] of [
        ['<script>', '</script>'],
        ['<SCRIPT>', '</ScRiPt>']
    ]) {
        assert.equal(gasScriptSource(' \r\n' + open + body + close + '\n '), body);
    }
});

test('rejects a missing or unexpected wrapper rather than altering the script body', () => {
    for (const source of ['const a = 1;', '<script>const a = 1;', '<div>const a = 1;</div>'])
        assert.throws(() => gasScriptSource(source), /Expected a GAS JavaScript partial/);
});
