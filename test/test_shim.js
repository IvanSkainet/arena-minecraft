'use strict'
// tools/responses_shim.js against a fake gateway. No dependencies, Node 18+.
const assert = require('node:assert')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const KEY = 'test-key-0123456789'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-test-'))
const keyFile = path.join(dir, 'key.txt')
fs.writeFileSync(keyFile, '  ' + KEY + '\n')
const logFile = path.join(dir, 'shim.log')
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const sse = (events) => events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('')
function completed (text) {
  const output = [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }]
  const usage = { input_tokens: 11, output_tokens: 7, total_tokens: 18 }
  return { type: 'response.completed', response: { id: 'resp_abc', status: 'completed', model: 'm-real', created_at: 1700000000, output, usage } }
}
const answer = (text) => ({ events: [completed(text)] })
const busy = { events: [{ type: 'response.failed', response: { error: { code: 'gateway_concurrency_limit' } } }] }
const question = (extra) => ({ model: 'm', messages: [{ role: 'user', content: 'q' }], ...extra })

// The fake gateway plays a script: each POST takes the next step.
let script = []
const seen = []
function play (res, step) {
  if (step.status) {
    res.writeHead(step.status, { 'content-type': 'application/json' })
    res.end(step.body || '{}')
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const text = sse(step.events)
  if (step.hold) {
    // the response is complete, but the gateway keeps the connection open
    res.write(text)
    res.on('close', () => { step.closed = true })
    return
  }
  if (!step.cutFromEnd) {
    res.end(text)
    return
  }
  // two network chunks, the border in the middle of an event
  const cutAt = text.length - step.cutFromEnd
  res.write(text.slice(0, cutAt))
  setTimeout(() => res.end(text.slice(cutAt)), 40)
}
const gateway = http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null })
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"data":[{"id":"m-real"}]}')
      return
    }
    play(res, script.shift() || { status: 500, body: '{"error":"script exhausted"}' })
  })
})

// One request to a shim. `raw` sends the body as it is; `headers` replace the defaults.
function call (port, method, url, body, { headers = { 'content-type': 'application/json' }, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text, json: () => JSON.parse(text) }))
    })
    req.on('error', reject)
    if (body === undefined) req.end()
    else req.end(raw ? body : JSON.stringify(body))
  })
}
const chat = (port, body, options) => call(port, 'POST', '/v1/chat/completions', body, options)

function startShim (upstream, env) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'responses_shim.js')], {
    env: { ...process.env, SHIM_UPSTREAM: upstream, SHIM_KEY_FILE: keyFile, SHIM_PORT: '0', ...env }
  })
  const shim = { child, out: '', port: 0 }
  return new Promise((resolve, reject) => {
    const read = (chunk) => {
      shim.out += chunk
      const found = /listening on 127\.0\.0\.1:(\d+)/.exec(shim.out)
      if (!found) return
      shim.port = Number(found[1])
      resolve(shim)
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('exit', (code) => reject(new Error('shim exited ' + code + ': ' + shim.out)))
  })
}
function stopShim (shim) {
  shim.child.removeAllListeners('exit')
  shim.child.kill()
}

async function translation (port) {
  // chat.completions becomes one streaming Responses call
  const messages = [
    { role: 'system', content: 'be brief' },
    { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] },
    { role: 'assistant', content: 'yes' },
    { role: 'user', content: '' },
    { role: 'developer', content: 'answer in JSON' },
    { role: 'toString', content: 'an unknown role is a user' }
  ]
  script = [{ events: [{ type: 'response.created' }, { type: 'response.output_text.delta', delta: 'x' }, completed('  Hello there.\nUser: next ')] }]
  const r = await chat(port, { model: 'm', stop: ['\nUser:'], max_tokens: 50, temperature: 0.3, top_p: 0.9, messages })
  assert.strictEqual(r.status, 200, r.text)
  const j = r.json()
  assert.strictEqual(j.choices[0].message.content, '  Hello there.', 'cut at the stop sequence; the model\'s own whitespace is kept')
  assert.strictEqual(j.choices[0].finish_reason, 'stop')
  assert.deepStrictEqual(j.usage, { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 })
  assert.deepStrictEqual([j.object, j.id, j.model], ['chat.completion', 'chatcmpl-abc', 'm-real'])
  const up = seen.pop()
  assert.strictEqual(up.url, '/v1/responses')
  assert.strictEqual(up.auth, 'Bearer ' + KEY, 'key read from the file, trimmed')
  assert.deepStrictEqual([up.body.stream, up.body.max_output_tokens, up.body.temperature, up.body.top_p], [true, 50, 0.3, 0.9])
  assert.strictEqual(up.body.model, 'm-forced', 'SHIM_MODEL replaces the model the client named')
  assert.deepStrictEqual(up.body.reasoning, { effort: 'low' })
  assert.strictEqual(up.body.stop, undefined, 'stop is applied by the shim, not sent on')
  assert.deepStrictEqual(up.body.input, [
    { role: 'developer', content: [{ type: 'input_text', text: 'be brief' }] },
    { role: 'user', content: [{ type: 'input_text', text: 'hi' }, { type: 'input_image', image_url: 'data:image/png;base64,AA' }] },
    { role: 'assistant', content: [{ type: 'output_text', text: 'yes' }] },
    { role: 'developer', content: [{ type: 'input_text', text: 'answer in JSON' }] },
    { role: 'user', content: [{ type: 'input_text', text: 'an unknown role is a user' }] }
  ])
  assert.strictEqual(up.body.text, undefined)
  assert.strictEqual(j.choices[0].message.refusal, null)

  // an incomplete answer is reported as cut by length; text may come from deltas only
  const partial = { type: 'response.incomplete', response: { id: 'resp_2', status: 'incomplete', output: [] } }
  script = [{ events: [{ type: 'response.output_text.delta', delta: 'par' }, { type: 'response.output_text.delta', delta: 'tial' }, partial] }]
  const cut = (await chat(port, question())).json()
  assert.deepStrictEqual([cut.choices[0].message.content, cut.choices[0].finish_reason], ['partial', 'length'])
  seen.length = 0

  // ... or as stopped by the content filter, when the gateway says so
  const filtered = { type: 'response.incomplete', response: { id: 'resp_3', status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] } }
  script = [{ events: [filtered] }]
  assert.strictEqual((await chat(port, question())).json().choices[0].finish_reason, 'content_filter')
  seen.length = 0

  // a refusal is not an empty answer
  const refused = completed('')
  refused.response.output = [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }]
  script = [{ events: [refused] }, { events: [refused] }]
  assert.deepStrictEqual((await chat(port, question())).json().choices[0].message, { role: 'assistant', content: '', refusal: 'I cannot help with that.' })
  const refusedStream = await chat(port, question({ stream: true }))
  assert.strictEqual(JSON.parse(refusedStream.text.split('\n\n')[0].slice(6)).choices[0].delta.refusal, 'I cannot help with that.')
  seen.length = 0

  // the caller's own reasoning effort and output format are passed on
  script = [answer('{}'), answer('{}'), answer('plain')]
  await chat(port, question({ reasoning_effort: 'high', response_format: { type: 'json_object' } }))
  let sent = seen.pop().body
  assert.deepStrictEqual([sent.reasoning, sent.text], [{ effort: 'high' }, { format: { type: 'json_object' } }], 'SHIM_REASONING is only a default')
  const schema = { type: 'object', properties: { a: { type: 'string' } } }
  await chat(port, question({ response_format: { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema } } }))
  sent = seen.pop().body
  assert.deepStrictEqual(sent.text, { format: { type: 'json_schema', name: 'reply', strict: true, schema } }, 'the schema fields move one level up')
  await chat(port, question({ response_format: { type: 'text' } }))
  assert.strictEqual(seen.pop().body.text, undefined)
  const odd = await chat(port, question({ response_format: { type: 'yaml' } }))
  assert.strictEqual(odd.status, 400)
  assert.match(odd.json().error.message, /cannot translate this response_format/)
  assert.strictEqual(seen.length, 0, 'not sent to the gateway')

  // the answer does not wait for a gateway that keeps the connection open after the last event
  const held = { hold: true, events: [completed('done')] }
  script = [held]
  const fast = await Promise.race([chat(port, question()), sleep(3000).then(() => null)])
  assert.ok(fast, 'the shim waited for the stream to close')
  assert.strictEqual(fast.json().choices[0].message.content, 'done')
  for (let i = 0; i < 50 && !held.closed; i++) await sleep(20)
  assert.strictEqual(held.closed, true, 'the shim hangs up on the gateway once it has the answer')
  seen.length = 0

  // an event cut in two by the network is put together again
  script = [{ cutFromEnd: 30, events: [{ type: 'response.output_text.delta', delta: 'a' }, completed('whole')] }]
  assert.strictEqual((await chat(port, question())).json().choices[0].message.content, 'whole')
  seen.length = 0

  // a streaming chat caller gets the whole answer as one chunk
  script = [answer('streamed')]
  const streamed = await chat(port, question({ stream: true }))
  assert.match(streamed.type, /text\/event-stream/)
  const chunks = streamed.text.split('\n\n').filter(Boolean)
  assert.strictEqual(JSON.parse(chunks[0].slice(6)).choices[0].delta.content, 'streamed')
  assert.strictEqual(JSON.parse(chunks[1].slice(6)).choices[0].finish_reason, 'stop')
  assert.strictEqual(chunks[2], 'data: [DONE]')
  seen.length = 0
}

async function retries (port) {
  // "queue full" is retried: two 429, one refusal inside the stream, then the answer
  script = [{ status: 429, body: '{"error":{"code":"gateway_queue_full"}}' }, { status: 429 }, busy, answer('done')]
  let r = await chat(port, question())
  assert.strictEqual(r.json().choices[0].message.content, 'done')
  assert.strictEqual(seen.length, 4)
  seen.length = 0

  // a refusal inside the stream counts as "queue full" (eight retries), not as a broken gateway (three)
  script = [busy, busy, busy, busy, busy, answer('sixth')]
  r = await chat(port, question())
  assert.strictEqual(r.status, 200, r.text)
  assert.strictEqual(r.json().choices[0].message.content, 'sixth')
  seen.length = 0

  // a gateway that stays broken: three more attempts, then the error goes to the caller
  script = Array.from({ length: 6 }, () => ({ status: 503, body: '{"error":"down"}' }))
  r = await chat(port, question())
  assert.strictEqual(r.status, 503)
  assert.strictEqual(r.json().error.type, 'upstream_error')
  assert.strictEqual(seen.length, 4, 'one call and three retries')
  seen.length = 0

  // an error that a retry cannot fix is not retried
  script = [{ status: 400, body: '{"error":"bad"}' }, answer('never')]
  r = await chat(port, question())
  assert.deepStrictEqual([r.status, seen.length], [400, 1])
  seen.length = 0

  // a model that accepts no temperature: the call is repeated without it, top_p stays
  script = [{ status: 400, body: '{"error":{"message":"Unsupported parameter: \'temperature\' is not supported with this model."}}' }, answer('cool')]
  r = await chat(port, question({ temperature: 0.2, top_p: 0.5 }))
  assert.strictEqual(r.json().choices[0].message.content, 'cool')
  assert.deepStrictEqual(seen.map(s => [s.body.temperature, s.body.top_p]), [[0.2, 0.5], [undefined, 0.5]])
  seen.length = 0
}

async function responsesAndTheRest (port) {
  // non-streaming /v1/responses: the final object, with output_text; the caller's reasoning wins
  script = [answer('plain')]
  let r = await call(port, 'POST', '/v1/responses', { model: 'm', stream: false, input: 'q', reasoning: { effort: 'high' } })
  const j = r.json()
  assert.deepStrictEqual([j.status, j.output_text, j.id], ['completed', 'plain', 'resp_abc'])
  const up = seen.pop()
  assert.deepStrictEqual([up.body.stream, up.body.input, up.body.reasoning.effort], [true, 'q', 'high'])
  assert.strictEqual(up.body.model, 'm-forced', 'SHIM_MODEL applies to /v1/responses too')

  r = await call(port, 'GET', '/v1/models')
  assert.strictEqual(r.json().data[0].id, 'm-real')
  assert.strictEqual(seen.pop().auth, 'Bearer ' + KEY)
  r = await call(port, 'GET', '/health')
  assert.strictEqual(r.json().ok, true)
  r = await call(port, 'POST', '/v1/embeddings', { input: 'x' })
  assert.strictEqual(r.status, 404)
  seen.length = 0
}

// Requests that must never reach the gateway (and so never spend the key's quota).
async function refusals (port) {
  script = []
  const refused = async (status, request, why) => {
    const r = await request
    assert.strictEqual(r.status, status, why + ': ' + r.text)
    assert.strictEqual(r.json().error.type, 'invalid_request_error', why)
    assert.strictEqual(seen.length, 0, why + ': nothing is sent upstream')
  }
  const json = { 'content-type': 'application/json' }
  await refused(400, chat(port, '{not json', { raw: true }), 'a body that is not JSON')
  // what a web page can send without a preflight request
  await refused(415, chat(port, JSON.stringify(question()), { raw: true, headers: { 'content-type': 'text/plain' } }), 'text/plain')
  await refused(415, chat(port, JSON.stringify(question()), { raw: true, headers: {} }), 'no content type')
  await refused(415, call(port, 'POST', '/v1/responses', JSON.stringify({ input: 'q' }), { raw: true, headers: { 'content-type': 'text/plain' } }), 'text/plain to /v1/responses')
  // a foreign name that resolves to this machine (DNS rebinding)
  await refused(403, chat(port, question(), { headers: { ...json, host: 'evil.example:' + port } }), 'foreign Host')
  await refused(403, call(port, 'GET', '/v1/models', undefined, { headers: { host: 'evil.example' } }), 'foreign Host, GET')
  await refused(403, call(port, 'GET', '/v1/models', undefined, { headers: { host: 'localhost.evil.example' } }), 'a name that only starts like localhost')
  // a body larger than the limit is not buffered to the end
  const big = chat(port, question({ padding: 'x'.repeat(70000) }))
  await refused(413, big, 'an oversized body')
  assert.match((await big).json().error.message, /larger than 65536 bytes/)
  // tool calling is not translated
  const tool = { type: 'function', function: { name: 'f', parameters: {} } }
  await refused(400, chat(port, question({ tools: [tool] })), 'tools')
  await refused(400, chat(port, question({ functions: [{ name: 'f' }] })), 'functions')
  await refused(400, chat(port, { model: 'm', messages: [{ role: 'tool', tool_call_id: '1', content: '{}' }] }), 'a tool message')
  await refused(400, chat(port, { model: 'm', messages: [{ role: 'assistant', tool_calls: [{ id: '1' }] }] }), 'an assistant tool call')

  // the same request under the names a local client uses does go through
  for (const host of ['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port, 'LOCALHOST']) {
    script = [answer('local')]
    const r = await chat(port, question({ tools: [] }), { headers: { ...json, host } })
    assert.strictEqual(r.status, 200, host + ': ' + r.text)
  }
  script = [answer('charset')]
  const r = await chat(port, question(), { headers: { 'content-type': 'Application/JSON; charset=utf-8' } })
  assert.strictEqual(r.status, 200, r.text)
  seen.length = 0
}

// A caller that hangs up during the pause before a retry is not retried for.
async function hangUp (upstream) {
  const shim = await startShim(upstream, { SHIM_RETRY_SCALE: '1', SHIM_MAX_BODY: 'Infinity' })
  try {
    script = [{ status: 429 }, answer('too late')]
    const req = http.request({ host: '127.0.0.1', port: shim.port, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } })
    req.on('error', () => {})
    req.end(JSON.stringify(question()))
    while (seen.length === 0) await sleep(10)
    await sleep(100) // the shim is now in its 500 ms pause
    req.destroy()
    await sleep(900)
    assert.strictEqual(seen.length, 1, 'no second call for a caller that is gone')
    assert.strictEqual(script.length, 1)
    // and the shim is still fine
    const r = await chat(shim.port, question())
    assert.strictEqual(r.json().choices[0].message.content, 'too late')
    seen.length = 0
    // "Infinity" is not a limit: the default of 32 MiB applies
    const huge = await chat(shim.port, question({ padding: 'x'.repeat(33 * 1024 * 1024) }))
    assert.strictEqual(huge.status, 413, huge.text.slice(0, 200))
    assert.match(huge.json().error.message, /larger than 33554432 bytes/)
    assert.strictEqual(seen.length, 0)
  } finally {
    stopShim(shim)
  }
}

async function main () {
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  const upstream = 'http://127.0.0.1:' + gateway.address().port + '/v1/'
  const shim = await startShim(upstream, { SHIM_LOG: logFile, SHIM_REASONING: 'low', SHIM_RETRY_SCALE: '0.01', SHIM_MODEL: 'm-forced', SHIM_MAX_BODY: '65536' })
  try {
    await translation(shim.port)
    await retries(shim.port)
    await responsesAndTheRest(shim.port)
    await refusals(shim.port)
    await hangUp(upstream)

    // the key is in neither the log file nor the console output
    const logged = fs.readFileSync(logFile, 'utf8')
    assert.match(logged, /chat \d+ ms wait=\d+ gen=\d+ lost=\d+ retries=3 /)
    assert.match(logged, /does not accept temperature/)
    assert.ok(!logged.includes(KEY) && !shim.out.includes(KEY), 'key leaked into the log')
    console.log('RESULT PASS')
  } finally {
    stopShim(shim)
    gateway.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch(err => {
  console.error(err)
  process.exit(1)
})
