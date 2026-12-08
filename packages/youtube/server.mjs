import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const assets = new Map(['index.html', 'app.js', 'i18n.js', 'youtube.js', 'style.css', 'mimi.svg'].map(file => [
  file === 'index.html' ? '/' : '/' + file,
  { body: readFileSync(new URL('./public/' + file, import.meta.url)),
    type: { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[file.split('.').pop()] },
]));

// No OAuth callback, IPC, uploads, arbitrary paths or privileged server-side actions.
export function createSite() {
  return createServer((req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
      "script-src 'self' https://accounts.google.com/gsi/client",
      "style-src 'self' https://accounts.google.com/gsi/style",
      "frame-src https://accounts.google.com/gsi/", "media-src blob:",
      "img-src 'self' blob: https://i.ytimg.com https://yt3.ggpht.com https://yt3.googleusercontent.com",
      "connect-src https://accounts.google.com/gsi/ https://www.googleapis.com https://youtubeanalytics.googleapis.com",
    ].join('; '));
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      res.writeHead(403).end(); return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
    const asset = assets.get(req.url);
    if (!asset) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  });
}
