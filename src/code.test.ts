import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';
import { SpritesClient } from './client.js';
import { BASH_DRIVER, JAVASCRIPT_DRIVER, PYTHON_DRIVER, parseRunCodeOutput } from './code.js';
import { spawn } from 'node:child_process';
import { StreamID } from './types.js';

const originalWebSocket = globalThis.WebSocket;

type Listener = (event: any) => void;

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  binaryType = 'blob';
  sent: unknown[] = [];
  private listeners = new Map<string, Set<Listener>>();

  constructor(url: string | URL) {
    this.url = url.toString();
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN;
      this.dispatch('open', {});
    });
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.dispatch('close', { code, reason });
  }

  dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

afterEach(() => {
  globalThis.WebSocket = originalWebSocket;
});

function frame(stream: StreamID, data: string | number[]): ArrayBuffer {
  const bytes = typeof data === 'string' ? [...Buffer.from(data)] : data;
  return Uint8Array.from([stream, ...bytes]).buffer;
}

function marker(nonce: string, payload: unknown): string {
  return `\x1f${nonce}\x1f${JSON.stringify(payload)}\x1e${nonce}\x1e`;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
}

describe('parseRunCodeOutput', () => {
  it('strips the marker and keeps output on both sides of it', () => {
    const out = `before\n${marker('n1', { result: '2', error: null })}late\n`;
    assert.deepEqual(parseRunCodeOutput(out, 'n1'), { stdout: 'before\nlate\n', result: '2' });
  });

  it('returns the error and ignores a marker with another nonce', () => {
    const forged = marker('other', { result: 'forged', error: null });
    const out = forged + marker('n1', { result: null, error: { name: 'ValueError', value: 'bad' } });
    assert.deepEqual(parseRunCodeOutput(out, 'n1'), {
      stdout: forged,
      error: { name: 'ValueError', value: 'bad' },
    });
  });

  it('leaves stdout alone when the marker is missing or malformed', () => {
    assert.deepEqual(parseRunCodeOutput('plain', 'n1'), { stdout: 'plain' });
    assert.deepEqual(parseRunCodeOutput('\x1fn1\x1f{not json\x1en1\x1e', 'n1'), {
      stdout: '\x1fn1\x1f{not json\x1en1\x1e',
    });
  });
});

describe('Sprite.runCode', () => {
  it('sends the code over stdin and returns stdout, stderr and the result', async () => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const sprite = new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');

    const run = sprite.runCode('print("hi")\n1 + 1', 'python', { cwd: '/app', env: { A: 'b' } });
    await settle();
    const ws = MockWebSocket.instances[0];
    const url = new URL(ws.url);
    assert.deepEqual(url.searchParams.getAll('cmd').slice(0, 2), ['python3', '-c']);
    assert.equal(url.searchParams.get('dir'), '/app');
    const env = url.searchParams.getAll('env');
    assert.ok(env.includes('A=b'));
    const nonce = env.find(value => value.startsWith('SPRITES_RUN_CODE_NONCE='))!.split('=')[1];
    assert.ok(nonce);

    const sent = ws.sent.filter((value): value is Buffer => Buffer.isBuffer(value));
    assert.equal(sent[0][0], StreamID.Stdin);
    assert.equal(sent[0].subarray(1).toString(), 'print("hi")\n1 + 1');
    assert.deepEqual([...sent[1]], [StreamID.StdinEOF]);

    ws.dispatch('message', { data: frame(StreamID.Stdout, `hi\n${marker(nonce, { result: '2', error: null })}`) });
    ws.dispatch('message', { data: frame(StreamID.Stderr, 'warning\n') });
    ws.dispatch('message', { data: frame(StreamID.Exit, [0]) });
    assert.deepEqual(await run, { stdout: 'hi\n', stderr: 'warning\n', result: '2', exitCode: 0 });
  });

  it('resolves rather than rejects when the code raises', async () => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const sprite = new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');

    const run = sprite.runCode('null.x', 'javascript');
    await settle();
    const ws = MockWebSocket.instances[0];
    assert.deepEqual(new URL(ws.url).searchParams.getAll('cmd').slice(0, 2), ['node', '-e']);
    const nonce = new URL(ws.url).searchParams.getAll('env')
      .find(value => value.startsWith('SPRITES_RUN_CODE_NONCE='))!.split('=')[1];
    const error = { name: 'TypeError', value: 'Cannot read properties of null' };
    ws.dispatch('message', { data: frame(StreamID.Stderr, 'TypeError: ...\n') });
    ws.dispatch('message', { data: frame(StreamID.Stdout, marker(nonce, { result: null, error })) });
    ws.dispatch('message', { data: frame(StreamID.Exit, [1]) });
    assert.deepEqual(await run, { stdout: '', stderr: 'TypeError: ...\n', error, exitCode: 1 });
  });

  it('runs bash without a marker and reports its exit code', async () => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const sprite = new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');

    const run = sprite.runCode('echo hi; exit 4', 'bash');
    await settle();
    const ws = MockWebSocket.instances[0];
    assert.equal(new URL(ws.url).searchParams.get('path'), 'bash');
    ws.dispatch('message', { data: frame(StreamID.Stdout, 'hi\n') });
    ws.dispatch('message', { data: frame(StreamID.Exit, [4]) });
    assert.deepEqual(await run, { stdout: 'hi\n', stderr: '', exitCode: 4 });
  });

  it('rejects when the connection closes before the code exits', async () => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const sprite = new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');
    const run = sprite.runCode('import time; time.sleep(60)');
    await settle();
    MockWebSocket.instances[0].close(1006, 'gone');
    await assert.rejects(run, /connection closed before the code finished/);
  });

  it('rejects an unsupported language before connecting', async () => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    const sprite = new SpritesClient('token', { baseURL: 'https://example.test' }).sprite('demo');
    await assert.rejects(() => sprite.runCode('puts 1', 'ruby' as any), TypeError);
    assert.equal(MockWebSocket.instances.length, 0);
  });
});

function hasInterpreter(bin: string): boolean {
  return spawnSync(bin, ['--version']).status === 0;
}

function runDriver(bin: string, flag: string, driver: string, code: string) {
  const nonce = 'test-nonce';
  const child = spawnSync(bin, [flag, driver], {
    input: code,
    env: { ...process.env, SPRITES_RUN_CODE_NONCE: nonce },
    encoding: 'utf8',
  });
  return { exitCode: child.status, stderr: child.stderr, ...parseRunCodeOutput(child.stdout, nonce) };
}

describe('runCode drivers', () => {
  const python = hasInterpreter('python3');

  it('python: returns the last expression and keeps prints', { skip: !python && 'python3 not installed' }, () => {
    const run = runDriver('python3', '-c', PYTHON_DRIVER, 'import math\nprint("hi", end="")\nmath.sqrt(4)');
    assert.deepEqual(run, { exitCode: 0, stderr: '', stdout: 'hi', result: '2.0' });
  });

  it('python: reports an exception with a traceback that hides the driver', { skip: !python && 'python3 not installed' }, () => {
    const run = runDriver('python3', '-c', PYTHON_DRIVER, 'x = 1\n1/0');
    assert.equal(run.exitCode, 1);
    assert.deepEqual(run.error, { name: 'ZeroDivisionError', value: 'division by zero' });
    assert.match(run.stderr, /File "<code>", line 2/);
    assert.doesNotMatch(run.stderr, /_globals|exec\(compile/);
  });

  it('python: no result for a statement, and sys.exit keeps its code', { skip: !python && 'python3 not installed' }, () => {
    assert.deepEqual(runDriver('python3', '-c', PYTHON_DRIVER, 'x = 1'), { exitCode: 0, stderr: '', stdout: '' });
    assert.equal(runDriver('python3', '-c', PYTHON_DRIVER, 'import sys\nsys.exit(3)').exitCode, 3);
  });

  it('python: runs as __main__, so unittest and pickle see the code', { skip: !python && 'python3 not installed' }, () => {
    const tests = runDriver('python3', '-c', PYTHON_DRIVER,
      'import unittest\nclass T(unittest.TestCase):\n    def test_a(self): pass\nunittest.main(exit=False)');
    assert.match(tests.stderr, /Ran 1 test/);
    const pickled = runDriver('python3', '-c', PYTHON_DRIVER, 'import pickle\nclass P: pass\ntype(pickle.loads(pickle.dumps(P()))).__name__');
    assert.equal(pickled.result, "'P'");
  });

  it('python: reports KeyboardInterrupt and exceptions whose str() fails', { skip: !python && 'python3 not installed' }, () => {
    const interrupted = runDriver('python3', '-c', PYTHON_DRIVER, 'raise KeyboardInterrupt');
    assert.deepEqual([interrupted.exitCode, interrupted.error?.name], [1, 'KeyboardInterrupt']);
    assert.doesNotMatch(interrupted.stderr, /<string>/);
    const unprintable = runDriver('python3', '-c', PYTHON_DRIVER, 'class E(Exception):\n  def __str__(self): raise ValueError()\nraise E()');
    assert.deepEqual(unprintable.error, { name: 'E', value: '<exception str() failed>' });
  });

  it('python: a forked child does not write a second marker', { skip: (!python || process.platform === 'win32') && 'needs python3 and fork' }, () => {
    const run = runDriver('python3', '-c', PYTHON_DRIVER, 'import os, time\npid = os.fork()\nif pid: time.sleep(0.2)\npid > 0');
    assert.deepEqual([run.stdout, run.result], ['', 'True']);
  });

  it('python: spawned multiprocessing workers can import the code', { skip: !python && 'python3 not installed' }, () => {
    const run = runDriver('python3', '-c', PYTHON_DRIVER,
      "import multiprocessing as mp\ndef f(x): return x * 2\nif __name__ == '__main__':\n" +
      "    with mp.get_context('spawn').Pool(1) as pool:\n        print(pool.map(f, [1, 2]))\n" +
      'import os\nos.path.exists(__file__)');
    assert.deepEqual([run.stdout.replace(/\r\n/g, '\n'), run.result, run.error], ['[2, 4]\n', 'True', undefined]);
  });

  it('python: reports after the code closes fd 1, and sys.exit sets no error', { skip: !python && 'python3 not installed' }, () => {
    const closed = runDriver('python3', '-c', PYTHON_DRIVER, 'import os\nos.close(1)\n1');
    assert.deepEqual([closed.exitCode, closed.result, closed.error], [0, '1', undefined]);
    const exited = runDriver('python3', '-c', PYTHON_DRIVER, "import sys\nsys.exit('fatal')");
    assert.deepEqual([exited.exitCode, exited.error], [1, undefined]);
    assert.match(exited.stderr, /fatal/);
  });

  it('javascript: reports a late throw from a timer', () => {
    const late = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, "setTimeout(() => { throw new Error('late') }, 10); 5");
    assert.deepEqual([late.exitCode, late.result, late.error], [1, '5', { name: 'Error', value: 'late' }]);
  });

  // spawnSync connects stdout with a socket, which ending shuts down; a Sprite and a shell use a pipe.
  it('javascript: returns the result after the code ends stdout', { skip: process.platform === 'win32' && 'needs sh' }, () => {
    const child = spawnSync('sh', ['-c', '"$0" -e "$1" | cat', process.execPath, JAVASCRIPT_DRIVER], {
      input: 'process.stdout.end(); 1',
      env: { ...process.env, SPRITES_RUN_CODE_NONCE: 'n' },
      encoding: 'utf8',
    });
    assert.deepEqual(parseRunCodeOutput(child.stdout, 'n'), { stdout: '', result: '1' });
  });

  it('javascript: returns the completion value and awaits a promise', () => {
    assert.deepEqual(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'console.log("hi"); 1 + 1'), {
      exitCode: 0, stderr: '', stdout: 'hi\n', result: '2',
    });
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'Promise.resolve({ a: 1 })').result, '{ a: 1 }');
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'require("node:path").sep.length').result, '1');
  });

  it('python: returns the result when the code replaces or closes sys.stdout', { skip: !python && 'python3 not installed' }, () => {
    assert.equal(runDriver('python3', '-c', PYTHON_DRIVER, 'import sys, io\nsys.stdout = io.StringIO()\n1 + 1').result, '2');
    const closed = runDriver('python3', '-c', PYTHON_DRIVER, 'import sys\nprint("x")\nsys.stdout.close()\n3');
    assert.deepEqual([closed.stdout.replace(/\r\n/g, '\n'), closed.result, closed.exitCode], ['x\n', '3', 0]);
  });

  it('javascript: supports import(), object literals and a patched stdout', () => {
    const imported = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, '(async () => (await import("node:path")).sep.length)()');
    assert.deepEqual([imported.result, imported.stderr], ['1', '']);
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, '{a: 1}').result, '{ a: 1 }');
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, '{ let x = 2; x }').result, '2');
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'process.stdout.write = () => true; 7').result, '7');
  });

  it('javascript: driver names stay out of the code scope', () => {
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, "const util = require('node:util'); util.format('%d', 1)").result, "'1'");
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'const vm = 1, nonce = 2; typeof chunks').result, "'undefined'");
  });

  it('javascript: wraps only input that is one {...} in parentheses', () => {
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, '{}\n[1, 2].length').result, '2');
    assert.equal(runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, '{a: 1,\n b: [2]}').result, '{ a: 1, b: [ 2 ] }');
  });

  it('javascript: reports a returned promise that never settles', () => {
    const run = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'new Promise(() => {})');
    assert.equal(run.exitCode, 1);
    assert.deepEqual(run.error, { name: 'Error', value: 'The returned promise never settled' });
  });

  it('javascript: reports an unhandled rejection and an unreadable message', () => {
    const rejected = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'let p = Promise.reject(new Error("x")); 1');
    assert.deepEqual([rejected.exitCode, rejected.error], [1, { name: 'Error', value: 'x' }]);
    assert.doesNotMatch(rejected.stderr, /node:|\[eval\]/);
    const unreadable = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER,
      'const e = new Error("m"); Object.defineProperty(e, "message", { get() { throw 1 } }); throw e');
    assert.deepEqual(unreadable.error, { name: 'Error', value: '<message could not be read>' });
  });

  it('javascript: keeps the error message line when it mentions node:', () => {
    const run = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'throw new Error("cannot reach node: down")');
    assert.match(run.stderr, /Error: cannot reach node: down/);
    assert.match(run.stderr, /throw new Error/);
  });

  it('javascript: reports a thrown error', () => {
    const run = runDriver(process.execPath, '-e', JAVASCRIPT_DRIVER, 'null.x');
    assert.equal(run.exitCode, 1);
    assert.equal(run.error?.name, 'TypeError');
    assert.match(run.stderr, /<code>:1/);
    assert.doesNotMatch(run.stderr, /node:events/);
  });
});

describe('runCode bash driver', { skip: process.platform === 'win32' && 'needs /dev/fd' }, () => {
  it('runs the staged script with stdin at EOF and keeps its exit code', () => {
    const child = spawnSync('bash', ['-c', BASH_DRIVER], { input: 'read x || echo eof; exit 4', encoding: 'utf8' });
    assert.deepEqual([child.stdout, child.status], ['eof\n', 4]);
  });

  it('closes fd 3 and keeps line numbers', () => {
    const child = spawnSync('bash', ['-c', BASH_DRIVER], { input: 'true\ncat <&3\nbad_cmd_xyz', encoding: 'utf8' });
    assert.match(child.stderr, /line 2: 3: Bad file descriptor/);
    assert.match(child.stderr, /line 3: bad_cmd_xyz/);
  });

  it('delivers TERM to the script itself', async () => {
    const child = spawn('bash', ['-c', BASH_DRIVER]);
    child.stdin.end('echo start; sleep 5; echo still-ran');
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    await new Promise(resolve => child.stdout.once('data', resolve));
    const started = Date.now();
    child.kill('SIGTERM');
    const signal = await new Promise(resolve => child.on('exit', (_code, sig) => resolve(sig)));
    assert.equal(signal, 'SIGTERM');
    assert.ok(Date.now() - started < 2000, 'the script should stop without waiting for sleep');
    assert.doesNotMatch(stdout, /still-ran/);
  });
});
