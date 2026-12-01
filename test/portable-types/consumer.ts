import { ExecError, SpritesClient } from '@fly/sprites';

const sprite = new SpritesClient('token').sprite('demo');
const fs = sprite.filesystem();
const bytes: Uint8Array = await fs.readFile('data.bin', null);
const text: string = await fs.readFile('data.txt', 'utf8');
await fs.writeFile('data.bin', bytes);
// @ts-expect-error The SDK must work without ambient Node types.
type NodeBuffer = Buffer;

try {
  const { stdout } = await sprite.execFile('cat', ['data.bin'], { encoding: 'buffer' });
  const output: string | Uint8Array = stdout;
  console.log(output, text);
  await sprite.runCode('echo hello', 'bash', { transport: 'http' });
} catch (error: unknown) {
  if (error instanceof ExecError && typeof error.stderr !== 'string') {
    // @ts-expect-error The portable byte type has no Buffer-only methods.
    error.stderr.readUInt32BE();
  }
}
