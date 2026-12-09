export const meta = {
  name: 'basic',
  count: 2,
  flags: [true, false],
  nested: { a: 'x' },
};

const first = await Promise.resolve('warm');
log('start:' + first);
phase('P1');
const r1 = await agent('p1', { model: 'haiku' });
const r2 = await agent('p2', {
  schema: {
    type: 'object',
    properties: { ok: { type: 'boolean' } },
    required: ['ok'],
  },
});
return { argsSeen: args, r1, r2 };
