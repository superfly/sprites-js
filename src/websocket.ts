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
 * WebSocket command execution handler
 */
export class WSCommand extends EventEmitter {
  private ws: WebSocket | null = null;
  private exitCode: number = -1;
  private tty: boolean;
  private started: boolean = false;
  private done: boolean = false;
  private closeRequested: boolean = false;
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
   * Write data to stdin
   */
  writeStdin(data: Buffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not open');
    }

    if (this.tty) {
      this.ws.send(data);
    } else {
      const message = Buffer.allocUnsafe(data.length + 1);
      message[0] = StreamID.Stdin;
      data.copy(message, 1);
      this.ws.send(message);
    }
  }

  /**
   * Send stdin EOF
   */
  sendStdinEOF(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    if (!this.tty) {
      const message = Buffer.from([StreamID.StdinEOF]);
      this.ws.send(message);
    }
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
