// Two people signed in side by side in one browser. Run: npm run test:sessions (in khat-frontend)
import assert from 'node:assert/strict';
import { getToken, getRawUser, storeSession, clearSession, signedOutElsewhere } from '../src/session.ts';

const tab = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const shared = tab();
Object.defineProperty(globalThis, 'localStorage', { value: shared, configurable: true });
const use = (t: ReturnType<typeof tab>) => Object.defineProperty(globalThis, 'sessionStorage', { value: t, configurable: true });
const user = (id: string) => JSON.stringify({ id });

const student = tab(), admin = tab(), student2 = tab();
use(student); storeSession('S', user('stu'));
use(student2); assert.equal(getToken(), 'S', 'a new tab starts with the latest sign-in');
use(admin); storeSession('A', user('adm'));
use(student);
assert.equal(getToken(), 'S', 'the student window stays the student');
assert.equal(getRawUser(), user('stu'));
clearSession();
assert.equal(getToken(), null, 'signed out does not fall back to the admin');
assert.equal(shared.getItem('khat_token'), 'A', 'the admin sign-in is left alone');
const note = shared.getItem('khat_signed_out');
use(admin);
assert.equal(signedOutElsewhere('khat_signed_out', note), false);
assert.equal(getToken(), 'A');
use(student2);
assert.equal(signedOutElsewhere('khat_signed_out', note), true);
assert.equal(getToken(), null, "the student's other tab is signed out too");
use(admin); clearSession();
use(tab()); assert.equal(getToken(), null, 'nothing left for a new tab');
console.log('sessions: all checks passed');
