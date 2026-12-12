'use strict';
// Local test-only bridge: real application Core and Code with in-memory GAS doubles.
const { env } = require('./gas-mock');
const crypto = require('node:crypto');
function createBackend(empty = false, access = null) {
    const { ctx, rows, props } = env();
    const op = (type, payload) => ctx.mutate({ id: 'r-' + crypto.randomUUID(), type, payload });
    const day = ctx.getData().today;
    if (!empty) {
        for (const [name, qty] of [
            ['架空薬A', '10'],
            ['架空薬A', '1'],
            ['架空薬B', '10']
        ])
            op('manual', { name, unit: '錠', qty, date: day });
        const lots = ctx.getData().lots;
        for (const l of [lots[0], lots[2]])
            op('schedule', {
                lotId: l.id,
                schedule: {
                    mode: 'daily',
                    start: day,
                    slots: [{ time: '08:00', qty: '2', label: '朝食後' }]
                }
            });
    }
    const allowed = new Set([
        'getData',
        'getBook',
        'getHistory',
        'operationStatus',
        'mutate',
        'previewImport',
        'getOriginal',
        'exportBackup',
        'restoreBackup',
        'rebuildData'
    ]);
    return (name, args) => {
        try {
            if (!allowed.has(name)) throw Error('unexpected method');
            if (access) props.ALLOWED_EMAILS = access.allowedEmails;
            const result = ctx[name](...args);
            return JSON.parse(JSON.stringify({ result, rows: rows.length }));
        } catch (e) {
            return { error: e.message, rows: rows.length };
        }
    };
}
module.exports = { createBackend };
if (require.main === module) {
    const rpc = createBackend(process.argv.includes('--empty'));
    require('node:readline')
        .createInterface({ input: process.stdin })
        .on('line', (line) => {
            const { name, args } = JSON.parse(line);
            console.log(JSON.stringify(rpc(name, args)));
        });
}
