/**
 * Run a snippet of code on a Sprite and return its output and last value.
 */

import type { Sprite } from './sprite.js';
import { execFile } from './exec.js';
import { ExecError } from './types.js';
import type { ExecResult, RunCodeError, RunCodeLanguage, RunCodeOptions, RunCodeResult } from './types.js';

/** Environment variable that carries the per-run marker nonce to the driver. */
const NONCE_ENV = 'SPRITES_RUN_CODE_NONCE';

/**
 * Reads the code from stdin, runs it as a fresh `__main__` module (so unittest,
 * pickle and multiprocessing find what it defines), and evaluates a
 * trailing expression separately so its value can be returned, as a REPL would.
 */
export const PYTHON_DRIVER = String.raw`
import ast, json, linecache, os, sys, tempfile, traceback, types
_nonce = os.environ.pop("${NONCE_ENV}", "")
_pid = os.getpid()
# The marker goes to a copy of fd 1, so it still arrives if the code closes stdout.
try:
    _marker_fd = os.dup(1)
except OSError:
    _marker_fd = 1
_src = sys.stdin.read()
linecache.cache["<code>"] = (len(_src), None, _src.splitlines(True), "<code>")
_main = types.ModuleType("__main__")
_main.__builtins__ = __builtins__
# A copy of the code on disk gives __main__ a __file__, which multiprocessing's
# spawn and forkserver workers import to find the functions the code defines.
_path = None
try:
    _tmp, _path = tempfile.mkstemp(prefix="run-code-", suffix=".py")
    with os.fdopen(_tmp, "w", encoding="utf-8") as _file:
        _file.write(_src)
    _main.__file__ = _path
    sys.argv = [_path]
except Exception:
    pass
sys.modules["__main__"] = _main
_globals = _main.__dict__
_out = {"result": None, "error": None}
_exit = None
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
except SystemExit as _e:
    _exit = _e
except BaseException as _e:
    _tb = _e.__traceback__
    while _tb is not None and _tb.tb_frame.f_code.co_filename != "<code>":
        _tb = _tb.tb_next
    try:
        traceback.print_exception(type(_e), _e, _tb)
    except BaseException:
        sys.stderr.write(type(_e).__name__ + ": <exception could not be printed>\n")
    try:
        _message = str(_e)
    except BaseException:
        _message = "<exception str() failed>"
    _out["error"] = {"name": type(_e).__name__, "value": _message}
for _stream in (sys.stdout, sys.stderr, sys.__stdout__):
    try:
        _stream.flush()
    except Exception:
        pass
# A process the code forked only reports through its parent.
if os.getpid() != _pid:
    if _exit is not None:
        raise _exit
    os._exit(1 if _out["error"] else 0)
if _path is not None:
    try:
        os.unlink(_path)
    except OSError:
        pass
if _exit is not None:
    raise _exit
_data = ("\x1f" + _nonce + "\x1f" + json.dumps(_out) + "\x1e" + _nonce + "\x1e").encode()
try:
    while _data:
        _data = _data[os.write(_marker_fd, _data):]
except OSError:
    pass
sys.exit(1 if _out["error"] else 0)
`;

/**
 * Reads the code from stdin and runs it as a script in the main context, so the
 * completion value of the last statement is the result. A promise result is awaited.
 */
export const JAVASCRIPT_DRIVER = String.raw`
(() => {
// Everything here is inside a function, so the code can't see or redeclare these names.
const vm = require('node:vm');
const util = require('node:util');
const fs = require('node:fs');
// The default loader for import() is flagged experimental; that warning isn't the code's output.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  if (String((warning && warning.message) || warning).includes('USE_MAIN_CONTEXT_DEFAULT_LOADER')) return;
  return emitWarning.call(this, warning, ...rest);
};
const nonce = process.env.${NONCE_ENV} || '';
delete process.env.${NONCE_ENV};
const describe = (e) => {
  let name = 'Error';
  let value;
  try { if (e && e.name) name = String(e.name); } catch {}
  try { value = e && e.message !== undefined ? String(e.message) : String(e); } catch { value = '<message could not be read>'; }
  return { name, value };
};
const report = (e) => {
  let stack;
  try { stack = e && e.stack ? String(e.stack) : String(e); } catch { stack = describe(e).name + ': <error could not be printed>'; }
  const lines = stack.split('\n').filter((line) => !/^\s+at (?:.*\[eval\]|.*\(node:|node:)/.test(line));
  process.stderr.write(lines.join('\n') + '\n');
};
const out = { result: null, error: null };
let settled = false;
// The marker is written as the process exits, so a later throw from a timer is still
// reported. It goes straight to fd 1, in case the code ended or replaced process.stdout.
process.on('exit', () => {
  const data = Buffer.from('\x1f' + nonce + '\x1f' + JSON.stringify(out) + '\x1e' + nonce + '\x1e');
  let offset = 0;
  while (offset < data.length) {
    try {
      offset += fs.writeSync(1, data, offset);
    } catch (e) {
      if (!e || e.code !== 'EAGAIN') break;
    }
  }
});
// The event loop emptied while a returned promise was still pending.
process.on('beforeExit', () => {
  if (settled) return;
  settled = true;
  process.exitCode = 1;
  if (!out.error) out.error = { name: 'Error', value: 'The returned promise never settled' };
});
// A throw from a timer or an unhandled rejection ends the run, as it would in node.
const onUncaught = (e) => {
  report(e);
  if (!out.error) out.error = describe(e);
  process.exit(1);
};
process.on('uncaughtException', onUncaught);
process.on('unhandledRejection', onUncaught);
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', async () => {
  try {
    globalThis.require = require;
    let source = Buffer.concat(chunks).toString('utf8');
    // Like the REPL, read input that is one {...} as an object literal, when that parses.
    if (/^\s*\{/.test(source) && /\}\s*$/.test(source)) {
      try { new vm.Script('(' + source + '\n)'); source = '(' + source + '\n)'; } catch {}
    }
    let value = vm.runInThisContext(source, {
      filename: '<code>',
      importModuleDynamically: (vm.constants && vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER) ||
        ((specifier) => import(specifier)),
    });
    if (value !== null && typeof value === 'object' && typeof value.then === 'function') value = await value;
    if (value !== undefined) out.result = util.inspect(value);
  } catch (e) {
    report(e);
    if (!out.error) out.error = describe(e);
    process.exitCode = 1;
  }
  settled = true;
});
})();
`;

/**
 * Stages the script from stdin in a temp file, so its size isn't limited by argv and
 * commands in it that read stdin see EOF. The script runs only if it was written in
 * full. The file is opened on fd 3 and removed before bash replaces this shell, so
 * signals go straight to the script and no file is left behind, even after KILL.
 * Inside the script, $0 is /dev/fd/3, which the script's first command closes.
 */
export const BASH_DRIVER = [
  'f=$(mktemp) || { echo "runCode: could not create a temp file for the script" >&2; exit 125; }',
  'trap \'rm -f "$f"\' EXIT',
  // The script's first command closes fd 3, so commands it starts don't inherit it. It
  // shares the first line, so line numbers in bash errors still match the code.
  '{ printf "exec 3<&- ;"; cat; } > "$f" || { echo "runCode: could not write the script to $f" >&2; exit 125; }',
  'exec 3< "$f"',
  'rm -f "$f"',
  'trap - EXIT',
  'exec bash /dev/fd/3',
].join('\n');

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
  const nonce = crypto.randomUUID();
  const env = language === 'bash' ? options.env : { ...options.env, [NONCE_ENV]: nonce };

  let execResult: ExecResult;
  try {
    execResult = await execFile(sprite, file, args, {
      cwd: options.cwd,
      env,
      maxBuffer: options.maxBuffer,
      signal: options.signal,
      timeout: options.timeout,
      transport: options.transport,
      input: code,
      encoding: 'utf8',
    });
  } catch (error) {
    if (!(error instanceof ExecError)) throw error;
    // A negative exit code means the connection closed before the process exited.
    if (error.result.exitCode < 0) {
      throw new Error('runCode connection closed before the code finished', { cause: error });
    }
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
