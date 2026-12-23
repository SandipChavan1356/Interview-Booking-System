# Interview booking

## Run locally (Windows, PowerShell)
Requirements: Node 22+, Python 3.10+, Docker Desktop (running).

If PowerShell blocks `npm` or the activate script, run this once in that window:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

First time setup:

```powershell
docker compose up -d --wait
docker compose exec db createdb -U app interviews_test
npm ci
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r waitlist\requirements.txt
npm run setup
```

Start the API (terminal 1), then open http://localhost:3000:

```powershell
npm start
```

Start the waitlist worker (terminal 2):

```powershell
.\.venv\Scripts\Activate.ps1
python waitlist\worker.py
```

Run the tests (with the venv active; this wipes `interviews_test`):

```powershell
npm test
```

Demo logins (password `demo-pass-123`, local only): admin@demo.test, asha@demo.test, ben@demo.test.
"Emails" are written to `logs/outbox.log`.

API docs: paste `openapi.yaml` into https://editor.swagger.io (also served at /openapi.yaml).

## Database
```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ resets : requests
  users ||--o{ bookings : makes
  users ||--o| waitlist : joins
  slots ||--o{ bookings : receives
  slots ||--o{ slot_events : queues
  users { int id PK
    text email UK
    text password_hash
    text role }
  slots { int id PK
    text interviewer
    timestamptz starts_at
    timestamptz ends_at
    bool cancelled }
  bookings { int id PK
    int slot_id FK
    int candidate_id FK
    text status }
  waitlist { int id PK
    int candidate_id FK }
  slot_events { int id PK
    int slot_id FK
    timestamptz processed_at }
  sessions { text token_hash PK
    int user_id FK
    timestamptz expires_at }
  resets { text token_hash PK
    int user_id FK
    timestamptz expires_at }
  login_attempts { text email
    timestamptz at }
```
