/**
 * Access to Node.js built-ins without importing them.
 *
 * The SDK has no static imports of Node built-ins, so it loads in runtimes
 * that lack them, such as Convex, Cloudflare Workers and browsers. There the
 * REST API, the filesystem API and exec over HTTP work. Features that need
 * Node (WebSocket exec with auth headers, Node streams, local TCP proxies)
 * reach their built-ins through `process.getBuiltinModule` (Node 20.16+,
 * Deno 2, Bun) and throw UnsupportedRuntimeError where it is missing.
 */

import type { EventEmitter as NodeEventEmitter } from 'node:events';

/** Thrown when a feature needs something the current JavaScript runtime lacks. */
export class UnsupportedRuntimeError extends Error {
  constructor(
    readonly feature: string,
    readonly requirement: string
  ) {
    super(`${feature} needs ${requirement}, which this JavaScript runtime does not provide`);
    this.name = 'UnsupportedRuntimeError';
  }
}

/** A Node built-in such as `node:stream`, or undefined where the runtime has none. */
export function nodeBuiltin<T>(name: string): T | undefined {
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
    return proc?.getBuiltinModule?.(name) as T | undefined;
  } catch {
    return undefined;
  }
}

/** A Node built-in, or UnsupportedRuntimeError naming the feature that needed it. */
export function requireNodeBuiltin<T>(name: string, feature: string): T {
  const mod = nodeBuiltin<T>(name);
  if (!mod) throw new UnsupportedRuntimeError(feature, `Node.js (${name})`);
  return mod;
}

/**
 * Node's EventEmitter where it exists. Elsewhere, a base class whose
 * constructor throws: every SDK class built on EventEmitter also needs a
 * WebSocket that sends auth headers, Node streams or a TCP listener, so it
 * can't work there, and failing at construction names the class that can't.
 */
export const EventEmitter: typeof NodeEventEmitter =
  nodeBuiltin<typeof import('node:events')>('node:events')?.EventEmitter ??
  (class UnavailableEventEmitter {
    constructor() {
      throw new UnsupportedRuntimeError(new.target.name, 'Node.js (node:events)');
    }
  } as unknown as typeof NodeEventEmitter);

/** An environment variable, or undefined where there is no environment or reading it throws. */
export function envVar(name: string): string | undefined {
  try {
    return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
  } catch {
    return undefined;
  }
}
