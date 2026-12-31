"""Integration tests with an isolated store and simulated ComfyUI; no GPU work."""
import asyncio
import base64
import copy
import hashlib
import io
import logging
import json
import os
from pathlib import Path
import tempfile
import unittest
import uuid
import atexit

from aiohttp import web, ClientSession
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

TEMP = tempfile.TemporaryDirectory()
os.environ['COMFYBRIDGE_DATA'] = TEMP.name
Path(TEMP.name, 'token.txt').write_text('integration-test-key')
import worker as w
atexit.register(lambda:w.DB.close())
atexit.register(logging.shutdown)


class BridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        w.DB.execute('DELETE FROM queue_control')
        w.prepare(w.DB)
        w.DB.execute('DELETE FROM media'); w.DB.execute('DELETE FROM jobs'); w.DB.commit()
        w.ROOT = Path(TEMP.name)/'comfy'; (w.ROOT/'input/ComfyBridge').mkdir(parents=True, exist_ok=True)
        (w.ROOT/'output/ComfyBridge').mkdir(parents=True, exist_ok=True)
        # Tiny file stand-ins, never real weights: asset identity must still be
        # checked by the checkpoint protocol in this simulated Comfy integration.
        for key,folder in (('3','text_encoders'),('4','vae'),('5','diffusion_models'),('8','loras')):
            name=w.WF.widgets('video',int(key))[0]
            target=w.ROOT/'models'/folder/name;target.parent.mkdir(parents=True,exist_ok=True);target.touch()
        target=w.ROOT/'models/vae'/w.H3_AUDIO_VAE;target.parent.mkdir(parents=True,exist_ok=True);target.touch()
        defaults = w.WF.defaults()
        self.settings = copy.deepcopy(defaults['image'])
        self.settings['positive'] = 'A blue ceramic sphere'; self.settings['negative'] = ''
        w.CATALOG = dict(models=[self.settings['model']],loras=[x['name'] for x in self.settings['loras']],defaults=defaults,
                         samplers=[self.settings['sampler'],'euler','euler_ancestral'],
                         videoSamplers=['euler','res_multistep',defaults['video'].get('sampler','euler')])
        w.STOPPING.clear(); w.ACTIVE=None; w.PREVIEW=None
        self.calls=[]; self.accepted={}; self.history={}; self.complete=True
        self.desktop=['desktop',str(uuid.uuid4()),{},{}]
        async def comfy(path,data=None):
            self.calls.append((path,data))
            if path=='/system_stats':return {}
            if path=='/prompt':
                self.accepted[data['prompt_id']]=data
                if self.complete:
                    if '16' in data['prompt'] and data['prompt']['16']['class_type']=='SaveVideo':
                        filename=data['prompt_id']+'.mp4'
                        args=['-f','lavfi','-i','color=c=blue:s=64x96:r=24']
                        if 'audio' in data['prompt']['15']['inputs']:
                            args+=['-f','lavfi','-i','sine=frequency=440:sample_rate=32000','-c:a','aac']
                        w.extension.ffmpeg(*args,'-t','1','-c:v','libx264',w.ROOT/'output/ComfyBridge'/filename)
                    else:
                        filename=data['prompt_id']+'.png'
                        Image.new('RGB',(48,64),'#58bbcc').save(w.ROOT/'output/ComfyBridge'/filename)
                    self.history[data['prompt_id']]={'status':{'status_str':'success'},'outputs':{'9':{'images':[dict(filename=filename,subfolder='ComfyBridge',type='output')]}}}
                return {'prompt_id':data['prompt_id']}
            if path.startswith('/history/'):
                id=path.split('/')[-1];return {id:self.history[id]} if id in self.history else {}
            if path=='/queue' and data is None:
                return {'queue_running':[self.desktop], 'queue_pending':[[0,k,{},{}] for k in self.accepted if k not in self.history]}
            if path=='/queue' and data:
                for id in data['delete']:self.accepted.pop(id,None)
                return {}
            if path=='/interrupt':return {}
            raise AssertionError(path)
        self.original=w.comfy;w.comfy=comfy
        app=web.Application(middlewares=[w.guard],client_max_size=55*1024*1024)
        app.router.add_route('*','/api/{path:.*}',w.api)
        self.client=TestClient(TestServer(app));await self.client.start_server()
        self.runner=None

    async def asyncTearDown(self):
        if self.runner:
            self.runner.cancel()
            try:await self.runner
            except asyncio.CancelledError:pass
        await self.client.close();w.comfy=self.original

    async def request(self,path,data=None,headers=None):
        h={'Authorization':'Bearer integration-test-key'} if headers is None else headers
        response=await self.client.request('GET' if data is None else 'POST','/api/'+path,json=data,headers=h)
        return response,await response.json()

    async def submit(self,count=1):
        return await self.request('generate',dict(kind='image',count=count,settings=self.settings,requestId=str(uuid.uuid4())))

    async def test_remacri_submission_is_durable_and_idempotent(self):
        old_root=w.WF.root;w.WF.root=w.ROOT
        try:
            model=w.ROOT/'models/upscale_models'/w.REMACRI
            model.parent.mkdir(parents=True,exist_ok=True);model.touch()
            w.CATALOG['remacriSupported']=True
            Image.new('RGB',(1024,1536),'blue').save(w.ROOT/'input/ComfyBridge/upscale.png')
            settings=dict(self.settings,operation='remacri4x',upload='ComfyBridge/upscale.png',model='irrelevant-checkpoint')
            payload=dict(kind='image',count=1,settings=settings,requestId=str(uuid.uuid4()))
            response,first=await self.request('generate',payload)
            self.assertEqual(response.status,200,first)
            response,again=await self.request('generate',payload)
            self.assertEqual(first,again)
            jobs=w.rows('SELECT * FROM jobs');self.assertEqual(len(jobs),1)
            saved=json.loads(jobs[0]['settings'])
            self.assertEqual((saved['width'],saved['height']),(4096,6144))
            self.assertEqual(saved['model'],w.REMACRI)
            self.assertTrue((w.ROOT/'input'/saved['upload']).is_file())
            self.assertIn('/recipes/',saved['upload'])
            graph=w.recipes.recorded_graph(w.DB,jobs[0]['id'])
            self.assertEqual(graph['61']['class_type'],'ImageUpscaleWithModel')
            self.assertNotIn('KSampler',[n['class_type'] for n in graph.values()])
            self.assertEqual(jobs[0]['status'],'pending')
        finally:w.WF.root=old_root

    async def wait_done(self,count):
        for _ in range(100):
            done=w.rows("SELECT * FROM jobs WHERE status='complete'")
            if len(done)==count:return done
            await asyncio.sleep(.02)
        self.fail(w.rows('SELECT status,error FROM jobs'))

    async def wait_recovered(self,count):
        for _ in range(600):
            if len(w.rows("SELECT id FROM jobs WHERE status='complete'"))==count:return
            await asyncio.sleep(.02)
        self.fail(w.rows('SELECT status,error FROM jobs'))

    async def set_pause(self, value, revision):
        return await self.request('queue-pause',dict(paused=value, revision=revision),
            {'Authorization':'Bearer integration-test-key','X-Bridge-Device':str(uuid.uuid4())})

    async def test_pause_finishes_one_preserves_batch_through_restart(self):
        from unittest.mock import patch
        import sqlite3
        await self.submit(4)
        original=w.rows('SELECT id, batch, owner, settings, ordinal, total FROM jobs ORDER BY rowid')
        rendering=asyncio.Event()
        finish=asyncio.Event()
        renderer=w.comfy
        async def delayed(path,data=None):
            if path=='/prompt':
                rendering.set()
                await finish.wait()
            return await renderer(path,data)
        with patch.object(w,'comfy',delayed):
            self.runner=asyncio.create_task(w.run_jobs())
            await asyncio.wait_for(rendering.wait(),4)
            response,reply=await self.set_pause(True,0)
            self.assertEqual(response.status,200)
            self.assertEqual(reply['queueControl'],dict(paused=True,revision=1,waiting=3,steering=None))
            finish.set()
            await self.wait_done(1)
            self.assertEqual(list(self.accepted),[original[0]['id']])
            self.runner.cancel()
            with self.assertRaises(asyncio.CancelledError):await self.runner
            self.runner=None
        with sqlite3.connect(Path(TEMP.name)/'library.sqlite') as reopened:
            w.prepare(reopened)
            self.assertTrue(w.paused(reopened))
            self.assertIsNone(w.dispatchable(reopened))
        self.assertEqual(original,w.rows('SELECT id, batch, owner, settings, ordinal, total FROM jobs ORDER BY rowid'))
        await self.submit()
        _,status=await self.request('status')
        self.assertEqual(status['queueControl']['waiting'],4)
        self.assertIsNone(status['active'])
        self.assertTrue(all(job['current_node']=='Queue paused' for job in status['jobs'] if job['status']=='pending'))
        self.assertFalse(any(path in ('/interrupt','/queue') and data for path,data in self.calls))
        self.assertEqual((await self.set_pause(False,0))[0].status,400)
        self.assertEqual((await self.set_pause(False,1))[0].status,200)
        self.runner=asyncio.create_task(w.run_jobs())
        await self.wait_recovered(5)
        self.assertEqual(list(self.accepted),[j['id'] for j in w.rows('SELECT id FROM jobs ORDER BY rowid')])

    async def test_pause_during_renderer_setup_prevents_submission(self):
        from unittest.mock import patch
        await self.submit(2)
        checked=asyncio.Event()
        async def prepare_renderer():
            w.set_paused(w.DB,True,0,w.ACTIVE)
            checked.set()
        with patch.object(w,'ensure_comfy',prepare_renderer):
            self.runner=asyncio.create_task(w.run_jobs())
            await asyncio.wait_for(checked.wait(),3)
            await asyncio.sleep(.05)
            self.assertFalse(self.accepted)
            self.assertEqual(w.control(w.DB)['waiting'],2)
            self.assertIsNone(w.ACTIVE)
            self.assertEqual((await self.set_pause(True,0))[1]['queueControl']['revision'],1)
        await self.set_pause(False,1)
        await self.wait_recovered(2)

    async def test_paused_video_finishes_before_following_image(self):
        video=dict(copy.deepcopy(w.CATALOG['defaults']['video']),upload=None,
                   width=512,height=768,sound=False,positive='A blue ceramic sphere')
        w.CATALOG['loras'].extend(l['name'] for l in video['loras'])
        response,_=await self.request('generate',dict(kind='video',settings=video,count=1,requestId=str(uuid.uuid4())))
        self.assertEqual(response.status,200)
        await self.submit()
        renderer=w.comfy
        async def pause_after_submit(path,data=None):
            reply=await renderer(path,data)
            if path=='/prompt':
                w.set_paused(w.DB,True,0,w.ACTIVE)
            return reply
        w.comfy=pause_after_submit
        self.runner=asyncio.create_task(w.run_jobs())
        await self.wait_recovered(1)
        self.assertEqual([r['status'] for r in w.rows('SELECT status FROM jobs ORDER BY rowid')],['complete','pending'])
        self.assertEqual(w.control(w.DB)['waiting'],1)
        self.assertEqual(len(self.accepted),1)

    async def test_pause_empty_and_authenticated(self):
        bad=await self.client.post('/api/queue-pause',json=dict(paused=True,revision=0),
                                   headers={'Authorization':'Bearer integration-test-key'})
        self.assertEqual(bad.status,403)
        self.assertEqual((await self.set_pause('false',0))[0].status,400)
        await self.set_pause(True,0)
        await self.submit(2)
        _,snapshot=await self.request('monitor')
        self.assertEqual(snapshot['queueControl']['waiting'],2)
        self.assertIsNone(w.dispatchable(w.DB))
        await self.set_pause(False,1)
        self.assertEqual(w.dispatchable(w.DB)['status'],'pending')

    async def test_image_agent_video_share_one_worker(self):
        from unittest.mock import AsyncMock, patch
        service = w.agent.Service(None, w.DATA/'no-real-service')
        service.connect = AsyncMock(return_value={})
        service.running = AsyncMock(return_value=False)
        async def opencode(path, body=None):
            if path.endswith('/prompt'):
                self.calls.append(('agent', body))
            if path.endswith('/inbox'):
                return []
            return {'outcome':'succeeded'}
        service.call = AsyncMock(side_effect=opencode)
        queue = w.agent.AgentQueue(w.DB, service, w.DATA)
        release = AsyncMock(side_effect=[False, True])
        with patch.object(w, 'AGENTS', queue), patch.object(w, 'release_for_chat', release):
            _, image = await self.submit()
            body = dict(session='ses_mixed', text='Review the layout', id=str(uuid.uuid4()))
            await queue.submit(body, 'phone')
            video = dict(copy.deepcopy(w.CATALOG['defaults']['video']), upload=None,
                         width=512, height=768, sound=False, positive='A blue ceramic sphere')
            w.CATALOG['loras'].extend(l['name'] for l in video['loras'])
            response, movie = await self.request('generate', dict(kind='video', count=1, settings=video,
                                                                 requestId=str(uuid.uuid4())))
            self.assertEqual(response.status, 200, movie)
            self.runner = asyncio.create_task(w.run_jobs())
            await self.wait_recovered(3)
            self.assertEqual(release.await_count, 2)
            self.assertEqual([data.get('prompt_id', data.get('text')) for path, data in self.calls
                              if path in ('/prompt', 'agent')], [image['ids'][0], body['text'], movie['ids'][0]])
            self.assertEqual(len(w.rows('SELECT * FROM media')), 2)
            self.assertEqual((await queue.submit(body, 'phone'))['status'], 'complete')
            self.assertFalse(queue.live())

    async def test_unclean_exit_restarts_saved_jobs_without_changing_inputs(self):
        await self.submit(4)
        original=w.rows('SELECT id,settings,batch,owner,ordinal FROM jobs ORDER BY rowid')
        w.update(original[0]['id'],status='running',progress=.7)
        w.update(original[1]['id'],status='submitting')
        # Lose the worker connection just as a process death would. Queue,
        # recipes and prompts must survive opening the same SQLite store again.
        w.DB.close();w.DB=__import__('sqlite3').connect(Path(TEMP.name)/'library.sqlite')
        w.DB.row_factory=__import__('sqlite3').Row
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_recovered(4)
        self.assertEqual(original,w.rows('SELECT id,settings,batch,owner,ordinal FROM jobs ORDER BY rowid'))
        sent=[data['prompt_id'] for path,data in self.calls if path=='/prompt']
        self.assertEqual(sent,[r['id'] for r in original])
        self.assertEqual(len(w.rows('SELECT * FROM media')),4)

    async def test_unclean_exit_recovers_finished_image_without_resubmission(self):
        await self.submit()
        job=w.rows('SELECT * FROM jobs')[0];w.update(job['id'],status='running')
        path=w.ROOT/'output/ComfyBridge'/(job['id']+'_00001_.png')
        Image.new('RGB',(48,64),'blue').save(path)
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_recovered(1)
        self.assertFalse(any(route=='/prompt' for route,_ in self.calls))
        self.assertEqual(w.rows('SELECT path FROM media')[0]['path'],str(path.resolve()))

    async def test_unclean_exit_preserves_partial_output_and_restarts(self):
        await self.submit()
        job=w.rows('SELECT * FROM jobs')[0];w.update(job['id'],status='submitting')
        path=w.ROOT/'output/ComfyBridge'/(job['id']+'_00001_.png');path.write_bytes(b'partial PNG')
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_recovered(1)
        self.assertEqual(len(list(path.parent.glob(path.name+'.interrupted-*'))),1)
        self.assertEqual(len([r for r,_ in self.calls if r=='/prompt']),1)

    async def test_reopened_worker_attaches_to_surviving_comfy_result(self):
        await self.submit()
        job=w.rows('SELECT * FROM jobs')[0]
        graph=__import__('recipes').recorded_graph(w.DB,job['id'])
        await w.comfy('/prompt',dict(prompt=graph,prompt_id=job['id']))
        w.update(job['id'],status='running')
        self.calls.clear()
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_recovered(1)
        self.assertFalse(any(route=='/prompt' for route,_ in self.calls))

    async def test_auth_and_private_library(self):
        r,d=await self.request('library',headers={});self.assertEqual(r.status,401)
        r,d=await self.request('library');self.assertEqual(d,[])

    async def test_extend_video_end_to_end(self):
        import av
        import numpy as np
        def make_clip(path, colors):
            with av.open(str(path),'w') as out:
                stream=out.add_stream('libx264',rate=18)
                stream.width,stream.height,stream.pix_fmt=64,96,'yuv420p'
                for color in colors:
                    frame=av.VideoFrame.from_ndarray(np.full((96,64,3),color,dtype=np.uint8),format='rgb24')
                    for packet in stream.encode(frame):out.mux(packet)
                for packet in stream.encode():out.mux(packet)
        src=w.ROOT/'output/ComfyBridge/initial.mp4'
        make_clip(src,[(i*10,0,0) for i in range(12)])
        original=src.read_bytes()
        w.DB.execute("INSERT INTO media VALUES('original','old','video',?,'',1,0,0)",(str(src),));w.DB.commit()
        response,source=await self.request('extension/original')
        self.assertEqual((response.status,source['frames'],source['width'],source['fps']),(200,12,64,18))
        s=copy.deepcopy(w.WF.defaults()['video']);s.update(extension=source,frames=7,sound=False)
        w.CATALOG['loras'] += [s['loras'][0]['name']]
        fake=w.comfy
        async def render(path,data=None):
            if path!='/prompt':return await fake(path,data)
            job=data['prompt_id'];graph=data['prompt']
            self.assertEqual(graph['50']['inputs']['image'],['2',0])
            self.assertEqual(graph['9']['inputs']['conditioning'],['50',0])
            self.assertEqual(graph['6']['inputs']['length'],22)
            self.assertEqual(graph['51']['inputs'],dict(image=['14',0],batch_index=5,length=7))
            for i,name in enumerate(w.extension.guide_names(job)):
                with Image.open(w.ROOT/'input'/name) as guide:
                    self.assertAlmostEqual(guide.getpixel((0,0))[0],(i+7)*10,delta=5)
            filename=job+'.mp4'
            make_clip(w.ROOT/'output/ComfyBridge'/filename,[(0,160,0)]*7)
            self.history[job]={'outputs':{'16':{'images':[dict(type='output',subfolder='ComfyBridge',filename=filename)]}}}
            return {}
        w.comfy=render
        response,batch=await self.request('generate',dict(kind='video',count=1,settings=s,requestId=str(uuid.uuid4())))
        self.assertEqual(response.status,200,batch)
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_done(1)
        row=w.DB.execute('SELECT * FROM media WHERE job=?',(batch['ids'][0],)).fetchone()
        self.assertEqual(src.read_bytes(),original)
        self.assertAlmostEqual(row['duration'],19/18)
        with av.open(row['path']) as clip:
            pixels=[frame.to_image().getpixel((0,0)) for frame in clip.decode(video=0)]
        self.assertEqual(len(pixels),19)
        self.assertAlmostEqual(pixels[11][0],110,delta=5)
        self.assertGreater(pixels[12][1],150)
        response,next_source=await self.request('extension/'+row['id'])
        self.assertEqual(next_source['frames'],19)
        s['extension']={**source,'revision':'stale'}
        response,_=await self.request('generate',dict(kind='video',count=1,settings=s,requestId=str(uuid.uuid4())))
        self.assertEqual(response.status,400)
        src.unlink()
        from studio import replay
        restored=replay(w.DB,w.ROOT,batch['ids'][0])['settings']
        self.assertTrue(restored['extension']['id'].startswith('recipe-'))
        self.assertEqual(w.extension.source_path(w.DB,w.ROOT,restored['extension']['id']).read_bytes(),original)

    async def test_panel_monitor_does_not_keep_worker_awake(self):
        await self.submit(4)
        last_phone_request = w.LAST_REQUEST
        r,d = await self.request('monitor')
        self.assertEqual(r.status, 200)
        self.assertEqual([j['ordinal'] for j in d['jobs']], [1,2,3,4])
        self.assertEqual(w.LAST_REQUEST, last_phone_request)
        r,_ = await self.request('monitor', headers={})
        self.assertEqual(r.status, 401)

    async def test_stop_all_cancels_both_phones_and_preserves_later_submissions(self):
        one,two=str(uuid.uuid4()),str(uuid.uuid4())
        headers=lambda owner:{'Authorization':'Bearer integration-test-key','X-Bridge-Device':owner}
        async def submit(owner):
            return await self.request('generate',dict(kind='image',count=2,settings=self.settings,
                                      requestId=str(uuid.uuid4())),headers(owner))
        _,first=await submit(one)
        _,second=await submit(two)
        running=first['ids'][0]
        w.update(running,status='running')
        base=w.comfy
        async def with_active(path,data=None):
            if path=='/queue' and data is None:
                return {'queue_running':[[0,running,{},{}],self.desktop],'queue_pending':[]}
            return await base(path,data)
        w.comfy=with_active
        denied=await self.client.post('/api/stop-all',json={},headers={'Authorization':'Bearer integration-test-key'})
        self.assertEqual(denied.status,403)
        await denied.read()
        response,_=await self.request('stop-all',{},headers(two))
        self.assertEqual(response.status,200)
        self.assertEqual(w.rows("SELECT status FROM jobs WHERE id=?",(running,))[0]['status'],'cancelling')
        self.assertEqual(len(w.rows("SELECT id FROM jobs WHERE status='cancelled'")),3)
        self.assertEqual([body for route,body in self.calls if route=='/interrupt'],[{'prompt_id':running}])
        _,later=await submit(one)
        self.assertNotIn(later['batch'],w.STOPPING)
        self.assertEqual(len(w.rows("SELECT id FROM jobs WHERE status='pending'")),2)

    async def test_stop_all_during_upgrade_uses_each_batch_owner(self):
        from studio import stop_all_batches
        from unittest.mock import patch
        owners=[str(uuid.uuid4()),str(uuid.uuid4())]
        for owner in owners:
            await self.request('generate',dict(kind='image',count=2,settings=self.settings,requestId=str(uuid.uuid4())),
                               {'Authorization':'Bearer integration-test-key','X-Bridge-Device':owner})
        called=[]
        def respond(request,timeout):
            called.append((request.get_header('X-bridge-device'),json.loads(request.data)))
            return io.BytesIO(b'{"ok":true}')
        with patch('studio.urllib.request.urlopen',side_effect=respond):
            result=stop_all_batches(w.DB,'test-token')
        self.assertEqual(result['batches'],2)
        self.assertEqual({owner for owner,_ in called},set(owners))
        self.assertEqual(len({data['batch'] for _,data in called}),2)

    async def test_queue_eta_tracks_history_and_live_steps(self):
        from queue_eta import QueueEta
        _,first=await self.submit()
        historical=first['ids'][0]
        w.update(historical,status='complete')
        now=w.time.time()
        w.DB.execute('UPDATE job_times SET started=?,ended=?,observed=0 WHERE job=?',(now-200,now-100,historical))
        w.DB.commit()
        _,batch=await self.submit(2)
        estimate=QueueEta()
        remaining,total=estimate.snapshot(w.DB,None,None)
        self.assertEqual(total,200)
        running=batch['ids'][0]
        w.update(running,status='running')
        w.DB.execute('UPDATE job_times SET started=? WHERE job=?',(now-25,running));w.DB.commit()
        clock=[0.]
        tracker=w.Progress('image',{'3':{'class_type':'KSampler'}},self.settings,lambda:clock[0])
        tracker.enter('3');clock[0]=25;tracker.step('3',{'value':1,'max':4})
        remaining,total=estimate.snapshot(w.DB,running,tracker)
        self.assertEqual(remaining[running],75)
        self.assertEqual(total,175)
        clock[0]=30
        remaining,total=estimate.snapshot(w.DB,running,tracker)
        self.assertEqual(total,170)
        clock[0]=110
        self.assertIsNone(estimate.snapshot(w.DB,running,tracker)[1])
        w.update(batch['ids'][1],status='cancelled')
        clock[0]=30
        self.assertEqual(estimate.snapshot(w.DB,running,tracker)[1],70)

    async def test_two_phone_queue_and_private_stops(self):
        one,two=str(uuid.uuid4()),str(uuid.uuid4())
        def headers(owner):return {'Authorization':'Bearer integration-test-key','X-Bridge-Device':owner}
        self.complete=False
        async def submit(owner):
            return await self.request('generate',dict(kind='image',count=1,settings=self.settings,requestId=str(uuid.uuid4())),headers(owner))
        _,a=await submit(one);self.runner=asyncio.create_task(w.run_jobs())
        for _ in range(100):
            if self.accepted:break
            await asyncio.sleep(.02)
        _,b=await submit(two);_,c=await submit(one)
        _,jobs=await self.request('status');self.assertEqual(len(jobs['jobs']),3)
        denied=await self.client.post('/api/stop',json={'batch':a['batch']},headers=headers(two))
        self.assertEqual(denied.status,403);await denied.read()
        await self.request('stop',{'batch':b['batch']},headers(two))
        _,batch=await self.request('batch/'+a['batch'],headers=headers(one))
        self.assertEqual(batch['jobs'][0]['status'],'running')
        self.assertEqual(w.rows('SELECT status FROM jobs WHERE batch=?',(c['batch'],))[0]['status'],'pending')

    async def test_queue_position_across_submissions_and_idle_reset(self):
        _,first = await self.submit()
        first_id = first['ids'][0]
        w.update(first_id, status='running')

        async def place(path, job_id, expected, headers=None):
            _, data = await self.request(path, headers=headers)
            job = next(job for job in data['jobs'] if job['id'] == job_id)
            self.assertEqual((job['queuePosition'], job['queueTotal']), expected)

        await place('status', first_id, (1,1))
        _, second = await self.submit()
        await place('monitor', first_id, (1,2))
        await place('batch/'+second['batch'], second['ids'][0], (2,2))

        owner = {'Authorization':'Bearer integration-test-key','X-Bridge-Device':str(uuid.uuid4())}
        video = copy.deepcopy(w.CATALOG['defaults']['video'])
        name = 'ComfyBridge/queue-test.png'
        Image.new('RGB',(64,64)).save(w.ROOT/'input'/name)
        video['upload'] = name
        w.CATALOG['loras'].extend(l['name'] for l in video.get('loras', []))
        request = dict(kind='video', count=2, settings=video, requestId=str(uuid.uuid4()))
        response, third = await self.request('generate', request, owner)
        self.assertEqual(response.status, 200, third)
        await self.request('generate', request, owner)
        await place('batch/'+third['batch'], third['ids'][-1], (4,4), owner)
        w.update(first_id, status='complete')
        await place('monitor', second['ids'][0], (2,4))
        await self.request('stop', {'batch':second['batch']})
        await place('status', third['ids'][0], (2,3))
        for job_id in third['ids']:
            w.update(job_id, status='complete')
        _, fresh = await self.submit()
        await place('monitor', fresh['ids'][0], (1,1))

    def test_mandatory_video_strength_uses_workflow_value(self):
        video=copy.deepcopy(w.CATALOG['defaults']['video'])
        fixed=video['loras'][0]['strength']
        video['upload']='ComfyBridge/source.png'
        video['loras'][0]['strength']=fixed+.5
        video['loras'].append(dict(name='extra',strength=.25,enabled=True))
        graph=w.WF.build('video',video,'ComfyBridge/test')
        self.assertEqual(graph['100']['inputs']['strength_model'],fixed)
        self.assertEqual(graph['101']['inputs']['strength_model'],.25)
        replay=w.WF.build('video',video,'ComfyBridge/test',recorded_video_strength=.8)
        self.assertEqual(replay['100']['inputs']['strength_model'],.8)

    async def test_profiles_remain_separate_and_restorable(self):
        owners=[str(uuid.uuid4()) for _ in range(3)]
        def headers(i):return {'Authorization':'Bearer integration-test-key','X-Bridge-Device':owners[i]}
        original='data:image/png;base64,aGVsbG8=';digest=hashlib.sha256(original.encode()).hexdigest()
        await self.request('profile-blob/'+digest,{'value':original},headers(0))
        for i in range(2):
            profile=dict(settings={'image':{'steps':i+1}},inputs={'image':{'data':{'bridgeInput':digest}}},presets={},prompts=[])
            await self.request('profile',{'state':profile,'name':'Moto'},headers(i))
        for i in range(2):
            _,saved=await self.request('profile/'+owners[i],headers=headers(2))
            self.assertEqual(saved['settings']['image']['steps'],i+1)
            _,blob=await self.request('profile-blob/'+saved['inputs']['image']['data']['bridgeInput'],headers=headers(2))
            self.assertEqual(blob['value'],original)

    def test_estimated_progress_for_both_graphs(self):
        for kind in ('image','video'):
            s=w.WF.defaults()[kind];s['upload']='ComfyBridge/mock.png' if kind=='video' else None
            graph=w.WF.build(kind,s,'test');clock=[0.]
            p=w.Progress(kind,graph,s,lambda:clock[0]);sampler='13' if kind=='video' else '3'
            cold=w.Progress(kind,{sampler:graph[sampler]},s,lambda:clock[0])
            cold.enter(sampler);clock[0]+=3600
            self.assertLess(cold.sample()[0],1/s['steps'])
            self.assertIn('preparing',cold.sample()[1])
            p.event('execution_cached',{'nodes':['4','5']})
            p.event('executing',{'node':sampler});p.step(sampler,{'value':1,'max':4});start=p.sample()[0]
            clock[0]+=10;half=p.sample()[0];self.assertGreater(half,start)
            p.step(sampler,{'value':4,'max':4});after=p.sample()[0]
            p.event('executing',{'node':'14' if kind=='video' else '8'});decode,label=p.sample()
            self.assertGreaterEqual(decode,after);self.assertLess(decode,.99);self.assertIn('Decode',label)
            p.event('execution_success',{})
            value, stage = p.sample()
            self.assertAlmostEqual(value,.99)
            self.assertEqual(stage,'Indexing output')

    async def test_media_manifest_tracks_replacement_deletion_and_archive(self):
        await self.submit();self.runner=asyncio.create_task(w.run_jobs());await self.wait_done(1)
        r,data=await self.request('media-index');self.assertEqual(r.status,200)
        item=data['items'][0];file=Path(w.rows('SELECT path FROM media')[0]['path'])
        self.assertEqual(item['sha256'], hashlib.sha256(file.read_bytes()).hexdigest())
        self.assertNotIn('path',item)
        self.assertEqual((item['width'],item['height']),(48,64))
        Image.new('RGB',(64,48)).save(file)
        _,resized=await self.request('media-index')
        self.assertEqual((resized['items'][0]['width'],resized['items'][0]['height']),(64,48))
        file.write_bytes(b'different video');await self.request('archive',dict(id=item['id'],archived=True))
        _,data=await self.request('media-index');new=data['items'][0]
        self.assertEqual(new['archived'],1);self.assertEqual(new['size'],15)
        self.assertNotEqual(new['sha256'],item['sha256'])
        file.unlink();_,data=await self.request('media-index')
        self.assertEqual(data['items'][0]['source'],'missing')
        r,_=await self.request('media-index',headers={});self.assertEqual(r.status,401)

    async def test_batch_survives_disconnect_and_increments_seeds(self):
        r,d=await self.submit(4);self.assertEqual(r.status,200)
        w.LAST_REQUEST=0 # no further phone requests while worker completes all four
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_done(4)
        values=[x['prompt']['3']['inputs']['seed'] for x in self.accepted.values()]
        self.assertEqual(values,list(range(int(self.settings['seed']),int(self.settings['seed'])+4)))
        self.assertTrue(all(x['extra_data']['comfybridge_warm'] for x in self.accepted.values()))
        self.assertEqual(len(w.rows('SELECT * FROM media')),4)
        self.assertTrue(all('ComfyBridge/' in x['prompt']['9']['inputs']['filename_prefix'] for x in self.accepted.values()))

    async def test_agent_fast_path_resets_after_a_render(self):
        from unittest.mock import AsyncMock, patch
        queue = w.agent.AgentQueue(w.DB, w.agent.Service(None, w.DATA/'no-real-service'), w.DATA)
        queue.recovered = True
        async def run(row, release):
            self.assertTrue(await release())
            queue.set(row['id'],status='complete')
        queue.run = run
        release = AsyncMock(return_value=True)
        with patch.object(w,'AGENTS',queue), patch.object(w,'release_for_chat',release):
            queue.insert(str(uuid.uuid4()),{},'phone')
            queue.insert(str(uuid.uuid4()),{},'phone')
            await self.submit()
            queue.insert(str(uuid.uuid4()),{},'phone')
            self.runner = asyncio.create_task(w.run_jobs())
            await self.wait_done(4)
            self.assertEqual([c.args[0] for c in release.await_args_list], [False,True,False])

    async def test_render_done_wakes_history_poll_without_marking_complete(self):
        self.complete = False
        _, result = await self.submit()
        job = result['ids'][0]
        self.runner = asyncio.create_task(w.run_jobs())
        for _ in range(100):
            if any(path=='/queue' for path,_ in self.calls):
                break
            await asyncio.sleep(.01)
        def polls():
            return sum(path=='/history/'+job for path,_ in self.calls)
        self.assertEqual(polls(),1)
        w.RENDER_DONE.set()
        for _ in range(50):
            if polls()>1:
                break
            await asyncio.sleep(.01)
        self.assertEqual(polls(),2)
        self.assertEqual(w.rows('SELECT status FROM jobs')[0]['status'],'running')

    async def test_idempotent_retry(self):
        payload=dict(kind='image',count=4,settings=self.settings,requestId=str(uuid.uuid4()))
        r,a=await self.request('generate',payload);r,b=await self.request('generate',payload)
        self.assertEqual(a,b);self.assertEqual(len(w.rows('SELECT * FROM jobs')),4)

    async def test_cancel_queued_batch_never_interrupts_desktop(self):
        self.complete=False
        r,d=await self.submit(4);self.runner=asyncio.create_task(w.run_jobs())
        for _ in range(50):
            if self.accepted:break
            await asyncio.sleep(.02)
        await self.request('stop',{'batch':d['batch']})
        self.assertFalse(any(path=='/interrupt' for path,data in self.calls))
        deleted=[data['delete'] for path,data in self.calls if path=='/queue' and data]
        self.assertEqual(deleted,[[d['ids'][0]]])
        self.assertEqual(len(w.rows("SELECT * FROM jobs WHERE status='cancelled'")),4)

    async def test_skip_only_previewed_image_and_continue_batch(self):
        await self.check_skip_and_continue('image',self.settings)

    async def test_skip_current_video_and_continue_batch(self):
        video=copy.deepcopy(w.CATALOG['defaults']['video'])
        video['upload']='ComfyBridge/skip-test.png'
        Image.new('RGB',(64,64)).save(w.ROOT/'input'/video['upload'])
        w.CATALOG['loras'].extend(l['name'] for l in video['loras'])
        await self.check_skip_and_continue('video',video)

    async def check_skip_and_continue(self,kind,settings):
        owner={'Authorization':'Bearer integration-test-key','X-Bridge-Device':str(uuid.uuid4())}
        other={**owner,'X-Bridge-Device':str(uuid.uuid4())}
        _,batch=await self.request('generate',dict(requestId=str(uuid.uuid4()),kind=kind,count=2,settings=settings),owner)
        first,second=batch['ids']
        self.complete=False
        simulate=w.comfy
        async def running(path,data=None):
            if path=='/queue' and data is None:
                return dict(queue_running=[[0,first,{},{}]],queue_pending=[])
            if path=='/interrupt':
                self.assertEqual(data,{'prompt_id':first})
                self.history[first]={'status':{'status_str':'error'},'outputs':{}}
                self.complete=True
            return await simulate(path,data)
        w.comfy=running
        self.runner=asyncio.create_task(w.run_jobs())
        for _ in range(100):
            if first in self.accepted:break
            await asyncio.sleep(.02)
        denied=await self.client.post('/api/skip',json={'id':first},headers=other)
        self.assertEqual(denied.status,403);await denied.read()
        stale,_=await self.request('skip',{'id':second},owner)
        self.assertEqual(stale.status,409)
        ok,_=await self.request('skip',{'id':first},owner)
        self.assertEqual(ok.status,200)
        for _ in range(300):
            if w.DB.execute('SELECT status FROM jobs WHERE id=?',(second,)).fetchone()[0]=='complete':break
            await asyncio.sleep(.02)
        self.assertEqual([r['status'] for r in w.rows('SELECT status FROM jobs ORDER BY rowid')],['cancelled','complete'])
        await self.request('skip',{'id':first},owner)
        self.assertEqual([d for path,d in self.calls if path=='/interrupt'],[{'prompt_id':first}])

    async def test_frames_are_versioned_and_scoped(self):
        first,second=str(uuid.uuid4()),str(uuid.uuid4())
        w.ACTIVE=first;w.publish_preview(first,b'one')
        headers={'Authorization':'Bearer integration-test-key'}
        r=await self.client.get('/api/preview/'+first,headers=headers)
        revision=r.headers['X-Preview-Revision'];self.assertEqual(await r.read(),b'one')
        pending=asyncio.create_task(self.client.get('/api/preview/'+first+'?after='+revision,headers=headers))
        await asyncio.sleep(.02)
        w.publish_preview(first,b'two')
        r=await pending;self.assertEqual(await r.read(),b'two')
        w.ACTIVE=second;w.publish_preview(second,b'next job')
        r=await self.client.get('/api/preview/'+first,headers=headers)
        self.assertEqual(r.status,410);await r.read()

    async def test_archive_unarchive_and_range_download(self):
        await self.submit();self.runner=asyncio.create_task(w.run_jobs());await self.wait_done(1)
        r,items=await self.request('library');id=items[0]['id']
        await self.request('archive',{'id':id,'archived':True});r,items=await self.request('library');self.assertEqual(items[0]['archived'],1)
        await self.request('archive',{'id':id,'archived':False});r,items=await self.request('library');self.assertEqual(items[0]['archived'],0)
        r=await self.client.get('/api/media/'+id,headers={'Authorization':'Bearer integration-test-key','Range':'bytes=0-7'})
        self.assertEqual(r.status,206);self.assertEqual(await r.read(),b'\x89PNG\r\n\x1a\n')

    async def test_media_archive_expires_from_archive_date_and_retires_original(self):
        await self.submit();self.runner=asyncio.create_task(w.run_jobs());await self.wait_done(1)
        row=w.rows('SELECT id,path FROM media')[0]
        identity,original=row['id'],Path(row['path'])
        contents=original.read_bytes()
        from media_index import ARCHIVE_RETENTION
        # Legacy archived items get a new clock even if the generation is much older.
        w.DB.execute('UPDATE media SET archived=1, created=1 WHERE id=?',(identity,))
        w.DB.commit()
        now=ARCHIVE_RETENTION*2
        w.expire_archive(w.DB,w.ROOT,now)
        w.expire_archive(w.DB,w.ROOT,now+ARCHIVE_RETENTION-1)
        self.assertTrue(original.is_file())
        w.archive_media(w.DB,identity,False,now+20)
        w.archive_media(w.DB,identity,True,now+21)
        w.expire_archive(w.DB,w.ROOT,now+ARCHIVE_RETENTION+20)
        self.assertTrue(original.is_file())
        w.expire_archive(w.DB,w.ROOT,now+ARCHIVE_RETENTION+21)
        self.assertFalse(original.exists())
        recovered=w.ROOT/'output/.comfybridge-recycle'/identity/original.name
        self.assertEqual(recovered.read_bytes(),contents)
        _,manifest=await self.request('media-index')
        self.assertEqual(manifest['items'],[])
        self.assertEqual(manifest['expired'],[identity])
        _,library=await self.request('library')
        self.assertEqual(library,[])
        r=await self.client.post('/api/archive',json=dict(id=identity,archived=False),headers={'Authorization':'Bearer integration-test-key'})
        self.assertEqual(r.status,404)

    async def test_mask_upload_and_resolution_routing(self):
        img=Image.new('RGBA',(64,96),(0,0,0,0));img.putpixel((20,30),(255,255,255,255));buf=io.BytesIO();img.save(buf,format='PNG')
        r,d=await self.request('upload',{'data':base64.b64encode(buf.getvalue()).decode()});self.assertEqual(r.status,200)
        loaded=Image.open(w.ROOT/'input'/d['name']);self.assertEqual(loaded.getpixel((20,30)),(255,255,255));self.assertEqual(loaded.getpixel((0,0)),(0,0,0))
        settings=dict(self.settings,upload=d['name'],mask=d['name'],width=64,height=96,denoise=.6)
        graph=w.WF.build('image',settings,'ComfyBridge/test')
        self.assertEqual(graph['3']['inputs']['latent_image'],['43',0]);self.assertEqual(graph['3']['inputs']['denoise'],.6)
        self.assertEqual(graph['52']['inputs']['channel'],'red')

    async def test_library_replay_preserves_batch_seed_sources_and_sampler(self):
        from studio import replay
        source=w.ROOT/'input/ComfyBridge/original.png'
        mask=source.with_name('painted.png')
        Image.new('RGB',(64,96),'blue').save(source)
        Image.new('RGB',(64,96),'white').save(mask)
        self.settings.update(upload='ComfyBridge/original.png',mask='ComfyBridge/painted.png',
                             seed='18446744073709551614',denoise=.4,increment=True)
        _,batch=await self.submit(2)
        second=batch['ids'][1]
        source.unlink();mask.unlink()
        result=replay(w.DB,w.ROOT,second)
        self.assertEqual(result['settings']['seed'],'18446744073709551615')
        self.assertEqual(set(result['inputs']),{'data','mask'})
        self.settings=result['settings']
        original=w.recipes.recorded_graph(w.DB,second)
        from unittest.mock import patch
        with patch.object(w.WF,'build',side_effect=AssertionError('Recompiled exact recipe')):
            response,repeat=await self.submit()
        self.assertEqual(response.status,200,repeat)
        again=w.recipes.recorded_graph(w.DB,repeat['ids'][0])
        original['9']['inputs']['filename_prefix']='ComfyBridge/'+repeat['ids'][0]
        self.assertEqual(again,original)
        (w.ROOT/'input'/self.settings['mask']).write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'changed'):
            replay(w.DB,w.ROOT,second)

    async def test_fixed_seed_batch_and_recovery(self):
        self.settings['increment']=False;await self.submit(2)
        # Simulate a worker restart after the first prompt was accepted by ComfyUI.
        first=w.rows('SELECT * FROM jobs ORDER BY ordinal')[0]
        graph=w.WF.build('image',self.settings,'ComfyBridge/'+first['id'])
        await w.comfy('/prompt',dict(prompt_id=first['id'],prompt=graph))
        w.update(first['id'],status='submitting')
        self.runner=asyncio.create_task(w.run_jobs());await self.wait_done(2)
        submits=[d for p,d in self.calls if p=='/prompt'];self.assertEqual(len(submits),2)
        self.assertEqual(submits[0]['prompt']['3']['inputs']['seed'],submits[1]['prompt']['3']['inputs']['seed'])

    async def test_text_video_uses_no_image_nodes_and_validates_canvas(self):
        video=copy.deepcopy(w.WF.defaults()['video'])
        video.update(width=512,height=768,upload=None)
        graph=w.WF.build('video',video,'ComfyBridge/test')
        self.assertNotIn('first_frame',graph['6']['inputs'])
        self.assertNotIn('LoadImage',{n['class_type'] for n in graph.values()})
        video['width']=513
        with self.assertRaisesRegex(ValueError,'multiples of 32'):w.WF.build('video',video,'ComfyBridge/test')

    async def test_validation_rejects_invalid_resolution_and_path_escape(self):
        with self.assertRaises(ValueError):w.checked_upload('../../worker.py')
        self.settings['width']=0;r,d=await self.submit();self.assertEqual(r.status,400)
        self.assertEqual(w.rows('SELECT * FROM jobs'),[])

    async def test_final_frame_submission_preserves_source_and_queues_end_conditioning(self):
        self.complete=False
        s=copy.deepcopy(w.WF.defaults()['video'])
        s.update(width=64,height=96,frames=180,fps=18,exactFrames=True,sound=False,
                 positive='A ceramic bowl rotates on a table.',negative='',seed='31',
                 upload='ComfyBridge/start.png',finalFrame='ComfyBridge/final.png')
        for name,color in [('start.png','blue'),('final.png','green')]:
            Image.new('RGB',(64,96),color).save(w.ROOT/'input/ComfyBridge'/name)
        w.CATALOG['finalFrameSupported']=True
        w.CATALOG['loras'].extend(l['name'] for l in s['loras'])
        response,result=await self.request('generate',dict(kind='video',count=1,settings=s,requestId=str(uuid.uuid4())))
        self.assertEqual(response.status,200,result)
        job=w.rows('SELECT * FROM jobs WHERE id=?',(result['ids'][0],))[0];saved=json.loads(job['settings'])
        self.assertNotEqual(saved['finalFrame'],'ComfyBridge/final.png')
        (w.ROOT/'input/ComfyBridge/final.png').unlink()
        self.assertTrue((w.ROOT/'input'/saved['finalFrame']).is_file())
        graph=json.loads(w.rows('SELECT graph FROM generation_graphs WHERE job=?',(job['id'],))[0]['graph'])
        self.assertEqual(graph['60']['inputs']['image'],saved['finalFrame'])
        self.assertEqual(graph['6']['inputs']['last_frame'],['60',0]);self.assertEqual(graph['65']['inputs']['frame_idx'],179)

    async def test_reference_extension_uses_saved_character_and_tail_independently(self):
        settings = copy.deepcopy(w.WF.defaults()['video'])
        settings.update(frames=120, exactFrames=True, sound=False, upload=None,
                        positive='A puppet walks along a trail.', negative='blur',
                        characterReference='ComfyBridge/character.png', finalFrame='ComfyBridge/end.png')
        for name in ('character.png', 'end.png'):
            Image.new('RGB', (64, 96), 'blue').save(w.ROOT/'input/ComfyBridge'/name)
        source = w.ROOT/'output/ComfyBridge/reference-fixture.mp4'
        w.extension.ffmpeg('-f','lavfi','-i','color=c=blue:s=64x96:r=24','-t','1','-c:v','libx264',source)
        settings['extension'] = w.extension.describe(source, 'character-fixture-a')
        with w.DB:
            w.DB.execute("INSERT INTO media(id,path,kind) VALUES(?,?,'video')", ('character-fixture-a', str(source)))
        w.CATALOG['characterVideo'] = dict(model=w.H3_REF2VA, steps=20, missing=[],
                                          eros=dict(model=w.EROS_BETA7, steps=8, missing=[]))
        response, result = await self.request('generate', dict(kind='video', settings=settings, requestId=str(uuid.uuid4())))
        self.assertEqual(response.status, 200, result)
        parent = result['ids'][0]
        saved = json.loads(w.rows('SELECT settings FROM jobs WHERE id=?',(parent,))[0]['settings'])
        graph = w.recipes.recorded_graph(w.DB, parent)
        self.assertEqual(saved['model'], w.H3_REF2VA)
        self.assertEqual(saved['loras'], [])
        self.assertTrue((w.ROOT/'input'/saved['characterReference']).is_file())
        self.assertNotEqual(saved['characterReference'], settings['characterReference'])
        self.assertEqual(graph['6']['class_type'], 'MiniMaxH3ReferenceToVideo')
        self.assertEqual(graph['6']['inputs']['ref_images.ref_image_0'], ['61', 0])
        self.assertEqual(graph['55']['inputs']['ref_images.ref_image_0'], ['61', 0])
        self.assertIn('<Picture 1>', graph['6']['inputs']['prompt'])
        self.assertEqual(graph['50']['inputs']['frame_idx'], 0)
        self.assertEqual(graph['50']['inputs']['image'], ['43', 0])
        self.assertEqual(graph['6']['inputs']['clip'], ['2', 0])
        self.assertEqual(graph['2']['inputs']['any_input'], ['3', 0])
        self.assertEqual(graph['65']['inputs']['frame_idx'], 124)
        self.assertEqual(graph['51']['inputs']['batch_index'], 5)
        self.assertEqual(graph['51']['inputs']['length'], 120)
        self.assertNotIn('LoraLoaderModelOnly', [node['class_type'] for node in graph.values()])
        with w.DB:
            w.DB.execute("UPDATE media SET job=? WHERE id='character-fixture-a'", (parent,))
        _, description = await self.request('extension/character-fixture-a')
        inherited = description.pop('characterReference')
        self.assertEqual(inherited['name'], saved['characterReference'])
        self.assertEqual(inherited['job'], parent)
        settings.update(extension=description, characterReference=inherited['name'],
                        characterReferenceOrigin=inherited['origin'], model=w.EROS_BETA7, steps=8)
        optional_lora = dict(name=w.CATALOG['loras'][0], strength=0.4, enabled=True)
        settings['loras'].append(optional_lora)
        second, result = await self.request('generate', dict(kind='video', settings=settings, requestId=str(uuid.uuid4())))
        self.assertEqual(second.status, 200, result)
        child = result['ids'][0]
        child_settings = json.loads(w.rows('SELECT settings FROM jobs WHERE id=?',(child,))[0]['settings'])
        child_graph = w.recipes.recorded_graph(w.DB, child)
        self.assertEqual(child_settings['model'], w.EROS_BETA7)
        self.assertEqual(child_settings['loras'], [optional_lora])
        self.assertEqual(child_graph['5']['inputs']['unet_name'], w.EROS_BETA7)
        self.assertEqual(child_graph['6']['inputs']['ref_images.ref_image_0'], ['61', 0])
        self.assertEqual(child_graph['50']['inputs']['image'], ['43', 0])
        self.assertEqual(child_graph['10']['inputs']['sampler_name'], 'euler')
        self.assertEqual(child_graph['12']['inputs']['steps'], 8)
        self.assertEqual(child_graph['28']['class_type'], 'ComfyBridgeErosVSA')
        self.assertEqual(child_settings['characterReference'], saved['characterReference'])
        self.assertEqual(child_settings['characterReferenceOrigin'], dict(job=parent, role='characterReference'))
        from studio import replay
        self.assertTrue(replay(w.DB,w.ROOT,child)['inputs']['characterReference']['data'].startswith('data:image/png;base64,'))

    async def test_video_duration_trims_only_the_model_padding(self):
        s=copy.deepcopy(w.WF.defaults()['video'])
        s.update(frames=39,fps=12,exactFrames=True)
        for upload in (None,'ComfyBridge/source.png'):
            s['upload']=upload
            # 39 is on the model grid; 15 frames (1.25 seconds) requires 22 internally.
            s['frames']=39
            self.assertNotIn('51',w.WF.build('video',s,'ComfyBridge/test'))
            s['frames']=15
            graph=w.WF.build('video',s,'ComfyBridge/test')
            self.assertEqual(graph['6']['inputs']['length'],22)
            self.assertEqual(graph['51']['inputs'],dict(image=['14',0],batch_index=0,length=15))
            self.assertEqual(graph['15']['inputs']['images'],['51',0])
            s['frames']=1
            self.assertEqual(w.WF.build('video',s,'ComfyBridge/test')['51']['inputs']['length'],1)

    def test_sound_uses_joint_latent_and_native_frame_clock(self):
        s=w.WF.defaults()['video']
        s.update(frames=15, exactFrames=True, fps=12)
        for model in (s['model'],w.EROS_BETA7):
            s['model']=model
            for upload, ext in ((None,None),('image.png',None),(None,{'id':'source'})):
                s.update(sound=True,upload=upload,extension=ext)
                graph=w.WF.build('video',s,'ComfyBridge/'+str(uuid.uuid4()))
                self.assertEqual(graph['53']['inputs']['samples'],['13',0])
                self.assertEqual(graph['54']['inputs']['duration'],15/24)
                self.assertEqual(graph['54']['inputs']['start_index'],(5 if ext else 0)/24)
                self.assertEqual(graph['15']['inputs']['audio'],['54',0])
                self.assertEqual(graph['15']['inputs']['fps'],24)
                s['sound']=False
                graph=w.WF.build('video',s,'ComfyBridge/'+str(uuid.uuid4()))
                self.assertNotIn('audio',graph['15']['inputs'])
                self.assertNotIn('53',graph)
                self.assertEqual(graph['15']['inputs']['fps'],12)

    def test_extension_sound_at_cut_and_silent_export(self):
        import av
        import numpy as np
        e=w.extension
        folder=Path(TEMP.name)
        def tone(path,freq=None):
            args=['-f','lavfi','-i','color=c=red:s=64x96:r=24']
            if freq:args+=['-f','lavfi','-i',f'sine=frequency={freq}:sample_rate=32000','-c:a','aac']
            e.ffmpeg(*args,'-t','1','-threads','1','-c:v','libx264',path)
        for source_audio in (True,False):
            src=folder/'src.mp4'
            tone(src,440 if source_audio else None)
            # Source playback is 12 FPS. The new second starts as 24 native frames.
            if source_audio: e.finish_sound(src,12)
            else:
                e.ffmpeg('-f','lavfi','-i','color=c=blue:s=64x96:r=12','-t','2','-c:v','libx264',src)
            info=e.describe(src,'src')
            for sound in (True,False):
                dest=folder/'tail.mp4'
                tone(dest,880 if sound else None)
                e.join(src,dest,info,24,folder/'thumb.jpg',lambda:False,sound)
                before=dest.read_bytes()
                e.join(src,dest,info,24,folder/'thumb.jpg',lambda:False,sound)
                self.assertEqual(dest.read_bytes(),before)
                with av.open(str(dest)) as c:
                    self.assertEqual(c.streams.video[0].frames,48)
                    self.assertEqual(c.streams.video[0].average_rate,12)
                    self.assertEqual(bool(c.streams.audio),sound)
                    if not sound:continue
                    a=c.streams.audio[0]
                    self.assertAlmostEqual(float(a.duration*a.time_base),4,places=2)
                    pcm=np.concatenate([f.to_ndarray()[0] for f in c.decode(a)])
                    rate=a.codec_context.sample_rate
                    for second,freq in ((1,440 if source_audio else 0),(3,880)):
                        block=pcm[second*rate:(second+1)*rate]
                        if freq:self.assertAlmostEqual(np.argmax(abs(np.fft.rfft(block))),freq,delta=3)
                        else:self.assertLess(np.max(np.abs(block[:-rate//20])),.001)  # avoid AAC pre-echo at the cut

    def test_negative_video_text_only_changes_guidance_and_keeps_visual_references(self):
        s=w.WF.defaults()['video']
        prefix='ComfyBridge/'+str(uuid.uuid4())
        for model in (s['model'],w.EROS_BETA7):
            s['model']=model
            for upload,extension in ((None,None),('input.png',None),(None,{'id':'source'})):
                s.update(upload=upload,extension=extension)
                s.pop('negative',None)
                original=w.WF.build('video',s,prefix)
                s['negative']=' \n '
                self.assertEqual(original,w.WF.build('video',s,prefix))
                s['negative']='  unwanted reflections  '
                g=w.WF.build('video',s,prefix)
                cond=g['6']['inputs']
                self.assertEqual(g['55']['inputs'],dict(cond,prompt='unwanted reflections'))
                self.assertEqual(g['9']['class_type'],'CFGGuider')
                self.assertEqual(g['9']['inputs'],dict(model=original['9']['inputs']['model'],
                    positive=['50' if extension else '6',0],negative=['56' if extension else '55',0],cfg=2.0))
                if extension:self.assertEqual(g['56']['inputs'],dict(g['50']['inputs'],positive=['55',0]))
                self.assertEqual(g['13']['inputs'],original['13']['inputs'])

    async def test_eros_recipe_selects_weights_and_removes_only_stock_turbo(self):
        video=copy.deepcopy(w.WF.defaults()['video'])
        base=w.WF.build('video',video,'ComfyBridge/test')
        stock=video['loras'][0]['name']
        video.update(model=w.EROS_BETA7,steps=8)
        video['loras'].append(dict(name='user-extra',strength=.12))
        graph=w.WF.build('video',video,'ComfyBridge/test')
        self.assertEqual(graph['5']['inputs']['unet_name'],w.EROS_BETA7)
        self.assertEqual(graph['3'],base['3']);self.assertEqual(graph['4'],base['4'])
        adapters=[n['inputs'] for n in graph.values() if n['class_type']=='LoraLoaderModelOnly']
        self.assertEqual([(l['lora_name'],l['strength_model']) for l in adapters],[('user-extra',.12)])
        self.assertEqual(graph['27']['inputs']['shift_video'],12)
        self.assertEqual(graph['27']['inputs']['shift_audio'],3)
        self.assertEqual(graph['28']['class_type'],'ComfyBridgeErosVSA')
        self.assertEqual(graph['28']['inputs'],dict(model=['27',0],min_tokens=12288))
        self.assertEqual(graph['9']['inputs']['model'],['28',0])
        self.assertEqual(graph['12']['inputs']['model'],['28',0])
        self.assertEqual(graph['12']['inputs']['steps'],8)
        self.assertEqual(base['100']['inputs']['lora_name'],stock)
        self.assertNotIn('28',base)

    async def test_empty_comfy_control_response(self):
        app=web.Application()
        async def empty(request):return web.Response(status=200)
        app.router.add_post('/queue',empty)
        server=TestServer(app);await server.start_server()
        previous_url,previous_session=w.COMFY,w.SESSION
        try:
            w.COMFY=str(server.make_url('')).rstrip('/')
            async with ClientSession() as session:
                w.SESSION=session
                self.assertEqual(await self.original('/queue',{'delete':['our-job']}),{})
        finally:
            w.COMFY,w.SESSION=previous_url,previous_session
            await server.close()


if __name__=='__main__':
    try:unittest.main(verbosity=2)
    finally:
        w.DB.close();logging.shutdown();TEMP.cleanup()
