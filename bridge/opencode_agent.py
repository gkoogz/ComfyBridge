"""Narrow OpenCode 2.x client. Credentials and model configuration never cross the bridge."""
import asyncio
import base64
import collections
import json
import os
import re
import subprocess
import time
import uuid
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import aiohttp
from queue_progress import LIVE_JOBS, paused

PAUSE_STEER = 'Halt your task, nondestructively if you need a few moments. User might resume soon.'

SERVICE = Path.home()/'.local/state/opencode/service.json'
LOCAL = Path(os.getenv('LOCALAPPDATA', Path.home()))
INKLING = LOCAL/'OpenCode-Inkling'
NATIVE = '00000000-0000-4000-8000-000000000001'
WAIT = (aiohttp.ClientError, OSError, asyncio.TimeoutError)
GATE = 'comfybridge-gpu-gate'


def pick(obj, *keys):
    return {k: obj[k] for k in keys if k in obj}


def ident(value, prefix=''):
    if not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,120}', value) or not value.startswith(prefix):
        raise ValueError('Invalid OpenCode identifier.')
    return value


def page_rows(page):
    rows = page.get('data') if isinstance(page, dict) else None
    if not isinstance(rows, list):
        raise ConnectionError('OpenCode is still initializing.')
    return rows


def session_info(s):
    info = pick(s, 'id', 'title', 'time', 'agent', 'parentID', 'outcome')
    info['directory'] = (s.get('location') or {}).get('directory', '')
    info['model'] = pick(s.get('model') or {}, 'providerID', 'id', 'variant')
    return info


def public_message(m):
    # Native system and synthetic messages carry internal setup (including
    # resumed-run instructions). Never serialize them into a client response.
    if m.get('type') not in ('user', 'assistant', 'compaction', 'idle'):
        return None
    out = pick(m, 'id', 'type', 'time', 'text', 'outcome', 'finish')
    out['parts'] = []
    for item in (m.get('content') or []):
        if item['type'] == 'text':
            out['parts'].append(dict(type='text', text=item['text']))
        elif item['type'] == 'tool':
            state = item.get('state') or {}
            content = state.get('content') or []
            lines = [c.get('text', '') for c in content if isinstance(c, dict) and c.get('type') == 'text']
            out['parts'].append(dict(type='tool', name=item['name'], status=state.get('status'),
                                     input=json.dumps(state.get('input', {}), ensure_ascii=False)[:6000],
                                     output=('\n'.join(lines) or str(state.get('error', '')))[:12000]))
    if m.get('error'):
        out['error'] = str(m['error'].get('message', 'OpenCode encountered an error.') if isinstance(m['error'], dict) else m['error'])[:1200]
    if m['type'] == 'compaction':
        out['text'] = 'Context compacted'
    if m.get('files'):
        out['files'] = [f.get('filename') or f.get('mime') or 'Attachment' for f in m['files']]
    return out


def usage(messages, capacity):
    """Use the newest completed step for context, never the cumulative session bill."""
    tokens = duration = 0
    used = None
    in_turn = True
    for m in messages:  # newest first
        if m['type'] == 'user':
            in_turn = False
        t = m.get('tokens')
        if not t:
            continue
        output = t.get('output', 0) + t.get('reasoning', 0)
        if used is None:
            cache = t.get('cache') or {}
            used = t.get('input', 0) + output + cache.get('read', 0) + cache.get('write', 0)
        if not in_turn:
            break
        stamp = m['time']
        elapsed = (stamp.get('streamed') or stamp.get('completed') or 0) - stamp['created']
        if elapsed > 0:
            tokens += output
            duration += elapsed
    return dict(used=used or 0, limit=capacity, rate=round(tokens*1000/duration, 1) if duration else 0)


class Service:
    def __init__(self, http, path=SERVICE):
        self.http, self.path = http, path
        self.models = {}
        self.default = {}
        self.until = 0
        self.rates = {}
        self.started = 0
        self.parents = {}
        self.timings = {}
        self.live_inputs = {}
        self.turn_starts = {}
        self.schedules = None
        self.run_targets = set()
        self.schedule_until = 0

    def endpoint(self):
        try:
            s = json.loads(self.path.read_text(encoding='utf-8-sig'))
            url = urlsplit(s['url'])
            if (url.scheme != 'http' or url.hostname not in ('127.0.0.1', 'localhost', '::1')
                    or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment
                    or not url.port or not s.get('password')):
                raise ValueError()
            key = base64.b64encode(('opencode:'+s['password']).encode()).decode()
            return s['url'].rstrip('/')+'/api/', {'Authorization': 'Basic '+key}
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise ConnectionError('Start OpenCode on the PC to connect Agent.') from error

    async def call(self, route, body=None, method=None, page=False):
        base, headers = self.endpoint()
        async with self.http.request(method or ('GET' if body is None else 'POST'), base+route,
                                     json=body, headers=headers, allow_redirects=False,
                                     timeout=aiohttp.ClientTimeout(total=15)) as r:
            if r.status >= 500 or r.status == 429:
                raise ConnectionError('OpenCode is temporarily unavailable.')
            if not 200 <= r.status < 300:
                raise ValueError('OpenCode could not find this item.' if r.status == 404
                                 else f'OpenCode rejected this request (HTTP {r.status}).')
            raw = await r.read()
            value = json.loads(raw) if raw else {}
            result = value if page or not isinstance(value, dict) else value.get('data', value)
            if body is None and method in (None, 'GET') and (not raw or result is None):
                raise ConnectionError('OpenCode is still initializing.')
            return result

    async def connect(self):
        try:
            return await self.call('session/active')
        except WAIT:
            cli = LOCAL/'Programs/ai.opencode.desktop/resources/opencode-cli.exe'
            if not cli.is_file() or time.monotonic() - self.started < 30:
                raise ConnectionError('Open the OpenCode desktop app on the PC, then retry.')
            self.started = time.monotonic()
            try:
                await asyncio.to_thread(subprocess.run, [str(cli), 'service', 'start'], timeout=20,
                                        capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
            except subprocess.TimeoutExpired as exc:
                raise ConnectionError('OpenCode is still starting on the PC.') from exc
            return await self.call('session/active')

    async def root(self, sid):
        members = []
        while sid not in self.parents:
            if sid in members or len(members) > 40:
                raise ValueError('Invalid OpenCode session tree.')
            members.append(sid)
            parent = (await self.call('session/'+ident(sid, 'ses'))).get('parentID')
            if not parent:
                break
            sid = parent
        root = self.parents.get(sid, sid)
        if len(self.parents) > 2048:
            self.parents.clear()
        self.parents.update(dict.fromkeys(members, root))
        return root

    async def running(self, root, active=None):
        if active is None:
            active = await self.call('session/active')
        if root in active:
            return True
        for sid in active:
            if await self.root(sid) == root:
                return True
        bg = await self.call('experimental/job?status=running&descendants=true&sessionID='+root)
        if not isinstance(bg, list):
            raise ConnectionError('Waiting for OpenCode job status.')
        return bool(bg)

    async def events(self):
        """Only a single local event subscription. Retain counts, never raw reasoning."""
        while True:
            try:
                base, headers = self.endpoint()
                async with self.http.get(base+'event', headers=headers, allow_redirects=False,
                                         timeout=aiohttp.ClientTimeout(total=None, sock_connect=4, sock_read=55)) as r:
                    r.raise_for_status()
                    async for line in r.content:
                        if not line.startswith(b'data:'):
                            continue
                        event = json.loads(line[5:])
                        data = event.get('data', {})
                        sid = data.get('sessionID')
                        kind = event.get('type', '')
                        if not sid:
                            continue
                        self.track_tool(sid,kind,data)
                        if kind == 'session.execution.started':
                            self.rates.pop(sid, None)
                            self.turn_starts.pop(sid, None)
                            if len(self.turn_starts)>=128:
                                self.turn_starts.pop(next(iter(self.turn_starts)))
                            self.turn_starts[sid] = int(time.time()*1000)
                            self.timings.pop(sid, None)
                        if kind in ('session.text.delta', 'session.reasoning.delta', 'session.tool.input.delta', 'session.compaction.delta'):
                            if len(self.rates) > 128:
                                self.rates.pop(next(iter(self.rates)))
                            samples = self.rates.setdefault(sid, collections.deque(maxlen=4096))
                            samples.append((time.monotonic(), len(data.get('delta', ''))))
                            if len(self.timings)>128:
                                self.timings.pop(next(iter(self.timings)))
                            self.timings[sid] = (time.monotonic(), kind)
            except (*WAIT, ValueError, KeyError, AttributeError):
                pass
            await asyncio.sleep(5)

    def track_tool(self, sid, kind, data):
        # Only active tool arguments, never hidden reasoning or a disk trace.
        if kind.startswith('session.execution.'):
            self.live_inputs.pop(sid, None)
        elif kind=='session.tool.input.started':
            if len(self.live_inputs)>=32:
                self.live_inputs.pop(next(iter(self.live_inputs)))
            self.live_inputs[sid] = dict(mid=data['assistantMessageID'], id=data['id'],
                                         name=data['name'], text='')
        elif (tool := self.live_inputs.get(sid)) and tool['id']==data.get('id'):
            if kind=='session.tool.input.delta':
                tool['text'] = (tool['text']+data['delta'])[-12000:]
            elif kind in ('session.tool.called','session.tool.success','session.tool.failed'):
                self.live_inputs.pop(sid, None)

    def speed(self, sid):
        now = time.monotonic()
        samples = self.rates.get(sid)
        if not samples:
            return 0
        age = min(10, max(1, now-samples[0][0]))
        return round(sum(n for when, n in samples if when > now-10) / 4 / age, 1)

    async def catalogue(self):
        if time.monotonic() >= self.until:
            models, agents, plugins, default = await asyncio.gather(
                self.call('model'), self.call('agent'), self.call('plugin'), self.call('model/default'))
            self.default = pick(default, 'providerID', 'id')
            self.models = {(m['providerID'], m['id']): dict(id=m['id'], providerID=m['providerID'],
                           name=m.get('name', m['id']), limit=m.get('limit', {}).get('context', 0))
                           for m in models if m.get('enabled') and m.get('type', 'chat') == 'chat'}
            self.agents = [pick(a, 'name', 'id') for a in agents if not a.get('hidden') and a.get('mode') != 'subagent']
            self.plugins = [p['id'] for p in plugins if p.get('state', {}).get('status') == 'active']
            self.until = time.monotonic()+60
        return dict(models=list(self.models.values()), agents=self.agents, gated=GATE in self.plugins,
                    meter='@gkoogz/improved-meter' in self.plugins, queue='opencode-inkling-queue' in self.plugins)

    def remember_schedules(self, items):
        self.schedules = [a['sessionID'] for a in items if a.get('sessionID')]
        self.run_targets = set()
        for a in items:
            agent = ((a.get('action') or {}).get('to') or {}).get('subagent')
            if isinstance(agent, str) and agent and a.get('sessionID') and a.get('name'):
                self.run_targets.add((a['sessionID'], agent, a['name']))

    async def schedules_for_list(self):
        if time.monotonic() >= self.schedule_until:
            self.schedule_until = time.monotonic()+30
            try:
                items = await self.call('experimental/automation')
                self.remember_schedules(items)
            except (*WAIT, ValueError):
                pass
        return self.schedules or []

    async def sessions(self, body):
        query = dict(limit=50, archived='true' if body.get('archived') else 'false')
        if body.get('search'):
            query['search'] = str(body['search'])[:180]
        if body.get('cursor'):
            query = dict(cursor=str(body['cursor'])[:8192], limit=50)
        route = 'session?'+urlencode(query)
        if body.get('brief'):
            try:
                listing = await self.call(route, page=True)
            except WAIT:
                await self.connect()
                listing = await self.call(route, page=True)
            extra = dict(brief=True)
        else:
            active = await self.connect()
            listing, catalog, scheduled = await asyncio.gather(self.call(route, page=True),
                                                               self.catalogue(), self.schedules_for_list())
            extra = dict(active=list(active), scheduled=scheduled, defaultModel=self.default, **catalog)
        # Include scheduled child runs without listing ordinary tool sessions.
        # Keep the native cursor even when most of a page was filtered out.
        for page_index in range(4):
            rows = page_rows(listing)
            sessions = []
            for row in rows:
                if not row.get('parentID'):
                    sessions.append(session_info(row))
                elif (row['parentID'], row.get('agent'), row.get('title')) in self.run_targets:
                    sessions.append(dict(session_info(row), scheduledRun=True))
            cursor = (listing.get('cursor') or {}).get('next') if len(rows) == 50 else None
            if sessions or not cursor or body.get('brief') or page_index == 3:
                break
            listing = await self.call('session?'+urlencode(dict(cursor=cursor, limit=50)), page=True)
        return dict(sessions=sessions, home=str(Path.home()), cursor=cursor, **extra)

    async def view(self, sid, body):
        path = 'session/'+sid
        cursor = str(body.get('cursor') or '')[:8192]
        query = dict(limit=32)
        if cursor:
            query['cursor'] = cursor
        result = await self.call(path+'/message?'+urlencode(query), page=True)
        rows = page_rows(result)
        previous = (result.get('cursor') or {}).get('next') if len(rows)==query['limit'] else None
        public = dict(messages=[item for m in reversed(rows) if (item := public_message(m))], cursor=previous)
        if cursor:
            return public
        s, active, inbox, permissions, forms = await asyncio.gather(
            self.call(path), self.call('session/active'), self.call(path+'/inbox'),
            self.call(path+'/permission'), self.call(path+'/form'))
        # Session discovery fills the shared catalogue separately from transcript reads.
        model = s.get('model') or self.default
        if not s.get('model'):
            s['model'] = model
        limit = self.models.get((model.get('providerID'), model.get('id')), {}).get('limit', 0)
        stats = usage(rows, limit)
        turn = []
        for message in rows:
            turn.append(message)
            if message['type']=='user':
                break
        times = [m['time'] for m in reversed(turn) if m['type']=='assistant']
        start = turn[-1]['time']['created'] if turn else None
        end = (rows[0]['time'].get('completed') or rows[0]['time']['created']) if rows else None
        first = next((t.get('firstToken') for t in times if t.get('firstToken')), None)
        stats.update(turnRate=stats['rate'], started=start, ended=end, now=int(time.time()*1000),
                     ttft=max(0,first-times[0]['created']) if first and times else None,
                     cost=sum(m.get('cost') or 0 for m in turn),
                     output=sum((m.get('tokens') or {}).get('output',0) for m in turn),
                     steps=len(times), partial=bool(turn and turn[-1]['type']!='user'))
        if sid in active:
            # The user message eventually falls off the 32-message page.
            if start and not stats['partial'] and sid not in self.turn_starts:
                if len(self.turn_starts)>=128:
                    self.turn_starts.pop(next(iter(self.turn_starts)))
                self.turn_starts[sid] = start
            stats['started'] = self.turn_starts.get(sid, start)
            if live := self.live_inputs.get(sid):
                for m in public['messages']:
                    if m['id']==live['mid']:
                        parts=m['parts']
                        if parts and parts[-1].get('name')==live['name'] and parts[-1].get('status')=='pending':
                            parts.pop()
                        parts.append(dict(type='tool',name=live['name'],input=live['text'],output='',status='writing'))
                        break
            event, kind = self.timings.get(sid, (0,''))
            tool = next((p['name'] for m in turn for p in (m.get('content') or [])
                         if p['type']=='tool' and (p.get('state') or {}).get('status') in ('pending','running')), None)
            phase = ('Awaiting approval' if permissions else 'Awaiting answer' if forms else
                     'Running '+tool if tool else 'Compacting' if rows and rows[0]['type']=='compaction' else
                     'Writing '+live['name'] if live else
                     'Waiting for model' if time.monotonic()-event>3 else
                     'Thinking' if 'reasoning' in kind else 'Generating')
            stats.update(rate=self.speed(sid), live=True, phase=phase)
        else:
            self.live_inputs.pop(sid, None)
        public.update(session=session_info(s), busy=sid in active, stats=stats,
                      inbox=[dict(id=i['id'], text=i.get('payload', {}).get('text', '')) for i in inbox if i['type']=='user'],
                      permissions=[pick(p, 'id', 'action', 'resources', 'message') for p in permissions],
                      forms=[pick(f, 'id', 'title', 'fields') for f in forms])
        return public

    async def action(self, action, body):
        if action == 'sessions':
            # The active-session endpoint can be up before the catalogue and
            # plugins finish initializing. Retry this read only, never a send.
            try:
                return await self.sessions(body)
            except (*WAIT, ValueError, KeyError):
                await asyncio.sleep(.8)
                return await self.sessions(body)
        if action == 'new':
            directory = Path(str(body.get('directory') or Path.home()))
            if not directory.is_absolute() or str(directory).startswith('\\\\') or not directory.is_dir():
                raise ValueError('Choose an existing local folder on the PC.')
            sid = 'ses_'+uuid.UUID(body['id']).hex
            fields = dict(id=sid, location=dict(directory=str(directory)))
            if body.get('agent'):
                fields['agent'] = ident(body['agent'])
            return session_info(await self.call('session', fields))
        automation = 'experimental/automation'
        if action == 'automations':
            items = await self.call(automation)
            self.remember_schedules(items)
            return dict(items=[dict(**pick(a, 'id', 'sessionID', 'name', 'status', 'nextDueAt', 'trigger', 'runCount'),
                                    prompt=a['action'].get('prompt', '')) for a in items])
        if action in ('pause', 'resume'):
            await self.call(automation+'/'+ident(body['id'])+'/'+action, {})
            return dict(ok=True)
        sid = ident(body['session'], 'ses')
        path = 'session/'+sid
        if action == 'view':
            return await self.view(sid, body)
        if action == 'schedule':
            self.schedule_until = 0
            kind = body['kind']
            if kind not in ('cron', 'at', 'every'):
                raise ValueError('Invalid schedule.')
            trigger = {'type': kind, kind: str(body['when'])[:100]}
            await self.call(automation, dict(sessionID=sid, name=str(body['name'])[:140], trigger=trigger,
                            action=dict(type='prompt', prompt=str(body['text'])[:40000], to=dict(session=sid))))
        elif action in ('archive', 'rename'):
            value = dict(archived=bool(body['archived'])) if action == 'archive' else dict(title=str(body['title'])[:220])
            await self.call(path, value, 'PATCH')
        elif action == 'permission':
            if body['decision'] not in ('once', 'reject'):
                raise ValueError('Choose a permission response.')
            await self.call(path+'/permission/'+ident(body['id'])+'/reply', dict(decision=body['decision']))
        elif action == 'form':
            await self.call(path+'/form/'+ident(body['id'])+'/reply', dict(answer=body['answer']))
        elif action == 'agent':
            await self.call(path+'/agent', dict(agent=ident(body['agent'])))
        elif action == 'model':
            await self.catalogue()
            key = (body['providerID'], body['id'])
            if key not in self.models:
                raise ValueError('Select a configured model.')
            await self.call(path+'/model', dict(model=pick(body, 'providerID', 'id')))
        else:
            raise ValueError('Unknown Agent action.')
        return dict(ok=True)


async def unload_inkling(http, root=INKLING):
    """Use only this PC's configured router. Never terminate llama.cpp by process name."""
    key = root/'api-key.txt'
    if not key.is_file() or not (root/'inkling.ini').is_file():
        return True
    headers = {'Authorization': 'Bearer '+key.read_text(encoding='utf-8-sig').strip()}
    base = 'http://127.0.0.1:18770/models'
    options = dict(headers=headers, allow_redirects=False, timeout=aiohttp.ClientTimeout(total=10))
    try:
        async with http.get(base, **options) as r:
            if r.status != 200:
                return False
            data = (await r.json())['data']
    except aiohttp.ClientConnectorError:
        # A crashed router may have left a model child behind.
        import psutil
        for proc in psutil.process_iter(['name', 'cmdline']):
            if (proc.info['name'] or '').lower() == 'llama-server.exe' and any(
                    'inkling' in arg.lower() for arg in proc.info['cmdline'] or []):
                return False
        return True
    loaded = [m for m in data if m['id'].startswith('inkling-') and m['status']['value'] != 'unloaded']
    for model in loaded:
        if model['status']['value'] in ('loaded', 'sleeping', 'running'):
            async with http.post(base+'/unload', json=dict(model=model['id']), **options) as r:
                await r.read()
    return not loaded


class AgentQueue:
    """A job is one bridge turn or a native execution family. Only run_jobs grants admission."""
    def __init__(self, db, service, data):
        self.db, self.service, self.data = db, service, data
        self.grant = None
        self.admitted = set()
        self.tickets = {}
        self.waiting = {}
        self.recovered_job = None
        self.recovered = False
        self.queue_state = INKLING/'Queue/state.json'

    def native_state(self):
        try:
            state = json.loads(self.queue_state.read_text(encoding='utf-8-sig'))
            return state if isinstance(state, dict) else {}
        except (OSError, ValueError):
            return {}

    def live(self):
        return [dict(row) for row in self.db.execute(
            f"SELECT * FROM jobs WHERE kind='agent' AND {LIVE_JOBS} ORDER BY rowid")]

    def status(self, job):
        return self.db.execute('SELECT status FROM jobs WHERE id=?', (job,)).fetchone()[0]

    def set(self, job, **values):
        with self.db:
            self.db.execute('UPDATE jobs SET '+','.join(key+'=?' for key in values)+' WHERE id=?',
                            (*values.values(), job))

    def insert(self, job, settings, owner):
        with self.db:
            self.db.execute("""INSERT INTO jobs(id,batch,kind,settings,status,created,ordinal,total,owner,current_node)
                VALUES(?,?,'agent',?,'pending',?,1,1,?,'Waiting for Agent')""",
                (job, job, json.dumps(settings), time.time(), owner))

    async def submit(self, body, device):
        job = str(uuid.UUID(body['id']))
        sid = ident(body['session'], 'ses')
        text = body.get('text')
        if not isinstance(text, str) or not text.strip() or len(text) > 120000:
            raise ValueError('Send a message of up to 120,000 characters.')
        existing = self.db.execute('SELECT owner,kind,settings FROM jobs WHERE id=?', (job,)).fetchone()
        if existing:
            prior = json.loads(existing['settings'])
            if (existing['owner'] != device or existing['kind'] != 'agent' or prior.get('session') != sid
                    or prior.get('digest') != digest(text)):
                raise ValueError('This request ID has already been used.')
        else:
            root = await self.service.root(sid)
            if self.db.execute('SELECT 1 FROM jobs WHERE id=?', (job,)).fetchone():
                return await self.submit(body, device)
            if self.db.execute(f'SELECT COUNT(*) FROM jobs WHERE {LIVE_JOBS}').fetchone()[0] >= 64:
                raise ValueError('The PC queue is full.')
            self.insert(job, dict(session=sid, root=root, text=text, digest=digest(text),
                                  message='msg_'+uuid.UUID(job).hex), device)
        return dict(id=job, batch=job, status=self.status(job))

    def native(self, root, sid=None):
        """Reuse a dispatched turn, never consume a future unsent follow-up."""
        for row in self.live():
            s = json.loads(row['settings'])
            if s['root'] == root and (s.get('native') or row['status'] != 'pending'):
                return row['id']
        job = str(uuid.uuid4())
        self.insert(job, dict(root=root, session=sid or root, native=True), NATIVE)
        return job

    async def admit(self, body):
        import secrets
        key = self.data/'opencode-gate.key'
        if not key.is_file() or not secrets.compare_digest(str(body.get('key', '')), key.read_text().strip()):
            raise PermissionError()
        ticket = ident(body['ticket'])
        sid = ident(body['session'], 'ses')
        root = await self.service.root(sid)
        job = self.tickets.get(ticket)
        if not job:
            job = self.native(root)
            self.tickets[ticket] = job
            if len(self.tickets) > 4096:
                self.tickets.pop(next(iter(self.tickets)))
        state = self.status(job)
        if state in ('cancelled', 'cancelling', 'error', 'complete'):
            return dict(decision='stop')
        self.waiting[job] = time.monotonic()
        if job == self.grant:
            self.admitted.add(job)
            self.waiting.pop(job, None)
            return dict(decision='run')
        return dict(decision='wait')

    def choose(self, first):
        if first['kind'] != 'agent' or paused(self.db):
            return first  # Never grant a waiting native family ahead of a paused queue.
        # The native queue may already own the next family. Never wait for a
        # second session that is itself blocked behind the first native hook.
        if self.recovered_job and first['status'] == 'pending':
            previous = next((r for r in self.live() if r['id'] == self.recovered_job), None)
            if previous:
                first = previous
            else:
                self.recovered_job = None
        if first['id'] in self.admitted or first['status'] == 'cancelling':
            return first
        rows = self.live()
        for row in rows:
            if row['id'] in self.admitted:
                return row
        for row in rows:
            if time.monotonic()-self.waiting.get(row['id'], -100) < 4:
                return row
        return first

    async def mirror(self):
        """Show sessions waiting inside Inkling's own queue, including native mobile."""
        while True:
            await asyncio.sleep(1)
            try:
                ids = self.native_state().get('waiting', [])
                if ids:
                    active = await self.service.call('session/active')
                    for root in ids:
                        if root in active:
                            self.native(ident(root, 'ses'))
            except (*WAIT, ValueError, TypeError, KeyError):
                continue

    async def recover(self):
        """Reattach to sessions already executing when the bridge was off."""
        if self.recovered or not self.service.path.exists() or not (self.data/'opencode-gate.key').exists():
            self.recovered = True
            return
        try:
            active = await self.service.call('session/active')
            owner = self.native_state().get('owner')
            for sid in active:
                root = await self.service.root(sid)
                job = self.native(root)
                if self.status(job) == 'pending':
                    self.set(job, current_node='Reconnecting to OpenCode')
                # A fresh gate request identifies the actual native owner when
                # several sessions were active at restart. Restore a single
                # previously admitted owner preferentially until that arrives.
                if root == owner:
                    self.admitted.add(job)
                    self.recovered_job = job
                elif self.recovered_job is None:
                    self.recovered_job = job
            self.recovered = True
        except aiohttp.ClientConnectorError:
            self.recovered = True

    async def cancel(self, job):
        row = self.db.execute("SELECT * FROM jobs WHERE id=? AND kind='agent'", (job,)).fetchone()
        if not row:
            return
        s = json.loads(row['settings'])
        if row['status'] in ('complete', 'error') or (row['status']=='cancelled' and not s.get('native') and 'text' not in s):
            return
        if not s.get('native') and row['status'] in ('pending', 'cancelled'):
            s.pop('text', None)
            self.set(job, status='cancelled', settings=json.dumps(s))
            return
        if row['status'] != 'cancelling':
            self.set(job, status='cancelling', current_node='Stopping Agent')
        # A queued follow-up may not have been delivered yet. Remove just that
        # inbox item instead of interrupting an unrelated active turn.
        if s.get('message'):
            inbox = await self.service.call('session/'+s['session']+'/inbox')
            if any(item['id'] == s['message'] for item in inbox):
                await self.service.call('session/'+s['session']+'/inbox/'+s['message'], method='DELETE')
                s.pop('text', None)
                self.set(job, status='cancelled', settings=json.dumps(s))
                return
        active = await self.service.call('session/active')
        for sid in list(active):
            if await self.service.root(sid) == s['root']:
                await self.service.call('session/'+sid+'/interrupt', {})
        if job != self.grant and not await self.service.running(s['root']):
            s.pop('text', None)
            self.set(job, status='cancelled', settings=json.dumps(s))
            self.waiting.pop(job, None)
            self.admitted.discard(job)

    async def steer_pause(self, job, session, root):
        """Leave the current grant intact so the agent can finish safe cleanup."""
        def request():
            return self.db.execute("""SELECT message FROM queue_control WHERE paused=1
                AND target=? AND steering='requested'""", (job,)).fetchone()
        pending = request()
        if not pending:
            return
        message = pending[0]
        try:
            active = await self.service.call('session/active')
            target = session if session in active else root if root in active else None
            if target is None:
                for child in active:
                    if await self.service.root(child) == root:
                        target = child
                        break
            if target is None:
                return  # A tool might still be running in the background.
            current = request()
            if not current or current[0] != message or self.status(job) != 'running':
                return
            await self.service.call('session/'+ident(target,'ses')+'/prompt',
                                    dict(id=message, text=PAUSE_STEER, delivery='steer'))
            result = 'sent'
        except WAIT:
            # Retry a lost acknowledgement with exactly the same OpenCode message ID.
            return
        except (ValueError, TypeError, KeyError):
            result = 'failed'
        with self.db:
            self.db.execute("UPDATE queue_control SET steering=? WHERE message=?", (result,message))

    async def run(self, row, release):
        job = row['id']
        s = json.loads(row['settings'])
        sid, root = s['session'], s['root']
        # A disconnected native service can also disappear after dispatch.
        # Reconnect before reconciling its existing message, never resend a
        # running turn just because the service restarted.
        if row['status'] in ('running', 'cancelling'):
            await self.service.connect()
        if self.status(job) == 'cancelling':
            await self.cancel(job)
            await asyncio.sleep(.4)
            return
        if self.status(job) == 'pending':
            self.set(job, current_node='Releasing renderer memory')
            if not await release():
                await asyncio.sleep(1)
                return
            if self.status(job) != 'pending' or paused(self.db):
                return
            self.set(job, status='submitting', current_node='Starting OpenCode')
        self.grant = job
        try:
            if self.status(job) == 'submitting':
                await self.service.connect()
                if self.status(job) != 'submitting':
                    return
                if not s.get('native'):
                    # OpenCode guarantees exactly-once insertion for this ID even
                    # across an ambiguous network response or worker restart.
                    await self.service.call('session/'+sid+'/prompt',
                                            dict(id=s['message'], text=s['text'], delivery='queue'))
                    s.pop('text', None)
                self.set(job, settings=json.dumps(s))
                if self.status(job) == 'submitting':
                    self.set(job, status='running', current_node='Agent working')
            quiet = None
            failures = 0
            while True:
                status = self.status(job)
                if status in ('cancelled', 'complete', 'error'):
                    return
                if status == 'cancelling':
                    await self.cancel(job)
                    if self.status(job) == 'cancelled':
                        return
                if self.choose(dict(row, status=status))['id'] != job:
                    return
                if status == 'running':
                    await self.steer_pause(job, sid, root)
                try:
                    busy = await self.service.running(root)
                    if not busy and s.get('message'):
                        inbox = await self.service.call('session/'+sid+'/inbox')
                        busy = any(item['id'] == s['message'] for item in inbox)
                except WAIT:
                    # A busy service may miss a poll. Keep the GPU grant and
                    # require fresh idle observations before releasing it.
                    quiet = None
                    failures += 1
                    if failures >= 3:
                        raise
                    await asyncio.sleep(.5*failures)
                    continue
                failures = 0
                if status=='running' and row['current_node']!='Agent working':
                    self.set(job, current_node='Agent working')
                    row = dict(row,current_node='Agent working')
                if busy:
                    quiet = None
                elif quiet is None:
                    quiet = time.monotonic()
                elif time.monotonic()-quiet >= 1.5:
                    result = await self.service.call('session/'+sid)
                    outcome = result.get('outcome')
                    final = ('cancelled' if status == 'cancelling' or outcome == 'interrupted' else
                             'error' if outcome == 'failed' else 'complete')
                    self.set(job, status=final, progress=1 if final=='complete' else 0,
                             current_node='Agent '+final, error='OpenCode failed. Open the session for details.' if final=='error' else '')
                    return
                await asyncio.sleep(.55)
        finally:
            self.grant = None
            if self.status(job) not in ('submitting','running','cancelling'):
                self.waiting.pop(job, None)
                self.admitted.discard(job)

    async def api(self, action, body, device):
        if action == 'admit':
            return await self.admit(body)
        if device == 'legacy':
            raise PermissionError()
        if action == 'send':
            if body.get('delivery')=='steer':
                sid = ident(body['session'],'ses')
                text = body.get('text')
                if not isinstance(text,str) or not text.strip() or len(text)>120000:
                    raise ValueError('Enter a steering message of up to 120,000 characters.')
                if sid not in await self.service.call('session/active'):
                    raise ValueError('This turn has ended. Send your message as a new turn.')
                msg = 'msg_'+uuid.UUID(body['id']).hex
                await self.service.call('session/'+sid+'/prompt',dict(id=msg,text=text,delivery='steer'))
                return dict(id=msg,status='steered')
            return await self.submit(body, device)
        if action == 'open':
            job = str(uuid.UUID(body['id']))
            row = self.db.execute("SELECT settings FROM jobs WHERE kind='agent' AND id=?", (job,)).fetchone()
            if not row:
                raise ValueError('Session no longer available.')
            return dict(session=json.loads(row[0])['session'])
        result = await self.service.action(action, body)
        if action in ('sessions', 'view'):
            result['jobs'] = []
            for row in self.live():
                s = json.loads(row['settings'])
                item = dict(id=row['id'], session=s['session'], status=row['status'],
                            mine=device == row['owner'], stage=row['current_node'])
                if action == 'view' and s['session'] == body['session'] and s.get('text'):
                    item['text'] = s['text']
                result['jobs'].append(item)
            result['queueCount'] = self.db.execute(f'SELECT count(*) FROM jobs WHERE {LIVE_JOBS}').fetchone()[0]
            if action=='view' and not body.get('cursor'):
                now = result['stats'].pop('now', None)
                revision = digest(json.dumps(result, ensure_ascii=False))
                if now:
                    result['stats']['now'] = now
                if body.get('revision') == revision:
                    return dict(unchanged=True)
                result['revision'] = revision
                # Send changed messages only. A rate tick should not retransmit
                # the previous 32 tool results. Stateless across worker restarts.
                known = body.get('known')
                versions = {m['id']:digest(json.dumps(m, ensure_ascii=False))[:20] for m in result['messages']}
                if isinstance(known, dict) and known.keys() & versions.keys():
                    result['messages'] = [m for m in result['messages']
                                          if known.get(m['id']) != versions[m['id']]]
                elif known:
                    # The head changed completely while disconnected. Reload this
                    # page and allow paging back through the intervening messages.
                    result['reset'] = True
                result['versions'] = versions
        return result


def digest(text):
    import hashlib
    return hashlib.sha256(text.encode()).hexdigest()
