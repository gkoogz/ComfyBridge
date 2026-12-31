"""One-generation reuse for Bridge-owned ComfyUI. No tensors go to disk."""
from contextlib import closing
from functools import wraps
import json
import logging
import os
from pathlib import Path
import sqlite3

NODE_CLASS_MAPPINGS = {}
GIB = 1024**3
FILES = {'ckpt_name': 'checkpoints', 'unet_name': 'diffusion_models',
         'clip_name': 'text_encoders', 'lora_name': 'loras', 'vae_name': 'vae'}
KEEP = {'CheckpointLoaderSimple', 'UNETLoader', 'VAELoader', 'CLIPSetLastLayer',
        'LoraLoader', 'LoraLoaderModelOnly', 'ModelComputeDtype', 'CLIPTextEncode',
        'MiniMaxH3ImageToVideo', 'MiniMaxH3ReferenceToVideo'}
# Standalone video encoders can be larger than the available memory during
# decoding. Reuse their small conditioning output, never the encoder itself.
SOURCES = KEEP | {'CLIPLoader', 'CUDNNToggleAMD', 'LoadImage'}


def same_next(db_path, job):
    """Look again at completion so requests submitted during sampling count too."""
    try:
        with closing(sqlite3.connect(db_path.as_uri()+'?mode=ro', uri=True, timeout=.05)) as db:
            if (db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='queue_control'").fetchone()
                    and db.execute("SELECT 1 FROM queue_control WHERE paused=1").fetchone()):
                return False
            rows = db.execute("""SELECT id, kind, status, settings FROM jobs
                WHERE status IN ('pending','running','submitting','cancelling')
                ORDER BY rowid LIMIT 2""").fetchall()
        if len(rows) != 2:
            return False
        current, following = rows
        if (current[0] != job or current[2] != 'running' or following[2] != 'pending'
                or current[1] != following[1] or current[1] not in ('image', 'video')):
            return False
        model = json.loads(current[3]).get('model')
        return bool(model and model == json.loads(following[3]).get('model'))
    except (sqlite3.Error, OSError, TypeError, ValueError, AttributeError):
        return False


def room():
    import psutil
    memory = psutil.virtual_memory()
    return memory.available >= max(10 * GIB, memory.total * .16)


def fingerprint(node, resolve):
    # Comfy's key includes widget values and upstream links but a replacement
    # checkpoint/LoRA with the same name also needs to invalidate its descendants.
    if node['class_type'] not in SOURCES:
        raise ValueError('untracked dependency')
    files = []
    for key, value in node['inputs'].items():
        if key in FILES:
            path = Path(resolve(FILES[key], value)).resolve()
            s = path.stat()
            files.append((str(path), s.st_size, s.st_mtime_ns, s.st_ino))
        if key in ('text','prompt') and isinstance(value, str) and 'embedding:' in value.lower():
            raise ValueError('external embedding')
    return tuple(files)


def cache_class(null_cache, signatures, resolve, db_path):
    class WarmCache(null_cache):
        def __init__(self):
            self.keys = {}
            self.entries = {}

        async def set_prompt(self, dynprompt, node_ids, is_changed_cache):
            self.prompt_id = is_changed_cache.prompt_id
            self.samplers = {nid for nid in node_ids if dynprompt.get_node(nid)['class_type']
                             in ('KSampler', 'SamplerCustomAdvanced')}
            keys = {}
            try:
                if room():
                    native = signatures(dynprompt, node_ids, is_changed_cache)
                    assets = {}
                    for nid in node_ids:
                        if dynprompt.get_node(nid)['class_type'] not in KEEP:
                            continue
                        try:
                            ancestors, _ = native.get_ordered_ancestry(dynprompt, nid)
                            for dep in [nid, *ancestors]:
                                if dep not in assets:
                                    assets[dep] = fingerprint(dynprompt.get_node(dep), resolve)
                            # Native signatures include LoadImage content hashes, frame
                            # dimensions, prompt text, LoRA order and strengths.
                            keys[nid] = (await native.get_node_signature(dynprompt, nid),
                                         tuple(assets[dep] for dep in [nid, *ancestors]))
                        except (ValueError, OSError, TypeError, KeyError):
                            continue
            except Exception:
                logging.warning('ComfyBridge warm cache unavailable. Loading normally.', exc_info=True)
                keys = {}
            self.entries = {nid: v for nid,v in self.entries.items()
                            if nid in keys and self.keys.get(nid) == keys[nid]}
            self.keys = keys
            if self.entries:
                logging.info('ComfyBridge reused %d preparation nodes', len(self.entries))

        async def set(self, node_id, value):
            if node_id in self.keys:
                # These references are already live in the execution graph.
                # Check headroom after the transient loader allocations subside.
                self.entries[node_id] = value
            if node_id in self.samplers and not (room() and same_next(db_path, self.prompt_id)):
                # Do not hold a large model through video decode on the last job.
                self.entries.clear()
                self.keys.clear()

        async def get(self, node_id):
            return self.get_local(node_id)

        def get_local(self, node_id):
            return self.entries.get(node_id)

        def all_node_ids(self):
            return set(self.entries)

    return WarmCache


def install(execution, signatures, resolve, db_path):
    # Only replace the output slot of the no-cache executor. The object cache
    # stays disabled. PromptExecutor.reset (/free) discards the entire slot.
    original = execution.PromptExecutor.execute
    warm = cache_class(execution.NullCache, signatures, resolve, db_path)

    @wraps(original)
    def execute(self, prompt, prompt_id, extra_data=None, *args, **kwargs):
        extra_data = extra_data or {}
        caches = self.caches
        if type(caches.outputs) not in (execution.NullCache, warm):
            return original(self, prompt, prompt_id, extra_data, *args, **kwargs)
        enabled = extra_data.get('comfybridge_warm') is True and room()
        if not enabled:
            if isinstance(caches.outputs, warm):
                caches.outputs = execution.NullCache()
                caches.all = [caches.outputs, caches.objects]
            return original(self, prompt, prompt_id, extra_data, *args, **kwargs)
        if not isinstance(caches.outputs, warm):
            caches.outputs = warm()
            caches.all = [caches.outputs, caches.objects]
        keep = False
        try:
            result = original(self, prompt, prompt_id, extra_data, *args, **kwargs)
            keep = self.success and room() and same_next(db_path, prompt_id)
            return result
        finally:
            if not keep:
                caches.outputs = execution.NullCache()
                caches.all = [caches.outputs, caches.objects]

    execution.PromptExecutor.execute = execute


if os.environ.get('COMFYBRIDGE_WARM') == '1':
    try:
        import execution
        from comfy_execution.caching import CacheKeySetInputSignature
        from folder_paths import get_full_path_or_raise
        install(execution, CacheKeySetInputSignature, get_full_path_or_raise,
                Path(os.environ['COMFYBRIDGE_DATA']) / 'library.sqlite')
        logging.info('ComfyBridge queue reuse enabled')
    except (ImportError, AttributeError, KeyError):
        logging.warning('ComfyBridge queue reuse unsupported. Using normal loading.')
