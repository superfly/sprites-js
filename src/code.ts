/**
 * Run a snippet of code on a Sprite and return its output and last value.
 */

import { randomUUID } from 'node:crypto';
import type { Sprite } from './sprite.js';
import { execFile } from './exec.js';
import { ExecError } from './types.js';
import type { ExecResult, RunCodeError, RunCodeLanguage, RunCodeOptions, RunCodeResult } from './types.js';

/** Environment variable that carries the per-run marker nonce to the driver. */
const NONCE_ENV = 'SPRITES_RUN_CODE_NONCE';

/**
 * Reads the code from stdin, runs it as a fresh `__main__` module (so unittest and
 * pickle find what it defines), and evaluates a
 * trailing expression separately so its value can be returned, as a REPL would.
 */
export const PYTHON_DRIVER = String.raw`
import ast, json, linecache, os, sys, traceback, types
_nonce = os.environ.pop("${NONCE_ENV}", "")
_src = sys.stdin.read()
linecache.cache["<code>"] = (len(_src), None, _src.splitlines(True), "<code>")
_main = types.ModuleType("__main__")
_main.__builtins__ = __builtins__
sys.modules["__main__"] = _main
_globals = _main.__dict__
_out = {"result": None, "error": None}
try:
    _tree = ast.parse(_src, "<code>", "exec")
    _last = None
    if _tree.body and isinstance(_tree.body[-1], ast.Expr):
        _last = ast.Expression(_tree.body.pop().value)
    exec(compile(_tree, "<code>", "exec"), _globals)
    if _last is not None:
        _value = eval(compile(_last, "<code>", "eval"), _globals)
        if _value is not None:
            _out["result"] = repr(_value)
except Exception as _e:
    _tb = _e.__traceback__
    while _tb is not None and _tb.tb_frame.f_code.co_filename != "<code>":
        _tb = _tb.tb_next
    traceback.print_exception(type(_e), _e, _tb)
    _out["error"] = {"name": type(_e).__name__, "value": str(_e)}
sys.stdout.flush()
sys.stderr.flush()
sys.stdout.write("\x1f" + _nonce + "\x1f" + json.dumps(_out) + "\x1e" + _nonce + "\x1e")
sys.stdout.flush()
sys.exit(1 if _out["error"] else 0)
`;

/**
 * Reads the code from stdin and runs it as a script in the main context, so the
 * completion value of the last statement is the result. A promise result is awaited.
 */
export const JAVASCRIPT_DRIVER = String.raw`
const vm = require('node:vm');
const util = require('node:util');
const nonce = process.env.${NONCE_ENV} || '';
delete process.env.${NONCE_ENV};
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', async () => {
  const out = { result: null, error: null };
  try {
    globalThis.require = require;
    let value = vm.runInThisContext(Buffer.concat(chunks).toString('utf8'), { filename: '<code>' });
    if (value !== null && typeof value === 'object' && typeof value.then === 'function') value = await value;
    if (value !== undefined) out.result = util.inspect(value);
  } catch (e) {
    const stack = e && e.stack ? String(e.stack) : String(e);
    const lines = stack.split('\n').filter((line) => !/\[eval\]|[( ]node:/.test(line));
    process.stderr.write(lines.join('\n') + '\n');
    out.error = {
      name: e && e.name ? String(e.name) : 'Error',
      value: e && e.message !== undefined ? String(e.message) : String(e),
    };
    process.exitCode = 1;
  }
  process.stdout.write('\x1f' + nonce + '\x1f' + JSON.stringify(out) + '\x1e' + nonce + '\x1e');
});
`;

/**
 * Stages the script from stdin in a temp file, so its size isn't limited by argv and
 * commands in it that read stdin see EOF.
 */
const BASH_DRIVER = 'f=$(mktemp) || exit 125; cat > "$f"; bash "$f"; s=$?; rm -f "$f"; exit $s';

function interpreter(language: RunCodeLanguage): [string, string[]] {
  switch (language) {
    case 'python':
      return ['python3', ['-c', PYTHON_DRIVER]];
    case 'javascript':
      return ['node', ['-e', JAVASCRIPT_DRIVER]];
    case 'bash':
      return ['bash', ['-c', BASH_DRIVER]];
    default:
      throw new TypeError(`Unsupported runCode language: ${String(language)} (use python, javascript or bash)`);
  }
}

/**
 * Split the driver's marker out of stdout. The marker is
 * `\x1f<nonce>\x1f<json>\x1e<nonce>\x1e`; the nonce is random per run, so output
 * from the code won't be mistaken for it. Output written after the marker (for example by a timer that
 * fires late) is kept.
 */
export function parseRunCodeOutput(
  stdout: string,
  nonce: string
): { stdout: string; result?: string; error?: RunCodeError } {
  const start = `\x1f${nonce}\x1f`;
  const end = `\x1e${nonce}\x1e`;
  const from = stdout.lastIndexOf(start);
  if (from === -1) return { stdout };
  const to = stdout.indexOf(end, from + start.length);
  if (to === -1) return { stdout };

  let payload: { result?: unknown; error?: unknown };
  try {
    payload = JSON.parse(stdout.slice(from + start.length, to));
  } catch {
    return { stdout };
  }

  const parsed: { stdout: string; result?: string; error?: RunCodeError } = {
    stdout: stdout.slice(0, from) + stdout.slice(to + end.length),
  };
  if (typeof payload.result === 'string') parsed.result = payload.result;
  const error = payload.error as Partial<RunCodeError> | null | undefined;
  if (error && typeof error.name === 'string' && typeof error.value === 'string') {
    parsed.error = { name: error.name, value: error.value };
  }
  return parsed;
}

/**
 * Run code on a Sprite. Code that raises or exits non-zero resolves with its
 * output and exit code; transport failures, timeouts and aborts reject.
 */
export async function runCode(
  sprite: Sprite,
  code: string,
  language: RunCodeLanguage = 'python',
  options: RunCodeOptions = {}
): Promise<RunCodeResult> {
  if (typeof code !== 'string') {
    throw new TypeError('code must be a string');
  }
  const [file, args] = interpreter(language);
  const nonce = randomUUID();
  const env = language === 'bash' ? options.env : { ...options.env, [NONCE_ENV]: nonce };

  let execResult: ExecResult;
  try {
    execResult = await execFile(sprite, file, args, {
      cwd: options.cwd,
      env,
      maxBuffer: options.maxBuffer,
      signal: options.signal,
      timeout: options.timeout,
      input: code,
      encoding: 'utf8',
    });
  } catch (error) {
    if (!(error instanceof ExecError)) throw error;
    execResult = error.result;
  }

  const stdout = String(execResult.stdout);
  const parsed = language === 'bash' ? { stdout } : parseRunCodeOutput(stdout, nonce);
  const result: RunCodeResult = {
    stdout: parsed.stdout,
    stderr: String(execResult.stderr),
    exitCode: execResult.exitCode,
  };
  if ('result' in parsed && parsed.result !== undefined) result.result = parsed.result;
  if ('error' in parsed && parsed.error !== undefined) result.error = parsed.error;
  return result;
}
