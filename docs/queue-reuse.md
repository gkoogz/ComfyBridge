# Queue reuse

The PC still admits one job at a time in the existing order. A websocket
completion event wakes the history check immediately. History and saved output
validation remain authoritative. A lost event leaves the two-second poll in place.

## Image and video

Only a Bridge-launched renderer with COMFYBRIDGE_WARM=1 enables the installed
comfybridge_warm extension. Only marked submissions participate. Keep
`--cache-none` on the launcher. A full graph cache can retain entire decoded
videos, large text encoders and other costly intermediates.

The extension wraps the local ComfyUI PromptExecutor.execute method and replaces
only the NullCache output slot for marked prompts. No ComfyUI source edits are
required. The object cache stays disabled. Check this hook and the input signature
API when updating ComfyUI. The normal executor reset on /free also removes this
cache. No extra model files or saved tensors are created.

- The extension reads the first two live job rows in order from library.sqlite
  in read-only mode at the sampler boundary and again at successful completion.
  It keeps work only for a pending next render of the same kind and model.
  This includes separate submissions received while sampling. A job arriving
  after the sampler has already released the weights starts cold.
- The cache spans one adjacent graph at a time. Each reusable node must match
  ComfyUI's input signature, upstream inputs, and resolved model file identities
  (path, size, modification time, file ID). Changes to a LoRA or its strength
  invalidate that layer and its dependents, leaving the compatible base intact.
  Native image fingerprints protect frame-dependent video conditioning.
  Text with explicit embedding references is re-encoded.
- Keep checkpoint/diffusion loaders, VAE loaders, matching LoRA chains, clip
  skip, model precision and eligible prompt or H3 conditioning results.
  Standalone encoder weights, decoded frames, sampled latents, samplers, noise,
  and saved outputs are excluded. Each job still runs its own sampler and save.
- Leave at least 10 GiB and 16% of system RAM available when deciding whether to
  retain work. These are admission checks, not a peak RAM guarantee. ComfyUI
  manages GPU residency and offload with the existing 2 GiB VRAM reserve.
  An unreadable queue, failed render, pause or unmarked prompt drops reuse.
  The queue and recovery recipes remain independent of the cache.

## Agent and chat

OpenCode selects the session model and manages model reuse through its router.
Consecutive Agent jobs keep that service running. After a successful turn,
the next turn can skip another renderer purge and two-second delay only if
both queue checks show an idle renderer and all devices report under 512 MiB
of Torch reservations. The existing admission, cancellation, native session
ordering, and quiet-period checks still apply. Rendering and chat still require
the Inkling router to release its models. Agent and chat retain the regular
renderer release check at a workload transition.

## Verification

Run the warm queue, bridge, GPU coordinator, checkpoint, agent and cancellation
tests in the ComfyUI Python environment. For a renderer smoke test use isolated
data, a separate port and neutral inputs. Compare decoded pixels at a fixed
seed across cold and warm runs, change a LoRA strength and repeat after /free.
Look for `execution_cached` node IDs and the renderer log's
`ComfyBridge reused` count. Sampling and output nodes should never appear in
that list.
