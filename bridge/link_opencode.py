"""Explicit, reversible per-user installation of the OpenCode 2.x GPU admission hook."""
from pathlib import Path
import json
import os
import secrets
import shutil
import sys
import time


def replace(path, raw):
    tmp = path.with_name(path.name+'.new')
    tmp.write_bytes(raw)
    os.replace(tmp, path)


def install(data, config, action):
    folder = data/'opencode-gate'
    key = data/'opencode-gate.key'
    if action == '--refresh' and not key.exists():
        return
    if action == '--unlink':
        key.unlink(missing_ok=True)
    if action != '--unlink':
        folder.mkdir(parents=True, exist_ok=True)
        replace(folder/'package.json', json.dumps(dict(name='comfybridge-gpu-gate', version='1.0.0',
                private=True, type='module', exports={'./server':'./server.mjs'})).encode())
        replace(folder/'server.mjs', Path(__file__).with_name('opencode-gate.mjs').read_bytes())
    if action == '--refresh':
        return
    raw = config.read_bytes()
    settings = json.loads(raw.decode('utf-8-sig'))
    plugins = settings.setdefault('plugins', [])
    if not isinstance(plugins, list):
        raise ValueError('Expected the OpenCode 2.x plugins list.')
    path = folder.as_posix()
    def external(p):
        return (p if isinstance(p, str) else p.get('package')) != path
    settings['plugins'] = [p for p in plugins if external(p)]
    if action == '--enable':
        settings['plugins'].append(dict(package=path))
        if not key.exists():
            replace(key, secrets.token_hex(32).encode())
    if settings == json.loads(raw.decode('utf-8-sig')):
        return
    backup = data/'opencode-backups'
    backup.mkdir(exist_ok=True)
    shutil.copy2(config, backup/('config-'+str(time.time_ns())+'.json'))
    if config.read_bytes() != raw:
        raise RuntimeError('OpenCode settings changed during linking. Please retry.')
    replace(config, (json.dumps(settings, ensure_ascii=False, indent=2)+'\n').encode('utf-8'))


if __name__ == '__main__':
    if sys.argv[1:] not in (['--enable'], ['--refresh'], ['--unlink']):
        raise SystemExit('Use --enable, --refresh or --unlink.')
    install(Path(os.environ['LOCALAPPDATA'])/'ComfyBridge',
            Path.home()/'.config/opencode/opencode.json', sys.argv[1])
