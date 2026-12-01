import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { KNOWN_MARKERS, resetCachedForTest } from '@fly/client-signals';
import { authHeaders, resetSignalHeadersForTest, signalHeaders } from './client-signals.js';
import { SpritesClient } from './client.js';

const originalSignalsSetting = process.env.SPRITES_CLIENT_SIGNALS;
const originalInvokedBy = process.env.FLY_INVOKED_BY;

afterEach(() => {
  if (originalSignalsSetting === undefined) {
    delete process.env.SPRITES_CLIENT_SIGNALS;
  } else {
    process.env.SPRITES_CLIENT_SIGNALS = originalSignalsSetting;
  }
  if (originalInvokedBy === undefined) {
    delete process.env.FLY_INVOKED_BY;
  } else {
    process.env.FLY_INVOKED_BY = originalInvokedBy;
  }
  resetCachedForTest();
  resetSignalHeadersForTest();
});

describe('SDK version', () => {
  // Tests run from dist/, one level below the package manifest.
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  ) as { version: string };

  it('is the version in the package manifest', () => {
    process.env.SPRITES_CLIENT_SIGNALS = 'off';
    resetSignalHeadersForTest();

    assert.equal(signalHeaders()['User-Agent'], `sprites-js/${manifest.version}`);
  });

  it('is compiled in, so the SDK loads from a bundle with no manifest beside it', () => {
    const here = new URL('.', import.meta.url);
    const runtimeModules = readdirSync(here).filter(
      name => name.endsWith('.js') && !name.endsWith('.test.js')
    );
    assert.ok(runtimeModules.includes('client-signals.js'));

    for (const name of runtimeModules) {
      assert.doesNotMatch(
        readFileSync(new URL(name, here), 'utf8'),
        /package\.json/,
        `${name} reads the package manifest at runtime`
      );
    }
  });
});

describe('client signals', () => {
  it('includes the reviewed Grok Build marker', () => {
    assert.deepEqual(
      KNOWN_MARKERS.find(marker => marker.agent === 'grok'),
      {
        agent: 'grok',
        env: 'GROK_AGENT',
        kind: 'exactValue',
        values: ['1'],
      }
    );
  });

  it('adds Fly attribution headers and a signals-aware user agent', () => {
    delete process.env.SPRITES_CLIENT_SIGNALS;
    process.env.FLY_INVOKED_BY = 'sdk-test';
    resetCachedForTest();
    resetSignalHeadersForTest();

    const headers = signalHeaders();
    assert.equal(headers['Fly-Client-Agent'], 'sdk-test');
    assert.equal(headers['Fly-Client-Agent-Source'], 'env:FLY_INVOKED_BY');
    assert.match(headers['Fly-Client-Interactive'], /^(true|false)$/);
    assert.match(headers['Fly-Client-Parent'], /^(node|python|shell|other)$/);
    assert.match(headers['User-Agent'], /^sprites-js\/[^ ]+ \(.+agent=sdk-test\)$/);
  });

  it('computes signals once and returns a fresh header object', () => {
    process.env.FLY_INVOKED_BY = 'first-agent';
    resetCachedForTest();
    resetSignalHeadersForTest();

    const first = signalHeaders();
    process.env.FLY_INVOKED_BY = 'second-agent';
    first['Fly-Client-Agent'] = 'mutated';

    assert.equal(signalHeaders()['Fly-Client-Agent'], 'first-agent');
  });

  for (const setting of ['0', 'off', 'false', 'no', 'disabled']) {
    it(`supports the ${setting} opt-out value`, () => {
      process.env.SPRITES_CLIENT_SIGNALS = setting;
      process.env.FLY_INVOKED_BY = 'should-not-appear';
      resetCachedForTest();
      resetSignalHeadersForTest();

      const headers = signalHeaders();
      assert.deepEqual(Object.keys(headers), ['User-Agent']);
      assert.match(headers['User-Agent'], /^sprites-js\/[^ ]+$/);
    });
  }
});

describe('authHeaders', () => {
  it('combines signals, bearer auth, and request-specific extras', () => {
    delete process.env.SPRITES_CLIENT_SIGNALS;
    resetCachedForTest();
    resetSignalHeadersForTest();

    const headers = authHeaders('secret', { 'Content-Type': 'application/json' });
    assert.equal(headers.Authorization, 'Bearer secret');
    assert.equal(headers['Content-Type'], 'application/json');
    assert.match(headers['User-Agent'], /^sprites-js\//);
    assert.match(headers['Fly-Client-Interactive'], /^(true|false)$/);
    assert.match(headers['Fly-Client-Parent'], /^(node|python|shell|other)$/);
  });

  it('still authenticates when signals are disabled', () => {
    process.env.SPRITES_CLIENT_SIGNALS = '0';
    resetCachedForTest();
    resetSignalHeadersForTest();

    const headers = authHeaders('secret');
    assert.equal(headers.Authorization, 'Bearer secret');
    assert.deepEqual(Object.keys(headers).sort(), ['Authorization', 'User-Agent']);
  });

  it("appends a client's userAgent to the User-Agent, without changing the cached headers", () => {
    process.env.SPRITES_CLIENT_SIGNALS = '0';
    resetCachedForTest();
    resetSignalHeadersForTest();

    const headers = authHeaders({ token: 'secret', userAgent: 'sprites-convex/0.1.0' });
    assert.equal(headers.Authorization, 'Bearer secret');
    assert.match(headers['User-Agent'], /^sprites-js\/[^ ]+ sprites-convex\/0\.1\.0$/);
    assert.match(authHeaders('secret')['User-Agent'], /^sprites-js\/[^ ]+$/);
  });
});

describe('SpritesClient userAgent option', () => {
  it('accepts product tokens and rejects values that could break the header', () => {
    assert.equal(new SpritesClient('t', { userAgent: 'sprites-convex/0.1.0 (component)' }).userAgent,
      'sprites-convex/0.1.0 (component)');
    for (const userAgent of ['', 'bad\r\nX-Injected: 1', 'two  spaces', ' leading', 'tab\tvalue', 'café/1']) {
      assert.throws(() => new SpritesClient('t', { userAgent }), TypeError, JSON.stringify(userAgent));
    }
  });
});
