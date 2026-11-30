// Example: Run Code
// Endpoint: WSS /v1/sprites/{name}/exec

import { SpritesClient } from '../dist/index.js';

const token = process.env.SPRITE_TOKEN!;
const spriteName = process.env.SPRITE_NAME!;

const client = new SpritesClient(token);
const sprite = client.sprite(spriteName);

// The value of the last expression comes back as `result`
const run = await sprite.runCode('import math\nprint("computing")\nmath.sqrt(2)');
console.log(run.stdout); // 'computing\n'
console.log(run.result); // '1.4142135623730951'

// Code that raises resolves with `error` and the traceback in `stderr`
const failed = await sprite.runCode('[1, 2, 3].at(10).toFixed()', 'javascript');
console.log(failed.error); // { name: 'TypeError', value: "Cannot read properties of undefined ..." }
console.log(failed.exitCode); // 1
