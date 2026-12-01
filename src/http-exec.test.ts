import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { SpritesClient } from './client.js';
import { UnsupportedRuntimeError } from './runtime.js';
import { ExecError, StreamID } from './types.js';

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
});

/** One length-prefixed frame: stream byte, 4-byte big-endian length, payload. */
function frame(stream: StreamID, payload: string | number[]): Uint8Array {
  const bytes = typeof payload === 'string' ? new TextEncoder().encode(payload) : Uint8Array.from(payload);
  const out = new Uint8Array(5 + bytes.length);
  out[0] = stream;
  new DataView(out.buffer).setUint32(1, bytes.length);
  out.set(bytes, 5);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Serves `body` in reads of `readSize` bytes, the way a proxy or fetch may re-chunk it, and records requests. */
function installExecResponse(
  body: Uint8Array,
  readSize: number,
  headers: Record<string, string> = { 'sprites-exec-frames': 'length' }
): Array<{ url: URL; init?: RequestInit }> {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(input.toString()), init });
    return new Response(new ReadableStream({ start(controller) {
      for (let offset = 0; offset < body.length; offset += readSize) {
        controller.enqueue(body.slice(offset, offset + readSize));
      }
      controller.close();
    } }), { headers });
  }) as typeof fetch;
  return calls;
}

function sprite() {
  return new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');
}

describe('HTTP exec with length-prefixed frames', () => {
  // Output bytes that look like stream ids would be misread without lengths.
  const body = concat(
    frame(StreamID.Stdout, 'out \x01 \x03 line\n'),
    frame(StreamID.Stderr, 'err\n'),
    frame(StreamID.Stdout, 'more'),
    frame(StreamID.Exit, [7])
  );

  for (const readSize of [1, 2, 5, 7, body.length]) {
    it(`splits frames whatever the read size (${readSize} bytes)`, async () => {
      installExecResponse(body, readSize);
      const error = await sprite().execFileHTTP('cat').catch(err => err);
      assert.ok(error instanceof ExecError);
      assert.deepEqual(error.result, {
        stdout: 'out \x01 \x03 line\nmore',
        stderr: 'err\n',
        exitCode: 7,
      });
    });
  }

  it('asks for length frames and a server timeout covering the client one', async () => {
    const calls = installExecResponse(frame(StreamID.Exit, [0]), 64);
    await sprite().execFileHTTP('true');
    await sprite().execFileHTTP('true', [], { timeout: 1_000 });
    await sprite().execFileHTTP('true', [], { timeout: 900_000 });
    await sprite().execFileHTTP('true', [], { timeout: 0 });

    assert.equal(calls[0].url.searchParams.get('frames'), 'length');
    assert.deepEqual(
      calls.map(call => call.url.searchParams.get('timeout_ms')),
      ['600000', '6000', '600000', '600000']
    );
    // 0 disables the client timeout, as it does for exec.
    assert.equal(calls[3].init?.signal, undefined);
  });

  it('returns binary output as bytes', async () => {
    installExecResponse(concat(frame(StreamID.Stdout, [0xff, 0x00, 0x80]), frame(StreamID.Exit, [0])), 3);
    const result = await sprite().execFileHTTP('cat', [], { encoding: 'buffer' });
    assert.ok(typeof result.stdout !== 'string');
    assert.equal(result.stdout.readUInt8(0), 0xff);
    assert.deepEqual(result.stdout, Buffer.from([0xff, 0x00, 0x80]));
  });

  it('rejects output after the exit frame and bodies that end inside a frame', async () => {
    installExecResponse(concat(frame(StreamID.Exit, [0]), frame(StreamID.Stdout, 'late')), 64);
    await assert.rejects(() => sprite().execFileHTTP('cat'), /continued after its exit frame/);

    installExecResponse(frame(StreamID.Stdout, 'abc').subarray(0, 6), 64);
    await assert.rejects(() => sprite().execFileHTTP('cat'), /ended inside a frame/);
  });

  it('falls back to legacy frames when the server does not confirm length frames', async () => {
    installExecResponse(Uint8Array.from([StreamID.Stdout, ...Buffer.from('old\n'), StreamID.Exit, 0]), 64, {});
    const result = await sprite().execFileHTTP('cat');
    assert.deepEqual(result, { stdout: 'old\n', stderr: '', exitCode: 0 });
  });
});

describe('exec and execFile over HTTP', () => {
  const ok = concat(frame(StreamID.Stdout, 'hello'), frame(StreamID.Exit, [0]));

  it('routes execFile over HTTP when asked, sending stdin, cwd and env', async () => {
    const calls = installExecResponse(ok, 3);
    const result = await sprite().execFile('cat', ['-'], {
      transport: 'http', input: 'hello', cwd: '/app', env: { MODE: 'test' },
    });
    assert.deepEqual(result, { stdout: 'hello', stderr: '', exitCode: 0 });

    const { url, init } = calls[0];
    assert.equal(init?.method, 'POST');
    assert.equal(url.pathname, '/v1/sprites/demo/exec');
    assert.deepEqual(url.searchParams.getAll('cmd'), ['cat', '-']);
    assert.equal(url.searchParams.get('stdin'), 'true');
    assert.equal(url.searchParams.get('dir'), '/app');
    assert.deepEqual(url.searchParams.getAll('env'), ['MODE=test']);
    assert.deepEqual(new TextDecoder().decode(init?.body as Uint8Array), 'hello');
  });

  it('splits exec commands on whitespace, as the WebSocket path does', async () => {
    const calls = installExecResponse(ok, 64);
    await sprite().exec('ls -la  /tmp', { transport: 'http' });
    assert.deepEqual(calls[0].url.searchParams.getAll('cmd'), ['ls', '-la', '/tmp']);
  });

  it('uses HTTP by itself where there is no WebSocket', async () => {
    (globalThis as { WebSocket?: unknown }).WebSocket = undefined;
    const calls = installExecResponse(ok, 64);
    assert.deepEqual(await sprite().exec('echo hello'), { stdout: 'hello', stderr: '', exitCode: 0 });
    assert.equal(calls.length, 1);

    await assert.rejects(
      () => sprite().execFile('bash', [], { tty: true }),
      (error: unknown) => error instanceof UnsupportedRuntimeError && /exec with tty/.test(error.message)
    );
  });

  it('defaults to HTTP in Workers even when Node streams and WebSocket are available', async () => {
    const runtime = globalThis as typeof globalThis & { WebSocketPair?: unknown };
    runtime.WebSocketPair = class {};
    globalThis.WebSocket = class {
      constructor() { throw new Error('Workers cannot set headers on this WebSocket'); }
    } as unknown as typeof WebSocket;
    const calls = installExecResponse(ok, 64);
    try {
      assert.deepEqual(await sprite().exec('echo hello'), { stdout: 'hello', stderr: '', exitCode: 0 });
      assert.equal(calls.length, 1);
    } finally {
      delete runtime.WebSocketPair;
    }
  });

  it('forwards the transport override from runCode', async () => {
    const calls = installExecResponse(ok, 64);
    const result = await sprite().runCode('echo hello', 'bash', { transport: 'http' });
    assert.deepEqual(result, { stdout: 'hello', stderr: '', exitCode: 0 });
    assert.equal(new TextDecoder().decode(calls[0].init?.body as Uint8Array), 'echo hello');
  });

  it('rejects unconfirmed framing on automatic and explicit buffered HTTP exec', async () => {
    (globalThis as { WebSocket?: unknown }).WebSocket = undefined;
    const legacy = Uint8Array.of(StreamID.Stdout, 65, StreamID.Stderr, 66, StreamID.Exit, 0);
    const calls = installExecResponse(legacy, legacy.length, {});
    await assert.rejects(() => sprite().execFile('cat'), /requires a response with Sprites-Exec-Frames: length/);
    await assert.rejects(
      () => sprite().runCode('echo hello', 'bash', { transport: 'http' }),
      /requires a response with Sprites-Exec-Frames: length/
    );
    assert.equal(calls.length, 2);
  });

  it('rejects WebSocket-only options when HTTP is asked for', async () => {
    await assert.rejects(
      () => sprite().execFile('bash', [], { transport: 'http', sessionId: 's1' }),
      /sessionId is not supported with transport: 'http'/
    );
  });

  it('times out and aborts with the same errors as the WebSocket path', async () => {
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      })) as typeof fetch;

    await assert.rejects(
      () => sprite().execFile('sleep', ['10'], { transport: 'http', timeout: 20 }),
      /Command timed out after 20 ms/
    );

    const controller = new AbortController();
    const running = sprite().execFile('sleep', ['10'], { transport: 'http', signal: controller.signal });
    controller.abort();
    await assert.rejects(running, { name: 'AbortError', message: 'Command execution was aborted' });
  });
});
