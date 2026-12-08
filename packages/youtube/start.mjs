#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createSite } from './server.mjs';
import pkg from './package.json' with { type: 'json' };

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log(pkg.version); process.exit(0); }
if (args.includes('--help')) { console.log('mimi-seed-youtube [--no-open] [--port=47831]'); process.exit(0); }
if (args.some(arg => !/^(--no-open|--port=\d+)$/.test(arg))) throw Error('Unsupported option. See --help.');
const port = Number(args.find(arg => arg.startsWith('--port='))?.slice(7) ?? 47831);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');
const server = createSite();
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? 'Port in use. Close the existing app or choose --port.' : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  const url = 'http://127.0.0.1:' + port;
  console.log('Mimi Seed YouTube · ' + url + ' · Ctrl+C to stop');
  if (args.includes('--no-open')) return;
  const tool = { win32: 'rundll32.exe', darwin: 'open' }[process.platform] ?? 'xdg-open';
  const child = spawn(tool, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url],
    { stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.warn('Open the address above in your browser.'));
  child.unref();
});
