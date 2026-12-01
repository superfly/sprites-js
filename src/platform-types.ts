/// <reference path="./optional-node-modules.d.ts" preserve="true" />

/** Buffer on Node, with Uint8Array as the portable byte type. */
export type SpriteBytes = typeof globalThis extends {
  Buffer: { prototype: infer Bytes extends Uint8Array };
} ? Bytes : Uint8Array;

export type TextEncoding = typeof globalThis extends {
  Buffer: { isEncoding(encoding: string): encoding is infer Encoding extends string };
} ? Encoding : 'utf8' | 'utf-8';

export type EventEmitterConstructor = typeof import('node:events') extends {
  EventEmitter: infer Constructor;
} ? Constructor : new () => object;

export type NodeStream<Name extends 'Readable' | 'Writable'> =
  typeof import('node:stream') extends Record<Name, { prototype: infer Stream }> ? Stream : never;
