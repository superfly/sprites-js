/**
 * Byte helpers for code that runs outside Node too (filesystem, HTTP exec).
 *
 * Where Buffer exists they return Buffers, so results on Node are unchanged.
 * Elsewhere they return plain Uint8Arrays. Buffer is a Uint8Array subclass,
 * so the SDK's Buffer-typed results are still Uint8Arrays everywhere; only
 * Buffer's own methods (toString with an encoding, readUInt32BE, ...) are
 * missing outside Node.
 */

import { UnsupportedRuntimeError } from './runtime.js';

function nodeBuffer(): typeof Buffer | undefined {
  return (globalThis as { Buffer?: typeof Buffer }).Buffer;
}

/** The same bytes as a Buffer where Buffer exists, without copying. */
export function asBuffer(bytes: Uint8Array): Buffer {
  const NodeBuffer = nodeBuffer();
  return (NodeBuffer ? NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes) as Buffer;
}

/** A string's UTF-8 bytes. */
export function utf8Bytes(text: string): Buffer {
  const NodeBuffer = nodeBuffer();
  return (NodeBuffer ? NodeBuffer.from(text, 'utf8') : new TextEncoder().encode(text)) as Buffer;
}

/** Chunks joined into one array. */
export function concatBytes(chunks: Uint8Array[]): Buffer {
  const NodeBuffer = nodeBuffer();
  if (NodeBuffer) return NodeBuffer.concat(chunks);
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out as Buffer;
}

/** Bytes decoded as text. Outside Node only UTF-8 is available. */
export function decodeBytes(bytes: Uint8Array, encoding: BufferEncoding): string {
  const NodeBuffer = nodeBuffer();
  if (NodeBuffer) return asBuffer(bytes).toString(encoding);
  if (encoding === 'utf8' || encoding === 'utf-8') return new TextDecoder().decode(bytes);
  throw new UnsupportedRuntimeError(`Decoding output as ${encoding}`, 'Node.js Buffer');
}
