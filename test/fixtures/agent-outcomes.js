export const meta = { name: 'outcomes' };

const first = await agent('a', { k: 1 });
const second = await agent('b', { k: 2 });
let thirdErr = null;
try {
  await agent('c', { k: 3 });
} catch (err) {
  thirdErr = err.message;
}
return { first, second, thirdErr };
