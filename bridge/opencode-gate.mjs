// Last model gate after the native Inkling family queue. No inbound socket or new provider.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

export async function admit(event, folder, request = fetch) {
  let key, token
  try {
    key = readFileSync(join(folder, "opencode-gate.key"), "utf8").trim()
    token = readFileSync(join(folder, "token.txt"), "utf8").trim()
  } catch (error) {
    if (error.code === "ENOENT") return // unlinked or uninstalled
    throw error
  }
  const body = JSON.stringify({ session: event.sessionID, ticket: randomUUID(), key })
  let unavailable = 0
  for (;;) {
    let refused = 0
    // A draining worker can outlive its tray. The tray wakes a sleeping worker.
    for (const port of [18766, 18765]) {
      let result
      try {
        result = await request("http://127.0.0.1:" + port + "/api/agent/admit", {
          method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          redirect: "error", body, signal: AbortSignal.timeout(8000)
        })
      } catch (e) {
        if (["ECONNREFUSED", "ConnectionRefused"].includes(e.cause?.code ?? e.code)) refused++
        continue
      }
      if (result.status === 404) continue // an older worker is draining
      if (!result.ok) break
      const { decision } = await result.json()
      if (decision === "run") return
      if (decision === "stop") throw new Error("Cancelled in ComfyBridge")
      break
    }
    // With both processes closed, leave OpenCode usable on its own. A slow
    // worker, an authorization error or a timeout never grants permission.
    unavailable = refused === 2 ? unavailable + 1 : 0
    if (unavailable >= 3) return
    await sleep(400)
  }
}

export default {
  id: "comfybridge-gpu-gate",
  setup(ctx) {
    const folder = join(process.env.LOCALAPPDATA, "ComfyBridge")
    ctx.session.hook("experimental.model.resolve", event => admit(event, folder))
    ctx.session.hook("model.request", event => admit(event, folder))
  }
}
