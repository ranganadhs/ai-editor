// Test support: serves the demo app (tests/recorder/fixtures/demo-app) on two different origins, so a page and its
// embedded widget are genuinely cross-origin. Used by the recorder harness; not part of the app.
import { createServer, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
};

function listen(server: Server, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve((server.address() as { port: number }).port));
  });
}

export interface DemoServers {
  /** e.g. http://127.0.0.1:51234 */
  appOrigin: string;
  /** e.g. http://localhost:51235: a different origin from the app */
  widgetOrigin: string;
  close(): Promise<void>;
}

export async function startDemoServers(dir: string): Promise<DemoServers> {
  let widgetOrigin = '';
  const handler = (allowed: (path: string) => boolean) => async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    let path = decodeURIComponent(url.pathname);
    if (path === '/') path = '/index.html';
    if (path === '/config.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] });
      res.end(`window.WIDGET_ORIGIN=${JSON.stringify(widgetOrigin)};`);
      return;
    }
    const file = normalize(join(dir, path));
    if (!file.startsWith(dir) || !allowed(path)) {
      res.writeHead(404).end('not found');
      return;
    }
    try {
      const { size } = await stat(file);
      const body = await readFile(file);
      const type = TYPES[extname(file)] ?? 'application/octet-stream';
      const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : size - 1;
        res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
        res.end(body.subarray(start, end + 1));
      } else {
        res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size, 'cache-control': 'no-store' });
        res.end(body);
      }
    } catch {
      res.writeHead(404).end('not found');
    }
  };
  const app = createServer(handler(() => true));
  const widget = createServer(handler((p) => p === '/widget.html'));
  const appPort = await listen(app, '127.0.0.1');
  const widgetPort = await listen(widget, '127.0.0.1');
  widgetOrigin = `http://localhost:${widgetPort}`;
  return {
    appOrigin: `http://127.0.0.1:${appPort}`,
    widgetOrigin,
    // the browser keeps connections open, which would make close() wait forever
    close: () =>
      new Promise<void>((r) => {
        app.closeAllConnections();
        widget.closeAllConnections();
        app.close(() => widget.close(() => r()));
      }),
  };
}
