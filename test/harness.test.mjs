import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { functionsOf, loadWorkflow, minimalFor, runWorkflow } from './harness.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = (name) => path.join('test', 'fixtures', name);

test('C1 accepts relative path regardless of cwd and absolute path, deep-matching literal meta', async () => {
  const expectedMeta = {
    name: 'basic',
    count: 2,
    flags: [true, false],
    nested: { a: 'x' },
  };

  const prevCwd = process.cwd();
  process.chdir(os.tmpdir());
  try {
    const relLoaded = await loadWorkflow(FIXTURE('valid-basic.js'));
    assert.deepEqual(relLoaded.meta, expectedMeta);
  } finally {
    process.chdir(prevCwd);
  }

  const absLoaded = await loadWorkflow(path.join(REPO_ROOT, FIXTURE('valid-basic.js')));
  assert.deepEqual(absLoaded.meta, expectedMeta);
});

test('C2 refuses body syntax errors with SyntaxError', async () => {
  await assert.rejects(
    () => loadWorkflow(FIXTURE('syntax-error.js')),
    (err) => err && err.name === 'SyntaxError',
  );
});

test('C2 refuses meta reading body variables, calling body functions, or missing leading export const meta', async () => {
  for (const name of ['meta-reads-var.js', 'meta-calls-fn.js', 'no-meta-first.js']) {
    await assert.rejects(
      () => loadWorkflow(FIXTURE(name)),
      (err) => err instanceof Error && /meta/i.test(err.message),
      `Expected meta error for ${name}`,
    );
  }
});

test('C3 accepts successful run returning {returned, threw, calls, logs, phases} and unchanged args', async () => {
  const inputArgs = { target: 'demo', nested: { flag: true } };
  const result = await runWorkflow(FIXTURE('valid-basic.js'), {
    args: inputArgs,
    agent: async (prompt, opts) => ({ prompt, hasModel: Boolean(opts?.model) }),
  });

  assert.equal(result.threw, undefined);
  assert.deepEqual(result.logs, ['start:warm']);
  assert.deepEqual(result.phases, ['P1']);
  assert.equal(result.calls.length, 2);
  assert.equal(result.calls[0].prompt, 'p1');
  assert.deepEqual(result.calls[0].opts, { model: 'haiku' });
  assert.equal(result.calls[1].prompt, 'p2');
  assert.deepEqual(result.returned, {
    argsSeen: inputArgs,
    r1: { prompt: 'p1', hasModel: true },
    r2: { prompt: 'p2', hasModel: false },
  });
});

test('C3 captures script error in threw without rejecting and preserves prior logs, phases, and calls', async () => {
  const result = await runWorkflow(FIXTURE('throws-error.js'), {
    args: {},
    agent: async () => 'ok',
  });

  assert.equal(result.returned, undefined);
  assert.ok(result.threw instanceof Error);
  assert.match(result.threw.message, /script exploded/);
  assert.deepEqual(result.logs, ['before']);
  assert.deepEqual(result.phases, ['FailPhase']);
  assert.deepEqual(result.calls, [{ prompt: 'first', opts: { step: 1 } }]);
});

test('C3 refuses unloadable script identically to loadWorkflow', async () => {
  await assert.rejects(
    () => runWorkflow(FIXTURE('no-meta-first.js'), { args: {} }),
    (err) => err instanceof Error && /meta/i.test(err.message),
  );
});

test('C4 passes zero-based index and forwards return values, null, and rejections to script', async () => {
  const seen = [];
  const result = await runWorkflow(FIXTURE('agent-outcomes.js'), {
    args: {},
    agent: async (prompt, opts, index) => {
      seen.push({ prompt, opts, index });
      if (index === 0) return { answer: 42 };
      if (index === 1) return null;
      throw new Error('standin boom');
    },
  });

  assert.equal(result.threw, undefined);
  assert.deepEqual(seen, [
    { prompt: 'a', opts: { k: 1 }, index: 0 },
    { prompt: 'b', opts: { k: 2 }, index: 1 },
    { prompt: 'c', opts: { k: 3 }, index: 2 },
  ]);
  assert.deepEqual(result.returned, {
    first: { answer: 42 },
    second: null,
    thirdErr: 'standin boom',
  });
});

test('C5 preserves parallel order with null on rejection and enforces pipeline args and failure isolation', async () => {
  const result = await runWorkflow(FIXTURE('parallel-and-pipeline.js'), { args: {} });

  assert.equal(result.threw, undefined);
  assert.deepEqual(result.returned.par, ['ok0', null, null, 'ok3']);
  assert.deepEqual(result.returned.pipe, ['X:x:0', null, 'Z:z:2']);
  assert.deepEqual(result.returned.stage1Calls, [
    ['x', 'x', 0],
    ['y', 'y', 1],
    ['z', 'z', 2],
  ]);
  assert.deepEqual(result.returned.stage2Calls, [
    ['X', 'x', 0],
    ['Z', 'z', 2],
  ]);
});

test('C6 exposes unlimited budget defaults when omitted or total is null', async () => {
  let standinCalls = 0;
  const noBudget = await runWorkflow(FIXTURE('budget-inspect.js'), {
    args: {},
    agent: async () => {
      standinCalls += 1;
      return 'ran';
    },
  });
  assert.deepEqual(noBudget.returned, {
    total: null,
    spent: 0,
    remaining: Infinity,
    outcome: 'ran',
    rejected: false,
  });
  assert.equal(standinCalls, 1);

  const nullTotal = await runWorkflow(FIXTURE('budget-inspect.js'), {
    args: {},
    budget: { total: null, spent: () => 25 },
    agent: async () => {
      standinCalls += 1;
      return 'ran-too';
    },
  });
  assert.deepEqual(nullTotal.returned, {
    total: null,
    spent: 25,
    remaining: Infinity,
    outcome: 'ran-too',
    rejected: false,
  });
  assert.equal(standinCalls, 2);
});

test('C7 boundary allows call one below budget and refuses calls at or above budget without invoking agent', async () => {
  for (const [spentVal, shouldAllow] of [
    [9, true],
    [10, false],
    [15, false],
  ]) {
    let standinCalls = 0;
    const res = await runWorkflow(FIXTURE('budget-inspect.js'), {
      args: {},
      budget: { total: 10, spent: () => spentVal },
      agent: async () => {
        standinCalls += 1;
        return 'allowed';
      },
    });
    assert.equal(res.threw, undefined);
    assert.equal(res.returned.total, 10);
    assert.equal(res.returned.spent, spentVal);
    assert.equal(res.returned.remaining, Math.max(0, 10 - spentVal));
    if (shouldAllow) {
      assert.equal(res.returned.rejected, false);
      assert.equal(res.returned.outcome, 'allowed');
      assert.equal(standinCalls, 1);
      assert.equal(res.calls.length, 1);
    } else {
      assert.equal(res.returned.rejected, true);
      assert.equal(res.returned.outcome, null);
      assert.equal(standinCalls, 0);
      assert.deepEqual(res.calls, []);
    }
  }
});

test('C8 refuses Date.now, Math.random, and zero-arg new Date while allowing new Date(0), Math.max, and hiding process/require', async () => {
  const safe = await runWorkflow(FIXTURE('forbidden-globals.js'), {
    args: { trigger: 'safe' },
  });
  assert.equal(safe.threw, undefined);
  assert.deepEqual(safe.returned, {
    typeofProcess: 'undefined',
    typeofRequire: 'undefined',
    epochMs: 0,
    maxVal: 2,
  });

  for (const trigger of ['dateNow', 'mathRandom', 'newDateNoArgs']) {
    const res = await runWorkflow(FIXTURE('forbidden-globals.js'), {
      args: { trigger },
    });
    assert.ok(res.threw instanceof Error, `Expected threw for ${trigger}`);
  }
});

test('C9 validates root schema object/properties/required and accepts missing schema or unvalidated nested levels', async () => {
  const cases = [
    { name: 'no-schema', opts: {}, valid: true },
    {
      name: 'valid-root-with-nested',
      opts: {
        schema: {
          type: 'object',
          properties: {
            top: {
              type: 'object',
              required: ['missingNestedOnly'],
              properties: {},
            },
          },
          required: ['top'],
        },
      },
      valid: true,
    },
    {
      name: 'wrong-root-type',
      opts: { schema: { type: 'array', properties: { x: { type: 'string' } } } },
      valid: false,
    },
    {
      name: 'missing-properties',
      opts: { schema: { type: 'object', required: ['x'] } },
      valid: false,
    },
    {
      name: 'required-not-in-properties',
      opts: {
        schema: {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a', 'missing'],
        },
      },
      valid: false,
    },
  ];

  for (const tc of cases) {
    let standinCalls = 0;
    const res = await runWorkflow(FIXTURE('schema-check.js'), {
      args: { opts: tc.opts },
      agent: async () => {
        standinCalls += 1;
        return 'ok';
      },
    });
    assert.equal(res.threw, undefined, tc.name);
    if (tc.valid) {
      assert.equal(res.returned.rejected, false, tc.name);
      assert.equal(standinCalls, 1, tc.name);
      assert.equal(res.calls.length, 1, tc.name);
    } else {
      assert.equal(res.returned.rejected, true, tc.name);
      assert.equal(standinCalls, 0, tc.name);
      assert.deepEqual(res.calls, [], tc.name);
    }
  }
});

test('C10 minimalFor builds required-only minimal shapes and default agent uses minimalFor or empty string', async () => {
  assert.deepEqual(
    minimalFor({
      type: 'object',
      properties: {
        s: { type: 'string' },
        e: { type: 'string', enum: ['first', 'second'] },
        b: { type: 'boolean' },
        n: { type: 'number' },
        i: { type: 'integer' },
        arr: { type: 'array', items: { type: 'string' } },
        obj: {
          type: 'object',
          properties: { inner: { type: 'boolean' }, optionalInner: { type: 'string' } },
          required: ['inner'],
        },
        optionalTop: { type: 'string' },
      },
      required: ['s', 'e', 'b', 'n', 'i', 'arr', 'obj'],
    }),
    {
      s: '',
      e: 'first',
      b: false,
      n: 0,
      i: 0,
      arr: [],
      obj: { inner: false },
    },
  );

  const res = await runWorkflow(FIXTURE('default-agent.js'), { args: {} });
  assert.equal(res.threw, undefined);
  assert.deepEqual(res.returned, {
    plain: '',
    structured: { a: '', b: 0 },
  });
});

test('C11 functionsOf extracts pure top-level function declarations without executing body and omits non-functions', async () => {
  const fns = await functionsOf(FIXTURE('functions-only.js'));
  assert.equal(typeof fns.add, 'function');
  assert.equal(typeof fns.greet, 'function');
  assert.equal(fns.add(3, 4), 7);
  assert.equal(fns.greet('world'), 'hi world');
  assert.equal('notAFnDecl' in fns, false);
  assert.equal('secret' in fns, false);
  assert.equal('meta' in fns, false);
});
