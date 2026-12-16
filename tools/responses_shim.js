'use strict'
// OpenAI-compatibility shim for gateways that only serve the streaming
// Responses API (POST /v1/responses with "stream": true).
//
// Listens on 127.0.0.1 and accepts what ordinary clients send:
//   POST /v1/chat/completions   (Mindcraft and most "OpenAI-compatible" tools)
//   POST /v1/responses          (non-streaming callers)
//   GET  /v1/models
// and answers each from one streaming Responses call upstream.
//
// Environment:
//   SHIM_UPSTREAM   base URL, e.g. https://example.com/v1          (required)
//   SHIM_KEY_FILE   text file holding the API key                  (required; the key is never logged)
//   SHIM_PORT       local port, default 8790
//   SHIM_MODEL      model to force when the client sends another one (optional)
//   SHIM_REASONING  reasoning effort to request: low | medium | high (optional)
//   SHIM_LOG        file to append one line per request to (optional)
//   SHIM_RETRY_SCALE  multiplier for the pauses between retries, default 1 (tests use 0.01)
// Needs Node 18+ (global fetch). No dependencies.
const http = require('http')
const fs = require('fs')

const UPSTREAM = (process.env.SHIM_UPSTREAM || '').replace(/\/+$/, '')
const KEY_FILE = process.env.SHIM_KEY_FILE || ''
const PORT = Number(process.env.SHIM_PORT ?? 8790)
if (!UPSTREAM || !KEY_FILE) { console.error('SHIM_UPSTREAM and SHIM_KEY_FILE are required'); process.exit(2) }
const key = () => fs.readFileSync(KEY_FILE, 'utf8').trim()

function log (line) {
  const text = new Date().toISOString() + ' ' + line
  console.log(text)
  if (process.env.SHIM_LOG) { try { fs.appendFileSync(process.env.SHIM_LOG, text + '\n') } catch (err) {} }
}

function textOf (content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : String(content)
  return content.map(part => (part && (part.text ?? part.content)) || '').join('')
}

// chat.completions messages -> Responses input items
function toInput (messages) {
  const input = []
  for (const m of messages || []) {
    const role = m.role === 'system' ? 'developer' : (m.role === 'assistant' ? 'assistant' : 'user')
    const parts = []
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === 'image_url' && part.image_url) parts.push({ type: 'input_image', image_url: part.image_url.url || part.image_url })
        else if (textOf([part])) parts.push({ type: role === 'assistant' ? 'output_text' : 'input_text', text: textOf([part]) })
      }
    } else if (textOf(m.content)) parts.push({ type: role === 'assistant' ? 'output_text' : 'input_text', text: textOf(m.content) })
    if (parts.length) input.push({ role, content: parts })
  }
  return input
}

// Gateways of this kind answer 429 "queue full" or 502/503 under load; a short
// retry is cheaper than a failed turn in the client. A 429 comes back within a
// fraction of a second, so it is retried often and soon: the request only
// needs a free place in the gateway's queue. A 5xx usually costs many seconds
// before it arrives, so it gets fewer attempts with longer pauses.
const RETRY_DELAYS_MS = {
  429: [500, 800, 1200, 1800, 2500, 3500, 5000, 7000],
  other: [1500, 4000, 9000]
}
const RETRY_STATUS = new Set([429, 500, 502, 503, 504])
const RETRY_SCALE = Number(process.env.SHIM_RETRY_SCALE || 1)
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms * RETRY_SCALE))
let active = 0
async function callUpstream (body, signal) {
  const started = Date.now()
  const tried = { 429: 0, other: 0 }
  active++
  try {
    for (;;) {
      try {
        const result = await callOnce(body, signal)
        result.timing.retries = tried[429] + tried.other
        result.timing.before = result.timing.started - started
        return result
      } catch (err) {
        const kind = err.status === 429 ? 429 : 'other'
        if (signal.aborted || !RETRY_STATUS.has(err.status) || tried[kind] >= RETRY_DELAYS_MS[kind].length) throw err
        log(`retry ${tried[429] + tried.other + 1} after ${err.status} (in flight ${active}): ${String(err.message).slice(0, 120)}`)
        await sleep(RETRY_DELAYS_MS[kind][tried[kind]++])
      }
    }
  } finally { active-- }
}
// "wait" is the time until the gateway started to answer (its queue plus the
// model's time to first token), "gen" the time the answer took to arrive, and
// "lost" what earlier failed attempts and pauses cost.
const timingText = (t) => `wait=${t.headers} gen=${t.total - t.headers} lost=${t.before} retries=${t.retries}`

// One streaming Responses call; resolves with the final response object.
async function callOnce (body, signal) {
  const started = Date.now()
  const res = await fetch(UPSTREAM + '/responses', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key(), 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ ...body, stream: true }),
    signal
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const err = new Error('upstream ' + res.status + ': ' + text.slice(0, 500)); err.status = res.status; throw err
  }
  const headers = Date.now() - started
  const decoder = new TextDecoder()
  let buffer = ''; let final = null; let failure = null; let text = ''
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let cut
    while ((cut = buffer.search(/\r?\n\r?\n/)) >= 0) {
      const block = buffer.slice(0, cut); buffer = buffer.slice(cut).replace(/^\r?\n\r?\n/, '')
      const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('')
      if (!data || data === '[DONE]') continue
      let event; try { event = JSON.parse(data) } catch (err) { continue }
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') text += event.delta
      else if (event.type === 'response.completed' || event.type === 'response.incomplete') final = event.response
      else if (event.type === 'response.failed' || event.type === 'error') failure = event
    }
  }
  if (!final) {
    const detail = failure ? JSON.stringify(failure) : ''
    const err = new Error('upstream stream ended without a completed response' + (detail ? ': ' + detail.slice(0, 400) : ''))
    // "no free slot" reported inside the stream is the same condition as a 429
    err.status = /concurrency_limit|queue_full|rate_limit/.test(detail) ? 429 : 502
    throw err
  }
  return { response: final, text: outputText(final) || text, timing: { started, headers, total: Date.now() - started } }
}

function outputText (response) {
  let out = ''
  for (const item of response.output || []) {
    if (item.type !== 'message') continue
    for (const part of item.content || []) if (part.type === 'output_text') out += part.text
  }
  return out
}

function cutAtStop (text, stop) {
  const stops = [].concat(stop || []).filter(s => typeof s === 'string' && s)
  let end = text.length
  for (const s of stops) { const i = text.indexOf(s); if (i >= 0 && i < end) end = i }
  return text.slice(0, end)
}

function upstreamBody (model, extra) {
  const body = { model: process.env.SHIM_MODEL || model, ...extra }
  if (process.env.SHIM_REASONING && !body.reasoning) body.reasoning = { effort: process.env.SHIM_REASONING }
  return body
}

async function chatCompletions (req, signal) {
  const started = Date.now()
  const body = upstreamBody(req.model, { input: toInput(req.messages) })
  if (req.max_completion_tokens || req.max_tokens) body.max_output_tokens = req.max_completion_tokens || req.max_tokens
  const { response, text, timing } = await callUpstream(body, signal)
  const content = cutAtStop(text, req.stop).trim()
  const usage = response.usage || {}
  log(`chat ${Date.now() - started} ms ${timingText(timing)} in=${usage.input_tokens ?? '?'} cached=${usage.input_tokens_details?.cached_tokens ?? '?'} out=${usage.output_tokens ?? '?'} reasoning=${usage.output_tokens_details?.reasoning_tokens ?? '?'} status=${response.status}`)
  return {
    id: 'chatcmpl-' + String(response.id || '').replace(/^resp_/, ''),
    object: 'chat.completion',
    created: response.created_at || Math.floor(started / 1000),
    model: response.model || body.model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: response.status === 'incomplete' ? 'length' : 'stop' }],
    usage: { prompt_tokens: usage.input_tokens || 0, completion_tokens: usage.output_tokens || 0, total_tokens: usage.total_tokens || 0 }
  }
}

async function responses (req, signal) {
  const started = Date.now()
  const { stream, ...rest } = req
  const { response } = await callUpstream(upstreamBody(req.model, rest), signal)
  const usage = response.usage || {}
  log(`responses ${Date.now() - started} ms in=${usage.input_tokens ?? '?'} out=${usage.output_tokens ?? '?'} status=${response.status}`)
  return { ...response, output_text: outputText(response) }
}

function readJson (req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (err) { err.status = 400; reject(err) } })
    req.on('error', reject)
  })
}

function send (res, status, object) {
  const data = Buffer.from(JSON.stringify(object))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length })
  res.end(data)
}

const server = http.createServer(async (req, res) => {
  const path = (req.url || '').split('?')[0].replace(/\/+$/, '')
  const abort = new AbortController()
  res.on('close', () => { if (!res.writableEnded) abort.abort() })
  try {
    if (req.method === 'GET' && /\/models$/.test(path)) {
      const up = await fetch(UPSTREAM + '/models', { headers: { authorization: 'Bearer ' + key() }, signal: abort.signal })
      return send(res, up.status, await up.json())
    }
    if (req.method === 'POST' && /\/chat\/completions$/.test(path)) {
      const body = await readJson(req)
      const answer = await chatCompletions(body, abort.signal)
      if (!body.stream) return send(res, 200, answer)
      // a streaming caller gets the whole answer as one chunk
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
      const chunk = { id: answer.id, object: 'chat.completion.chunk', created: answer.created, model: answer.model }
      res.write('data: ' + JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: answer.choices[0].message.content }, finish_reason: null }] }) + '\n\n')
      res.write('data: ' + JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: answer.choices[0].finish_reason }], usage: answer.usage }) + '\n\n')
      return res.end('data: [DONE]\n\n')
    }
    if (req.method === 'POST' && /\/responses$/.test(path)) return send(res, 200, await responses(await readJson(req), abort.signal))
    if (req.method === 'GET' && (path === '' || path === '/health')) return send(res, 200, { ok: true, upstream: UPSTREAM })
    send(res, 404, { error: { message: 'not served by the shim: ' + req.method + ' ' + path, type: 'invalid_request_error' } })
  } catch (err) {
    if (abort.signal.aborted) return
    log('error ' + (err.status || 500) + ' ' + String(err.message).slice(0, 300))
    if (!res.headersSent) send(res, err.status || 502, { error: { message: String(err.message), type: 'upstream_error' } })
    else res.end()
  }
})
server.listen(PORT, '127.0.0.1', () => log(`shim listening on 127.0.0.1:${server.address().port} -> ${UPSTREAM}`))
