export const meta = { name: 'globals' };

const typeofProcess = typeof process;
const typeofRequire = typeof require;
const epochMs = new Date(0).getTime();
const maxVal = Math.max(1, 2);

if (args.trigger === 'dateNow') {
  Date.now();
} else if (args.trigger === 'mathRandom') {
  Math.random();
} else if (args.trigger === 'newDateNoArgs') {
  new Date();
}

return { typeofProcess, typeofRequire, epochMs, maxVal };
