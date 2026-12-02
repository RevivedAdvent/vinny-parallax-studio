import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export async function launch({ signal } = {}) {
  signal?.throwIfAborted();
  const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } });
  let browser, closing;
  const close = () => {
    if (closing) return closing;
    signal?.removeEventListener('abort', abort);
    closing = (async () => {
      try { await browser?.close(); }
      finally { await server.close(); }
    })();
    return closing;
  };
  const abort = () => { void close().catch(() => {}); };
  try {
    await server.listen();
    signal?.throwIfAborted();
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    const port = server.httpServer.address().port;
    return { browser, url: 'http://127.0.0.1:' + port, close };
  } catch (error) { await close(); throw error; }
}
