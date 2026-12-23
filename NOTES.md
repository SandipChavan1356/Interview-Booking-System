# Notes

**Last slot race.** Booking writes run in a transaction holding one PostgreSQL advisory lock, so the free check and insert cannot interleave. Partial unique indexes (one active booking per slot and per candidate) are the backstop.

**Changing an ID.** Every booking query filters on the logged-in user's id as well as the booking id. Someone else's booking returns 404, the same as a missing one.

**Python down.** Cancelling writes a `slot_events` row in the same transaction. The slot is held (hidden and unbookable) until the worker processes it, so it catches up on restart. The assignment and `processed_at` commit together, so a second run does nothing. A cancelled *slot* is gone; its candidate must rebook, and waitlisted people get the next slot freed or created.

**Login.** Random 256-bit bearer token, only its SHA-256 stored, 8 hour expiry. Chosen over JWT because logout and password reset can revoke it immediately. Passwords use salted scrypt. 5 attempts per email per 15 minutes.

**TypeScript and Python.** They share the database: a table used as a queue, polled every 2 s, plus the same advisory lock. Rejected: an HTTP call from the API to Python, which loses the event if Python is down unless retries and storage are added anyway.

**Weak or incomplete.** One global lock serialises all booking writes, and would likely be the first bottleneck with 10,000 candidates (not load tested). The free-slot list is not paginated. The rate limit lets an attacker lock out a known email, has no per-IP limit, and does not cover reset requests or sign-up. Old sessions, resets and attempts are never purged. A crash after commit can lose a waitlist message. The screen has no automated tests; no email verification, no HTTPS or deployment. Both services use one database account.

**AI use:** I used Claude as a development assistant throughout this project. I did not generate the entire application with a single prompt. I approached the development step by step, planning the architecture first and then building individual components incrementally over approximately 3–4 days. This included authentication, database schema, booking APIs, concurrency handling, the Python waitlist worker, tests, and documentation. I reviewed the generated code and worked through implementation and setup issues during development.

**AI suggestion I corrected:** The initial Windows setup instructions relied on Docker Desktop. Since my development environment uses a locally installed PostgreSQL server, I identified that the setup instructions needed to account for this difference rather than assuming Docker was available.
