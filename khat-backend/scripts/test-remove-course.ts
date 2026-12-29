// Runnable check: an unused course is deleted with everything in it; one with student work is only hidden.
//   npm run test:remove-course     (uses the database from .env; runs in a transaction that is always rolled back)
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '../src/db.js';
import { removeCourse, withTx } from '../src/v2/lib/courseQueries.js';

if (!/^(localhost|127\.0\.0\.1)$/.test(process.env.DB_HOST ?? '') && process.env.ALLOW_REMOTE_TEST !== '1') {
  throw new Error('Refusing to run against a remote database. Set ALLOW_REMOTE_TEST=1 to override.');
}
const ROLLBACK = new Error('rollback');

await withTx(async (db) => {
  const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];
  const count = async (table: string, id: string) => Number((await one(`SELECT COUNT(*) AS n FROM ${table} WHERE course_id = $1`, [id])).n);
  const student = await one(`SELECT id FROM users WHERE role = 'student' LIMIT 1`);
  const khat = await one(`SELECT id FROM khat_types LIMIT 1`);
  assert.ok(student && khat, 'need a student and a khat type');

  const build = async () => {
    const [course, level, step] = [randomUUID(), randomUUID(), randomUUID()];
    await db.query(`INSERT INTO courses (id, khat_type_id, category, title, status) VALUES ($1, $2, 'secondary', 'Remove test', 'draft')`, [course, khat.id]);
    await db.query(`INSERT INTO levels (id, course_id, order_index, level_type, title, code) VALUES ($1, $2, 0, 'mashq', 'L', 'LV01')`, [level, course]);
    await db.query(`INSERT INTO level_steps (id, level_id, course_id, code, title, step_type, order_index) VALUES ($1, $2, $3, 'S01', 'S', 'worksheet', 0)`, [step, level, course]);
    await db.query(`INSERT INTO enrollments (id, student_id, course_id) VALUES ($1, $2, $3)`, [randomUUID(), student.id, course]);
    return { course, level, step };
  };

  const unused = await build();
  const other = await build();
  assert.equal(await removeCourse(db, unused.course), 'deleted');
  assert.ok(!(await one(`SELECT id FROM courses WHERE id = $1`, [unused.course])), 'the course is gone');
  for (const t of ['levels', 'level_steps', 'enrollments']) {
    assert.equal(await count(t, unused.course), 0, `${t} of the removed course are gone`);
    assert.equal(await count(t, other.course), 1, `${t} of another course are untouched`);
  }

  await db.query(`INSERT INTO step_progress (student_id, step_id) VALUES ($1, $2)`, [student.id, other.step]);
  assert.equal(await removeCourse(db, other.course), 'hidden');
  assert.equal((await one(`SELECT status FROM courses WHERE id = $1`, [other.course])).status, 'hidden');
  assert.equal(await count('level_steps', other.course), 1, 'nothing is deleted when a student has work');
  throw ROLLBACK;
}).catch((err) => { if (err !== ROLLBACK) throw err; });

console.log('Remove course: all checks passed.');
await pool.end();
