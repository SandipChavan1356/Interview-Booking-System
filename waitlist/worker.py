import os, sys, time, pathlib
import psycopg

DB = os.getenv("DATABASE_URL", "postgres://app:app@localhost:5432/interviews")
LOG = pathlib.Path(__file__).resolve().parent.parent / "logs" / "outbox.log"

def process_one(conn) -> bool:
    message = None
    with conn.transaction():  # assignment and "processed" mark commit together, or not at all
        conn.execute("SELECT pg_advisory_xact_lock(1)")
        event = conn.execute(
            "SELECT id, slot_id FROM slot_events WHERE processed_at IS NULL ORDER BY id LIMIT 1").fetchone()
        if not event:
            return False
        event_id, slot_id = event
        free = conn.execute("""SELECT 1 FROM slots s WHERE id=%s AND NOT cancelled AND starts_at>now()
            AND NOT EXISTS(SELECT 1 FROM bookings WHERE slot_id=s.id AND status='active')""", (slot_id,)).fetchone()
        person = free and conn.execute("""SELECT w.candidate_id, u.email FROM waitlist w JOIN users u ON u.id=w.candidate_id
            WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.candidate_id=w.candidate_id AND b.status='active')
            ORDER BY w.id LIMIT 1""").fetchone()
        if person:
            candidate_id, email = person
            conn.execute("INSERT INTO bookings(slot_id,candidate_id) VALUES(%s,%s)", (slot_id, candidate_id))
            conn.execute("DELETE FROM waitlist WHERE candidate_id=%s", (candidate_id,))
            message = f"To {email}: you have been booked into slot {slot_id} from the waitlist\n"
        conn.execute("UPDATE slot_events SET processed_at=now() WHERE id=%s", (event_id,))
    if message:
        LOG.parent.mkdir(exist_ok=True)
        with LOG.open("a") as f:
            f.write(message)
    return True

def main():
    while True:
        try:
            with psycopg.connect(DB, autocommit=True) as conn:
                while process_one(conn):
                    pass
        except psycopg.Error as e:
            if "--once" in sys.argv:
                raise
            print("waitlist error, will retry:", e, file=sys.stderr)
        if "--once" in sys.argv:
            return
        time.sleep(2)

if __name__ == "__main__":
    main()
