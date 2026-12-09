export const meta = { name: 'budget' };

const snapshot = {
  total: budget.total,
  spent: budget.spent(),
  remaining: budget.remaining(),
};

let outcome = null;
let rejected = false;
try {
  outcome = await agent('call1', {});
} catch {
  rejected = true;
}

return { ...snapshot, outcome, rejected };
