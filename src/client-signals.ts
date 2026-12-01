import {
  detectOnce,
  headersFor,
  userAgentSuffix,
} from '@fly/client-signals';
import { envVar } from './runtime.js';
import { VERSION } from './version.js';

const DISABLE_VALUES = new Set(['0', 'off', 'false', 'no', 'disabled']);

let cachedHeaders: Readonly<Record<string, string>> | undefined;

function disabled(): boolean {
  return DISABLE_VALUES.has(
    (envVar('SPRITES_CLIENT_SIGNALS') ?? '').trim().toLowerCase()
  );
}

function computeHeaders(): Readonly<Record<string, string>> {
  const userAgent = `sprites-js/${VERSION}`;
  if (disabled()) return { 'User-Agent': userAgent };

  const signals = detectOnce();
  return {
    ...headersFor(signals),
    'User-Agent': `${userAgent} ${userAgentSuffix(signals)}`,
  };
}

/**
 * Return a fresh copy of process-wide client-signal headers.
 *
 * Signals and the SPRITES_CLIENT_SIGNALS opt-out are read once, on the first
 * call, and reused for the life of the process.
 */
export function signalHeaders(): Record<string, string> {
  cachedHeaders ??= computeHeaders();
  return { ...cachedHeaders };
}

/**
 * Build the headers for an authenticated Sprites request: client signals,
 * bearer authorization, and any request-specific extras.
 *
 * Every authenticated REST call and WebSocket handshake in the SDK goes
 * through this so attribution cannot be missed at a new call site.
 */
export function authHeaders(
  auth: string | AuthSource,
  extra?: Record<string, string>
): Record<string, string> {
  const { token, userAgent } = typeof auth === 'string' ? { token: auth, userAgent: undefined } : auth;
  const headers = signalHeaders();
  if (userAgent) headers['User-Agent'] = `${headers['User-Agent']} ${userAgent}`;
  return {
    ...headers,
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

/** What a request needs to authenticate: the token, and the client's User-Agent addition if it has one. */
export interface AuthSource {
  readonly token: string;
  readonly userAgent?: string;
}

/** Printable ASCII product tokens separated by single spaces, so the value can't break the header. */
const USER_AGENT_PATTERN = /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/;

/** Checks a client's `userAgent` option. */
export function validateUserAgent(userAgent: string | undefined): void {
  if (userAgent !== undefined && !USER_AGENT_PATTERN.test(userAgent)) {
    throw new TypeError('userAgent must be printable ASCII product tokens, such as "sprites-convex/0.1.0"');
  }
}

/** @internal */
export function resetSignalHeadersForTest(): void {
  cachedHeaders = undefined;
}
