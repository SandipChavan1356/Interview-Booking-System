import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { pool, HttpError } from './db.js';

const kdf = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
export async function hashPassword(p: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await kdf(p, salt, 64)).toString('hex')}`;
}
async function verify(p: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await kdf(p, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
const dummy = hashPassword('not-a-real-password');

function credentials(body: any) {
  const email = String(body?.email ?? '').trim().toLowerCase();
  const password = String(body?.password ?? '');
  if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 8 || password.length > 200)
    throw new HttpError(400, 'Valid email and password of 8-200 characters required');
  return { email, password };
}

export type User = { id: number; role: 'admin' | 'candidate' };
export const auth = (role?: User['role']) => async (req: Request, res: Response, next: NextFunction) => {
  const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
  const { rows } = await pool.query(
    `SELECT u.id, u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`, [sha(token)]);
  if (!rows[0]) throw new HttpError(401, 'Login required');
  if (role && rows[0].role !== role) throw new HttpError(403, 'Not allowed');
  res.locals.user = rows[0]; res.locals.tokenHash = sha(token);
  next();
};

export const authRoutes = Router();

authRoutes.post('/signup', async (req, res) => {
  const { email, password } = credentials(req.body);
  const r = await pool.query('INSERT INTO users(email,password_hash) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id,email,role',
    [email, await hashPassword(password)]);
  if (!r.rows[0]) throw new HttpError(409, 'Email already registered');
  res.status(201).json(r.rows[0]);
});

authRoutes.post('/login', async (req, res) => {
  const { email, password } = credentials(req.body);
  await pool.query('INSERT INTO login_attempts(email) VALUES($1)', [email]);
  const n = await pool.query(`SELECT count(*)::int n FROM login_attempts WHERE email=$1 AND at>now()-interval '15 minutes'`, [email]);
  if (n.rows[0].n > 5) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes');
  const u = (await pool.query('SELECT * FROM users WHERE email=$1', [email])).rows[0];
  const ok = await verify(password, u?.password_hash ?? await dummy);
  if (!u || !ok) throw new HttpError(401, 'Wrong email or password');
  await pool.query('DELETE FROM login_attempts WHERE email=$1', [email]);
  const token = randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')`, [sha(token), u.id]);
  res.json({ token, role: u.role });
});

authRoutes.post('/logout', auth(), async (_req, res) => {
  await pool.query('DELETE FROM sessions WHERE token_hash=$1', [res.locals.tokenHash]);
  res.sendStatus(204);
});

authRoutes.post('/password-reset/request', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const u = (await pool.query('SELECT id FROM users WHERE email=$1', [email])).rows[0];
  if (u) {
    const token = randomBytes(32).toString('hex');
    await pool.query(`INSERT INTO resets VALUES($1,$2,now()+interval '30 minutes')`, [sha(token), u.id]);
    mkdirSync('logs', { recursive: true });
    appendFileSync('logs/outbox.log', `To ${email}: password reset token ${token}\n`);
  }
  res.status(202).json({ message: 'If the account exists, a reset message was sent' });
});

authRoutes.post('/password-reset/confirm', async (req, res) => {
  const password = String(req.body?.password ?? '');
  if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Password must be 8-200 characters');
  const hash = await hashPassword(password);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await c.query('DELETE FROM resets WHERE token_hash=$1 AND expires_at>now() RETURNING user_id', [sha(String(req.body?.token))]);
    if (!r.rows[0]) throw new HttpError(400, 'Invalid or expired token');
    const id = r.rows[0].user_id;
    await c.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, id]);
    await c.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    await c.query('DELETE FROM resets WHERE user_id=$1', [id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
  res.sendStatus(204);
});
