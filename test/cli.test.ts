import * as assert from 'assert';
import test from 'node:test';
import { buildNonInteractiveEnv, parseEnvelope, resolveExecutable } from '../src/cli';

test('resolveExecutable returns custom binary path or default git-syspec', () => {
  assert.deepStrictEqual(resolveExecutable(''), { cmd: 'git-syspec', prefixArgs: [] });
  assert.deepStrictEqual(resolveExecutable('/usr/local/bin/git-syspec'), { cmd: '/usr/local/bin/git-syspec', prefixArgs: [] });
});

test('buildNonInteractiveEnv forces non-interactive Git environment variables', () => {
  const env = buildNonInteractiveEnv({});
  assert.strictEqual(env.GIT_TERMINAL_PROMPT, '0');
  assert.strictEqual(env.GCM_INTERACTIVE, 'never');
  assert.strictEqual(env.NO_COLOR, '1');
});

test('parseEnvelope parses valid schemaVersion 1 drift JSON', () => {
  const sample = JSON.stringify({
    schemaVersion: 1,
    version: '0.6.0',
    command: 'drift',
    ok: true,
    exitCode: 0,
    data: {
      mode: 'remote',
      hasBlockingDrift: false,
      specs: [{ specPath: 'specs/18-v09-vscode-editor-integration.md', status: 'ALIGNED' }],
      openProposals: []
    }
  });
  const parsed = parseEnvelope<{ hasBlockingDrift: boolean }>(sample);
  assert.strictEqual(parsed.schemaVersion, 1);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.data?.hasBlockingDrift, false);
});
