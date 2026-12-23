import { readFileSync } from 'node:fs';
import { pool } from './db.js';
import { hashPassword } from './auth.js';
await pool.query(readFileSync('schema.sql', 'utf8'));
const password = process.env.DEMO_PASSWORD ?? 'demo-pass-123';
for (const [email, role] of [['admin@demo.test', 'admin'], ['asha@demo.test', 'candidate'], ['ben@demo.test', 'candidate']])
  await pool.query('INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [email, await hashPassword(password), role]);
for (const h of [24, 25])
  await pool.query(`INSERT INTO slots(interviewer,starts_at,ends_at) SELECT 'priya', now()+$1*interval '1 hour', now()+($1*interval '1 hour')+interval '45 minutes'
    WHERE (SELECT count(*) FROM slots) < 2 ON CONFLICT DO NOTHING`, [h]);
await pool.end();
console.log('Database ready');
