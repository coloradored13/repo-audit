// Test harness for the workflow scripts in this repository.
//
// A workflow script is not an ES module: it starts with `export const meta = {...}`
// and then uses top-level `await` and `return`. Claude Code's Workflow runtime loads
// it and supplies `agent`, `parallel`, `pipeline`, `log`, `phase`, `args` and
// `budget`. Nothing can import such a file, so this module loads it the way the
// runtime does and runs it against stand-ins a test supplies.
//
// THIS IS A TEST DOUBLE, NOT A SANDBOX. It runs the script in this Node process.
// Hiding `process` and `require` models the runtime ("no filesystem or Node.js API
// access"); it does not make the harness safe for a script you do not trust. Run
// it on trusted, checked-in scripts and fixtures only.
//
// The stand-in rules (null from a failed `parallel` thunk, a dropped `pipeline`
// item, the hard budget ceiling, the forbidden clock and random calls, the root
// schema rule) are taken from the Workflow authoring reference, not from the
// runtime's source. Details such as retries are not modelled, and scripts are
// compiled in strict mode on the assumption that the runtime treats them as
// module code.
//
// Exports: loadWorkflow, runWorkflow, minimalFor, functionsOf.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// What a script can name. The first seven are the runtime's; `Date` and `Math`
// are replaced by versions that refuse the clock and the random source; the
// rest are Node-only names a workflow script does not have.
const RUNTIME_NAMES = ['agent', 'parallel', 'pipeline', 'log', 'phase', 'args', 'budget'];
const HIDDEN_NAMES = [
  'process',
  'require',
  'module',
  'exports',
  '__filename',
  '__dirname',
  'Buffer',
  'global',
  'setImmediate',
  'clearImmediate',
];
const SCOPE_NAMES = [...RUNTIME_NAMES, 'Date', 'Math', ...HIDDEN_NAMES];

const LEADING_TRIVIA = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;
const META_HEAD = /export(\s+const\s+meta\s*=\s*)/y;

function resolveScript(file) {
  return path.isAbsolute(file) ? file : path.resolve(REPO_ROOT, file);
}

function compiles(code) {
  try {
    new vm.Script(code);
    return true;
  } catch {
    return false;
  }
}

function metaError(file, why) {
  return new Error(
    `${file}: a workflow script must begin with \`export const meta = {...}\`, a pure literal: ${why}`,
  );
}

// Read a script and split it into the meta literal and source the engine can
// compile. `export` is blanked out, not removed, so every line and column of
// the script stays where it was.
async function prepare(file) {
  const abs = resolveScript(file);
  let text = await readFile(abs, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = ' ' + text.slice(1);

  const start = LEADING_TRIVIA.exec(text)[0].length;
  META_HEAD.lastIndex = start;
  const head = META_HEAD.exec(text);
  if (!head) throw metaError(abs, 'the first statement is something else');
  const literalStart = start + head[0].length;
  if (text[literalStart] !== '{') throw metaError(abs, 'meta is not an object literal');

  const source = text.slice(0, start) + '      ' + text.slice(start + 'export'.length);

  // The whole script first, so a syntax error anywhere is reported as one.
  compileBody(abs, source, '');

  // The literal ends at the first `}` where the text so far is a complete
  // expression. The engine decides, so strings, templates and comments inside
  // the literal need no parser here.
  let literalEnd = -1;
  for (let i = text.indexOf('}', literalStart); i !== -1; i = text.indexOf('}', i + 1)) {
    if (compiles(`(${text.slice(literalStart, i + 1)}\n)`)) {
      literalEnd = i + 1;
      break;
    }
  }
  if (literalEnd === -1) throw metaError(abs, 'the end of the meta literal was not found');
  const literal = text.slice(literalStart, literalEnd);

  // Nothing may continue the expression: `{...}.x` or `{...}(y)` is not a literal.
  const rest = text.slice(literalEnd);
  const gap = LEADING_TRIVIA.exec(rest)[0];
  const next = rest.slice(gap.length);
  const continues =
    next !== '' &&
    next[0] !== ';' &&
    (!gap.includes('\n') || /^(?:[([`.,?:+\-*/%<>=&|^!]|in\b|instanceof\b)/.test(next));
  if (continues) throw metaError(abs, 'meta is more than one object literal');

  // Evaluated on its own in an empty context: a name declared in the body does
  // not exist there, so reading or calling it fails.
  try {
    vm.runInNewContext(`(${literal}\n)`, Object.create(null), { filename: abs });
  } catch (err) {
    throw metaError(abs, `evaluating meta alone failed (${err && err.message})`);
  }
  // Evaluated again here so the value is made of this realm's objects and
  // compares equal to a literal written in a test.
  const meta = new vm.Script(`(${literal}\n)`, { filename: abs }).runInThisContext();

  return { file: abs, meta, source };
}

// Compile the script as the body of an async function whose enclosing function
// takes the names in SCOPE_NAMES. Two functions, so a script may declare its
// own `const args` the way it could shadow a global. `first` is code placed
// ahead of the script on its first line.
function compileBody(file, source, first) {
  const prefix = `(function (${SCOPE_NAMES.join(', ')}) { return async function () { 'use strict'; ${first}`;
  const script = new vm.Script(`${prefix}${source}\n} })`, {
    filename: file,
    columnOffset: -prefix.length,
  });
  return script.runInThisContext();
}

function refuse(what) {
  throw new Error(
    `${what} is not available in a workflow script: a run must not depend on the clock or on random numbers`,
  );
}

const RealDate = Date;
const WorkflowDate = class Date extends RealDate {
  constructor(...parts) {
    if (parts.length === 0) refuse('new Date() with no argument');
    super(...parts);
  }

  static now() {
    refuse('Date.now()');
  }
};

const WorkflowMath = Object.freeze(
  Object.create(Math, {
    random: {
      value: () => refuse('Math.random()'),
      enumerable: false,
    },
  }),
);

function scopeValues(runtime) {
  return SCOPE_NAMES.map((name) => {
    if (name === 'Date') return WorkflowDate;
    if (name === 'Math') return WorkflowMath;
    return runtime[name];
  });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkSchema(schema) {
  if (!isPlainObject(schema) || schema.type !== 'object' || !isPlainObject(schema.properties)) {
    throw new Error("agent(): opts.schema must have type 'object' and a properties object at its root");
  }
  if (schema.required === undefined) return;
  if (!Array.isArray(schema.required)) {
    throw new Error('agent(): opts.schema.required must be an array');
  }
  const missing = schema.required.filter((name) => !Object.hasOwn(schema.properties, name));
  if (missing.length > 0) {
    throw new Error(`agent(): opts.schema.required names properties that are not declared: ${missing.join(', ')}`);
  }
}

function minimalValue(schema) {
  if (!isPlainObject(schema)) return null;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  switch (type) {
    case 'string':
      return '';
    case 'boolean':
      return false;
    case 'number':
    case 'integer':
      return 0;
    case 'array':
      return [];
    case 'object':
      return minimalFor(schema);
    default:
      return null;
  }
}

/**
 * The smallest value that satisfies an object schema: exactly its `required`
 * properties. Text is '' or the first `enum` value, a boolean false, a number
 * or integer 0, an array [], an object the same rule applied inside. A
 * property with no usable type is null.
 */
export function minimalFor(schema) {
  const out = {};
  if (!isPlainObject(schema)) return out;
  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const name of required) out[name] = minimalValue(properties[name]);
  return out;
}

/**
 * Load a workflow script without running it. Resolves to `{ meta, file }`.
 * A relative path is resolved against the repository root. Rejects with a
 * SyntaxError for a script that does not parse, and with an Error mentioning
 * `meta` when the script does not begin with a pure-literal `export const meta`.
 */
export async function loadWorkflow(file) {
  const { file: abs, meta } = await prepare(file);
  return { meta, file: abs };
}

/**
 * Run a workflow script against stand-ins. Rejects only when the script cannot
 * be loaded; otherwise resolves to `{ returned, threw, calls, logs, phases }`.
 *
 * options.args    what the script sees as `args`, passed through untouched
 * options.agent   `(prompt, opts, index) => result`; its result or rejection is
 *                 the outcome of that `agent()` call. Default: `minimalFor`
 *                 of the call's schema, or '' when the call has no schema.
 * options.budget  `{ total, spent }`: a number or null, and a function. When
 *                 `spent()` has reached `total`, `agent()` rejects without
 *                 calling the stand-in.
 */
export async function runWorkflow(file, options = {}) {
  const { file: abs, source } = await prepare(file);
  const { args, agent: standIn, budget: budgetOption } = options ?? {};

  const calls = [];
  const logs = [];
  const phases = [];

  const total = typeof budgetOption?.total === 'number' ? budgetOption.total : null;
  const spent = typeof budgetOption?.spent === 'function' ? () => budgetOption.spent() : () => 0;
  const budget = {
    total,
    spent,
    remaining: () => (total === null ? Infinity : Math.max(0, total - spent())),
  };

  const agent = async (prompt, opts) => {
    const schema = opts?.schema;
    if (schema !== undefined && schema !== null) checkSchema(schema);
    if (total !== null && spent() >= total) {
      throw new Error(`agent(): the budget of ${total} is spent`);
    }
    const index = calls.length;
    calls.push({ prompt, opts });
    if (typeof standIn === 'function') return standIn(prompt, opts, index);
    return schema !== undefined && schema !== null ? minimalFor(schema) : '';
  };

  const settle = async (work) => {
    try {
      return await work();
    } catch {
      return null;
    }
  };

  const parallel = async (thunks) => Promise.all(Array.from(thunks, (thunk) => settle(() => thunk())));

  const pipeline = async (items, ...stages) =>
    Promise.all(
      Array.from(items, (item, index) =>
        settle(async () => {
          let value = item;
          for (const stage of stages) value = await stage(value, item, index);
          return value;
        }),
      ),
    );

  const runtime = {
    agent,
    parallel,
    pipeline,
    log: (text) => {
      logs.push(text);
    },
    phase: (title) => {
      phases.push(title);
    },
    args,
    budget,
  };

  const body = compileBody(abs, source, '')(...scopeValues(runtime));

  let returned;
  let threw;
  try {
    returned = await body();
  } catch (err) {
    threw = err;
  }
  return { returned, threw, calls, logs, phases };
}

/**
 * The top-level `function` declarations of a workflow script, by name, without
 * running the script's body. The functions keep the script's scope rules: no
 * runtime stand-ins, the same `Date` and `Math`, and the script's top-level
 * `const`s are never initialised, so only functions that work from their
 * parameters (and from each other) can be called.
 */
export async function functionsOf(file) {
  const { file: abs, source } = await prepare(file);

  const names = new Set();
  for (const match of source.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)) {
    names.add(match[1]);
  }
  // Function declarations are hoisted, so each is already there on entry. A
  // name that is nested, a `const`, or only inside a string or comment is not:
  // `typeof` gives something else or throws, and the name is left out.
  const probes = [...names]
    .map((name) => `try { if (typeof ${name} === 'function') arguments[0][${JSON.stringify(name)}] = ${name}; } catch {}`)
    .join(' ');

  const found = {};
  const body = compileBody(abs, source, `${probes} return; `)(...scopeValues({}));
  await body(found);

  const hidden = scopeValues({});
  const out = {};
  for (const name of names) {
    if (!Object.hasOwn(found, name)) continue;
    // A nested function that shares a name with `Date` is not a declaration.
    if (SCOPE_NAMES.includes(name) && hidden[SCOPE_NAMES.indexOf(name)] === found[name]) continue;
    out[name] = found[name];
  }
  return out;
}
