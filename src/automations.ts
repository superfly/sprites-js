/**
 * Automations API handlers
 */

import { authHeaders } from './client-signals.js';
import { parseAPIError } from './types.js';
import type { Automation, AutomationRequest } from './types.js';

interface ClientInfo {
  baseURL: string;
  token: string;
}

function automationsURL(client: ClientInfo, spriteName: string, suffix = ''): string {
  return `${client.baseURL}/v1/sprites/${encodeURIComponent(spriteName)}/automations${suffix}`;
}

function automationURL(client: ClientInfo, spriteName: string, automationName: string, suffix = ''): string {
  // encodeURIComponent leaves dot segments alone and fetch resolves them, so
  // ".." would address the Sprite itself (DELETE would destroy it).
  if (automationName === '' || automationName === '.' || automationName === '..') {
    throw new Error(`Invalid automation name: ${JSON.stringify(automationName)}`);
  }
  return automationsURL(client, spriteName, `/${encodeURIComponent(automationName)}${suffix}`);
}

/** Convert an API automation (snake_case, nullable fields) to an Automation. */
function automationFromAPI(data: any): Automation {
  return {
    id: data.id,
    name: data.name,
    when: data.when,
    action: data.action,
    enabled: data.enabled,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    nextRunAt: data.next_run_at ?? undefined,
    nextRuns: data.next_runs ?? [],
    lastScheduledAt: data.last_scheduled_at ?? undefined,
    lastTriggeredAt: data.last_triggered_at ?? undefined,
    lastSkippedAt: data.last_skipped_at ?? undefined,
    lastSkipReason: data.last_skip_reason ?? undefined,
    lastFinishedAt: data.last_finished_at ?? undefined,
    lastExitCode: data.last_exit_code ?? undefined,
    lastError: data.last_error ?? undefined,
  };
}

/** Throw an APIError (or a plain Error) for a failed response. */
async function throwForResponse(response: Response, action: string): Promise<never> {
  const body = await response.text();
  const error = parseAPIError(response.status, body, Object.fromEntries(response.headers.entries()));
  if (error) throw error;
  throw new Error(`Failed to ${action} (status ${response.status}): ${body}`);
}

/**
 * List all automations on a sprite
 */
export async function listAutomations(
  client: ClientInfo,
  spriteName: string
): Promise<Automation[]> {
  const response = await fetch(automationsURL(client, spriteName), {
    method: 'GET',
    headers: authHeaders(client.token),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) await throwForResponse(response, 'list automations');

  const data = await response.json() as any;
  return (data.data ?? []).map(automationFromAPI);
}

/**
 * Get a specific automation
 */
export async function getAutomation(
  client: ClientInfo,
  spriteName: string,
  automationName: string
): Promise<Automation> {
  const response = await fetch(automationURL(client, spriteName, automationName), {
    method: 'GET',
    headers: authHeaders(client.token),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) await throwForResponse(response, 'get automation');

  const data = await response.json() as any;
  return automationFromAPI(data.data);
}

/** Send a PUT or PATCH for an automation and return the stored result. */
async function writeAutomation(
  client: ClientInfo,
  spriteName: string,
  automationName: string,
  request: AutomationRequest,
  method: 'PUT' | 'PATCH'
): Promise<Automation> {
  const response = await fetch(automationURL(client, spriteName, automationName), {
    method,
    headers: authHeaders(client.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    await throwForResponse(response, `${method === 'PUT' ? 'create' : 'update'} automation`);
  }

  const data = await response.json() as any;
  return automationFromAPI(data.data);
}

/**
 * Create an automation, or update it if one with this name exists (PUT)
 */
export function createAutomation(
  client: ClientInfo,
  spriteName: string,
  automationName: string,
  request: AutomationRequest
): Promise<Automation> {
  return writeAutomation(client, spriteName, automationName, request, 'PUT');
}

/**
 * Update an automation, keeping any fields the request omits (PATCH)
 */
export function updateAutomation(
  client: ClientInfo,
  spriteName: string,
  automationName: string,
  request: AutomationRequest
): Promise<Automation> {
  return writeAutomation(client, spriteName, automationName, request, 'PATCH');
}

/**
 * Delete an automation
 */
export async function deleteAutomation(
  client: ClientInfo,
  spriteName: string,
  automationName: string
): Promise<void> {
  const response = await fetch(automationURL(client, spriteName, automationName), {
    method: 'DELETE',
    headers: authHeaders(client.token),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) await throwForResponse(response, 'delete automation');
}

/**
 * Trigger an automation now, outside its schedule. Resolves once the run is
 * accepted, not when its action finishes.
 */
export async function runAutomation(
  client: ClientInfo,
  spriteName: string,
  automationName: string
): Promise<Automation> {
  const response = await fetch(automationURL(client, spriteName, automationName, '/run'), {
    method: 'POST',
    headers: authHeaders(client.token),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) await throwForResponse(response, 'run automation');

  const data = await response.json() as any;
  return automationFromAPI(data.data);
}
