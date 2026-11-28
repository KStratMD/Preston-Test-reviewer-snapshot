import { transition } from '../../../../src/blueprint/bridge/machine';
import { STATES } from '../../../../src/blueprint/bridge/contracts';
it('implements every new/nonmatching lifecycle matrix cell as pure data', () => {
 const rows: Record<string, string[]> = {
  bind: ['advance','invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid'],
  review: ['invalid','advance','invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid'],
  stage: ['invalid','invalid','advance','lookup','lookup','invalid','invalid','invalid','invalid','invalid','invalid'],
  activate: ['invalid','invalid','invalid','invalid','advance','lookup','lookup','invalid','invalid','invalid','invalid'],
  observe: ['invalid','invalid','invalid','invalid','invalid','evidence','evidence','evidence','evidence','evidence','invalid'],
  reconcile: ['invalid','invalid','invalid','resolve','invalid','resolve','invalid','resolve','resolve','invalid','invalid'],
  deactivate: ['invalid','invalid','invalid','invalid','advance','fence','advance','lookup','fence','invalid','invalid'],
  withdraw: ['advance','advance','advance','invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid'],
 };
 for (const [command, values] of Object.entries(rows)) for (const [i, state] of STATES.entries()) expect(transition(command, state)).toBe(values[i]);
});
