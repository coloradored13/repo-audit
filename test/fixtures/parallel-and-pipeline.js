export const meta = { name: 'par-pipe' };

const par = await parallel([
  async () => 'ok0',
  async () => {
    throw new Error('async fail');
  },
  () => {
    throw new Error('sync fail');
  },
  async () => 'ok3',
]);

const stage1Calls = [];
const stage2Calls = [];
const pipe = await pipeline(
  ['x', 'y', 'z'],
  async (val, item, idx) => {
    stage1Calls.push([val, item, idx]);
    if (item === 'y') throw new Error('stage1 drop');
    return val.toUpperCase();
  },
  async (prev, item, idx) => {
    stage2Calls.push([prev, item, idx]);
    return `${prev}:${item}:${idx}`;
  },
);

return { par, pipe, stage1Calls, stage2Calls };
