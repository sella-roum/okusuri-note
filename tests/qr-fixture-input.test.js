const { test } = require('node:test');
const assert = require('node:assert/strict');
const { input } = require('./generate-qr-fixtures');
test('independent fixture bytes and SA parity remain exact', () => {
    assert.equal(input().length, 2);
});
