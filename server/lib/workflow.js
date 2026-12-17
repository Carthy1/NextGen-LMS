const { HttpError } = require('./http');
const settings = require('./settings');

const MODES = ['single', 'two', 'three'];
const RULES = {
  single: { autoReceive: true, approverNotEnterer: false, entererNotCollector: false, approverNotCollector: false },
  two: { autoReceive: false, approverNotEnterer: true, entererNotCollector: false, approverNotCollector: false },
  three: { autoReceive: false, approverNotEnterer: true, entererNotCollector: true, approverNotCollector: true },
};
const rules = async (db) => RULES[await settings.get(db, 'workflow.mode')] || RULES.two;

async function assertCanEnter(db, user, specimen) {
  const r = await rules(db);
  if (r.entererNotCollector && specimen && specimen.collected_by === user.id)
    throw new HttpError(403, 'Workflow policy: the person who collected the specimen cannot enter its results');
}
async function assertCanApprove(db, user, set, specimen) {
  const r = await rules(db);
  if (r.approverNotEnterer && (set.entered_by === user.id || set.submitted_by === user.id))
    throw new HttpError(403, 'Workflow policy: results must be approved by someone other than the person who entered them');
  if (r.approverNotCollector && specimen && specimen.collected_by === user.id)
    throw new HttpError(403, 'Workflow policy: the specimen collector cannot approve its results');
}
module.exports = { MODES, rules, assertCanEnter, assertCanApprove };
