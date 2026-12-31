import asyncio
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import AsyncMock
import uuid

from opencode_agent import AgentQueue, Service, public_message, usage, NATIVE
from queue_eta import QueueEta
from queue_progress import prepare, positions, set_paused, control, dispatchable
import studio
import link_opencode


class TestQueue(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.data = Path(folder.name)
        (self.data/'opencode-gate.key').write_text('fixture')
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE jobs(id TEXT PRIMARY KEY,batch,kind,settings,status,created,ordinal,total,owner,current_node,error,progress);
            CREATE TABLE media(id,job,archived,created);
        """)
        prepare(self.db)
        studio.prepare(self.db)
        self.service = Service(None, self.data/'service.json')
        self.service.call = AsyncMock(side_effect=self.call)
        self.service.connect = AsyncMock(return_value={})
        self.queue = AgentQueue(self.db, self.service, self.data)
        self.sid = 'ses_example'
        self.body = dict(session=self.sid, id=str(uuid.uuid4()), text='Review a paper airplane')
        self.active = {}
        self.deliveries = {}
        self.fail_once = False

    async def call(self, route, body=None, method=None, **kwargs):
        if route == 'session/active':
            return dict(self.active)
        if route.endswith('/inbox') or route.startswith('experimental/job'):
            return []
        if route.endswith('/interrupt'):
            self.active.clear()
            return {}
        if route.endswith('/prompt'):
            self.deliveries[body['id']] = body
            if self.fail_once:
                self.fail_once = False
                raise ConnectionError('lost acknowledgement')
            return {'id': body['id']}
        if route.startswith('session/'):
            return {'id':route.split('/')[1], 'outcome':'succeeded'}
        raise AssertionError(route)

    async def test_pause_agent_steers_once_and_never_replays(self):
        first=await self.queue.submit(self.body,'phone')
        self.active[self.sid]={}
        run=asyncio.create_task(self.queue.run(self.queue.live()[0],AsyncMock(return_value=True)))
        self.addCleanup(run.cancel)
        for _ in range(100):
            if self.queue.status(first['id'])=='running': break
            await asyncio.sleep(.01)
        second=await self.queue.submit(dict(self.body,id=str(uuid.uuid4()),text='Next task'),'phone')
        self.fail_once=True
        pause=set_paused(self.db,True,0,first['id'])
        self.assertEqual(pause['waiting'],1)
        self.assertEqual(set_paused(self.db,True,0),pause)
        for _ in range(100):
            if control(self.db)['steering']=='sent':break
            await asyncio.sleep(.03)
        self.assertEqual(control(self.db)['steering'],'sent')
        self.assertEqual(len(self.deliveries),2)
        steer=list(self.deliveries.values())[-1]
        self.assertEqual(steer['delivery'],'steer')
        self.assertEqual(steer['text'],'Halt your task, nondestructively if you need a few moments. User might resume soon.')
        self.assertEqual(self.queue.grant,first['id'])
        self.active.clear()
        await asyncio.wait_for(run,4)
        self.assertIsNone(dispatchable(self.db))
        self.assertEqual(self.queue.status(first['id']),'complete')
        self.assertEqual(json.loads(self.queue.live()[0]['settings'])['text'],'Next task')
        set_paused(self.db,False,1)
        self.assertEqual(dispatchable(self.db)['id'],second['id'])

    async def test_pause_while_releasing_renderer_keeps_agent_pending(self):
        await self.queue.submit(self.body,'phone')
        async def release():
            set_paused(self.db,True,0)
            return True
        await self.queue.run(self.queue.live()[0],release)
        self.assertEqual(self.queue.live()[0]['status'],'pending')
        self.assertIsNone(self.queue.grant)
        self.assertFalse(self.deliveries)
        self.assertIsNone(control(self.db)['steering'])

    async def test_one_receipt_across_devices_and_recovery(self):
        job = await self.queue.submit(self.body, 'phone')
        self.assertEqual(job, await self.queue.submit(self.body,'phone'))
        with self.assertRaises(ValueError):
            await self.queue.submit(self.body, 'other')
        with self.assertRaises(ValueError):
            await self.queue.submit({**self.body,'text':'other'}, 'phone')
        self.assertEqual(len(self.queue.live()), 1)
        self.assertEqual(QueueEta().snapshot(self.db, None, None), ({job['id']:None},None))
        self.assertEqual(positions(self.db)[job['id']], (1,1))
        self.fail_once = True
        with self.assertRaises(ConnectionError):
            await self.queue.run(self.queue.live()[0], AsyncMock(return_value=True))
        self.assertEqual(self.queue.status(job['id']), 'submitting')
        restarted = AgentQueue(self.db, self.service, self.data)
        await restarted.run(restarted.live()[0], AsyncMock(return_value=True))
        self.assertEqual(len(self.deliveries), 1)
        self.assertEqual(next(iter(self.deliveries.values()))['delivery'],'queue')
        self.assertEqual(restarted.status(job['id']), 'complete')
        self.assertNotIn(self.body['text'], self.db.execute('select settings from jobs').fetchone()[0])
        self.assertEqual(studio.history_rows(self.db)['jobs'][0]['kind'], 'agent')

    async def test_gate_behind_renderer_and_cancellation(self):
        self.db.execute("INSERT INTO jobs(id,kind,status,settings) VALUES('render','image','running','{}')")
        req=dict(key='fixture',session=self.sid,ticket='test')
        with self.assertRaises(PermissionError):
            await self.queue.admit({**req,'key':'wrong'})
        self.assertEqual((await self.queue.admit(req))['decision'],'wait')
        row=self.queue.live()[0]
        self.assertEqual(row['owner'],NATIVE)
        self.assertEqual(self.queue.choose(dict(id='render',kind='image',status='running'))['id'],'render')
        self.assertEqual(len(self.queue.live()),1)
        self.db.execute("UPDATE jobs SET status='complete' WHERE id='render'")
        self.active[self.sid]={}
        gate=asyncio.Event()
        async def release():
            await gate.wait()
            return True
        task=asyncio.create_task(self.queue.run(row,release))
        await asyncio.sleep(.02)
        self.assertEqual((await self.queue.admit(req))['decision'],'wait')
        gate.set()
        await asyncio.sleep(.05)
        self.assertEqual((await self.queue.admit(req))['decision'],'run')
        self.assertFalse(task.done())
        await self.queue.cancel(row['id'])
        await asyncio.wait_for(task,4)
        self.assertEqual(self.queue.status(row['id']),'cancelled')
        self.assertEqual((await self.queue.admit(req))['decision'],'stop')
        self.assertEqual(len(self.deliveries),0)

    async def test_waiting_turn_does_not_cancel_current_family(self):
        self.active[self.sid]={}
        native=self.queue.native(self.sid)
        queued=await self.queue.submit(self.body,'phone')
        await self.queue.cancel(queued['id'])
        self.assertIn(self.sid,self.active)
        self.assertEqual(self.queue.live()[0]['id'],native)
        self.assertEqual(self.queue.status(queued['id']),'cancelled')

    async def test_no_child_reentry_or_waiting_on_wrong_owner(self):
        first=await self.queue.submit(self.body,'phone')
        native=self.queue.native('ses_older')
        self.service.parents['ses_child']='ses_older'
        self.assertEqual((await self.queue.admit(dict(key='fixture',session='ses_child',ticket='t')))['decision'],'wait')
        self.assertEqual(self.queue.choose(self.queue.live()[0])['id'],native)
        self.assertEqual(len(self.queue.live()),2)
        self.assertEqual(self.queue.status(first['id']),'pending')

    async def test_recovery_keeps_native_owner_even_if_sessions_listed_out_of_order(self):
        self.active = {'ses_other':{}, self.sid:{}}
        self.queue.queue_state = self.data/'state.json'
        self.queue.queue_state.write_text(json.dumps(dict(owner=self.sid, waiting=['ses_other'])))
        self.service.path.touch()
        await self.queue.recover()
        first, second = self.queue.live()
        self.assertEqual(self.queue.choose(first)['id'], second['id'])
        self.assertEqual(json.loads(second['settings'])['root'], self.sid)
        self.assertFalse(self.deliveries)

    async def test_phone_receives_only_changed_messages(self):
        transcript = [dict(id='msg_1',type='user',text='Hello'),dict(id='msg_2',type='assistant',text='Good')]
        async def view(action, body):
            return dict(messages=list(transcript),stats={'rate':len(self.active)})
        self.service.action = view
        body = dict(session=self.sid)
        first = await self.queue.api('view',body,'phone')
        self.assertEqual(len(first['messages']),2)
        body.update(known=first['versions'],revision=first['revision'])
        self.assertEqual(await self.queue.api('view',body,'phone'),dict(unchanged=True))
        self.active[self.sid]={}
        self.assertEqual((await self.queue.api('view',body,'phone'))['messages'],[])
        transcript[1]['text']+=' morning'
        self.assertEqual((await self.queue.api('view',body,'phone'))['messages'],transcript[1:])
        transcript[:]=[dict(id='msg_35',type='user',text='New page')]
        reset=await self.queue.api('view',body,'phone')
        self.assertTrue(reset['reset'])
        self.assertEqual(reset['messages'],transcript)

    async def test_automation_runs_in_sessions_excludes_other_children(self):
        target = dict(sessionID=self.sid, name='Daily report', action=dict(to=dict(subagent='runner')))
        child = dict(id='ses_child', parentID=self.sid, agent='runner', title='Daily report')
        items = [child, dict(child, id='ses_scout', agent='scout'),
                 dict(child, id='ses_other', title='Helper'), dict(child, id='ses_unrelated', parentID='ses_else'),
                 dict(id=self.sid)]
        self.service.catalogue = AsyncMock(return_value={})
        async def route(path, **kwargs):
            if path == 'experimental/automation':
                return [target]
            self.assertNotIn('parentID=', path)
            self.assertIn('archived=false', path)
            return dict(data=items)
        self.service.call = AsyncMock(side_effect=route)
        for brief in (False, True):
            page = await self.service.sessions(dict(brief=brief))
            self.assertEqual([s['id'] for s in page['sessions']], ['ses_child', self.sid])
            self.assertTrue(page['sessions'][0]['scheduledRun'])
            self.assertNotIn('scheduledRun', page['sessions'][1])

    async def test_session_cursor_skips_hidden_children(self):
        hidden = [dict(parentID=self.sid, agent='helper')] * 50
        self.service.catalogue = AsyncMock(return_value={})
        self.service.schedules_for_list = AsyncMock(return_value=[])
        self.service.call = AsyncMock(side_effect=[
            dict(data=hidden, cursor=dict(next='abc')),
            dict(data=[dict(id=self.sid)]+hidden[:49], cursor=dict(next='def'))])
        result = await self.service.sessions(dict(archived=True, search='Daily'))
        self.assertEqual(result['sessions'][0]['id'], self.sid)
        self.assertEqual(result['cursor'], 'def')
        self.assertIn('archived=true', self.service.call.await_args_list[0].args[0])
        self.assertIn('cursor=abc', self.service.call.await_args_list[1].args[0])

    async def test_first_list_retries_null_page_without_catalogue(self):
        self.service.call = AsyncMock(side_effect=[{'data':None},{'data':[{'id':self.sid}]}])
        result = await self.service.action('sessions',{'brief':True})
        self.assertEqual([s['id'] for s in result['sessions']], [self.sid])
        self.assertTrue(all(c.args[0].startswith('session?') for c in self.service.call.await_args_list))

    def test_in_progress_tool_can_have_null_output(self):
        msg = public_message({'id':'m','type':'assistant','content':[
            {'type':'tool','name':'shell','state':{'status':'pending','content':None}}]})
        self.assertEqual(msg['parts'][0]['output'],'')
        self.assertEqual(public_message({'type':'assistant','content':None})['parts'],[])

    async def test_session_list_during_service_restart(self):
        result = {'sessions': []}
        self.service.sessions = AsyncMock(side_effect=[ValueError('starting'),result])
        self.assertEqual(await self.service.action('sessions',{}),result)
        self.assertEqual(self.service.sessions.await_count,2)

    async def test_steer_and_queue_are_distinct(self):
        body = dict(self.body, delivery='steer')
        with self.assertRaises(ValueError):
            await self.queue.api('send',body,'phone')
        self.active[self.sid]={}
        await self.queue.api('send',body,'phone')
        self.assertEqual(next(iter(self.deliveries.values()))['delivery'],'steer')
        self.assertFalse(self.queue.live())
        await self.queue.api('send',dict(self.body, id=str(uuid.uuid4()),delivery='queue'),'phone')
        self.assertEqual(len(self.queue.live()),1)
        self.assertEqual(len(self.deliveries),1)

    async def test_missed_status_does_not_release_grant(self):
        job=await self.queue.submit(self.body,'phone')
        self.queue.set(job['id'],status='running',current_node='Reconnecting to OpenCode')
        self.service.running=AsyncMock(side_effect=[ConnectionError(),True,False,False,False,False,False])
        task=asyncio.create_task(self.queue.run(self.queue.live()[0],AsyncMock()))
        await asyncio.sleep(.1)
        self.assertEqual(self.queue.grant,job['id'])
        await asyncio.sleep(.6)
        self.assertEqual(self.queue.live()[0]['current_node'],'Agent working')
        await asyncio.wait_for(task,5)
        self.assertEqual(self.queue.status(job['id']),'complete')

    def test_live_tool_input_is_scoped(self):
        d=dict(id='a',assistantMessageID='m',name='write',delta='test')
        for kind in ['input.started','input.delta']:
            self.service.track_tool(self.sid,'session.tool.'+kind,d)
        self.assertEqual(self.service.live_inputs[self.sid]['text'],'test')
        self.service.track_tool(self.sid,'session.tool.called',d)
        self.assertFalse(self.service.live_inputs)

    def test_security_and_usage(self):
        self.service.path.write_text(json.dumps(dict(url='http://outside.test:1234',password='fake')))
        with self.assertRaises(ConnectionError):
            self.service.endpoint()
        m=dict(id='a',type='assistant',tokens=dict(input=10,output=20,reasoning=1,cache=dict(read=100,write=5)),
               time=dict(created=1000,streamed=2000),content=[dict(type='reasoning',text='private'),dict(type='text',text='visible')])
        self.assertNotIn('private',str(public_message(m)))
        for kind in ('system', 'synthetic', 'unknown'):
            self.assertIsNone(public_message(dict(id='sys',type=kind,text='private')))
        self.assertEqual(usage([m,{'type':'user'},m],1000),dict(used=136,limit=1000,rate=21))
        self.assertEqual(usage([m,m],1000)['used'],136)

    def test_link_unlink_keep_native_plugins(self):
        config=self.data/'config.json'
        original={'model':'example','plugins':[{'package':'Existing','options':{'foo':42}}]}
        config.write_text(json.dumps(original))
        for action in ['--enable','--enable','--refresh']:
            link_opencode.install(self.data,config,action)
        self.assertEqual(len(json.loads(config.read_text())['plugins']),2)
        link_opencode.install(self.data,config,'--unlink')
        self.assertEqual(json.loads(config.read_text()),original)
        self.assertFalse((self.data/'opencode-gate.key').exists())
