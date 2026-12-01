/**
 * The SDK must load and do its HTTP work in runtimes without Node built-ins,
 * such as Convex, Cloudflare Workers and browsers.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Tests run from dist/, next to the compiled SDK.
const distDir = fileURLToPath(new URL('.', import.meta.url));

describe('runtime portability', () => {
  it('ships no imports of Node built-ins', () => {
    const offenders = readdirSync(distDir)
      .filter(name => name.endsWith('.js') && !name.endsWith('.test.js'))
      .filter(name => {
        const source = readFileSync(new URL(name, import.meta.url), 'utf8');
        // Module syntax only: code.js carries a script for the Sprite that requires Node modules there.
        return /^\s*(?:import|export)\b[^\n]*\bfrom\s*['"]node:|^\s*import\s*['"]node:|\bimport\s*\(\s*['"]node:/m.test(source);
      });
    assert.deepEqual(offenders, []);
  });

  it('runs exec and file calls where Buffer, WebSocket and Node built-ins are missing', () => {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', SCENARIO], {
      encoding: 'utf8',
      env: { ...process.env, SPRITES_SDK_ENTRY: new URL('./index.js', import.meta.url).href },
    });
    assert.deepEqual(JSON.parse(output), {
      hasBuffer: false,
      exec: { stdout: 'hi\n', stderr: '', exitCode: 0 },
      execRequest: { method: 'POST', frames: 'length', cmd: ['echo', 'hi'] },
      written: 'written text',
      readText: 'file text',
      readBytesIsPlainUint8Array: true,
      execBytes: [104, 105, 10],
      spawnError: { name: 'UnsupportedRuntimeError', message: 'SpriteCommand needs Node.js (node:events), which this JavaScript runtime does not provide' },
      proxyError: 'UnsupportedRuntimeError',
    });
  });

  it('type-checks the package with web types and without Node types', () => {
    execFileSync(process.execPath, [
      fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url)),
      '-p',
      fileURLToPath(new URL('../test/portable-types/tsconfig.json', import.meta.url)),
    ], { stdio: 'inherit' });
  });
});

// Runs in a fresh Node process with what Convex's runtime lacks removed
// before the SDK loads, against a fake API. The fake answers with plain
// objects shaped like Response, because Node's own Response needs Buffer.
const SCENARIO = `
globalThis.Buffer = undefined;
globalThis.WebSocket = undefined;
process.getBuiltinModule = undefined;

const requests = [];
const encoder = new TextEncoder();
function frame(stream, bytes) {
  const out = new Uint8Array(5 + bytes.length);
  out[0] = stream;
  new DataView(out.buffer).setUint32(1, bytes.length);
  out.set(bytes, 5);
  return out;
}
function respond(chunks, { status = 200, headers = {} } = {}) {
  const joined = () => {
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let offset = 0;
    for (const c of chunks) { out.set(c, offset); offset += c.length; }
    return out;
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(Object.entries(headers)),
    body: new ReadableStream({ start(c) { for (const chunk of chunks) c.enqueue(chunk); c.close(); } }),
    async arrayBuffer() { return joined().buffer; },
    async text() { return new TextDecoder().decode(joined()); },
    async json() { return JSON.parse(await this.text()); },
  };
}
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input.toString());
  requests.push({ url, init });
  if (url.pathname.endsWith('/exec')) {
    return respond([frame(1, encoder.encode('hi\\n')), frame(3, Uint8Array.of(0))],
      { headers: { 'sprites-exec-frames': 'length' } });
  }
  if (url.pathname.endsWith('/fs/write')) return respond([encoder.encode('{}')]);
  if (url.pathname.endsWith('/fs/read')) return respond([encoder.encode('file text')]);
  return respond([encoder.encode('not found')], { status: 404 });
};

const { SpritesClient } = await import(process.env.SPRITES_SDK_ENTRY);
const sprite = new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');

const exec = await sprite.exec('echo hi');
const execURL = requests[0].url;
const fs = sprite.filesystem('/app');
await fs.writeFile('note.txt', 'written text');
const written = new TextDecoder().decode(requests[1].init.body);
const readText = await fs.readFile('note.txt', 'utf8');
const readBytes = await fs.readFile('note.txt', null);
const execBytes = await sprite.exec('echo hi', { encoding: 'buffer' });

let spawnError;
try { sprite.spawn('ls'); } catch (error) { spawnError = { name: error.name, message: error.message }; }
const proxyError = await sprite.proxyPort(0, 8080).then(() => 'none', error => error.name);

process.stdout.write(JSON.stringify({
  hasBuffer: typeof globalThis.Buffer === 'function',
  exec,
  execRequest: { method: requests[0].init.method, frames: execURL.searchParams.get('frames'), cmd: execURL.searchParams.getAll('cmd') },
  written,
  readText,
  readBytesIsPlainUint8Array: Object.getPrototypeOf(readBytes) === Uint8Array.prototype,
  execBytes: Array.from(execBytes.stdout),
  spawnError,
  proxyError,
}));
`;
