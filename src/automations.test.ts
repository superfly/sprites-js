import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  listAutomations,
  getAutomation,
  createAutomation,
  updateAutomation,
  deleteAutomation,
  runAutomation,
} from './automations.js';
import { APIError } from './types.js';

const originalFetch = globalThis.fetch;
const client = { baseURL: 'https://example.test', token: 'token' };

const apiAutomation = {
  id: 'auto-1',
  name: 'nightly',
  when: { type: 'cron', expression: '0 3 * * *', timezone: 'America/New_York' },
  action: { type: 'exec', argv: ['sh', '-c', 'echo hi'], after: 'sleep_if_woken', timeout: 60 },
  enabled: true,
  created_at: '2026-12-04T21:44:59Z',
  updated_at: '2026-12-04T21:45:10Z',
  next_run_at: '2026-12-05T08:00:00Z',
  next_runs: ['2026-12-05T08:00:00Z', '2026-12-06T08:00:00Z'],
  last_triggered_at: '2026-12-04T21:45:00Z',
  last_exit_code: null,
};

interface Captured {
  url: string;
  method: string;
  body?: unknown;
}

/** Replace fetch with one that records the request and returns `response()`. */
function respondWith(response: () => Response): Captured[] {
  const requests: Captured[] = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    requests.push({
      url: input.toString(),
      method: init?.method ?? 'GET',
      ...(typeof init?.body === 'string' && { body: JSON.parse(init.body) }),
    });
    return response();
  }) as typeof fetch;
  return requests;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('automations', () => {
  it('lists automations and converts fields', async () => {
    const requests = respondWith(() => Response.json({ data: [apiAutomation] }));

    const automations = await listAutomations(client, 'my sprite');

    assert.deepEqual(requests, [
      { url: 'https://example.test/v1/sprites/my%20sprite/automations', method: 'GET' },
    ]);
    assert.deepEqual(automations, [{
      id: 'auto-1',
      name: 'nightly',
      when: apiAutomation.when,
      action: apiAutomation.action,
      enabled: true,
      createdAt: '2026-12-04T21:44:59Z',
      updatedAt: '2026-12-04T21:45:10Z',
      nextRunAt: '2026-12-05T08:00:00Z',
      nextRuns: ['2026-12-05T08:00:00Z', '2026-12-06T08:00:00Z'],
      lastScheduledAt: undefined,
      lastTriggeredAt: '2026-12-04T21:45:00Z',
      lastSkippedAt: undefined,
      lastSkipReason: undefined,
      lastFinishedAt: undefined,
      lastExitCode: undefined,
      lastError: undefined,
    }]);
  });

  it('gets one automation by encoded name', async () => {
    const requests = respondWith(() => Response.json({ data: { ...apiAutomation, next_runs: undefined } }));

    const automation = await getAutomation(client, 'demo', 'night/ly');

    assert.equal(requests[0].url, 'https://example.test/v1/sprites/demo/automations/night%2Fly');
    assert.equal(automation.name, 'nightly');
    assert.deepEqual(automation.nextRuns, []);
  });

  it('creates with PUT and updates with PATCH, sending the request as is', async () => {
    const requests = respondWith(() => Response.json({ data: apiAutomation }));
    const request = {
      when: { type: 'cron' as const, expression: '0 3 * * *' },
      action: { type: 'wake' as const, timeout: 600 },
    };

    const created = await createAutomation(client, 'demo', 'nightly', request);
    await updateAutomation(client, 'demo', 'nightly', { enabled: false });

    assert.equal(created.id, 'auto-1');
    assert.deepEqual(requests, [
      { url: 'https://example.test/v1/sprites/demo/automations/nightly', method: 'PUT', body: request },
      { url: 'https://example.test/v1/sprites/demo/automations/nightly', method: 'PATCH', body: { enabled: false } },
    ]);
  });

  it('deletes and accepts a 204', async () => {
    const requests = respondWith(() => new Response(null, { status: 204 }));

    await deleteAutomation(client, 'demo', 'nightly');

    assert.deepEqual(requests, [
      { url: 'https://example.test/v1/sprites/demo/automations/nightly', method: 'DELETE' },
    ]);
  });

  it('runs and returns the automation from a 202', async () => {
    const requests = respondWith(() => Response.json({ data: apiAutomation }, { status: 202 }));

    const automation = await runAutomation(client, 'demo', 'nightly');

    assert.deepEqual(requests, [
      { url: 'https://example.test/v1/sprites/demo/automations/nightly/run', method: 'POST' },
    ]);
    assert.equal(automation.lastTriggeredAt, '2026-12-04T21:45:00Z');
  });

  it('rejects dot-segment and empty names without sending a request', async () => {
    const requests = respondWith(() => new Response(null, { status: 204 }));

    for (const name of ['', '.', '..']) {
      await assert.rejects(deleteAutomation(client, 'demo', name), /Invalid automation name/);
      await assert.rejects(createAutomation(client, 'demo', name, { enabled: false }), /Invalid automation name/);
      await assert.rejects(runAutomation(client, 'demo', name), /Invalid automation name/);
    }
    assert.deepEqual(requests, []);
  });

  it('throws an APIError with the code and message from the error envelope', async () => {
    respondWith(() => Response.json(
      { error: { code: 'invalid_automation', message: 'expected exactly five cron fields', details: {} } },
      { status: 400 }
    ));

    await assert.rejects(
      createAutomation(client, 'demo', 'bad', { when: { type: 'cron', expression: 'bogus' } }),
      (error: unknown) => {
        assert.ok(error instanceof APIError);
        assert.equal(error.statusCode, 400);
        assert.equal(error.errorCode, 'invalid_automation');
        assert.equal(error.message, 'expected exactly five cron fields');
        return true;
      }
    );
  });

  it('keeps a non-JSON error body as the message', async () => {
    respondWith(() => new Response('<html>bad gateway</html>', { status: 502 }));

    await assert.rejects(listAutomations(client, 'demo'), (error: unknown) => {
      assert.ok(error instanceof APIError);
      assert.equal(error.statusCode, 502);
      assert.equal(error.message, '<html>bad gateway</html>');
      return true;
    });
  });

  it('reports a missing automation as a 404 APIError', async () => {
    respondWith(() => Response.json({ error: { code: 'not_found', message: 'Resource not found.' } }, { status: 404 }));

    await assert.rejects(deleteAutomation(client, 'demo', 'nope'), (error: unknown) => {
      assert.ok(error instanceof APIError);
      assert.equal(error.statusCode, 404);
      assert.equal(error.errorCode, 'not_found');
      return true;
    });
  });
});
