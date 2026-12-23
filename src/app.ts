import express, { type ErrorRequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { pool, locked, HttpError } from './db.js';
import { auth, authRoutes } from './auth.js';

export const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));
app.get('/openapi.yaml', (_q, res) => { res.sendFile('openapi.yaml', { root: '.' }); });
app.use('/auth', authRoutes);

const int = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(400, 'Invalid id');
  return n;
};

const FREE = `NOT s.cancelled AND s.starts_at>now()
  AND NOT EXISTS(SELECT 1 FROM bookings b WHERE b.slot_id=s.id AND b.status='active')
  AND NOT EXISTS(SELECT 1 FROM slot_events e WHERE e.slot_id=s.id AND e.processed_at IS NULL)`;

const offer = (c: PoolClient, slotId: number) =>
  c.query('INSERT INTO slot_events(slot_id) SELECT $1::int WHERE EXISTS(SELECT 1 FROM waitlist)', [slotId]);

async function requireFree(c: PoolClient, slotId: number) {
  const r = await c.query(`SELECT 1 FROM slots s WHERE s.id=$1 AND ${FREE}`, [slotId]);
  if (!r.rowCount) throw new HttpError(409, 'Slot is not available');
}

async function ownBooking(c: PoolClient, id: number, userId: number) {
  const r = await c.query(`SELECT b.id, b.slot_id FROM bookings b JOIN slots s ON s.id=b.slot_id
    WHERE b.id=$1 AND b.candidate_id=$2 AND b.status='active' AND s.starts_at>now()`, [id, userId]);
  if (!r.rows[0]) throw new HttpError(404, 'Booking not found');
  return r.rows[0] as { id: number; slot_id: number };
}

app.post('/slots', auth('admin'), async (req, res) => {
  const interviewer = String(req.body?.interviewer ?? '').trim().toLowerCase();
  const start = new Date(req.body?.startsAt), end = new Date(req.body?.endsAt);
  if (!interviewer || !(start.getTime() > Date.now()) || !(end > start))
    throw new HttpError(400, 'interviewer, future startsAt and a later endsAt are required');
  const slot = await locked(async c => {
    const r = await c.query('INSERT INTO slots(interviewer,starts_at,ends_at) VALUES($1,$2,$3) RETURNING *', [interviewer, start, end]);
    await offer(c, r.rows[0].id);
    return r.rows[0];
  });
  res.status(201).json(slot);
});

app.delete('/slots/:id', auth('admin'), async (req, res) => {
  const id = int(req.params.id);
  await locked(async c => {
    const r = await c.query('UPDATE slots SET cancelled=true WHERE id=$1 AND NOT cancelled', [id]);
    if (!r.rowCount) throw new HttpError(404, 'Slot not found');
    await c.query(`UPDATE bookings SET status='cancelled' WHERE slot_id=$1 AND status='active'`, [id]);
  });
  res.sendStatus(204);
});

app.get('/slots', auth(), async (_req, res) => {
  res.json((await pool.query(`SELECT id, interviewer, starts_at, ends_at FROM slots s WHERE ${FREE} ORDER BY starts_at`)).rows);
});

app.get('/admin/slots', auth('admin'), async (_req, res) => {
  res.json((await pool.query(`SELECT s.id, s.interviewer, s.starts_at, s.ends_at, u.email AS candidate,
      EXISTS(SELECT 1 FROM slot_events e WHERE e.slot_id=s.id AND e.processed_at IS NULL) AS held
    FROM slots s LEFT JOIN bookings b ON b.slot_id=s.id AND b.status='active' LEFT JOIN users u ON u.id=b.candidate_id
    WHERE NOT s.cancelled AND s.ends_at>now() ORDER BY s.starts_at`)).rows);
});

app.get('/waitlist/me', auth('candidate'), async (_req, res) => {
  const r = await pool.query('SELECT 1 FROM waitlist WHERE candidate_id=$1', [res.locals.user.id]);
  res.json({ waiting: !!r.rowCount });
});

const BOOKING = `SELECT b.id, b.slot_id, b.status, s.interviewer, s.starts_at, s.ends_at
  FROM bookings b JOIN slots s ON s.id=b.slot_id WHERE b.candidate_id=$1`;

app.get('/bookings/me', auth('candidate'), async (_req, res) => {
  res.json((await pool.query(`${BOOKING} AND b.status='active' AND s.ends_at>now()`, [res.locals.user.id])).rows[0] ?? null);
});

app.get('/bookings/:id', auth('candidate'), async (req, res) => {
  const r = await pool.query(`${BOOKING} AND b.id=$2`, [res.locals.user.id, int(req.params.id)]);
  if (!r.rows[0]) throw new HttpError(404, 'Booking not found');
  res.json(r.rows[0]);
});

app.post('/bookings', auth('candidate'), async (req, res) => {
  const slotId = int(req.body?.slotId), me = res.locals.user.id;
  const booking = await locked(async c => {
    await requireFree(c, slotId);
    const r = await c.query('INSERT INTO bookings(slot_id,candidate_id) VALUES($1,$2) RETURNING id, slot_id, status', [slotId, me]);
    await c.query('DELETE FROM waitlist WHERE candidate_id=$1', [me]);
    return r.rows[0];
  });
  res.status(201).json(booking);
});

app.patch('/bookings/:id', auth('candidate'), async (req, res) => {
  const id = int(req.params.id), slotId = int(req.body?.slotId);
  await locked(async c => {
    const old = await ownBooking(c, id, res.locals.user.id);
    await requireFree(c, slotId);
    await c.query('UPDATE bookings SET slot_id=$1 WHERE id=$2', [slotId, id]);
    await offer(c, old.slot_id);
  });
  res.json({ id, slot_id: slotId, status: 'active' });
});

app.delete('/bookings/:id', auth('candidate'), async (req, res) => {
  const id = int(req.params.id);
  await locked(async c => {
    const b = await ownBooking(c, id, res.locals.user.id);
    await c.query(`UPDATE bookings SET status='cancelled' WHERE id=$1`, [id]);
    await offer(c, b.slot_id);
  });
  res.sendStatus(204);
});

app.post('/waitlist', auth('candidate'), async (_req, res) => {
  const me = res.locals.user.id;
  await locked(async c => {
    if ((await c.query(`SELECT 1 FROM bookings WHERE candidate_id=$1 AND status='active'`, [me])).rowCount)
      throw new HttpError(409, 'You already have a booking');
    if ((await c.query(`SELECT 1 FROM slots s WHERE ${FREE} LIMIT 1`)).rowCount)
      throw new HttpError(409, 'Free slots exist. Book one instead');
    await c.query('INSERT INTO waitlist(candidate_id) VALUES($1) ON CONFLICT DO NOTHING', [me]);
  });
  res.status(201).json({ waiting: true });
});

const onError: ErrorRequestHandler = (e, _req, res, _next) => {
  if (e.code === '23505') e = new HttpError(409, 'Slot taken, or you already have a booking');
  if (e.code === '23P01') e = new HttpError(409, 'Interviewer already has a slot at that time');
  const status = e.status ?? 500;
  if (status === 500) console.error(e);
  res.status(status).json({ error: status === 500 ? 'Server error' : e.message });
};
app.use(onError);
