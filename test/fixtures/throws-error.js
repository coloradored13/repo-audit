export const meta = { name: 'throws' };

log('before');
phase('FailPhase');
await agent('first', { step: 1 });
throw new Error('script exploded');
