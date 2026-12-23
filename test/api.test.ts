import './env.js';
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Server } from 'node:http';
import { app } from '../src/app.js';
import { pool } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

let server: Server, url: string;
const PW = 'test-pass-123';
async function call(method: string, path: string, token?: string, body?: object) {
  const r = await fetch(url + path, { method, body: body && JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) } });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const login = async (email: string, password = PW) => (await call('POST', '/auth/login', undefined, { email, password })).body.token as string;
async function candidate(name: string) {
  const email = `${name}@test.local`;
  await call('POST', '/auth/signup', undefined, { email, password: PW, role: 'admin' });
  return login(email);
}
const slot = (token: string, hour: number, interviewer = 'priya') => call('POST', '/slots', token, {
  interviewer, startsAt: new Date(Date.now() + hour * 3600_000), endsAt: new Date(Date.now() + (hour + 0.5) * 3600_000) });
const worker = () => promisify(execFile)('python', ['waitlist/worker.py', '--once']);
let admin: string;

before(async () => {
  assert.match((await pool.query('SELECT current_database() d')).rows[0].d, /_test$/);
  await pool.query(readFileSync('schema.sql', 'utf8'));
  server = app.listen(0);
  url = `http://localhost:${(server.address() as any).port}`;
});
beforeEach(async () => {
  await pool.query('TRUNCATE users,sessions,resets,login_attempts,slots,bookings,waitlist,slot_events RESTART IDENTITY CASCADE');
  await pool.query(`INSERT INTO users(email,password_hash,role) VALUES('admin@test.local',$1,'admin')`, [await hashPassword(PW)]);
  admin = await login('admin@test.local');
});
after(async () => { server.close(); await pool.end(); });

test('login, logout and expiry', async () => {
  const t = await candidate('a');
  assert.equal((await call('GET', '/slots', t)).status, 200);
  await call('POST', '/auth/logout', t);
  assert.equal((await call('GET', '/slots', t)).status, 401);
  await pool.query(`UPDATE sessions SET expires_at=now()-interval '1 second'`);
  assert.equal((await call('GET', '/slots', admin)).status, 401);
});

test('login attempts are limited', async () => {
  const body = { email: 'admin@test.local', password: 'wrong-password' };
  const codes = (await Promise.all(Array.from({ length: 8 }, () => call('POST', '/auth/login', undefined, body)))).map(r => r.status);
  assert.ok(codes.filter(c => c === 401).length <= 5);
  assert.ok(codes.includes(429));
});

test('password reset is single use and ends old sessions', async () => {
  const old = await candidate('a');
  await call('POST', '/auth/password-reset/request', undefined, { email: 'a@test.local' });
  const token = readFileSync('logs/outbox.log', 'utf8').trim().split('\n').at(-1)!.split(' ').at(-1);
  const body = { token, password: 'new-pass-456' };
  assert.equal((await call('POST', '/auth/password-reset/confirm', undefined, body)).status, 204);
  assert.equal((await call('POST', '/auth/password-reset/confirm', undefined, body)).status, 400);
  assert.equal((await call('GET', '/slots', old)).status, 401);
  assert.ok(await login('a@test.local', 'new-pass-456'));
});

test('signup cannot create an admin; candidates cannot manage slots', async () => {
  const t = await candidate('a');
  assert.equal((await slot(t, 2)).status, 403);
  assert.equal((await call('GET', '/admin/slots', t)).status, 403);
});

test('interviewer slots cannot overlap', async () => {
  assert.equal((await slot(admin, 2)).status, 201);
  assert.equal((await slot(admin, 2.25)).status, 409);
  assert.equal((await slot(admin, 2.25, 'ravi')).status, 201);
});

test("candidate A cannot read, move or cancel B's booking", async () => {
  const [a, b] = [await candidate('a'), await candidate('b')];
  const s1 = (await slot(admin, 2)).body.id, s2 = (await slot(admin, 3)).body.id;
  const id = (await call('POST', '/bookings', b, { slotId: s1 })).body.id;
  assert.equal((await call('GET', `/bookings/${id}`, a)).status, 404);
  assert.equal((await call('PATCH', `/bookings/${id}`, a, { slotId: s2 })).status, 404);
  assert.equal((await call('DELETE', `/bookings/${id}`, a)).status, 404);
  assert.equal((await call('GET', `/bookings/${id}`, b)).body.slot_id, s1);
});

test('simultaneous requests for the last slot: exactly one wins', async () => {
  const tokens = [];
  for (let i = 0; i < 10; i++) tokens.push(await candidate(`c${i}`));
  const slotId = (await slot(admin, 2)).body.id;
  const results = await Promise.all(tokens.map(t => call('POST', '/bookings', t, { slotId })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, ...Array(9).fill(409)]);
});

test('one candidate cannot book two slots at once', async () => {
  const a = await candidate('a');
  const ids = [(await slot(admin, 2)).body.id, (await slot(admin, 3)).body.id];
  const results = await Promise.all(ids.map(slotId => call('POST', '/bookings', a, { slotId })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
});

test('cancel while worker is down: slot is held, then assigned exactly once', async () => {
  const [a, b, c] = [await candidate('a'), await candidate('b'), await candidate('c')];
  const slotId = (await slot(admin, 2)).body.id;
  const id = (await call('POST', '/bookings', a, { slotId })).body.id;
  assert.equal((await call('POST', '/waitlist', b)).status, 201);
  await call('POST', '/waitlist', c);
  await call('DELETE', `/bookings/${id}`, a);
  assert.equal((await call('POST', '/bookings', c, { slotId })).status, 409);
  await Promise.all([worker(), worker()]);
  await worker();
  assert.equal((await call('GET', '/bookings/me', b)).body.slot_id, slotId);
  assert.equal((await call('GET', '/bookings/me', c)).body, null);
  assert.equal((await pool.query(`SELECT count(*)::int n FROM bookings WHERE status='active'`)).rows[0].n, 1);
});
