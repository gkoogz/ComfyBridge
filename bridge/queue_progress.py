"""Queue positions shared by the worker and an upgrading Windows tray."""
import json
import os
from pathlib import Path
import sqlite3
import uuid

LIVE_JOBS = "status IN ('pending','submitting','running','cancelling')"


def paused(db):
    return bool(db.execute("SELECT paused FROM queue_control WHERE id=1").fetchone()[0])


def control(db):
    hold, revision, steering = db.execute(
        "SELECT paused,revision,steering FROM queue_control WHERE id=1").fetchone()
    waiting = db.execute("SELECT count(*) FROM jobs WHERE status='pending'").fetchone()[0]
    return dict(paused=bool(hold), revision=revision, waiting=waiting, steering=steering)


def set_paused(db, hold, revision, active=None):
    """An explicit, versioned command, never a toggle or a change to job data."""
    if type(hold) is not bool or type(revision) is not int:
        raise ValueError('Expected a queue state and revision.')
    with db:
        db.execute('BEGIN IMMEDIATE')
        state = control(db)
        if state['paused'] == hold:
            return state
        if revision != state['revision']:
            raise ValueError('Queue changed on another device. Refresh before trying again.')
        target = None
        if hold:
            # A granted turn may briefly lose its connection to OpenCode.
            row = db.execute("""SELECT id FROM jobs WHERE kind='agent'
                AND status IN ('submitting','running') ORDER BY id IS ? DESC, rowid LIMIT 1""",
                (active,)).fetchone()
            target = row[0] if row else None
        db.execute("""UPDATE queue_control SET paused=?, revision=revision+1,
            target=?,message=?,steering=? WHERE id=1""",
            (hold, target, 'msg_'+uuid.uuid4().hex if target else None, 'requested' if target else None))
        return control(db)


def dispatchable(db):
    # Submitted work still needs history reconciliation, including after a crash.
    predicate = "status IN ('submitting','running','cancelling')" if paused(db) else LIVE_JOBS
    return db.execute(f"SELECT * FROM jobs WHERE {predicate} ORDER BY rowid LIMIT 1").fetchone()


def prepare(db):
    with db:
        db.execute("""CREATE TABLE IF NOT EXISTS queue_control(
            id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL DEFAULT 0,
            revision INTEGER NOT NULL DEFAULT 0, target TEXT, message TEXT, steering TEXT)""")
        db.execute("INSERT OR IGNORE INTO queue_control(id) VALUES(1)")
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='assign_queue_run'").fetchone():
        return
    with db:
        db.execute('BEGIN IMMEDIATE')
        if 'queue_run' not in {row[1] for row in db.execute('PRAGMA table_info(jobs)')}:
            db.execute('ALTER TABLE jobs ADD COLUMN queue_run TEXT')
            # Old databases have no idle timestamps. Preserve completed members
            # of batches still outstanding when upgrading a running queue.
            db.execute(f"UPDATE jobs SET queue_run=? WHERE batch IN (SELECT batch FROM jobs WHERE {LIVE_JOBS})",
                       (str(uuid.uuid4()),))
        db.execute('CREATE INDEX IF NOT EXISTS jobs_queue_run ON jobs(queue_run)')
        db.execute(f"""
            CREATE TRIGGER IF NOT EXISTS assign_queue_run AFTER INSERT ON jobs
            WHEN NEW.queue_run IS NULL BEGIN
                UPDATE jobs SET queue_run=COALESCE(
                    (SELECT queue_run FROM jobs WHERE {LIVE_JOBS}
                     AND rowid!=NEW.rowid AND queue_run IS NOT NULL LIMIT 1),
                    NEW.batch) WHERE rowid=NEW.rowid;
            END""")


def positions(db):
    # The rank includes finished jobs even when a phone asks for one batch.
    # Cancelled jobs do not occupy a place. Return only still-active entries.
    return {job_id: (position, total) for job_id, position, total in db.execute(f"""
        SELECT id, position, total FROM (
            SELECT id, status, row_number() OVER (ORDER BY rowid) AS position,
                   count(*) OVER () AS total
            FROM jobs WHERE status!='cancelled' AND queue_run=(
                SELECT queue_run FROM jobs WHERE {LIVE_JOBS} LIMIT 1)
        ) WHERE {LIVE_JOBS}""")}


if __name__ == '__main__':
    # A beta 5 worker can finish its queue and continue accepting jobs normally.
    # The tray calls this only when that worker's outstanding jobs change.
    with sqlite3.connect(Path(os.environ['LOCALAPPDATA'])/'ComfyBridge/library.sqlite') as db:
        prepare(db)
        print(json.dumps(positions(db)))
