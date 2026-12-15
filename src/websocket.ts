/**
 * WebSocket communication layer for command execution
 *
 * Note: The standard WebSocket API does not expose HTTP error responses
 * on connection failure. For structured APIError handling, see the HTTP
 * client methods in client.ts which use parseAPIError.
 */

import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { StreamID, ControlMessage } from './types.js';

/**
 * Most stdin bytes sent in one WebSocket message. The API closes the exec
 * socket with 1009 when a message is too large: Sprites 1 allows 16 MiB per
 * message, and Sprites 2 allows 1 MiB per frame including the frame header.
 * Half of the smaller limit leaves room for the StreamID byte and framing.
 */
export const STDIN_CHUNK_SIZE = 512 * 1024;

/** How often to re-check bufferedAmount while waiting for the socket to drain. */
const DRAIN_POLL_MS = 2;

/** How a StdinSender reaches its socket. */
export interface StdinSenderOptions {
  /** Send one message on the socket */
  send: (message: Buffer) => void;
  /** The socket's bufferedAmount */
  bufferedAmount: () => number;
  /** Frame one chunk: add the StreamID byte, or return the raw data for TTY */
  frame: (chunk: Buffer) => Buffer;
  /** False once sending must stop (socket or operation closed) */
  canSend: () => boolean;
}

/**
 * Sends stdin over a WebSocket in order, at most STDIN_CHUNK_SIZE bytes per
 * message. A chunk goes out only while bufferedAmount is at most
 * STDIN_CHUNK_SIZE, so a large write doesn't queue unbounded memory in the
 * socket. With nothing queued, write() sends what fits immediately, as a
 * single send did before; the rest is copied, because callers may reuse their
 * buffer once write() returns, and sent as the socket drains.
 */
export class StdinSender {
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(private options: StdinSenderOptions) {}

  /**
   * Send data in chunks. Resolves once every chunk has been handed to the
   * socket; rejects if sending stops first. Rejections are handled, so a
   * caller may ignore the promise.
   */
  write(data: Buffer): Promise<void> {
    const { send, frame, canSend, bufferedAmount } = this.options;
    const chunks: Buffer[] = [];
    let offset = 0;
    do {
      chunks.push(data.subarray(offset, offset + STDIN_CHUNK_SIZE));
      offset += STDIN_CHUNK_SIZE;
    } while (offset < data.length);

    let next = 0;
    if (this.pending === 0) {
      while (next < chunks.length && canSend() && bufferedAmount() <= STDIN_CHUNK_SIZE) {
        send(frame(chunks[next++]));
      }
      if (next === chunks.length) return Promise.resolve();
    }
    const rest = chunks.slice(next).map((chunk) => Buffer.from(chunk));
    return this.enqueue(async () => {
      for (const chunk of rest) {
        await this.drain();
        if (!canSend()) throw new Error('stdin closed before all data was sent');
        send(frame(chunk));
      }
    });
  }

  /** Send a final message (stdin EOF) after every queued write; skipped if sending has stopped. */
  end(message: Buffer): Promise<void> {
    const { send, canSend } = this.options;
    if (this.pending === 0) {
      if (canSend()) send(message);
      return Promise.resolve();
    }
    return this.enqueue(async () => {
      if (canSend()) send(message);
    });
  }

  /** Run task after every earlier task; the queue continues past a failed task. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    this.pending++;
    const run = this.queue.then(task).finally(() => {
      this.pending--;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  /** Resolve once bufferedAmount is at most STDIN_CHUNK_SIZE or sending has stopped. */
  private async drain(): Promise<void> {
    while (this.options.canSend() && this.options.bufferedAmount() > STDIN_CHUNK_SIZE) {
      await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
    }
  }
}

/** Prefix a stdin chunk with the Stdin StreamID byte (non-TTY protocol). */
export function stdinFrame(chunk: Buffer): Buffer {
  const message = Buffer.allocUnsafe(chunk.length + 1);
  message[0] = StreamID.Stdin;
  chunk.copy(message, 1);
  return message;
}

/**
 * WebSocket command execution handler
 */
export class WSCommand extends EventEmitter {
  private ws: WebSocket | null = null;
  private exitCode: number = -1;
  private tty: boolean;
  private started: boolean = false;
  private done: boolean = false;
  private closeRequested: boolean = false;
  private stdinSender: StdinSender | null = null;
  /** Set while start() waits for the attached session's session_info */
  private applySessionInfo: ((info: any) => void) | null = null;

  /** Whether this is attaching to an existing session */
  isAttach: boolean = false;

  readonly stdout: Writable;
  readonly stderr: Writable;

  constructor(
    private url: string,
    private headers: Record<string, string>,
    tty: boolean = false
  ) {
    super();
    this.tty = tty;
    this.stdout = new Writable({
      write: () => {}, // No-op, actual writing happens in message handler
    });
    this.stderr = new Writable({
      write: () => {}, // No-op, actual writing happens in message handler
    });
  }

  /**
   * Start the WebSocket connection
   */
  async start(): Promise<void> {
    if (this.started) {
      throw new Error('WSCommand already started');
    }
    this.started = true;

    return new Promise((resolve, reject) => {
      let resolved = false;

      try {
        this.ws = new WebSocket(this.url, {
          headers: this.headers,
        });

        this.ws.binaryType = 'arraybuffer';

        this.ws.addEventListener('open', async () => {
          if (this.closeRequested) {
            this.ws?.close(1000, '');
            return;
          }

          // When attaching to an existing session, wait for session_info to determine TTY mode
          if (this.isAttach) {
            try {
              await this.waitForSessionInfo();
            } catch (err) {
              reject(err);
              return;
            }
          }

          resolved = true;
          resolve();
        });

        this.ws.addEventListener('error', (event: any) => {
          const msg = event?.message || event?.error?.message || event?.error || 'unknown';
          const error = new Error(`WebSocket error: ${msg} (url: ${this.url})`);
          this.emit('error', error);
          if (!resolved) {
            reject(error);
          }
        });

        this.ws.addEventListener('message', (event) => {
          this.handleMessage(event);
        });

        this.ws.addEventListener('close', (event) => {
          if (!resolved) {
            const error = new Error(`WebSocket closed before open: code=${event.code} reason=${event.reason || 'none'} (url: ${this.url})`);
            this.emit('error', error);
            reject(error);
            return;
          }
          this.handleClose(event);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * Wait for session_info message when attaching to a session.
   * Sets TTY mode based on the session's actual mode.
   */
  private waitForSessionInfo(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.applySessionInfo = null;
        reject(new Error('Timeout waiting for session_info'));
      }, 10_000);

      // handleMessage calls this before it emits the message. A listener
      // may write to stdin or resize from its session_info callback, and
      // both depend on the mode.
      this.applySessionInfo = (info) => {
        clearTimeout(timeout);
        this.applySessionInfo = null;
        this.tty = info.tty === true;
        resolve();
      };
    });
  }

  /**
   * Handle incoming WebSocket messages
   */
  private handleMessage(event: MessageEvent): void {
    if (typeof event.data === 'string') {
      // Text message - control or notification, sent in TTY and non-TTY mode
      let msg: any;
      try {
        msg = JSON.parse(event.data);
      } catch {
        // Not JSON, treat as raw text
        this.emit('message', event.data);
        return;
      }
      if (msg?.type === 'session_info') {
        this.applySessionInfo?.(msg);
      }
      // Read the exit code and store it before listeners run. A listener
      // can close the command or change the message, and the result has
      // to stay the one the server sent.
      const exitCode = msg?.type === 'exit'
        ? (typeof msg.exit_code === 'number' ? msg.exit_code : 0)
        : null;
      if (exitCode !== null && !this.done) {
        this.exitCode = exitCode;
      }
      this.emit('message', msg);
      if (exitCode !== null) {
        this.finish(exitCode);
      }
    } else if (this.tty) {
      // TTY mode - binary is raw terminal data
      const buffer = Buffer.from(event.data as ArrayBuffer);
      this.emit('stdout', buffer);
    } else {
      // Non-TTY mode - stream-based protocol
      const data = Buffer.from(event.data as ArrayBuffer);
      if (data.length === 0) return;

      const streamId = data[0] as StreamID;
      const payload = data.subarray(1);

      switch (streamId) {
        case StreamID.Stdout:
          this.emit('stdout', payload);
          break;
        case StreamID.Stderr:
          this.emit('stderr', payload);
          break;
        case StreamID.Exit:
          this.finish(payload.length > 0 ? payload[0] : 0);
          break;
      }
    }
  }

  /**
   * Record the exit code, emit 'exit' and close the socket.
   *
   * Emit 'exit' immediately. The server holds the WS open ~5s after
   * sending EXIT before initiating its own close handshake, so
   * waiting for handleClose to fire 'exit' adds a fixed ~5s tax to
   * every exec. Fire-and-forget close — matches the Elixir SDK.
   */
  private finish(exitCode: number): void {
    if (!this.done) {
      this.done = true;
      this.exitCode = exitCode;
      this.emit('exit', this.exitCode);
    }
    this.close();
  }

  /**
   * Handle WebSocket close
   */
  private handleClose(event: CloseEvent): void {
    if (!this.done) {
      this.done = true;

      // If we're in TTY mode and haven't received an exit code, determine it from close event
      if (this.tty && this.exitCode === -1) {
        this.exitCode = event.code === 1000 ? 0 : 1;
      }

      this.emit('exit', this.exitCode);
    }
  }

  /**
   * Write data to stdin, split into messages of at most STDIN_CHUNK_SIZE bytes.
   * Throws if the socket isn't open; the promise resolves once every chunk has
   * been handed to the socket, and rejects if it closes first.
   */
  writeStdin(data: Buffer): Promise<void> {
    return this.stdin().write(data);
  }

  /**
   * Send stdin EOF after every queued stdin write (non-TTY only)
   */
  sendStdinEOF(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.tty) return Promise.resolve();
    return this.stdin().end(Buffer.from([StreamID.StdinEOF]));
  }

  /**
   * The stdin sender for the open socket; throws if the socket isn't open.
   */
  private stdin(): StdinSender {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not open');
    }
    // Created on first use, after start() has settled TTY mode for attaches.
    this.stdinSender ??= new StdinSender({
      send: (message) => ws.send(message),
      bufferedAmount: () => ws.bufferedAmount,
      frame: (chunk) => (this.tty ? chunk : stdinFrame(chunk)),
      canSend: () => ws.readyState === WebSocket.OPEN,
    });
    return this.stdinSender;
  }

  /**
   * Send resize control message (TTY only)
   */
  resize(cols: number, rows: number): void {
    if (!this.tty || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const msg: ControlMessage = { type: 'resize', cols, rows };
    this.ws.send(JSON.stringify(msg));
  }

  /**
   * Send a signal to the remote process
   */
  signal(sig: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const msg = { type: 'signal', signal: sig };
    this.ws.send(JSON.stringify(msg));
  }

  /**
   * Get the current TTY mode
   */
  isTTY(): boolean {
    return this.tty;
  }

  /**
   * Get the exit code
   */
  getExitCode(): number {
    return this.exitCode;
  }

  /**
   * Check if the command is done
   */
  isDone(): boolean {
    return this.done;
  }

  /**
   * Close the WebSocket connection
   */
  close(): void {
    this.closeRequested = true;

    if (!this.done) {
      this.done = true;
      this.emit('exit', this.exitCode);
    }

    if (this.ws && (
      this.ws.readyState === WebSocket.CONNECTING ||
      this.ws.readyState === WebSocket.OPEN
    )) {
      this.ws.close(1000, '');
    }
  }

  /**
   * Wait for the command to complete
   */
  async wait(): Promise<number> {
    if (this.done) {
      return this.exitCode;
    }

    return new Promise((resolve) => {
      this.once('exit', (code) => {
        resolve(code);
      });
    });
  }
}
