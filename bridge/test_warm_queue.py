"""Queue lookahead and cache boundaries without allocating any GPU memory."""
from pathlib import Path
import json
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import comfybridge_warm as warm


class QueueTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name)/'library.sqlite'
        db = self.db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        db.execute('CREATE TABLE jobs(id,kind,status,settings)')
        db.execute("""INSERT INTO jobs VALUES ('one','image','running','{"model":"A"}')""")
        db.commit()

    def enqueue(self, name, model, kind='image'):
        self.db.execute("INSERT INTO jobs VALUES (?,?,'pending',?)",
                        (name,kind,json.dumps(dict(model=model))))
        self.db.commit()

    def test_paused_queue_does_not_pin_models(self):
        self.enqueue('two','A')
        self.db.execute('CREATE TABLE queue_control(paused INTEGER)')
        self.db.execute('INSERT INTO queue_control VALUES(1)')
        self.db.commit()
        self.assertFalse(warm.same_next(self.path,'one'))

    def test_only_next_live_job_and_no_writes(self):
        self.assertFalse(warm.same_next(self.path, 'one'))
        self.enqueue('two','B')
        self.enqueue('three','A')
        self.assertFalse(warm.same_next(self.path, 'one'))
        self.db.execute("UPDATE jobs SET status='cancelled' WHERE id='two'")
        self.db.commit()
        self.assertTrue(warm.same_next(self.path, 'one'))
        self.assertFalse(warm.same_next(self.path, 'three'))
        self.db.execute("UPDATE jobs SET status='cancelling' WHERE id='one'")
        self.db.commit()
        self.assertFalse(warm.same_next(self.path, 'one'))
        self.assertEqual(self.db.execute("SELECT count(*) FROM jobs").fetchone()[0], 3)

    def test_video_and_agent_barrier(self):
        self.db.execute("UPDATE jobs SET kind='video'")
        self.enqueue('two','A','agent')
        self.enqueue('three','A','video')
        self.assertFalse(warm.same_next(self.path,'one'))
        self.db.execute("UPDATE jobs SET status='complete' WHERE id='two'")
        self.db.commit()
        self.assertTrue(warm.same_next(self.path,'one'))
        self.db.execute("UPDATE jobs SET settings='invalid' WHERE id='three'")
        self.db.commit()
        self.assertFalse(warm.same_next(self.path,'one'))

    @patch.object(warm, 'room', return_value=True)
    def test_failure_foreign_prompt_pressure_and_drain_discard(self, room):
        class Empty:
            pass
        class Executor:
            success = True
            caches = SimpleNamespace(outputs=Empty(), objects=Empty())
            def execute(self, prompt, prompt_id, data):
                if prompt == 'raise':
                    raise RuntimeError()
                return type(self.caches.outputs)
        self.enqueue('two','A')
        warm.install(SimpleNamespace(PromptExecutor=Executor,NullCache=Empty),None,None,self.path)
        ex = Executor()
        def run(data=None):
            return ex.execute('', 'one', data if data is not None else {'comfybridge_warm': True})
        self.assertIsNot(run(), Empty)
        cached = ex.caches.outputs
        self.assertIs(run(),type(cached))
        self.assertIs(cached,ex.caches.outputs)
        self.assertIs(run({}),Empty)
        run()
        room.return_value = False
        self.assertIs(run(),Empty)
        room.return_value = True
        ex.success = False
        run()
        self.assertIs(type(ex.caches.outputs),Empty)
        ex.success = True
        with self.assertRaises(RuntimeError):
            ex.execute('raise','one',{'comfybridge_warm':True})
        self.assertIs(type(ex.caches.outputs),Empty)
        self.db.execute("DELETE FROM jobs WHERE id='two'")
        self.db.commit()
        run()
        self.assertIs(type(ex.caches.outputs),Empty)


class Signatures:
    def __init__(self, graph, *args):
        self.graph = graph

    def get_ordered_ancestry(self, graph, nid):
        ancestors = []
        for v in graph.get_node(nid)['inputs'].values():
            if isinstance(v,list):
                ancestors.append(v[0])
                ancestors.extend(self.get_ordered_ancestry(graph,v[0])[0])
        return ancestors, {}

    async def get_node_signature(self, graph, nid):
        return json.dumps([graph.get_node(n) for n in [nid,*self.get_ordered_ancestry(graph,nid)[0]]])


class GraphTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.dir = Path(root.name)
        for f in ('base','style','detail','vae','clip'):
            (self.dir/f).touch()
        cache = warm.cache_class(object, Signatures, lambda _,name:self.dir/name, self.dir/'empty.db')
        self.cache = cache()
        def n(cls,**inputs):
            return dict(class_type=cls,inputs=inputs)
        self.nodes = {
            'm':n('UNETLoader',unet_name='base'),
            'l1':n('LoraLoaderModelOnly',model=['m',0],lora_name='style',strength_model=1),
            'l2':n('LoraLoaderModelOnly',model=['l1',0],lora_name='detail',strength_model=.5),
            'vae':n('VAELoader',vae_name='vae'),
            'te':n('CLIPLoader',clip_name='clip'),
            'i':n('LoadImage',image='test.png'),
            'cond':n('MiniMaxH3ImageToVideo',clip=['te',0],vae=['vae',0],first_frame=['i',0],prompt='blue'),
            's':n('SamplerCustomAdvanced',seed=1),
            'video':n('VAEDecode',samples=['s',0]),
            'out':n('SaveVideo',video=['video',0]),
        }
        self.graph = SimpleNamespace(get_node=self.nodes.__getitem__)
        self.change = SimpleNamespace(prompt_id='one')
        self.patch = patch.object(warm,'room',return_value=True)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        await self.begin()
        with patch.object(warm,'same_next',return_value=True):
            for node in self.nodes:
                await self.cache.set(node, object())

    async def begin(self):
        await self.cache.set_prompt(self.graph,self.nodes.keys(),self.change)
        return self.cache.all_node_ids()

    async def test_video_new_seed_reuses_only_preparation(self):
        self.nodes['s']['inputs']['seed'] = 2
        self.assertEqual(await self.begin(),{'m','l1','l2','vae','cond'})
        self.assertIsNone(await self.cache.get('video'))
        self.assertIsNone(await self.cache.get('te'))
        self.nodes['cond']['inputs']['prompt'] = 'red'
        self.assertEqual(await self.begin(),{'m','l1','l2','vae'})

    async def test_change_strength_or_replace_file(self):
        self.nodes['l2']['inputs']['strength_model'] = -.25
        self.assertEqual(await self.begin(),{'m','l1','cond','vae'})
        (self.dir/'style').write_bytes(b'changed')
        self.assertEqual(await self.begin(),{'m','cond','vae'})
        (self.dir/'base').write_bytes(b'new base')
        self.assertEqual(await self.begin(),{'cond','vae'})

    async def test_changed_guide_or_embedding_reencodes(self):
        self.nodes['i']['inputs']['image'] = 'other.png'
        self.assertNotIn('cond',await self.begin())
        self.nodes['cond']['inputs']['prompt'] = 'embedding:test'
        await self.begin()
        await self.cache.set('cond', 'uncacheable')
        self.assertIsNone(self.cache.get_local('cond'))

    async def test_release_before_last_video_decode(self):
        await self.cache.set('s',object())
        self.assertEqual(self.cache.all_node_ids(),set())
