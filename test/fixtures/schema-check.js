export const meta = { name: 'schema' };

try {
  const value = await agent('p', args.opts);
  return { rejected: false, value };
} catch (err) {
  return { rejected: true, errName: err?.name };
}
