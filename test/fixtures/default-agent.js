export const meta = { name: 'default-agent' };

const plain = await agent('no-schema', {});
const structured = await agent('with-schema', {
  schema: {
    type: 'object',
    properties: {
      a: { type: 'string' },
      b: { type: 'integer' },
      opt: { type: 'string' },
    },
    required: ['a', 'b'],
  },
});

return { plain, structured };
