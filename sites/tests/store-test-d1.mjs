/** D1 binding shape adapter using actual local SQLite transactions.
 * Test only; not a hosted D1 emulator and not included in Worker runtime.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const schema = readFileSync(new URL('../drizzle/0000_initial.sql', import.meta.url), 'utf8');
const enc = new TextEncoder();
const bytes = value => typeof value === 'string' ? enc.encode(value).length : 8;

export function createTestDb(filename = ':memory:') {
    const sqlite = new DatabaseSync(filename);
    sqlite.exec('PRAGMA foreign_keys=ON;');
    if (!sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ledger_heads'").get()) sqlite.exec(schema);
    let failAt = null, loseResponse = false, afterRead = null;
    const stats = { batchCalls: 0, largestBatch: 0, maxBoundBytes: 0, maxSqlBytes: 0, maxBinds: 0, queries: 0 };
    function statement(sql, args) {
        const run = () => {
            stats.queries++;
            const size = bytes(sql);
            stats.maxSqlBytes = Math.max(stats.maxSqlBytes,size);
            stats.maxBinds = Math.max(stats.maxBinds,args.length);
            if (size > 100000 || args.length > 100) throw Error('mock D1 size limit');
            for (const arg of args) {
                stats.maxBoundBytes = Math.max(stats.maxBoundBytes,bytes(arg));
                if (bytes(arg) > 2000000) throw Error('mock D1 bound size limit');
            }
            const stmt = sqlite.prepare(sql);
            if (/^\s*(?:SELECT|WITH)\b/i.test(sql)) {
                const results = stmt.all(...args);
                if (bytes(JSON.stringify(results)) > 50000000) throw Error('mock D1 result size limit');
                return {success:true,results,meta:{changes:0}};
            }
            const result = stmt.run(...args);
            return {success:true,results:[],meta:{changes:Number(result.changes)}};
        };
        return {
            bind: (...bound) => statement(sql,bound),
            __run: run,
            async all() {
                const result = run();
                if (afterRead) {
                    const fn = afterRead;
                    afterRead = null;
                    await fn(sql,args,result);
                }
                return result;
            },
            async run() { return run(); },
            async first(column) {
                const result = run().results[0] ?? null;
                return column && result ? result[column] : result;
            },
        };
    }
    return {
        sqlite, stats,
        prepare: sql => statement(sql,[]),
        failNextBatchAt(i) { failAt=i; },
        loseNextBatchResponse() { loseResponse=true; },
        afterNextRead(fn) { afterRead=fn; },
        async batch(stmts) {
            stats.batchCalls++;
            stats.largestBatch = Math.max(stats.largestBatch,stmts.length);
            const failure = failAt, lose = loseResponse;
            failAt = null;
            loseResponse = false;
            sqlite.exec('BEGIN IMMEDIATE;');
            let results;
            try {
                results = stmts.map((stmt,i) => {
                    if (i===failure) throw Error('injected storage statement error');
                    return stmt.__run();
                });
                sqlite.exec('COMMIT;');
            } catch (error) {
                sqlite.exec('ROLLBACK;');
                throw error;
            }
            if (lose) throw Error('simulated response loss after commit');
            return results;
        },
        close: () => sqlite.close()
    };
}
