'use strict';
const assert = require('node:assert/strict');
function check(results) {
    assert.deepEqual(
        Object.keys(results).sort(),
        [
            'style',
            'unit',
            'mutation',
            'browser',
            'qr',
            'performance',
            'accessibility',
            'public-safety'
        ].sort()
    );
    for (const [name, job] of Object.entries(results)) assert.equal(job.result, 'success', name);
}
module.exports = { check };
if (require.main === module) {
    check(JSON.parse(process.env.JOB_RESULTS));
    console.log('CI_READY; real GAS, pharmacy QR and device acceptance remain separate.');
}
