/**
 * Sprite class representing a sprite instance
 */

import { SpritesClient } from './client.js';
import { authHeaders } from './client-signals.js';
import { SpriteCommand, SessionKillStream, spawn, exec, execFile, execFileHTTP, killSession } from './exec.js';
import { runCode } from './code.js';
import { CheckpointStream, RestoreStream } from './checkpoint.js';
import { ProxySession, proxyPort, proxyPorts } from './proxy.js';
import {
  ServiceLogStream,
  listServices,
  getService,
  createService,
  deleteService,
  startService,
  stopService,
  restartService,
  getServiceLogs,
  signalService,
} from './services.js';
import {
  getNetworkPolicy,
  updateNetworkPolicy,
  getPrivilegesPolicy,
  updatePrivilegesPolicy,
  deletePrivilegesPolicy,
  getResourcesPolicy,
  updateResourcesPolicy,
  deleteResourcesPolicy,
} from './policy.js';
import {
  listAutomations,
  getAutomation,
  createAutomation,
  updateAutomation,
  deleteAutomation,
  runAutomation,
} from './automations.js';
import { SpriteFilesystem } from './filesystem.js';
import { ControlConnection, getControlConnection, closeControlConnection, hasControlConnection } from './control.js';
import type {
  SpawnOptions,
  ExecOptions,
  ExecResult,
  Session,
  SpriteConfig,
  Checkpoint,
  URLSettings,
  PortMapping,
  ServiceWithState,
  ServiceRequest,
  NetworkPolicy,
  UpdateSpriteOptions,
  RestartSpriteResult,
  SpriteCheck,
  HTTPExecOptions,
  PrivilegesPolicy,
  ResourcesPolicy,
  RunCodeLanguage,
  RunCodeOptions,
  RunCodeResult,
  Automation,
  AutomationRequest,
} from './types.js';
import { PortWatcher } from './watch.js';

/**
 * Represents a sprite instance
 */
export class Sprite {
  // Core properties
  readonly name: string;
  readonly client: SpritesClient;

  // Additional properties from API
  id?: string;
  organizationName?: string;
  status?: string;
  config?: SpriteConfig;
  environment?: Record<string, string>;
  createdAt?: Date;
  updatedAt?: Date;
  url?: string;
  urlSettings?: URLSettings;
  bucketName?: string;
  primaryRegion?: string;
  version?: string;
  environmentVersion?: string;
  labels: string[] = [];
  lastRunningAt?: Date;
  lastWarmingAt?: Date;

  constructor(name: string, client: SpritesClient) {
    this.name = name;
    this.client = client;
  }

  /**
   * Spawn a command on the sprite (event-based API, most Node.js-like)
   */
  spawn(command: string, args: string[] = [], options: SpawnOptions = {}): SpriteCommand {
    return spawn(this, command, args, options);
  }

  /**
   * Execute a command and return a promise with the output
   */
  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    return exec(this, command, options);
  }

  /**
   * Execute a file with arguments and return a promise with the output
   */
  async execFile(file: string, args: string[] = [], options: ExecOptions = {}): Promise<ExecResult> {
    return execFile(this, file, args, options);
  }

  /** Execute a non-TTY command over HTTP without a WebSocket. */
  async execFileHTTP(file: string, args: string[] = [], options: HTTPExecOptions = {}): Promise<ExecResult> {
    return execFileHTTP(this, file, args, options);
  }

  /**
   * Run a snippet of code and return its stdout, stderr and the value of its last expression.
   *
   * Code that raises or exits non-zero resolves with `error` and `exitCode` set rather than
   * rejecting. Timeouts, aborts and connection failures still reject.
   *
   * @param code - Source code, sent to the interpreter over stdin
   * @param language - `python` (python3, the default), `javascript` (node) or `bash`
   *
   * @example
   * ```typescript
   * const run = await sprite.runCode('import math\nmath.sqrt(2)');
   * run.result; // '1.4142135623730951'
   * ```
   */
  async runCode(code: string, language: RunCodeLanguage = 'python', options: RunCodeOptions = {}): Promise<RunCodeResult> {
    return runCode(this, code, language, options);
  }

  /**
   * Create a detachable tmux session
   */
  createSession(command: string, args: string[] = [], options: SpawnOptions = {}): SpriteCommand {
    return spawn(this, command, args, {
      ...options,
      detachable: true,
      tty: true,
    });
  }

  /**
   * Attach to an existing session
   */
  attachSession(sessionId: string, options: SpawnOptions = {}): SpriteCommand {
    return spawn(this, 'tmux', ['attach', '-t', sessionId], {
      ...options,
      sessionId,
      tty: true,
    });
  }

  /**
   * List active sessions
   */
  async listSessions(): Promise<Session[]> {
    const response = await fetch(`${this.baseURL()}/exec`, {
      method: 'GET',
      headers: authHeaders(this.client.token),
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Failed to list sessions (status ${response.status}): ${body}`);
    }

    const result: any = await response.json();
    const sessions: Session[] = [];

    if (result.sessions && Array.isArray(result.sessions)) {
      for (const s of result.sessions) {
        const session: Session = {
          id: s.id,
          command: s.command,
          workdir: s.workdir || '',
          created: new Date(s.created),
          bytesPerSecond: s.bytes_per_second || 0,
          isActive: s.is_active || false,
          tty: s.tty || false,
        };

        if (s.last_activity) {
          session.lastActivity = new Date(s.last_activity);
        }

        sessions.push(session);
      }
    }

    return sessions;
  }

  /** Kill an active session and stream progress. */
  async killSession(sessionId: string, signal?: string, timeout?: string): Promise<SessionKillStream> {
    return killSession(this, sessionId, signal, timeout);
  }

  /** Watch listening ports and future port changes. */
  async watchPorts(): Promise<PortWatcher> {
    const watcher = new PortWatcher(this.client, this.name);
    await watcher.connect();
    return watcher;
  }

  /**
   * Delete this sprite
   */
  async delete(): Promise<void> {
    await this.client.deleteSprite(this.name);
  }

  /**
   * Alias for delete()
   */
  async destroy(): Promise<void> {
    await this.delete();
  }

  /**
   * Upgrade this sprite to the latest version
   */
  async upgrade(): Promise<void> {
    await this.client.upgradeSprite(this.name);
  }

  /** Restart the machine backing this Sprite. */
  async restart(): Promise<RestartSpriteResult> {
    return this.client.restartSprite(this.name);
  }

  /** Check this Sprite's current health. */
  async check(): Promise<SpriteCheck> {
    return this.client.checkSprite(this.name);
  }

  /**
   * Create a checkpoint with an optional comment.
   * Returns a CheckpointStream for reading progress messages.
   */
  async createCheckpoint(comment?: string): Promise<CheckpointStream> {
    const body: any = {};
    if (comment) body.comment = comment;
    const response = await fetch(`${this.baseURL()}/checkpoint`, {
      method: 'POST',
      headers: authHeaders(this.client.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      // No timeout: checkpoint streams can be long-running
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to create checkpoint (status ${response.status}): ${text}`);
    }
    return new CheckpointStream(response);
  }

  /**
   * List checkpoints
   * @param historyFilter - Optional filter for checkpoint history
   */
  async listCheckpoints(historyFilter?: string): Promise<Checkpoint[]> {
    let url = `${this.baseURL()}/checkpoints`;
    if (historyFilter) {
      url += `?history=${encodeURIComponent(historyFilter)}`;
    }
    const response = await fetch(url, {
      method: 'GET',
      headers: authHeaders(this.client.token),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to list checkpoints (status ${response.status}): ${text}`);
    }
    const raw = await response.json() as any[];
    return raw.map((cp) => ({
      id: cp.id,
      createTime: new Date(cp.create_time),
      comment: cp.comment,
      history: cp.history,
      isAuto: cp.is_auto,
      sourceId: cp.source_id,
      health: cp.health,
    }));
  }

  /**
   * Get checkpoint details
   */
  async getCheckpoint(id: string): Promise<Checkpoint> {
    const response = await fetch(`${this.baseURL()}/checkpoints/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: authHeaders(this.client.token),
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 404) {
      throw new Error(`Checkpoint not found: ${id}`);
    }
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to get checkpoint (status ${response.status}): ${text}`);
    }
    const cp = await response.json() as any;
    return {
      id: cp.id,
      createTime: new Date(cp.create_time),
      comment: cp.comment,
      history: cp.history,
      isAuto: cp.is_auto,
      sourceId: cp.source_id,
      health: cp.health,
    };
  }

  /**
   * Restore from a checkpoint.
   * Returns a RestoreStream for reading progress messages.
   */
  async restoreCheckpoint(id: string): Promise<RestoreStream> {
    const response = await fetch(`${this.baseURL()}/checkpoints/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      headers: authHeaders(this.client.token),
      // No timeout: restore streams can be long-running
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to restore checkpoint (status ${response.status}): ${text}`);
    }
    return new RestoreStream(response);
  }

  /**
   * Update URL authentication settings
   * @param settings - URL settings with auth: "public" for no auth, "sprite" for authenticated
   */
  async updateURLSettings(settings: URLSettings): Promise<void> {
    await this.client.updateURLSettings(this.name, settings);
  }

  /** Partially update mutable settings and return the refreshed Sprite. */
  async update(options: UpdateSpriteOptions): Promise<Sprite> {
    return this.client.updateSprite(this.name, options);
  }

  /**
   * Create a proxy session for a single port
   * @param localPort - Local port to listen on
   * @param remotePort - Remote port to connect to on the sprite
   * @param remoteHost - Optional remote host (defaults to "localhost")
   */
  async proxyPort(
    localPort: number,
    remotePort: number,
    remoteHost?: string
  ): Promise<ProxySession> {
    return proxyPort(this.client, this.name, localPort, remotePort, remoteHost);
  }

  /**
   * Create proxy sessions for multiple port mappings
   * @param mappings - Array of port mappings
   */
  async proxyPorts(mappings: PortMapping[]): Promise<ProxySession[]> {
    return proxyPorts(this.client, this.name, mappings);
  }

  // ========== Services API ==========

  /**
   * List all services on this sprite
   */
  async listServices(): Promise<ServiceWithState[]> {
    return listServices(this.client, this.name);
  }

  /**
   * Get a specific service
   */
  async getService(serviceName: string): Promise<ServiceWithState> {
    return getService(this.client, this.name, serviceName);
  }

  /**
   * Create a service (starts automatically with log streaming)
   * @param serviceName - Name for the service
   * @param config - Service configuration
   * @param duration - Optional monitoring duration (e.g., "5s", "30s")
   * @returns Stream of log events during startup
   */
  async createService(
    serviceName: string,
    config: ServiceRequest,
    duration?: string
  ): Promise<ServiceLogStream> {
    return createService(this.client, this.name, serviceName, config, duration);
  }

  /**
   * Delete a service
   */
  async deleteService(serviceName: string): Promise<void> {
    return deleteService(this.client, this.name, serviceName);
  }

  /**
   * Start a service
   * @param serviceName - Service to start
   * @param duration - Optional monitoring duration (e.g., "5s", "30s")
   * @returns Stream of log events
   */
  async startService(
    serviceName: string,
    duration?: string
  ): Promise<ServiceLogStream> {
    return startService(this.client, this.name, serviceName, duration);
  }

  /**
   * Stop a service
   * @param serviceName - Service to stop
   * @param timeout - Optional stop timeout (e.g., "10s")
   * @returns Stream of log events
   */
  async stopService(
    serviceName: string,
    timeout?: string
  ): Promise<ServiceLogStream> {
    return stopService(this.client, this.name, serviceName, timeout);
  }

  async restartService(serviceName: string, duration?: string): Promise<ServiceLogStream> {
    return restartService(this.client, this.name, serviceName, duration);
  }

  async getServiceLogs(
    serviceName: string,
    options: { lines?: number; duration?: string } = {}
  ): Promise<ServiceLogStream> {
    return getServiceLogs(this.client, this.name, serviceName, options);
  }

  /**
   * Send a signal to a service
   * @param serviceName - Service to signal
   * @param signal - Signal to send (e.g., "TERM", "KILL", "HUP")
   */
  async signalService(serviceName: string, signal: string): Promise<void> {
    return signalService(this.client, this.name, serviceName, signal);
  }

  // ========== Policy API ==========

  /**
   * Get the current network policy
   */
  async getNetworkPolicy(): Promise<NetworkPolicy> {
    return getNetworkPolicy(this.client, this.name);
  }

  /**
   * Update the network policy
   */
  async updateNetworkPolicy(policy: NetworkPolicy): Promise<void> {
    return updateNetworkPolicy(this.client, this.name, policy);
  }

  async getPrivilegesPolicy(): Promise<PrivilegesPolicy> {
    return getPrivilegesPolicy(this.client, this.name);
  }

  async updatePrivilegesPolicy(policy: PrivilegesPolicy): Promise<void> {
    return updatePrivilegesPolicy(this.client, this.name, policy);
  }

  async deletePrivilegesPolicy(): Promise<void> {
    return deletePrivilegesPolicy(this.client, this.name);
  }

  async getResourcesPolicy(): Promise<ResourcesPolicy> {
    return getResourcesPolicy(this.client, this.name);
  }

  async updateResourcesPolicy(policy: ResourcesPolicy): Promise<void> {
    return updateResourcesPolicy(this.client, this.name, policy);
  }

  async deleteResourcesPolicy(): Promise<void> {
    return deleteResourcesPolicy(this.client, this.name);
  }

  // ========== Automations API ==========

  /**
   * List all automations on this sprite
   */
  async listAutomations(): Promise<Automation[]> {
    return listAutomations(this.client, this.name);
  }

  /**
   * Get a specific automation
   */
  async getAutomation(automationName: string): Promise<Automation> {
    return getAutomation(this.client, this.name, automationName);
  }

  /**
   * Create an automation, or update it if one with this name exists
   * @param automationName - Letters, digits, `_` and `-`, up to 64 characters
   * @param request - `when` is required when creating
   */
  async createAutomation(automationName: string, request: AutomationRequest): Promise<Automation> {
    return createAutomation(this.client, this.name, automationName, request);
  }

  /**
   * Update an automation; fields the request omits keep their values
   */
  async updateAutomation(automationName: string, request: AutomationRequest): Promise<Automation> {
    return updateAutomation(this.client, this.name, automationName, request);
  }

  /**
   * Delete an automation
   */
  async deleteAutomation(automationName: string): Promise<void> {
    return deleteAutomation(this.client, this.name, automationName);
  }

  /**
   * Trigger an automation now. Resolves once the run is accepted, not when
   * its action finishes.
   */
  async runAutomation(automationName: string): Promise<Automation> {
    return runAutomation(this.client, this.name, automationName);
  }

  // ========== Filesystem API ==========

  /**
   * Get a filesystem interface for this sprite
   * @param workingDir - Optional working directory (default: "/")
   * @returns SpriteFilesystem instance for file operations
   *
   * @example
   * ```typescript
   * const fs = sprite.filesystem("/app");
   * await fs.readFile("config.json", "utf8");
   * await fs.writeFile("output.txt", "data");
   * await fs.readdir("/app", { withFileTypes: true });
   * await fs.mkdir("deep/path", { recursive: true });
   * await fs.rm("file.txt");
   * await fs.stat("file.txt");
   * await fs.rename("old.txt", "new.txt");
   * await fs.copyFile("src.txt", "dst.txt");
   * await fs.chmod("script.sh", 0o755);
   * ```
   */
  filesystem(workingDir: string = '/'): SpriteFilesystem {
    return new SpriteFilesystem(this.client, this.name, workingDir);
  }

  // ========== Control Connection API ==========

  /**
   * Check if control mode is enabled for this sprite
   */
  useControlMode(): boolean {
    return this.client.controlMode;
  }

  /**
   * Get or create a control connection for multiplexed operations
   */
  async getControlConnection(): Promise<ControlConnection> {
    return getControlConnection(this);
  }

  /**
   * Close the control connection if open
   */
  closeControlConnection(): void {
    closeControlConnection(this);
  }

  /**
   * Check if this sprite has an active control connection.
   */
  hasControlConnection(): boolean {
    return hasControlConnection(this);
  }

  private baseURL(): string {
    return `${this.client.baseURL}/v1/sprites/${encodeURIComponent(this.name)}`;
  }
}
