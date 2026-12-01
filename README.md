# Sprites JavaScript/TypeScript SDK

Remote command execution for Sprites, with an API that mirrors Node.js `child_process`.

## Requirements

- Node.js 24.0.0 or later for the full API
- No external dependencies
- Also loads in runtimes without Node built-ins, such as Convex, Cloudflare
  Workers, Deno and browsers, with a smaller feature set (see
  [Outside Node](#outside-node))

## Installation

```bash
npm install @fly/sprites
```

## Quick Start

```typescript
import { SpritesClient } from '@fly/sprites';

const client = new SpritesClient(process.env.SPRITES_TOKEN!);
const sprite = client.sprite('my-sprite');

// Event-based API (most Node.js-like)
const cmd = sprite.spawn('ls', ['-la']);
cmd.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
});
cmd.on('exit', (code) => {
  console.log(`Exited with code ${code}`);
});

// Promise-based API
const { stdout } = await sprite.exec('echo hello');
console.log(stdout); // 'hello\n'
```

## API Reference

### SpritesClient

Main client for interacting with the Sprites API.

```typescript
const client = new SpritesClient(token, options);
```

**Options:**
- `baseURL`: API base URL (default: https://api.sprites.dev)
- `timeout`: HTTP request timeout in ms (default: 30000)
- `controlMode`: use multiplexed control connections for supported operations (default: false)
- `userAgent`: product tokens appended to the SDK's `User-Agent`, such as `sprites-convex/0.1.0`, so an integration built on the SDK shows up in Fly's traffic

**Methods:**
- `sprite(name: string): Sprite` - Get a handle to a sprite
- `createSprite(name: string, options?: CreateSpriteOptions): Promise<Sprite>` - Create a new sprite
- `createSprite(name: string, config?: SpriteConfig, options?: Omit<CreateSpriteOptions, 'config'>): Promise<Sprite>` - Backward-compatible creation form
- `getSprite(name: string): Promise<Sprite>` - Get sprite information
- `listSprites(options?: ListOptions): Promise<SpriteList>` - List sprites
- `watchSprites(options?): Promise<SpriteListStream>` - Stream live sprite state and organization counts
- `listAllSprites(prefix?: string): Promise<Sprite[]>` - List all sprites (handles pagination)
- `deleteSprite(name: string): Promise<void>` - Delete a sprite
- `upgradeSprite(name: string): Promise<void>` - Upgrade a sprite
- `restartSprite(name: string): Promise<RestartSpriteResult>` - Restart the backing machine
- `checkSprite(name: string): Promise<SpriteCheck>` - Check sprite health
- `updateSprite(name: string, options: UpdateSpriteOptions): Promise<Sprite>` - Update URL settings and/or labels
- `updateURLSettings(name: string, settings: URLSettings): Promise<void>` - Update only URL access settings
- `static createToken(flyMacaroon: string, orgSlug: string, inviteCode?: string): Promise<string>` - Create an access token

Creation options include `config`, `environment`, `urlSettings`, `labels`, `waitForCapacity`, and the `default` or `dev` `runtime`. List options include `prefix`, `maxResults`, `continuationToken`, and `bulkLoad`.

### Sprite

Represents a sprite instance.

```typescript
const sprite = client.sprite('my-sprite');
```

**Command Execution Methods:**

```typescript
// Event-based (mirrors child_process.spawn)
spawn(command: string, args?: string[], options?: SpawnOptions): SpriteCommand

// Promise-based (mirrors child_process.exec)
exec(command: string, options?: ExecOptions): Promise<ExecResult>

// Promise-based with separate args (mirrors child_process.execFile)
execFile(file: string, args?: string[], options?: ExecOptions): Promise<ExecResult>

// Run a snippet of Python, JavaScript or bash and get its last value back
runCode(code: string, language?: 'python' | 'javascript' | 'bash', options?: RunCodeOptions): Promise<RunCodeResult>
```

**Session Methods:**
- `createSession(command: string, args?: string[], options?: SpawnOptions): SpriteCommand` - Create a detachable session
- `attachSession(sessionId: string, options?: SpawnOptions): SpriteCommand` - Attach to a session
- `listSessions(): Promise<Session[]>` - List active sessions

**Management Methods:**
- `delete(): Promise<void>` - Delete the sprite
- `destroy(): Promise<void>` - Alias for delete
- `upgrade(): Promise<void>` - Upgrade the sprite
- `restart(): Promise<RestartSpriteResult>` - Restart the backing machine
- `check(): Promise<SpriteCheck>` - Check sprite health
- `update(options: UpdateSpriteOptions): Promise<Sprite>` - Update URL settings and/or labels
- `updateURLSettings(settings: URLSettings): Promise<void>` - Update URL access settings

`Sprite` also exposes checkpoint, service, network-policy, filesystem, port-proxy, and control-connection methods. All resource names and IDs are safely path-encoded by the SDK.

Current environment APIs include:

- `execFileHTTP(...)` for non-TTY execution without WebSockets
- `killSession(...)` with an async iterable progress stream
- `watchPorts()` for snapshots and live port events
- `restartService(...)` and `getServiceLogs(...)`
- network, privileges, and resource policy get/update/delete operations
- filesystem ownership changes and live filesystem watching

> **HTTP exec framing:** `exec`, `execFile`, and `runCode` require
> length-framed output (`Sprites-Exec-Frames: length`) when they use HTTP,
> which the API serves for provider-backed Sprites. Legacy Sprites refuse
> framed exec with a 400 `framed_exec_unsupported` before the command runs;
> reach them with the WebSocket transport from Node.js, Bun, or Deno. If an
> API too old to frame answers anyway, the SDK rejects the response, and the
> command may already have started. `execFileHTTP` still accepts unframed
> responses for compatibility. Use it with those only if the response's chunk
> boundaries are preserved, since splitting or merging chunks can corrupt
> output.

### SpriteCommand

Represents a running command. Extends EventEmitter.

**Properties:**
- `stdin: Writable` - Standard input stream
- `stdout: Readable` - Standard output stream
- `stderr: Readable` - Standard error stream

**Methods:**
- `wait(): Promise<number>` - Wait for exit and return exit code
- `kill(signal?: string): void` - Kill the command
- `close(): void` - Close the command's WebSocket and end its output streams
- `resize(cols: number, rows: number): void` - Resize TTY (if TTY mode enabled)
- `exitCode(): number` - Get exit code (-1 if not exited)

**Events:**
- `exit` - `(code: number) => void` - Emitted when command exits
- `error` - `(error: Error) => void` - Emitted on error
- `message` - `(msg: any) => void` - Emitted for text messages (e.g., port notifications)

### Spawn Options

```typescript
interface SpawnOptions {
  cwd?: string;                    // Working directory
  env?: Record<string, string>;    // Environment variables
  tty?: boolean;                   // Enable TTY mode
  rows?: number;                   // TTY rows
  cols?: number;                   // TTY columns
  detachable?: boolean;            // Create detachable session
  sessionId?: string;              // Attach to existing session
  controlMode?: boolean;           // Enable control mode
}
```

### Exec Options

Extends SpawnOptions with:
- `encoding?: BufferEncoding | 'buffer'` - Output encoding (default: 'utf8'). Use `'buffer'` for bytes.
- `maxBuffer?: number` - Maximum buffer size (default: 10MB)
- `signal?: AbortSignal` - Abort execution and close the connection
- `timeout?: number` - Abort execution after this many milliseconds (`0` disables the timeout)
- `input?: string | Uint8Array` - Bytes written to stdin, followed by EOF (not with `tty`)
- `transport?: 'websocket' | 'http'` - How to reach the Sprite. By default the exec WebSocket where the runtime can open one with auth headers (Node.js, Bun, Deno), otherwise HTTP

## Outside Node

Import `@fly/sprites` in Convex actions, Cloudflare Workers, Deno, and browser
code. The SDK loads without Node built-ins, and TypeScript can check it with
web types alone.

- The REST API works: creating, listing and managing Sprites, checkpoints,
  services, policies and the filesystem API.
- `exec`, `execFile`, and `runCode` choose HTTP in Workers and other runtimes
  without a WebSocket constructor that sends auth headers. Pass
  `transport: 'http'` to choose HTTP on Node too. HTTP exec works with
  provider-backed Sprites only, runs up to 10 minutes, and has no TTY or
  session attachment.
- `readFile(path, null)` and `encoding: 'buffer'` return `Uint8Array` in
  runtimes without `Buffer`. Use `Uint8Array` operations on binary outputs in
  shared code. TypeScript exposes `Buffer` methods when Node types are in scope.
  In runtimes without `Buffer`, exec supports UTF-8 text and raw bytes.
- `spawn`, session attachment, port forwarding, live filesystem watching,
  and control connections require Node-compatible APIs.

Browser requests to the default API fail CORS preflight. Point `baseURL` to
the absolute URL of a same-origin backend or a CORS-enabled gateway that
allows `Authorization`, `Content-Type`, and any `Fly-Client-*` request
headers. For HTTP exec, the gateway must forward the binary body and the
`Sprites-Exec-Frames` response header. If the gateway is cross-origin, expose
that header with `Access-Control-Expose-Headers`. A server-side proxy can
hold the Sprites credentials.

```typescript
// In a Convex action
import { SpritesClient } from '@fly/sprites';

const client = new SpritesClient(process.env.SPRITES_TOKEN!, { userAgent: 'my-app/1.0' });
const { stdout } = await client.sprite('my-sprite').exec('uname -a');
```

## Examples

### Basic Command Execution

```typescript
// Streaming output
const cmd = sprite.spawn('ls', ['-la']);
cmd.stdout.pipe(process.stdout);
cmd.stderr.pipe(process.stderr);
await cmd.wait();

// Capture output
const { stdout, stderr } = await sprite.exec('ls -la');
console.log(stdout);
```

WebSocket commands may remain quiet for extended periods; the SDK waits for the
server to report command completion instead of treating a lack of output as a
connection failure.

### Running Code

`runCode` runs a snippet with `python3` (the default), `node` or `bash` on the
Sprite and returns its output and the value of its last expression, the way a
REPL or notebook cell does. The code is sent over stdin, so it can be any size.

```typescript
const run = await sprite.runCode('import math\nprint("computing")\nmath.sqrt(2)');
run.stdout;   // 'computing\n'
run.result;   // '1.4142135623730951'
run.exitCode; // 0

const js = await sprite.runCode('const xs = [1, 2, 3]; xs.map(x => x * 2)', 'javascript');
js.result;    // '[ 2, 4, 6 ]'
```

`result` is the Python `repr()` or Node `util.inspect()` text of the last
expression. It is undefined when the code ends in a statement, the value is
`None` or `undefined`, or the language is bash. In JavaScript a returned promise
is awaited, so wrap `await` in an async function: `(async () => { ... })()`.

Code that raises resolves rather than rejects, with `error` (`{ name, value }`),
the traceback in `stderr` and the interpreter's `exitCode`. Code that exits on
purpose (`sys.exit(2)`, `process.exit(2)`) sets only `exitCode`, so check it as
well as `error`. Timeouts, aborts and connection failures still reject.
`RunCodeOptions` takes `cwd`, `env`, `timeout`, `signal`, `maxBuffer`, and
`transport`.

In JavaScript, a throw from a timer or an unhandled rejection also sets `error`,
and `result` keeps the last value if it was reached.

Each call starts a new interpreter, so variables don't carry over between calls.
Files written to the Sprite do. In Python, `__file__` is a temporary copy of the
code, so `multiprocessing` workers can import it. In bash, `$0` is `/dev/fd/3`,
which is already closed, so the script can't read itself.

### TTY Mode

```typescript
const cmd = sprite.spawn('bash', [], {
  tty: true,
  rows: 24,
  cols: 80,
});

process.stdin.pipe(cmd.stdin);
cmd.stdout.pipe(process.stdout);

// Resize terminal
cmd.resize(100, 30);
```

### Port Notifications

```typescript
const cmd = sprite.spawn('python', ['app.py']);

cmd.on('message', (msg) => {
  if (msg.type === 'port_opened') {
    console.log(`Port ${msg.port} opened by PID ${msg.pid}`);
    // Start local proxy, etc.
  }
});
```

### Detachable Sessions

```typescript
// Create a detachable session
const session = sprite.createSession('bash');
await session.wait();

// List sessions
const sessions = await sprite.listSessions();
console.log(sessions);

// Attach to a session
const attached = sprite.attachSession(sessions[0].id);
```

### Error Handling

```typescript
import { ExecError } from '@fly/sprites';

try {
  await sprite.exec('false');
} catch (error) {
  if (error instanceof ExecError) {
    console.log('Exit code:', error.exitCode);
    console.log('Stdout:', error.stdout);
    console.log('Stderr:', error.stderr);
  }
}
```

### Usage attribution

The SDK adds privacy-safe client signals to Sprites API requests and WebSocket
handshakes. These include coarse process context in `Fly-Client-*` headers and
the SDK version in `User-Agent`; they do not include command arguments or
environment values.

Set `SPRITES_CLIENT_SIGNALS=0` to disable client-signal detection and headers.
The SDK version remains in `User-Agent`. The values `off`, `false`, `no`, and
`disabled` are also accepted.

Signals are detected once per process, on the first API call, so set this
before the first request. Changing it afterwards has no effect.

Libraries built on the SDK can name themselves with the client's `userAgent`
option, which is appended to `User-Agent` on that client's requests.

### Sprite Management

```typescript
// Create a sprite
const sprite = await client.createSprite('my-sprite', {
  config: {
    ramMB: 512,
    cpus: 1,
    region: 'ord',
  },
  urlSettings: { auth: 'sprite', privateAccess: 'admins' },
  labels: ['development'],
  waitForCapacity: true,
  runtime: 'dev',
});

// List sprites
const sprites = await client.listAllSprites();

// Update and inspect lifecycle state
await sprite.update({ labels: ['development', 'typescript'] });
const health = await sprite.check();
await sprite.restart();

// Delete a sprite
await sprite.delete();
```

## License

MIT
