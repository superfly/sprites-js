/**
 * Type definitions for the Sprites JavaScript SDK
 */

/**
 * Client configuration options
 */
export interface ClientOptions {
  /** Base URL for the Sprites API (default: https://api.sprites.dev) */
  baseURL?: string;
  /** HTTP request timeout in milliseconds (default: 30000) */
  timeout?: number;
  /** Enable control mode for multiplexed WebSocket operations */
  controlMode?: boolean;
}

/**
 * URL authentication settings
 */
export interface URLSettings {
  /** Auth mode: "public" for no auth, "sprite" for Sprite authentication */
  auth?: string;
  /** Who may use private Sprite authentication (for example, "admins") */
  privateAccess?: 'admins' | 'org_users';
}

/**
 * Sprite configuration options for creation
 */
export interface SpriteConfig {
  /** RAM in megabytes */
  ramMB?: number;
  /** Number of CPUs */
  cpus?: number;
  /** Region to deploy the sprite */
  region?: string;
  /** Storage in gigabytes */
  storageGB?: number;
}

/**
 * Options for spawning a command
 */
export interface SpawnOptions {
  /** Working directory for the command */
  cwd?: string;
  /** Environment variables as key-value pairs */
  env?: Record<string, string>;
  /** Enable TTY mode */
  tty?: boolean;
  /** TTY rows (height) */
  rows?: number;
  /** TTY columns (width) */
  cols?: number;
  /** Create a detachable tmux session */
  detachable?: boolean;
  /** Attach to existing session ID */
  sessionId?: string;
  /** Enable control mode (requires detachable or sessionId) */
  controlMode?: boolean;
  /** How long the command may keep running after disconnect (for example, "30s") */
  maxRunAfterDisconnect?: string;
}

/**
 * Options for exec methods
 */
export interface ExecOptions extends SpawnOptions {
  /** Encoding for output (default: 'utf8') */
  encoding?: BufferEncoding;
  /** Maximum buffer size for output (default: 10MB) */
  maxBuffer?: number;
  /** Abort command execution and close its WebSocket. */
  signal?: AbortSignal;
  /** Abort command execution after this many milliseconds. 0 disables the timeout. */
  timeout?: number;
  /** Bytes written to stdin, followed by EOF. Not supported with `tty`. */
  input?: string | Buffer;
}

/**
 * Result from exec methods
 */
export interface ExecResult {
  /** Standard output */
  stdout: string | Buffer;
  /** Standard error */
  stderr: string | Buffer;
  /** Exit code */
  exitCode: number;
}

/**
 * Sprite information from the API
 */
export interface SpriteInfo {
  /** Sprite ID */
  id: string;
  /** Sprite name */
  name: string;
  /** Organization name */
  organization: string;
  /** Current status */
  status: string;
  /** Configuration */
  config?: SpriteConfig;
  /** Environment variables */
  environment?: Record<string, string>;
  /** Creation timestamp */
  createdAt: Date;
  /** Last update timestamp */
  updatedAt: Date;
  /** Public URL for the sprite */
  url?: string;
  /** URL authentication settings */
  urlSettings?: URLSettings;
  /** Storage bucket name, when returned by the API */
  bucketName?: string;
  /** Primary deployment region, when returned by the API */
  primaryRegion?: string;
  /** Running Sprite runtime version */
  version?: string;
  /** Base environment image version */
  environmentVersion?: string;
  /** Labels attached to the Sprite */
  labels?: string[];
  /** Most recent transition to the running state */
  lastRunningAt?: Date;
  /** Most recent transition to the warm state */
  lastWarmingAt?: Date;
}

/**
 * Options for listing sprites
 */
export interface ListOptions {
  /** Filter by name prefix */
  prefix?: string;
  /** Maximum number of results */
  maxResults?: number;
  /** Continuation token for pagination */
  continuationToken?: string;
  /** Return minimal entries optimized for bulk loading */
  bulkLoad?: boolean;
}

/**
 * Paginated list of sprites
 */
export interface SpriteList {
  /** Array of sprite information */
  sprites: SpriteInfo[];
  /** Whether there are more results */
  hasMore: boolean;
  /** Token for fetching next page */
  nextContinuationToken?: string;
  /** Number of running Sprites in this result */
  running?: number;
  /** Number of warm Sprites in this result */
  warm?: number;
  /** Number of cold Sprites in this result */
  cold?: number;
  /** Organization name associated with the access token */
  organizationName?: string;
  /** Maximum number of running Sprites */
  runningLimit?: number;
  /** Maximum number of warm Sprites */
  warmLimit?: number;
}

/** A state update from the streaming Sprite list endpoint. */
export interface SpriteStateEvent {
  type?: 'heartbeat';
  name?: string;
  status?: string;
  runningVersion?: string;
  lastRunningAt?: Date;
  lastWarmingAt?: Date;
  timestamp?: Date;
  organization: {
    name?: string;
    running: number;
    warm: number;
    cold: number;
    runningLimit?: number;
    warmLimit?: number;
  };
}

/**
 * Execution session information
 */
export interface Session {
  /** Session ID */
  id: string;
  /** Command being executed */
  command: string;
  /** Working directory */
  workdir: string;
  /** Session creation time */
  created: Date;
  /** Bytes per second throughput */
  bytesPerSecond: number;
  /** Whether the session is currently active */
  isActive: boolean;
  /** Last activity timestamp */
  lastActivity?: Date;
  /** Whether the session is in TTY mode */
  tty: boolean;
}

/**
 * Port notification message
 */
export interface PortNotification {
  /** Notification type */
  type: 'port_opened' | 'port_closed';
  /** Port number */
  port: number;
  /** IP address */
  address: string;
  /** Process ID */
  pid: number;
}

/** Initial snapshot emitted by a port watcher. */
export interface PortList {
  type: 'port_list';
  ports: PortNotification[];
}

export type PortWatchEvent = PortList | PortNotification;

/**
 * Organization information
 */
export interface OrganizationInfo {
  /** Organization name */
  name: string;
  /** Organization URL */
  url: string;
}

/**
 * WebSocket control message
 */
export interface ControlMessage {
  /** Message type */
  type: 'resize';
  /** Terminal columns */
  cols?: number;
  /** Terminal rows */
  rows?: number;
}

/**
 * Stream ID for the binary protocol
 */
export enum StreamID {
  Stdin = 0,
  Stdout = 1,
  Stderr = 2,
  Exit = 3,
  StdinEOF = 4,
}

/**
 * Error codes returned by the API for rate limiting
 */
export const ERR_CODE_CREATION_RATE_LIMITED = 'sprite_creation_rate_limited';
export const ERR_CODE_CONCURRENT_LIMIT_EXCEEDED = 'concurrent_sprite_limit_exceeded';

/**
 * Structured error response from the Sprites API
 */
export class APIError extends Error {
  /** Machine-readable error code (e.g., "sprite_creation_rate_limited") */
  readonly errorCode?: string;
  /** HTTP status code */
  readonly statusCode?: number;
  /** Rate limit value (e.g., 10 sprites per minute) */
  readonly limit?: number;
  /** Rate limit window in seconds */
  readonly windowSeconds?: number;
  /** Number of seconds to wait before retrying (from JSON body) */
  readonly retryAfterSeconds?: number;
  /** Current count (for concurrent limit errors) */
  readonly currentCount?: number;
  /** Whether an upgrade is available */
  readonly upgradeAvailable?: boolean;
  /** URL to upgrade the account (for rate limit errors) */
  readonly upgradeUrl?: string;
  /** Retry-After header value in seconds */
  readonly retryAfterHeader?: number;
  /** X-RateLimit-Limit header value */
  readonly rateLimitLimit?: number;
  /** X-RateLimit-Remaining header value */
  readonly rateLimitRemaining?: number;
  /** X-RateLimit-Reset header value (Unix timestamp) */
  readonly rateLimitReset?: number;

  constructor(
    message: string,
    options: {
      errorCode?: string;
      statusCode?: number;
      limit?: number;
      windowSeconds?: number;
      retryAfterSeconds?: number;
      currentCount?: number;
      upgradeAvailable?: boolean;
      upgradeUrl?: string;
      retryAfterHeader?: number;
      rateLimitLimit?: number;
      rateLimitRemaining?: number;
      rateLimitReset?: number;
    } = {}
  ) {
    super(message);
    this.name = 'APIError';
    this.errorCode = options.errorCode;
    this.statusCode = options.statusCode;
    this.limit = options.limit;
    this.windowSeconds = options.windowSeconds;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.currentCount = options.currentCount;
    this.upgradeAvailable = options.upgradeAvailable;
    this.upgradeUrl = options.upgradeUrl;
    this.retryAfterHeader = options.retryAfterHeader;
    this.rateLimitLimit = options.rateLimitLimit;
    this.rateLimitRemaining = options.rateLimitRemaining;
    this.rateLimitReset = options.rateLimitReset;
  }

  /** Returns true if this is a 429 rate limit error */
  isRateLimitError(): boolean {
    return this.statusCode === 429;
  }

  /** Returns true if this is a sprite creation rate limit error */
  isCreationRateLimited(): boolean {
    return this.errorCode === ERR_CODE_CREATION_RATE_LIMITED;
  }

  /** Returns true if this is a concurrent sprite limit error */
  isConcurrentLimitExceeded(): boolean {
    return this.errorCode === ERR_CODE_CONCURRENT_LIMIT_EXCEEDED;
  }

  /** Returns the number of seconds to wait before retrying.
   * Prefers the JSON field, falling back to the header value.
   */
  getRetryAfterSeconds(): number | undefined {
    if (this.retryAfterSeconds !== undefined && this.retryAfterSeconds > 0) {
      return this.retryAfterSeconds;
    }
    return this.retryAfterHeader;
  }
}

/**
 * Parse a structured API error from an HTTP response.
 * Returns undefined if statusCode < 400.
 */
export function parseAPIError(
  statusCode: number,
  body: string | undefined,
  headers?: Record<string, string>
): APIError | undefined {
  if (statusCode < 400) {
    return undefined;
  }

  headers = headers || {};

  // Parse rate limit headers (check both lower and original case)
  const getHeader = (name: string): string | undefined => {
    return headers![name.toLowerCase()] || headers![name];
  };

  let retryAfterHeader: number | undefined;
  let rateLimitLimit: number | undefined;
  let rateLimitRemaining: number | undefined;
  let rateLimitReset: number | undefined;

  const ra = getHeader('Retry-After');
  if (ra) {
    const v = parseInt(ra, 10);
    if (!isNaN(v)) retryAfterHeader = v;
  }

  const rl = getHeader('X-RateLimit-Limit');
  if (rl) {
    const v = parseInt(rl, 10);
    if (!isNaN(v)) rateLimitLimit = v;
  }

  const rr = getHeader('X-RateLimit-Remaining');
  if (rr) {
    const v = parseInt(rr, 10);
    if (!isNaN(v)) rateLimitRemaining = v;
  }

  const rs = getHeader('X-RateLimit-Reset');
  if (rs) {
    const v = parseInt(rs, 10);
    if (!isNaN(v)) rateLimitReset = v;
  }

  // Try to parse JSON body
  let message = '';
  let errorCode: string | undefined;
  let limit: number | undefined;
  let windowSeconds: number | undefined;
  let retryAfterSeconds: number | undefined;
  let currentCount: number | undefined;
  let upgradeAvailable: boolean | undefined;
  let upgradeUrl: string | undefined;

  if (body) {
    try {
      const data = JSON.parse(body);
      // Some endpoints nest the code and message: {"error": {"code", "message"}}
      const envelope = data.error && typeof data.error === 'object' ? data.error : undefined;
      errorCode = envelope ? envelope.code : data.error;
      message = (envelope ? envelope.message : data.message) || '';
      limit = data.limit;
      windowSeconds = data.window_seconds;
      retryAfterSeconds = data.retry_after_seconds;
      currentCount = data.current_count;
      upgradeAvailable = data.upgrade_available;
      upgradeUrl = data.upgrade_url;
    } catch {
      // Use raw body as message
      message = body;
    }
  }

  // Fallback message if nothing was parsed
  if (!message && !errorCode) {
    message = `API error (status ${statusCode})`;
  }

  // Enrich rate limit messages with actionable details
  if (statusCode === 429 && message) {
    const details: string[] = [];
    if (limit !== undefined && windowSeconds !== undefined) {
      details.push(`limit: ${limit} per ${windowSeconds}s`);
    }
    if (currentCount !== undefined) {
      details.push(`current: ${currentCount}`);
    }
    const retrySeconds = retryAfterSeconds ?? retryAfterHeader;
    if (retrySeconds !== undefined) {
      details.push(`retry after: ${retrySeconds}s`);
    }
    if (upgradeUrl) {
      details.push(`upgrade: ${upgradeUrl}`);
    }
    if (details.length > 0) {
      message = `${message} (${details.join(', ')})`;
    }
  }

  return new APIError(message || errorCode || `API error (status ${statusCode})`, {
    errorCode,
    statusCode,
    limit,
    windowSeconds,
    retryAfterSeconds,
    currentCount,
    upgradeAvailable,
    upgradeUrl,
    retryAfterHeader,
    rateLimitLimit,
    rateLimitRemaining,
    rateLimitReset,
  });
}

/**
 * Error thrown when a command exits with a non-zero code
 */
export class ExecError extends Error {
  constructor(
    message: string,
    public readonly result: ExecResult
  ) {
    super(message);
    this.name = 'ExecError';
  }

  get exitCode(): number {
    return this.result.exitCode;
  }

  get stdout(): string | Buffer {
    return this.result.stdout;
  }

  get stderr(): string | Buffer {
    return this.result.stderr;
  }
}

/**
 * Request body for creating a sprite
 */
export interface CreateSpriteRequest {
  /** Sprite name */
  name: string;
  /** Optional configuration */
  config?: SpriteConfig;
  /** Optional environment variables */
  environment?: Record<string, string>;
  /** URL access settings */
  urlSettings?: URLSettings;
  /** Labels to attach */
  labels?: string[];
  /** Wait for capacity instead of failing immediately */
  waitForCapacity?: boolean;
  /** Runtime image variant */
  runtime?: 'default' | 'dev';
}

/** Options accepted when creating a Sprite. */
export interface CreateSpriteOptions {
  config?: SpriteConfig;
  environment?: Record<string, string>;
  urlSettings?: URLSettings;
  labels?: string[];
  waitForCapacity?: boolean;
  runtime?: 'default' | 'dev';
}

/** Mutable Sprite fields. Omitted fields are left unchanged. */
export interface UpdateSpriteOptions {
  urlSettings?: URLSettings;
  labels?: string[];
}

/** Response returned after requesting a Sprite restart. */
export interface RestartSpriteResult {
  spriteName: string;
  machineId: string;
  message: string;
}

/** Options for HTTP command execution without WebSockets. */
export interface HTTPExecOptions extends Omit<
  ExecOptions,
  'tty' | 'sessionId' | 'controlMode' | 'detachable' | 'maxRunAfterDisconnect'
> {
  /** Bytes forwarded to stdin. Supplying this enables stdin. */
  input?: string | Buffer;
  /** Abort the HTTP request. */
  signal?: AbortSignal;
  /**
   * Abort the HTTP request after this many milliseconds (`0` disables the
   * timeout). The SDK asks the server to let the command run 5 seconds
   * longer, up to the server's 10-minute maximum.
   */
  timeout?: number;
}

/** Progress event returned while killing an exec session. */
export interface SessionKillEvent {
  type: 'signal' | 'timeout' | 'exited' | 'killed' | 'error' | 'complete';
  message?: string;
  signal?: string;
  pid?: number;
  exitCode?: number;
}

/** Current Sprite health information. */
export interface SpriteCheck {
  spriteName: string;
  spriteId: string;
  status: string;
  reason?: string;
  checkedAt: Date;
  elapsed?: number;
}

/**
 * Checkpoint information
 */
export interface Checkpoint {
  /** Checkpoint identifier (e.g., "v3" or "Current") */
  id: string;
  /** Creation time */
  createTime: Date;
  /** Optional user-provided comment */
  comment?: string;
  /** Optional history entries */
  history?: string[];
  /** Whether the checkpoint was created automatically */
  isAuto?: boolean;
  /** Parent checkpoint identifier */
  sourceId?: string;
  /** Empty when healthy, otherwise an API health marker */
  health?: string;
}

/**
 * Streaming message from checkpoint/restore operations
 */
export interface StreamMessage {
  /** Message type */
  type: 'info' | 'stdout' | 'stderr' | 'error' | 'complete';
  /** Message data */
  data?: string;
  /** Error message */
  error?: string;
}

/**
 * Port mapping for proxy operations
 */
export interface PortMapping {
  /** Local port to listen on */
  localPort: number;
  /** Remote port to connect to */
  remotePort: number;
  /** Optional remote host (defaults to "localhost") */
  remoteHost?: string;
}

/**
 * Proxy initialization message
 */
export interface ProxyInitMessage {
  /** Remote host to connect to */
  host: string;
  /** Remote port to connect to */
  port: number;
}

/**
 * Proxy response message
 */
export interface ProxyResponseMessage {
  /** Connection status */
  status: string;
  /** Target address */
  target: string;
}

/**
 * Service definition
 */
export interface Service {
  /** Service name */
  name: string;
  /** Command to execute */
  cmd: string;
  /** Command arguments */
  args: string[];
  /** Environment variables added to the base service environment */
  env?: Record<string, string>;
  /** Working directory */
  dir?: string;
  /** Service dependencies */
  needs: string[];
  /** Optional HTTP port for proxy routing */
  httpPort?: number;
}

/**
 * Service state information
 */
export interface ServiceState {
  /** Service name */
  name: string;
  /** Current status */
  status: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
  /** Process ID if running */
  pid?: number;
  /** Start timestamp (ISO 8601) */
  startedAt?: string;
  /** Error message if failed */
  error?: string;
  /** Number of restarts */
  restartCount?: number;
  /** Next restart timestamp (ISO 8601) */
  nextRestartAt?: string;
}

/**
 * Service with its current state
 */
export interface ServiceWithState extends Service {
  /** Current service state */
  state?: ServiceState;
}

/**
 * Request body for creating/updating a service
 */
export interface ServiceRequest {
  /** Command to execute */
  cmd: string;
  /** Command arguments */
  args?: string[];
  /** Environment variables added to the base service environment */
  env?: Record<string, string>;
  /** Working directory */
  dir?: string;
  /** Service dependencies */
  needs?: string[];
  /** Optional HTTP port for proxy routing */
  httpPort?: number;
}

/**
 * Service log event from NDJSON stream
 */
export interface ServiceLogEvent {
  /** Event type */
  type: 'stdout' | 'stderr' | 'exit' | 'error' | 'complete' | 'started' | 'stopping' | 'stopped';
  /** Event data (log output) */
  data?: string;
  /** Exit code (for "exit" type) */
  exitCode?: number;
  /** Event timestamp (milliseconds since epoch) */
  timestamp: number;
  /** Log file paths (for "complete" type) */
  logFiles?: Record<string, string>;
}

/**
 * Network policy rule
 */
export interface PolicyRule {
  /** Domain to match (mutually exclusive with include) */
  domain?: string;
  /** Action to take */
  action?: 'allow' | 'deny';
  /** Include preset rules (e.g., "defaults") - mutually exclusive with domain */
  include?: string;
}

/**
 * Network policy document
 */
export interface NetworkPolicy {
  /** Array of policy rules */
  rules: PolicyRule[];
}

/** Process privilege restrictions. */
export interface PrivilegesPolicy {
  profile?: '' | 'minimal' | 'standard' | 'privileged';
  devices?: string[];
  noNewPrivileges?: boolean;
}

/** Memory resource policy. */
export interface ResourcesPolicy {
  memory?: {
    limitMB: number;
    autoscale?: boolean;
  };
}

// ========== Automation Types ==========

/** Cron schedule that triggers an automation. */
export interface AutomationTrigger {
  type: 'cron';
  /** Five cron fields (minute hour day-of-month month day-of-week), e.g. "0 9 * * MON-FRI" */
  expression: string;
  /**
   * IANA time zone the expression matches in. Defaults to "UTC" on create;
   * omitting it on update keeps the current zone. The zone of an existing
   * automation can't be changed; delete and recreate it instead.
   */
  timezone?: string;
}

/** Wake the Sprite, optionally holding it awake for `timeout` seconds. */
export interface AutomationWakeAction {
  type: 'wake';
  /** Seconds to hold the Sprite awake after it is ready, then sleep it (1-86400). Without it, the normal idle policy applies */
  timeout?: number;
}

/** Run a command on the Sprite, waking it first if needed. */
export interface AutomationExecAction {
  type: 'exec';
  /** Command and arguments (1-128 strings); use a script for shell syntax */
  argv: string[];
  /** What to do after the command: nothing (default), sleep if this run woke the Sprite, or always sleep */
  after?: 'none' | 'sleep_if_woken' | 'sleep';
  /** Seconds before the command is cancelled (1-86400, server default 300) */
  timeout?: number;
}

/** The single action an automation performs. */
export type AutomationAction = AutomationWakeAction | AutomationExecAction;

/** A named automation stored on a Sprite. Timestamps are ISO 8601 strings in UTC. */
export interface Automation {
  id: string;
  name: string;
  when: AutomationTrigger;
  action: AutomationAction;
  /** False pauses scheduled runs; manual runs still work */
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** Next scheduled run, absent while paused */
  nextRunAt?: string;
  /** Up to five upcoming scheduled runs, empty while paused */
  nextRuns: string[];
  /** Latest occurrence considered by the scheduler */
  lastScheduledAt?: string;
  /** When the automation last triggered (not when its work finished) */
  lastTriggeredAt?: string;
  /** Latest occurrence skipped, for being over an hour late or because an earlier batch was still active */
  lastSkippedAt?: string;
  /** Set to "overlap" when a scheduled run was skipped because an earlier batch was still active */
  lastSkipReason?: string;
  /** When the latest exec finished */
  lastFinishedAt?: string;
  /** Exit code of the latest exec */
  lastExitCode?: number;
  /** Error from the latest exec, if it failed or was interrupted */
  lastError?: string;
}

/**
 * Request body for creating or updating an automation. `when` is required
 * when creating. On update, omitted fields keep their values, and a supplied
 * `when` or `action` replaces the whole object, except that an omitted
 * `timezone` keeps the current zone.
 */
export interface AutomationRequest {
  when?: AutomationTrigger;
  /** Defaults to `{ type: 'wake' }` for a new automation */
  action?: AutomationAction;
  /** Defaults to true for a new automation */
  enabled?: boolean;
}

// ========== Filesystem Types ==========

/**
 * File statistics (matches Node.js fs.Stats interface subset)
 */
export interface Stats {
  /** File size in bytes */
  size: number;
  /** File mode (permissions) */
  mode: number;
  /** Last modified time */
  mtime: Date;
  /** Last access time */
  atime: Date;
  /** Creation time */
  birthtime: Date;
  /** True if this is a directory */
  isDirectory(): boolean;
  /** True if this is a regular file */
  isFile(): boolean;
  /** True if this is a symbolic link */
  isSymbolicLink(): boolean;
}

/**
 * Directory entry (matches Node.js fs.Dirent interface)
 */
export interface Dirent {
  /** Entry name (file or directory name) */
  name: string;
  /** Parent directory path */
  parentPath: string;
  /** True if this is a directory */
  isDirectory(): boolean;
  /** True if this is a regular file */
  isFile(): boolean;
  /** True if this is a symbolic link */
  isSymbolicLink(): boolean;
}

/**
 * Error codes for filesystem operations
 */
export type FilesystemErrorCode =
  | 'ENOENT'    // File not found
  | 'EEXIST'    // File already exists
  | 'ENOTDIR'   // Not a directory
  | 'EISDIR'    // Is a directory
  | 'EACCES'    // Permission denied
  | 'EPERM'     // Operation not permitted
  | 'ENOTEMPTY' // Directory not empty
  | 'EINVAL'    // Invalid argument
  | 'EIO'       // I/O error
  | 'UNKNOWN';  // Unknown error

/**
 * Filesystem error with code and path information
 */
export class FilesystemError extends Error {
  constructor(
    message: string,
    public readonly code: FilesystemErrorCode,
    public readonly path: string,
    public readonly syscall?: string
  ) {
    super(message);
    this.name = 'FilesystemError';
  }
}

/**
 * Options for readdir
 */
export interface ReaddirOptions {
  /** If true, returns Dirent objects instead of strings */
  withFileTypes?: boolean;
  /** Encoding for file names (default: 'utf8') */
  encoding?: BufferEncoding;
  /** Recursively list matching entries */
  recursive?: boolean;
  /** Optional glob pattern */
  pattern?: string;
}

/**
 * Options for mkdir
 */
export interface MkdirOptions {
  /** File mode (permissions), default 0o777 */
  mode?: number;
  /** Create parent directories as needed */
  recursive?: boolean;
}

/**
 * Options for rm/rmdir
 */
export interface RmOptions {
  /** If true, no error if path doesn't exist */
  force?: boolean;
  /** Recursively remove directory contents */
  recursive?: boolean;
  /** Perform the operation as root */
  asRoot?: boolean;
}

/**
 * Options for copyFile
 */
export interface CopyFileOptions {
  /** Recursively copy directory contents */
  recursive?: boolean;
  /** Preserve ownership and mode */
  preserveAttrs?: boolean;
  /** Perform the operation as root */
  asRoot?: boolean;
}

/**
 * Options for chmod
 */
export interface ChmodOptions {
  /** Recursively change mode */
  recursive?: boolean;
  /** Perform the operation as root */
  asRoot?: boolean;
}

export interface RenameOptions {
  asRoot?: boolean;
}

export interface ChownOptions {
  /** User ID or user name */
  uid?: number | string;
  /** Group ID or group name */
  gid?: number | string;
  recursive?: boolean;
  asRoot?: boolean;
}

export interface FilesystemWatchOptions {
  recursive?: boolean;
}

export interface FilesystemWatchEvent {
  type: 'subscribed' | 'event' | 'error';
  paths?: string[];
  path?: string;
  event?: 'write' | 'create' | 'remove' | 'rename' | 'chmod';
  timestamp?: string;
  size?: number;
  isDir?: boolean;
  message?: string;
}

/**
 * Internal: File entry from server list response
 */
export interface FsEntry {
  name: string;
  path: string;
  type: string;
  size: number;
  mode: string;
  modTime: string;
  isDir: boolean;
}

/**
 * Internal: List response from server
 */
export interface FsListResponse {
  path: string;
  entries: FsEntry[];
  count: number;
}

/**
 * Internal: Write response from server
 */
export interface FsWriteResponse {
  path: string;
  size: number;
  mode: string;
}

/**
 * Internal: Delete response from server
 */
export interface FsDeleteResponse {
  deleted: string[];
  count: number;
}

/**
 * Internal: Rename response from server
 */
export interface FsRenameResponse {
  source: string;
  dest: string;
}

/**
 * Internal: Copy response from server
 */
export interface FsCopyResponse {
  source: string;
  dest: string;
  count: number;
}

/**
 * Internal: Chmod response from server
 */
export interface FsChmodResponse {
  path: string;
  mode: string;
  count: number;
}

/**
 * Internal: Error response from server
 */
export interface FsErrorResponse {
  error: string;
  code?: string;
  path?: string;
}

/** Languages supported by `Sprite.runCode()`. */
export type RunCodeLanguage = 'python' | 'javascript' | 'bash';

/** Options for `Sprite.runCode()`. */
export interface RunCodeOptions {
  /** Working directory for the code */
  cwd?: string;
  /** Environment variables as key-value pairs */
  env?: Record<string, string>;
  /** Maximum buffer size for stdout and stderr (default: 10MB) */
  maxBuffer?: number;
  /** Abort the run. */
  signal?: AbortSignal;
  /** Abort the run after this many milliseconds. 0 disables the timeout. */
  timeout?: number;
}

/** An exception raised by the code passed to `Sprite.runCode()`. */
export interface RunCodeError {
  /** Exception class name, for example `ZeroDivisionError` or `TypeError` */
  name: string;
  /** Exception message */
  value: string;
}

/** Result from `Sprite.runCode()`. */
export interface RunCodeResult {
  /** Standard output written by the code */
  stdout: string;
  /** Standard error written by the code, including any traceback */
  stderr: string;
  /**
   * The value of the last expression, as Python `repr()` or Node `util.inspect()` text.
   * Undefined when the code ends in a statement, the value is `None`/`undefined`,
   * the code raised before the last expression, or the language is bash. In
   * JavaScript it can be set together with `error` when a timer throws or a
   * rejection goes unhandled after the last expression ran.
   */
  result?: string;
  /** The exception the code raised, if any (python and javascript) */
  error?: RunCodeError;
  /** Exit code of the interpreter */
  exitCode: number;
}
