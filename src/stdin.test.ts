/**
 * Stdin over the exec WebSocket is split into messages of at most
 * STDIN_CHUNK_SIZE bytes, because the API's proxies close the socket with
 * 1009 when one message is too large.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { SpritesClient } from './client.js';
import { ControlConnection } from './control.js';
import { SpriteCommand, execFile } from './exec.js';
import { StreamID } from './types.js';
import { STDIN_CHUNK_SIZE } from './websocket.js';

const originalWebSocket = globalThis.WebSocket;
const MiB = 1024 * 1024;

type Listener = (event: any) => void;

/** WebSocket stand-in that records sent messages and lets tests set bufferedAmount. */
class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];
  static initialBufferedAmount = 0;

  readyState = MockWebSocket.CONNECTING;
  binaryType = 'blob';
  bufferedAmount = MockWebSocket.initialBufferedAmount;
  sent: Buffer[] = [];
  private listeners = new Map<string, Set<Listener>>();

  constructor() {
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN;
      this.dispatch('open', {});
    });
  }

  /** Register an event listener. */
  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  /** Remove an event listener. */
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** Record a copy of the message, as a real socket copies it into a frame. */
  send(data: Buffer | string): void {
    this.sent.push(Buffer.from(data));
  }

  /** Close and fire the close event. */
  close(code = 1000, reason = ''): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.dispatch('close', { code, reason });
  }

  /** Fire an event at every listener of a type. */
  dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

afterEach(() => {
  // Closing stops any send still waiting for bufferedAmount to drain.
  for (const ws of MockWebSocket.instances) ws.close();
  globalThis.WebSocket = originalWebSocket;
  MockWebSocket.instances = [];
  MockWebSocket.initialBufferedAmount = 0;
});

/** Install the mock WebSocket and return a started command on it. */
async function startCommand(options: { tty?: boolean } = {}): Promise<{ cmd: SpriteCommand; ws: MockWebSocket }> {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  const client = new SpritesClient('test-token', { baseURL: 'https://example.test' });
  const cmd = new SpriteCommand(client.sprite('my-sprite'), 'cat', [], options);
  await cmd.start();
  return { cmd, ws: MockWebSocket.instances[0] };
}

/** Wait until pred() is true, polling on timers so queued sends can run. */
async function waitFor(pred: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** Let pending timers and microtasks run for a few milliseconds. */
async function idle(ms = 20): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Assert non-TTY stdin framing and return the reassembled payload. */
function reassembleFramed(sent: Buffer[]): Buffer {
  for (const [i, message] of sent.entries()) {
    assert.equal(message[0], StreamID.Stdin, `message ${i} has the Stdin StreamID`);
    assert.ok(message.length <= STDIN_CHUNK_SIZE + 1, `message ${i} is ${message.length} bytes`);
  }
  return Buffer.concat(sent.map((message) => message.subarray(1)));
}

describe('exec stdin chunking', () => {
  it('uses chunks well under the 1 MiB Sprites 2 frame limit', () => {
    assert.equal(STDIN_CHUNK_SIZE, 512 * 1024);
  });

  it('splits a 17 MiB write into framed chunk-size messages, then sends EOF', async () => {
    const { cmd, ws } = await startCommand();
    const input = randomBytes(17 * MiB);
    cmd.stdin.write(input);
    cmd.stdin.end();

    await waitFor(() => ws.sent.at(-1)?.equals(Buffer.from([StreamID.StdinEOF])) ?? false, 'stdin EOF');
    const eofs = ws.sent.filter((m) => m.length === 1 && m[0] === StreamID.StdinEOF);
    assert.equal(eofs.length, 1, 'exactly one EOF');
    const data = ws.sent.slice(0, -1);
    assert.equal(data.length, 34);
    assert.ok(reassembleFramed(data).equals(input), 'reassembled stdin matches the input');
  });

  it('splits TTY writes the same way, unframed', async () => {
    const { cmd, ws } = await startCommand({ tty: true });
    const input = randomBytes(17 * MiB + 5);
    cmd.stdin.write(input);
    cmd.stdin.end();

    await waitFor(() => Buffer.concat(ws.sent).length === input.length, 'all TTY bytes');
    await idle();
    assert.equal(ws.sent.length, 35);
    for (const [i, message] of ws.sent.entries()) {
      assert.ok(message.length <= STDIN_CHUNK_SIZE, `message ${i} is ${message.length} bytes`);
    }
    assert.ok(Buffer.concat(ws.sent).equals(input), 'TTY stdin matches the input, with no EOF frame');
  });

  it('keeps several writes in order', async () => {
    const { cmd, ws } = await startCommand();
    const writes = [randomBytes(3 * MiB + 7), Buffer.from('small'), randomBytes(2 * MiB + MiB / 2)];
    for (const w of writes) cmd.stdin.write(w);
    cmd.stdin.end();

    await waitFor(() => ws.sent.at(-1)?.equals(Buffer.from([StreamID.StdinEOF])) ?? false, 'stdin EOF');
    const data = ws.sent.slice(0, -1);
    assert.ok(reassembleFramed(data).equals(Buffer.concat(writes)), 'writes arrive in order, complete');
  });

  it('waits for bufferedAmount to drain before sending more', async () => {
    const { cmd, ws } = await startCommand();
    const first = randomBytes(4 * MiB);
    const second = randomBytes(MiB);
    ws.bufferedAmount = 8 * MiB;
    cmd.stdin.write(first);
    const accepted = cmd.stdin.write(second);
    let drained = false;
    cmd.stdin.once('drain', () => (drained = true));

    await idle();
    assert.equal(ws.sent.length, 0, 'nothing is sent while the socket is backed up');
    assert.equal(accepted, false, 'stdin.write() reports backpressure while a write is pending');
    assert.equal(drained, false);

    ws.bufferedAmount = 0;
    await waitFor(() => drained, "stdin 'drain' once the socket catches up");
    cmd.stdin.end();
    await waitFor(() => ws.sent.at(-1)?.equals(Buffer.from([StreamID.StdinEOF])) ?? false, 'stdin EOF');
    assert.ok(reassembleFramed(ws.sent.slice(0, -1)).equals(Buffer.concat([first, second])));
  });

  it('stops sending when the socket closes mid-write, without an error event', async () => {
    const { cmd, ws } = await startCommand();
    const errors: Error[] = [];
    cmd.on('error', (err) => errors.push(err));
    ws.bufferedAmount = 8 * MiB;
    cmd.stdin.write(randomBytes(4 * MiB));
    cmd.stdin.end();
    await idle();
    ws.close(1000);
    ws.bufferedAmount = 0;
    await idle();
    assert.equal(ws.sent.length, 0);
    assert.deepEqual(errors, []);
  });

  it('drops writes held back behind a failed send without an error event', async () => {
    const { cmd, ws } = await startCommand();
    const errors: Error[] = [];
    cmd.on('error', (err) => errors.push(err));
    ws.bufferedAmount = 8 * MiB;
    cmd.stdin.write(randomBytes(4 * MiB));
    cmd.stdin.write(randomBytes(4 * MiB)); // held in stdin while the first is pending
    await idle();
    ws.readyState = MockWebSocket.CLOSING;
    ws.bufferedAmount = 0;
    await idle();
    assert.equal(ws.sent.length, 0);
    assert.deepEqual(errors, []);
  });

  it('sends queued chunks from a copy, so the caller may reuse its buffer after the write callback', async () => {
    const { cmd, ws } = await startCommand();
    const input = randomBytes(2 * MiB);
    const expected = Buffer.from(input);
    ws.bufferedAmount = 8 * MiB;
    await new Promise<void>((resolve) => cmd.stdin.write(input, () => resolve()));
    input.fill(0);
    ws.bufferedAmount = 0;
    cmd.stdin.end();
    await waitFor(() => ws.sent.at(-1)?.equals(Buffer.from([StreamID.StdinEOF])) ?? false, 'stdin EOF');
    assert.ok(reassembleFramed(ws.sent.slice(0, -1)).equals(expected));
  });

  for (const tty of [false, true]) {
    it(`drops queued stdin without an error event while the socket is CLOSING (tty=${tty})`, async () => {
      const { cmd, ws } = await startCommand({ tty });
      const errors: Error[] = [];
      cmd.on('error', (err) => errors.push(err));
      ws.bufferedAmount = 8 * MiB;
      cmd.stdin.write(randomBytes(4 * MiB));
      await idle();
      // The server's close frame moves the socket to CLOSING before 'close' fires.
      ws.readyState = MockWebSocket.CLOSING;
      ws.bufferedAmount = 0;
      await idle();
      assert.equal(ws.sent.length, 0);
      assert.deepEqual(errors, []);
    });
  }
});

describe('control connection stdin chunking', () => {
  /** Open a control connection on the mock socket and start an exec operation. */
  async function startOp(tty = false) {
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const client = new SpritesClient('test-token', { baseURL: 'https://example.test' });
    const cc = new ControlConnection(client.sprite('my-sprite'));
    await cc.connect();
    const ws = MockWebSocket.instances[0];
    const op = await cc.startOp('exec', { cmd: ['cat'], stdin: true, tty });
    ws.sent = []; // drop op.start
    return { cc, ws, op };
  }

  it('splits a 17 MiB write into framed chunk-size messages, then sends EOF', async () => {
    const { ws, op } = await startOp();
    const input = randomBytes(17 * MiB);
    const expected = Buffer.from(input);
    ws.bufferedAmount = STDIN_CHUNK_SIZE + 1; // backed up, so every chunk is queued
    const written = op.write(input);
    const eof = op.sendEOF();
    assert.equal(ws.sent.length, 0);
    input.fill(0); // queued chunks are copies, so reusing the caller's buffer is safe
    ws.bufferedAmount = 0;
    await Promise.all([written, eof]);

    assert.ok(ws.sent.at(-1)!.equals(Buffer.from([StreamID.StdinEOF])), 'EOF is last');
    const data = ws.sent.slice(0, -1);
    assert.equal(data.length, 34);
    assert.ok(reassembleFramed(data).equals(expected), 'reassembled stdin matches the input');
  });

  it('splits TTY writes the same way, unframed', async () => {
    const { ws, op } = await startOp(true);
    const input = randomBytes(3 * MiB + 1);
    await op.write(input);
    assert.equal(ws.sent.length, 7);
    for (const message of ws.sent) assert.ok(message.length <= STDIN_CHUNK_SIZE);
    assert.ok(Buffer.concat(ws.sent).equals(input));
  });

  it('drops queued chunks once the operation completes, so the next operation never sees them', async () => {
    const { ws, op } = await startOp();
    ws.bufferedAmount = 8 * MiB;
    const written = op.write(randomBytes(4 * MiB));
    await idle();
    op.complete(0);
    ws.bufferedAmount = 0;
    await assert.rejects(written);
    await idle();
    assert.equal(ws.sent.length, 0);
  });
});

describe('control-mode execFile with input', () => {
  it('resolves with the exit code when the command ends while input is still queued', async () => {
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const client = new SpritesClient('test-token', { baseURL: 'https://example.test', controlMode: true });
    const sprite = client.sprite('my-sprite');
    MockWebSocket.initialBufferedAmount = 8 * MiB; // socket backed up, so input stays queued
    const running = execFile(sprite, 'head', ['-c', '1'], { input: randomBytes(4 * MiB) });

    await waitFor(() => MockWebSocket.instances[0]?.sent.length === 1, 'op.start');
    const ws = MockWebSocket.instances[0];
    await idle();
    assert.equal(ws.sent.length, 1, 'only op.start is sent while the socket is backed up');
    ws.dispatch('message', { data: 'control:{"type":"op.complete","args":{"exitCode":0}}' });
    ws.bufferedAmount = 0;

    const result = await running;
    assert.equal(result.exitCode, 0);
    await idle();
    assert.equal(ws.sent.length, 1, 'no input is sent after the operation completes');
    assert.equal(ws.readyState, MockWebSocket.OPEN, 'the pooled connection stays open');
  });
});
