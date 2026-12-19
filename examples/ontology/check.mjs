import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LinkNetwork } from 'meta-language';
import { loadKernel } from 'meta-ontology-kernel';

// Read the anonymous projection of rust/tests/fixtures/opencode.json.
const facts = readFileSync(0, 'utf8');
assert.doesNotMatch(facts, /ses_one|review|first answer|private/);
const network = LinkNetwork.parseLosslessText(facts, 'lino').reconstructText();
assert.equal(network, facts);
const kernel = await loadKernel();
assert.equal(kernel.run({ command: 'lint', network }).clean, true);
for (const goal of [
  'record0 (contains record2)',
  'record2 (role user)',
  'record2 (precedes record3)',
  'record2 (reply_to record4)',
  'record2 (reply_to record5)',
  'record4 (role assistant)',
]) {
  const proof = kernel.run({ command: 'prove', network, goal });
  assert.equal(proof.verdict, 'proven', JSON.stringify(proof));
  console.log(proof.verdict, goal);
}
