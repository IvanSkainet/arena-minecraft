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
// What it does not do: tool (function) calling is not translated, such a
// request is refused with 400 rather than answered without its tools; and
// /v1/embeddings is not served.
//
// It holds your API key, so it only answers local callers: the Host header
// must name 127.0.0.1, localhost or [::1], and a POST must be application/json
// (a web page open in a browser on the same machine can send neither without
// a preflight request, which the shim does not grant).
//
// Environment:
//   SHIM_UPSTREAM   base URL, e.g. https://example.com/v1          (required)
//   SHIM_KEY_FILE   text file holding the API key                  (required; the key is never logged)
//   SHIM_PORT       local port, default 8790
//   SHIM_MODEL      model to use whatever the client asks for (optional)
//   SHIM_REASONING  reasoning effort to request when the caller names none: low | medium | high (optional)
//   SHIM_MAX_BODY   largest request body accepted, in bytes; default 33554432 (32 MiB, room for screenshots)
//   SHIM_LOG        file to append one line per request to (optional)
//   SHIM_RETRY_SCALE  multiplier for the pauses between retries, default 1 (tests use 0.01)
// Needs Node 18+ (global fetch). No dependencies.
const http = require('node:http')
const fs = require('node:fs')

function stripTrailingSlashes (text) {
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end--
  return text.slice(0, end)
}

const UPSTREAM = stripTrailingSlashes(process.env.SHIM_UPSTREAM || '')
const KEY_FILE = process.env.SHIM_KEY_FILE || ''
const PORT = Number(process.env.SHIM_PORT ?? 8790)
// a whole positive number of bytes, or the default: "Infinity" must not switch the limit off
const MAX_BODY = Number.isSafeInteger(Number(process.env.SHIM_MAX_BODY)) && Number(process.env.SHIM_MAX_BODY) > 0
  ? Number(process.env.SHIM_MAX_BODY)
  : 32 * 1024 * 1024
if (!UPSTREAM || !KEY_FILE) {
  console.error('SHIM_UPSTREAM and SHIM_KEY_FILE are required')
  process.exit(2)
}
// Read on every request: the key can be replaced without a restart.
const key = () => fs.readFileSync(KEY_FILE, 'utf8').trim()

function log (line) {
  const text = new Date().toISOString() + ' ' + line
  console.log(text)
  if (!process.env.SHIM_LOG) return
  try {
    fs.appendFileSync(process.env.SHIM_LOG, text + '\n')
  } catch (err) {
    console.error('cannot write SHIM_LOG: ' + err.message)
  }
}

// `local`: the request was refused here and never reached the gateway.
function httpError (status, message, local = false) {
  const err = new Error(message)
  err.status = status
  err.local = local
  return err
}

// ------------------------------------------- chat.completions -> Responses
const ROLES = new Map([['system', 'developer'], ['developer', 'developer'], ['assistant', 'assistant']])

// The text of one content part: a plain string, or { type: 'text', text }.
function partText (part) {
  if (typeof part === 'string') return part
  const text = part?.text ?? part?.content
  return typeof text === 'string' ? text : ''
}

function toParts (content, role) {
  const textType = role === 'assistant' ? 'output_text' : 'input_text'
  const list = Array.isArray(content) ? content : [content == null ? '' : String(content)]
  const parts = []
  for (const part of list) {
    if (part?.type === 'image_url' && part.image_url) {
      parts.push({ type: 'input_image', image_url: part.image_url.url || part.image_url })
      continue
    }
    const text = partText(part)
    if (text) parts.push({ type: textType, text })
  }
  return parts
}

// chat.completions messages -> Responses input items; empty messages are left out
function toInput (messages) {
  const input = []
  for (const message of messages || []) {
    const role = ROLES.get(message.role) || 'user'
    const content = toParts(message.content, role)
    if (content.length) input.push({ role, content })
  }
  return input
}

// Tool calling needs its own translation in both directions; answering such a
// request with plain text would look like a model that ignores its tools.
function refuseTools (req) {
  const messages = Array.isArray(req.messages) ? req.messages : []
  const used = (Array.isArray(req.tools) && req.tools.length) || (Array.isArray(req.functions) && req.functions.length) ||
    messages.some(message => message?.role === 'tool' || message?.role === 'function' || message?.tool_calls || message?.function_call)
  if (used) throw httpError(400, 'the shim does not translate tool (function) calling; send the request without tools', true)
}

// chat.completions response_format -> Responses text.format (the json_schema
// fields move one level up); undefined when the caller asked for plain text.
function toTextFormat (format) {
  if (format === undefined || format === null || format.type === 'text') return undefined
  if (format.type === 'json_object') return { type: 'json_object' }
  if (format.type === 'json_schema' && format.json_schema && typeof format.json_schema === 'object') {
    return { type: 'json_schema', ...format.json_schema }
  }
  throw httpError(400, 'the shim cannot translate this response_format: ' + JSON.stringify(format).slice(0, 200), true)
}

function cutAtStop (text, stop) {
  let end = text.length
  for (const mark of [stop].flat()) {
    if (typeof mark !== 'string' || !mark) continue
    const at = text.indexOf(mark)
    if (at >= 0 && at < end) end = at
  }
  return text.slice(0, end)
}

// The text of the message parts of one kind: 'output_text' (the answer) or 'refusal'.
function outputText (response, kind = 'output_text') {
  const field = kind === 'refusal' ? 'refusal' : 'text'
  let out = ''
  for (const item of response.output || []) {
    if (item.type !== 'message') continue
    for (const part of item.content || []) {
      if (part.type === kind && typeof part[field] === 'string') out += part[field]
    }
  }
  return out
}

function finishReason (response) {
  if (response.status !== 'incomplete') return 'stop'
  return response.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length'
}

// ----------------------------------------------------------- upstream call
// Splits what has arrived of an event stream into complete events (parsed
// "data:" payloads) and the unfinished rest.
function takeEvents (buffer) {
  const blocks = buffer.split(/\r?\n\r?\n/)
  const rest = blocks.pop()
  const events = []
  for (const block of blocks) {
    const data = block.split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .join('')
    if (!data || data === '[DONE]') continue
    try {
      events.push(JSON.parse(data))
    } catch (err) {
      // a payload that is not JSON carries nothing the shim needs
    }
  }
  return { events, rest }
}

const FINAL_EVENTS = new Set(['response.completed', 'response.incomplete'])
const FAILURE_EVENTS = new Set(['response.failed', 'error'])
// "no free slot" reported inside the stream is the same condition as a 429
const BUSY = /concurrency_limit|queue_full|rate_limit/

// Reads the stream up to the event that ends the response (a gateway may keep
// the connection open after it; leaving the loop cancels the rest).
// Returns { final, failure, text }.
async function readStream (body) {
  const decoder = new TextDecoder()
  const seen = { final: null, failure: null, text: '' }
  let buffer = ''
  for await (const chunk of body) {
    const { events, rest } = takeEvents(buffer + decoder.decode(chunk, { stream: true }))
    buffer = rest
    for (const event of events) {
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') seen.text += event.delta
      else if (FINAL_EVENTS.has(event.type)) seen.final = event.response
      else if (FAILURE_EVENTS.has(event.type)) seen.failure = event
      if (seen.final || seen.failure) return seen
    }
  }
  return seen
}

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
    throw httpError(res.status, 'upstream ' + res.status + ': ' + text.slice(0, 500))
  }
  const headers = Date.now() - started
  const { final, failure, text } = await readStream(res.body)
  if (!final) {
    const detail = failure ? JSON.stringify(failure) : ''
    const message = 'upstream stream ended without a completed response' + (detail ? ': ' + detail.slice(0, 400) : '')
    throw httpError(BUSY.test(detail) ? 429 : 502, message)
  }
  return { response: final, text: outputText(final) || text, timing: { started, headers, total: Date.now() - started } }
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
let active = 0

// A pause that ends at once when the caller goes away.
function pause (ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms * RETRY_SCALE)
    signal.addEventListener('abort', done)
  })
}

// Sampling options a chat client may set. Some models refuse them (reasoning
// models accept no temperature); the gateway then answers 400 and names the
// parameter, and the call is repeated without it.
const SAMPLING = ['temperature', 'top_p']
function refusedOption (err, body) {
  if (err.status !== 400) return null
  return SAMPLING.find(name => name in body && String(err.message).includes(name)) || null
}

// What to do about a failed call: change the request, wait, or give up
// (rethrows `err`). `tried` counts the retries made so far, per kind.
async function recover (err, body, tried, signal) {
  if (signal.aborted) throw err
  const option = refusedOption(err, body)
  if (option) {
    log(`the model does not accept ${option}: repeating the call without it`)
    delete body[option]
    return
  }
  const kind = err.status === 429 ? 429 : 'other'
  const delays = RETRY_DELAYS_MS[kind]
  if (!RETRY_STATUS.has(err.status) || tried[kind] >= delays.length) throw err
  log(`retry ${tried[429] + tried.other + 1} after ${err.status} (in flight ${active}): ${String(err.message).slice(0, 120)}`)
  await pause(delays[tried[kind]++], signal)
  if (signal.aborted) throw err
}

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
        await recover(err, body, tried, signal)
      }
    }
  } finally {
    active--
  }
}

// "wait" is the time until the gateway started to answer (its queue plus the
// model's time to first token), "gen" the time the answer took to arrive, and
// "lost" what earlier failed attempts and pauses cost.
function logLine (kind, started, timing, response) {
  const usage = response.usage || {}
  const n = (value) => value ?? '?'
  log(`${kind} ${Date.now() - started} ms wait=${timing.headers} gen=${timing.total - timing.headers} lost=${timing.before} retries=${timing.retries} ` +
    `in=${n(usage.input_tokens)} cached=${n(usage.input_tokens_details?.cached_tokens)} out=${n(usage.output_tokens)} ` +
    `reasoning=${n(usage.output_tokens_details?.reasoning_tokens)} status=${response.status}`)
}

function upstreamBody (model, extra) {
  const body = { ...extra, model: process.env.SHIM_MODEL || model }
  if (process.env.SHIM_REASONING && !body.reasoning) body.reasoning = { effort: process.env.SHIM_REASONING }
  return body
}

// --------------------------------------------------------------- endpoints
async function chatCompletions (req, signal) {
  const started = Date.now()
  refuseTools(req)
  const extra = { input: toInput(req.messages) }
  // the caller's own setting comes before the SHIM_REASONING default
  if (typeof req.reasoning_effort === 'string' && req.reasoning_effort) extra.reasoning = { effort: req.reasoning_effort }
  const format = toTextFormat(req.response_format)
  if (format) extra.text = { format }
  const body = upstreamBody(req.model, extra)
  const limit = req.max_completion_tokens || req.max_tokens
  if (limit) body.max_output_tokens = limit
  for (const name of SAMPLING) {
    if (typeof req[name] === 'number') body[name] = req[name]
  }
  const { response, text, timing } = await callUpstream(body, signal)
  logLine('chat', started, timing, response)
  const usage = response.usage || {}
  const refusal = outputText(response, 'refusal')
  return {
    id: 'chatcmpl-' + String(response.id || '').replace(/^resp_/, ''),
    object: 'chat.completion',
    created: response.created_at || Math.floor(started / 1000),
    model: response.model || body.model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: cutAtStop(text, req.stop), refusal: refusal || null },
      finish_reason: finishReason(response)
    }],
    usage: { prompt_tokens: usage.input_tokens || 0, completion_tokens: usage.output_tokens || 0, total_tokens: usage.total_tokens || 0 }
  }
}

async function responses (req, signal) {
  const started = Date.now()
  const { stream, ...rest } = req
  const { response, timing } = await callUpstream(upstreamBody(req.model, rest), signal)
  logLine('responses', started, timing, response)
  return { ...response, output_text: outputText(response) }
}

function readJson (req) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') return Promise.reject(httpError(415, 'the request body must be application/json', true))
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= MAX_BODY) {
        chunks.push(chunk)
        return
      }
      // nothing more is kept; the answer goes out now and the connection is closed after it
      chunks.length = 0
      req.removeAllListeners('data')
      req.resume()
      reject(httpError(413, `the request body is larger than ${MAX_BODY} bytes`, true))
    })
    req.on('error', reject)
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch (err) {
        reject(httpError(400, 'the request body is not JSON: ' + err.message, true))
      }
    })
  })
}

function send (res, status, object) {
  const data = Buffer.from(JSON.stringify(object))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': data.length })
  res.end(data)
}

// A streaming chat caller gets the whole answer as one chunk.
function sendAsStream (res, answer) {
  const chunk = { id: answer.id, object: 'chat.completion.chunk', created: answer.created, model: answer.model }
  const choice = answer.choices[0]
  const delta = { role: 'assistant', content: choice.message.content }
  if (choice.message.refusal) delta.refusal = choice.message.refusal
  const first = { ...chunk, choices: [{ index: 0, delta, finish_reason: null }] }
  const last = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }], usage: answer.usage }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
  res.write('data: ' + JSON.stringify(first) + '\n\n')
  res.write('data: ' + JSON.stringify(last) + '\n\n')
  res.end('data: [DONE]\n\n')
}

const routes = {
  async 'GET /models' (req, res, signal) {
    const up = await fetch(UPSTREAM + '/models', { headers: { authorization: 'Bearer ' + key() }, signal })
    send(res, up.status, await up.json())
  },
  async 'POST /chat/completions' (req, res, signal) {
    const body = await readJson(req)
    const answer = await chatCompletions(body, signal)
    if (body.stream) sendAsStream(res, answer)
    else send(res, 200, answer)
  },
  async 'POST /responses' (req, res, signal) {
    send(res, 200, await responses(await readJson(req), signal))
  },
  async 'GET /health' (req, res) {
    send(res, 200, { ok: true, upstream: UPSTREAM })
  }
}

function findRoute (method, path) {
  if (method === 'GET' && path === '') return routes['GET /health']
  for (const [name, handler] of Object.entries(routes)) {
    const [routeMethod, suffix] = name.split(' ')
    if (method === routeMethod && path.endsWith(suffix)) return handler
  }
  return null
}

// The name the caller used for this server, without the port.
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
function isLocalHost (header) {
  const host = String(header || '').toLowerCase()
  const port = host.lastIndexOf(':')
  const name = port > host.lastIndexOf(']') ? host.slice(0, port) : host
  return LOCAL_HOSTS.has(name)
}

const server = http.createServer(async (req, res) => {
  const path = stripTrailingSlashes((req.url || '').split('?')[0])
  const abort = new AbortController()
  res.on('close', () => { if (!res.writableEnded) abort.abort() })
  if (!isLocalHost(req.headers.host)) {
    send(res, 403, { error: { message: 'the shim answers only requests addressed to 127.0.0.1 or localhost', type: 'invalid_request_error' } })
    return
  }
  const handler = findRoute(req.method, path)
  if (!handler) {
    send(res, 404, { error: { message: `not served by the shim: ${req.method} ${path}`, type: 'invalid_request_error' } })
    return
  }
  try {
    await handler(req, res, abort.signal)
  } catch (err) {
    if (abort.signal.aborted) return
    log('error ' + (err.status || 500) + ' ' + String(err.message).slice(0, 300))
    // the rest of an oversized body is read and thrown away; the connection is not reused
    if (err.status === 413 && !res.headersSent) res.setHeader('connection', 'close')
    if (res.headersSent) res.end()
    else send(res, err.status || 502, { error: { message: String(err.message), type: err.local ? 'invalid_request_error' : 'upstream_error' } })
  }
})
server.listen(PORT, '127.0.0.1', () => log(`shim listening on 127.0.0.1:${server.address().port} -> ${UPSTREAM}`))
