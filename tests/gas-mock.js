'use strict';
const assert = require('node:assert/strict'),
    fs = require('node:fs'),
    vm = require('node:vm'),
    crypto = require('node:crypto');
/** Minimal GAS doubles; tests real Code.js and Core.js, not Google services. */
function env() {
    const props = {
            DB_ID: 'db',
            ORIGINALS_ID: 'folder',
            ALLOWED_EMAILS: 'owner@example.com'
        },
        auth = { active: 'owner@example.com', effective: 'owner@example.com' },
        rows = [['id', 'at', 'type', 'requestHash', 'payloadJson']],
        files = new Map(),
        cache = new Map(),
        metrics = { reads: 0, rows: 0, properties: 0 };
    let lock = false;
    const faults = {};
    const fault = (key) => {
        if (faults[key] > 0 && --faults[key] === 0) throw Error('injected ' + key);
    };
    const sh = {
        getLastRow: () => rows.length,
        getRange: (r, c, n, w) => ({
            getValues: () => {
                metrics.reads++;
                metrics.rows += n;
                return rows.slice(r - 1, r - 1 + n).map((x) => x.slice(c - 1, c - 1 + w));
            },
            setValues: (values) => {
                assert.equal(lock, true);
                fault('setValues');
                values.forEach((v, i) => {
                    rows[r - 1 + i] = v.slice();
                });
            }
        })
    };
    const ctx = vm.createContext({
        Session: {
            getActiveUser: () => ({
                getEmail: () => {
                    fault('activeEmail');
                    return auth.active;
                }
            }),
            getEffectiveUser: () => ({ getEmail: () => auth.effective })
        },
        HtmlService: {
            createHtmlOutput: (html) => ({ html }),
            createTemplateFromFile: (name) => ({
                evaluate: () => ({
                    name,
                    setTitle() {
                        return this;
                    },
                    addMetaTag() {
                        return this;
                    }
                })
            })
        },
        PropertiesService: {
            getScriptProperties: () => ({
                getProperties: () => {
                    metrics.properties++;
                    return { ...props };
                },
                getProperty: (k) => {
                    if (k === 'ALLOWED_EMAILS') fault('allowlist');
                    return props[k] || null;
                },
                setProperty: (k, v) => {
                    props[k] = v;
                }
            })
        },
        CacheService: {
            getScriptCache: () => ({
                get: (k) => cache.get(k) || null,
                getAll: (ks) =>
                    Object.fromEntries(
                        ks.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])
                    ),
                put: (k, v) => cache.set(k, v),
                putAll: (obj) => Object.entries(obj).forEach(([k, v]) => cache.set(k, v))
            })
        },
        LockService: {
            getScriptLock: () => ({
                waitLock: () => {
                    assert.equal(lock, false);
                    lock = true;
                },
                releaseLock: () => {
                    lock = false;
                }
            })
        },
        SpreadsheetApp: {
            openById: () => ({ getSheetByName: () => sh }),
            flush: () => {
                fault('flush');
            }
        },
        Utilities: {
            DigestAlgorithm: { SHA_256: 1 },
            Charset: { UTF_8: 1 },
            computeDigest: (_, s) => Array.from(crypto.createHash('sha256').update(s).digest()),
            formatDate: () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)
        },
        DriveApp: {
            getFolderById: () => ({
                getFilesByName: (name) => {
                    const f = [...files.values()].find((f) => f.name === name);
                    return { hasNext: () => !!f, next: () => f };
                },
                createFile: (name, raw) => {
                    fault('createFile');
                    const id = 'f' + files.size;
                    const f = {
                        name,
                        getId: () => id,
                        getBlob: () => ({ getDataAsString: () => raw })
                    };
                    files.set(id, f);
                    return f;
                }
            }),
            getFileById: (id) => files.get(id)
        },
        MimeType: { PLAIN_TEXT: 'text/plain' }
    });
    for (const f of ['Core.js', 'Code.js'])
        vm.runInContext(fs.readFileSync(require.resolve('../src/' + f), 'utf8'), ctx, {
            filename: require.resolve('../src/' + f)
        });
    return { ctx, rows, files, cache, metrics, faults, props, auth };
}
module.exports = { env };
