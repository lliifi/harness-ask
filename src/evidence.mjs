import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Match an entire request and a fresh reply. Never return reasoning or tool output.
const content = parts => (parts ?? []).filter(p => p.type === 'text').map(p => p.text).join('')
function single(matches) {
  if (matches.length > 1) throw Error('ambiguous request history')
  return matches[0]
}

export function dshResult(events, prompt) {
  const user = e => e.type === 'user/message' && e.data.source?.kind === 'user'
  const start = single(events.filter(e => user(e) && content(e.data.content) === prompt))
  if (!start) return
  let reply
  for (const e of events.slice(events.indexOf(start) + 1)) {
    if (user(e) || e.type === 'turn/start') return
    if (e.type === 'assistant/message') reply = e
    if (e.type === 'turn/end') {
      if (e.data.reason?.kind !== 'completed' || !reply || reply.data.turn !== e.data.turn ||
          !(start.seq < reply.seq && reply.seq < e.seq)) return
      return { turn: e.data.turn, input: start.seq, output: reply.seq, text: content(reply.data.message.content).trim() }
    }
  }
}

export function agyResult(events, prompt) {
  const user = e => e.type === 'USER_INPUT' && e.status === 'DONE'
  const matches = text => {
    if (text===prompt) return true
    if (typeof text!=='string' || !text.startsWith('<USER_REQUEST>')) return false
    const body=text.slice('<USER_REQUEST>'.length).trimStart()
    return body.startsWith(prompt) && /^\s*<\/USER_REQUEST>(?:\s*<[^>]+>[^]*)?\s*$/.test(body.slice(prompt.length))
  }
  const start = single(events.filter(e => user(e) && matches(e.content)))
  if (!start) return
  const rest = events.slice(events.indexOf(start) + 1)
  const next = rest.findIndex(e=>e.type==='USER_INPUT')
  const reply = rest.slice(0, next < 0 ? rest.length : next)
    .filter(e => e.type === 'PLANNER_RESPONSE' && e.source === 'MODEL').at(-1)
  if (reply?.status === 'DONE' && reply.step_index > start.step_index)
    return { input: start.step_index, output: reply.step_index, text: reply.content.trim() }
}

export function codexResult(turns, prompt) {
  const turn = single(turns.filter(t => t.items.some(i =>
    i.type === 'userMessage' && content(i.content) === prompt)))
  if (turn?.status !== 'completed' || turn.items.filter(i => i.type === 'userMessage').length !== 1) return
  const reply = turn.items.filter(i => i.type === 'agentMessage' && i.phase !== 'commentary').at(-1)
  if (reply) return { turn: turn.id, output: reply.id, text: reply.text.trim() }
}

export function lines(data) {
  return data.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
}

// Offline diagnostics only. Import the trusted DSH checkout's frame scanner, not a fork.
export async function dshArchive(path, decoder) {
  const { zstdDecompressSync } = await import('node:zlib')
  const { scanZstdFrames } = await import(pathToFileURL(decoder).href)
  const bytes = readFileSync(path)
  const {frames, tornStart} = scanZstdFrames(bytes)
  if (tornStart !== undefined) throw Error('incomplete DSH frame')
  return lines(frames.map(({start,end}) => zstdDecompressSync(bytes.subarray(start,end),
    {maxOutputLength: 16 * 1024 * 1024}).toString()).join(''))
}
