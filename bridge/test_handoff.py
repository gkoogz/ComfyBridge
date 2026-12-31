import json
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import handoff as h


class HandoffTests(unittest.TestCase):
    def test_handoff_only_at_durable_image_boundary_or_paused(self):
        with TemporaryDirectory() as folder, patch.object(h,'_retire_idle',return_value=True) as retire:
            home=Path(folder)
            with closing(sqlite3.connect(home/'library.sqlite')) as db:
                db.executescript("""CREATE TABLE jobs(status,kind);
                    INSERT INTO jobs VALUES('running','image'),('pending','image');
                    CREATE TABLE queue_control(paused INTEGER);
                    INSERT INTO queue_control VALUES(0);""")
                for state in ['running','submitting','cancelling']:
                    db.execute('UPDATE jobs SET status=? WHERE rowid=1',(state,));db.commit()
                    self.assertFalse(h.retire(home,home,home))
                retire.assert_not_called()
                db.execute("UPDATE jobs SET status='complete' WHERE rowid=1");db.commit()
                self.assertTrue(h.retire(home,home,home))
                db.execute("UPDATE jobs SET kind='agent' WHERE rowid=2");db.commit()
                self.assertFalse(h.retire(home,home,home))
                db.execute('UPDATE queue_control SET paused=1');db.commit()
                self.assertTrue(h.retire(home,home,home))
                self.assertEqual(db.execute('SELECT status FROM jobs WHERE rowid=2').fetchone()[0],'pending')

    def test_swap_only_our_idle_listener_and_preserve_its_gpu(self):
        with TemporaryDirectory() as folder:
            home=Path(folder)
            with closing(sqlite3.connect(home/'library.sqlite')) as db, db:
                db.execute('create table jobs(status text)')
                db.execute("insert into jobs values('running')")
            worker=Mock(pid=123);worker.name.return_value='python.exe'
            worker.cmdline.return_value=['python.exe',str(home/'worker.py')]
            gpu=Mock(pid=456);gpu.exe.return_value=str(home/'zluda/zluda.exe')
            gpu.cmdline.return_value=['zluda.exe','--','python.exe','main.py','--port','8188'];gpu.create_time.return_value=1.
            worker.children.return_value=[gpu]
            listener=SimpleNamespace(status='LISTEN',laddr=('127.0.0.1',18766),pid=123)
            with patch.object(h.psutil,'net_connections',return_value=[listener]),patch.object(h.psutil,'Process',side_effect={123:worker,456:gpu}.__getitem__):
                self.assertFalse(h.retire(home,home,home))
                worker.terminate.assert_not_called()
                with closing(sqlite3.connect(home/'library.sqlite')) as db, db:db.execute("update jobs set status='complete'")
                worker.cmdline.return_value=['python.exe',str(home/'different.py')]
                self.assertFalse(h.retire(home,home,home))
                worker.terminate.assert_not_called()
                worker.cmdline.return_value=['python.exe',str(home/'worker.py')]
                (home/'model-library').mkdir()
                with closing(sqlite3.connect(home/'model-library/catalog.sqlite')) as catalogue, catalogue:
                    catalogue.execute('CREATE TABLE model_downloads(status TEXT)')
                    catalogue.execute("INSERT INTO model_downloads VALUES('downloading')")
                self.assertFalse(h.retire(home,home,home));worker.terminate.assert_not_called()
                with closing(sqlite3.connect(home/'model-library/catalog.sqlite')) as catalogue, catalogue:
                    catalogue.execute("UPDATE model_downloads SET status='complete'")
                self.assertTrue(h.retire(home,home,home))
                worker.terminate.assert_called_once();gpu.terminate.assert_not_called()
                self.assertEqual(json.loads((home/'launcher-handoff.json').read_text()),{'pid':456,'born':1.})
            with patch.object(h.psutil,'Process',return_value=gpu):
                self.assertEqual(h.adopt(home,home).pid,456)
                gpu.create_time.return_value=100.
                self.assertIsNone(h.adopt(home,home))
