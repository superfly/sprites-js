// No static imports of Node built-ins: this module must also load where they
// don't exist (Convex, Cloudflare Workers, Deno without Node compatibility,
// browsers). There, detection gets the same answers as when a value is missing
// on Node: not interactive, parent "other", and agent and CI markers from
// whatever `process.env` the runtime provides, if any.

export const DEFAULT_HEADER_PREFIX = "Fly";

const MAX_INVOKED_BY_LEN = 64;
const INVOKED_BY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const KNOWN_MARKERS = [
  { agent: "claude-code", env: "CLAUDECODE", kind: "exactValue", values: ["1"] },
  { agent: "claude-code", env: "CLAUDE_CODE_ENTRYPOINT", kind: "presence" },
  { agent: "pi", env: "PI_CODING_AGENT", kind: "exactValue", values: ["true"] },
  { agent: "openclaw", env: "OPENCLAW_SHELL", kind: "exactValue", values: ["exec"] },
  { agent: "openclaw", env: "OPENCLAW_CLI", kind: "exactValue", values: ["1"] },
  { agent: "goose", env: "GOOSE_TERMINAL", kind: "exactValue", values: ["1"] },
  { agent: "hermes", env: "HERMES_SESSION_ID", kind: "presence" },
  { agent: "codex", env: "CODEX_SANDBOX", kind: "presence" },
  { agent: "codex", env: "CODEX_THREAD_ID", kind: "presence" },
  { agent: "cursor", env: "CURSOR_TRACE_ID", kind: "presence" },
  { agent: "cursor", env: "CURSOR_AGENT", kind: "presence" },
  { agent: "gemini-cli", env: "GEMINI_CLI", kind: "presence" },
  { agent: "kiro", env: "TERM_PROGRAM", kind: "exactValue", values: ["kiro"] },
  { agent: "antigravity", env: "ANTIGRAVITY_AGENT", kind: "presence" },
  { agent: "augment", env: "AUGMENT_AGENT", kind: "presence" },
  { agent: "replit", env: "REPL_ID", kind: "presence" },
  { agent: "opencode", env: "OPENCODE", kind: "presence" },
  { agent: "opencode", env: "OPENCODE_CALLER", kind: "presence" },
  { agent: "opencode", env: "OPENCODE_CLIENT", kind: "presence" },
  { agent: "copilot", env: "COPILOT_MODEL", kind: "presence" },
  { agent: "copilot", env: "COPILOT_ALLOW_ALL", kind: "presence" },
  { agent: "kilo-code", env: "KILO_PLATFORM", kind: "exactValue", values: ["vscode"] },
  // GROK_AGENT is dual-use: Grok Build sets it to "1" in the environment of the
  // subprocesses its tools spawn, but it is also a documented user-facing
  // setting whose value is a custom agent name or definition path. Matching the
  // exact value "1" keeps this to the tool-set form.
  { agent: "grok", env: "GROK_AGENT", kind: "exactValue", values: ["1"] },
];

let cachedSignals;

export function detect() {
  const [agent, agentSource] = detectAgent();
  return {
    interactive: isInteractive(),
    parent: parentBucket(),
    agent,
    agentSource,
    ci: isCI(),
  };
}

export function detectOnce() {
  if (cachedSignals === undefined) {
    cachedSignals = detect();
  }
  return cachedSignals;
}

export function resetCachedForTest() {
  cachedSignals = undefined;
}

export function headersFor(signals, prefix = DEFAULT_HEADER_PREFIX) {
  const headers = {
    [`${prefix}-Client-Interactive`]: String(Boolean(signals.interactive)),
    [`${prefix}-Client-Parent`]: signals.parent,
  };
  if (signals.agent) {
    headers[`${prefix}-Client-Agent`] = signals.agent;
    headers[`${prefix}-Client-Agent-Source`] = signals.agentSource;
  }
  if (signals.ci) {
    headers[`${prefix}-Client-CI`] = "true";
  }
  return headers;
}

export function applyHeaders(target, signals, prefix = DEFAULT_HEADER_PREFIX) {
  for (const [name, value] of Object.entries(headersFor(signals, prefix))) {
    if (typeof target.set === "function") {
      target.set(name, value);
    } else if (typeof target.setHeader === "function") {
      target.setHeader(name, value);
    } else {
      target[name] = value;
    }
  }
  return target;
}

export function userAgentSuffix(signals) {
  let suffix = `interactive=${Boolean(signals.interactive)}; parent=${signals.parent}`;
  if (signals.agent) {
    suffix += `; agent=${signals.agent}`;
  }
  return `(${suffix})`;
}

// operator returns one process-operator classification. Precedence is
// ci > agent > interactive > unknown.
export function operator(signals) {
  if (signals.ci) {
    return "ci";
  }
  if (signals.agent) {
    return "agent";
  }
  if (signals.interactive) {
    return "interactive";
  }
  return "unknown";
}

export function sanitizeInvokedBy(value) {
  const sanitized = String(value).trim().toLowerCase();
  if (sanitized.length === 0 || sanitized.length > MAX_INVOKED_BY_LEN) {
    return [undefined, false];
  }
  if (!INVOKED_BY_PATTERN.test(sanitized)) {
    return [undefined, false];
  }
  return [sanitized, true];
}

export function classifyParentName(raw) {
  let name = basename(String(raw).toLowerCase());
  if (name.endsWith(".exe")) {
    name = name.slice(0, -4);
  }

  if (name === "node") {
    return "node";
  }
  if (name === "python" || name === "python3" || name === "python2") {
    return "python";
  }
  if (["bash", "zsh", "fish", "sh", "dash", "ksh", "tcsh", "csh", "cmd", "powershell", "pwsh"].includes(name)) {
    return "shell";
  }
  return "other";
}

function detectAgent() {
  if (hasEnv("FLY_INVOKED_BY")) {
    const [agent, ok] = sanitizeInvokedBy(getEnv("FLY_INVOKED_BY"));
    if (ok) {
      return [agent, "env:FLY_INVOKED_BY"];
    }
  }

  for (const marker of KNOWN_MARKERS) {
    if (!hasEnv(marker.env)) {
      continue;
    }
    if (marker.kind === "presence") {
      return [marker.agent, `env:${marker.env}`];
    }
    if (marker.values.includes(getEnv(marker.env))) {
      return [marker.agent, `env:${marker.env}`];
    }
  }

  if (hasEnv("AGENT")) {
    const [agent, ok] = sanitizeInvokedBy(getEnv("AGENT"));
    if (ok) {
      return [agent, "env:AGENT"];
    }
  }

  return ["", ""];
}

function isInteractive() {
  try {
    return Boolean(globalThis.process?.stdout?.isTTY);
  } catch {
    return false;
  }
}

function isCI() {
  return hasEnv("CI") || hasEnv("GITHUB_ACTIONS");
}

function parentBucket() {
  return classifyParentName(lookupParentName());
}

function lookupParentName() {
  const proc = globalThis.process;
  const fs = nodeBuiltin("node:fs");
  if (proc?.platform !== "linux" || !fs) {
    return "";
  }
  try {
    return fs.readFileSync(`/proc/${proc.ppid}/comm`, "utf8").trim();
  } catch {
    return "";
  }
}

// Reads go through these so a runtime that guards its environment (Deno
// without --allow-env throws on access) reads as one with the variable unset.
function hasEnv(name) {
  try {
    const env = globalThis.process?.env;
    return env != null && Object.prototype.hasOwnProperty.call(env, name);
  } catch {
    return false;
  }
}

function getEnv(name) {
  try {
    return globalThis.process?.env?.[name];
  } catch {
    return undefined;
  }
}

// process.getBuiltinModule (Node 20.16+, Deno 2) loads a built-in without a
// static import; elsewhere it is missing and this returns undefined.
function nodeBuiltin(name) {
  try {
    return globalThis.process?.getBuiltinModule?.(name);
  } catch {
    return undefined;
  }
}

// node:path's basename, for both separators. Parent names from /proc have no
// directory part; this only matters for names passed to classifyParentName.
function basename(path) {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
}

// Test helpers. They need Node and throw where node:fs is missing.
export function loadJSONFixture(path) {
  return JSON.parse(requireNodeBuiltin("node:fs").readFileSync(path, "utf8"));
}

export function isInteractiveFileForTest(path) {
  try {
    return requireNodeBuiltin("node:fs").statSync(path).isCharacterDevice();
  } catch {
    return false;
  }
}

function requireNodeBuiltin(name) {
  const mod = nodeBuiltin(name);
  if (!mod) {
    throw new Error(`${name} is not available in this runtime`);
  }
  return mod;
}
