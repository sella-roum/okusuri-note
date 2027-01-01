// Test-only server. Each test gets its own in-memory SQLite DB. Never deploy it.
import http from 'node:http';
import { previewBody } from '../scripts/preview-notice.mjs';
import { once } from 'node:events';
import worker from '../dist/server/index.js';
import { createTestDb } from './store-test-d1.mjs';

export async function startPreview() {
    const DB = createTestDb();
    const env = { DB, ALLOWED_EMAILS: 'owner@example.test' };
    let origin;
    const server = http.createServer(async (req, res) => {
        try {
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
                if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(',') : value);
            }
            // Synthetic authentication, only inside this local harness.
            headers.set('oai-authenticated-user-id', 'owner-browser-test');
            headers.set('oai-authenticated-user-email', 'owner@example.test');
            const init = { method: req.method, headers };
            if (!['GET', 'HEAD'].includes(req.method)) {
                init.body = req;
                init.duplex = 'half';
            }
            const response = await worker.fetch(new Request(new URL(req.url, origin), init), env);
            const preview = await previewBody(response, req.method);
            res.writeHead(response.status, Object.fromEntries(preview.headers));
            res.end(preview.body);
        } catch {
            res.writeHead(500);
            res.end('Test preview failed');
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    return {
        origin,
        async close() {
            const closed = new Promise((resolve, reject) =>
                server.close((err) => err ? reject(err) : resolve())
            );
            server.closeAllConnections();
            try { await closed; } finally { DB.close(); }
        }
    };
}
