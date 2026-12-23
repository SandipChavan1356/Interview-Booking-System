import pg from 'pg';
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://app:app@localhost:5432/interviews' });

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function locked<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(1)');
    await c.query(`UPDATE bookings b SET status='done' FROM slots s WHERE s.id=b.slot_id AND b.status='active' AND s.ends_at<=now()`);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
