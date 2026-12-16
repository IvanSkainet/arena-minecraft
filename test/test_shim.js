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
const keyFile = path.join(dir, 'key.txt'); fs.writeFileSync(keyFile, '  ' + KEY + '\n')
const logFile = path.join(dir, 'shim.log')

const sse = (events) => events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('')
const completed = (text, extra = {}) => ({ type: 'response.completed', response: { id: 'resp_abc', status: 'completed', model: 'm-real', created_at: 1700000000, output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18, output_tokens_details: { reasoning_tokens: 3 } }, ...extra } })

// The fake gateway plays a script: each request takes the next step.
let script = []; const seen = []
const gateway = http.createServer((req, res) => {
  let body = ''
  req.on('data', c => { body += c })
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null })
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[{"id":"m-real"}]}') }
    const step = script.shift() || { status: 500, body: '{"error":"script exhausted"}' }
    if (step.status) { res.writeHead(step.status, { 'content-type': 'application/json' }); return res.end(step.body || '{}') }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const text = sse(step.events)
    if (!step.cutFromEnd) return res.end(text)
    // two network chunks, the border in the middle of an event
    const cutAt = text.length - step.cutFromEnd
    res.write(text.slice(0, cutAt))
    setTimeout(() => res.end(text.slice(cutAt)), 40)
  })
})

const call = (port, method, url, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'content-type': 'application/json' } }, (res) => {
    let text = ''
    res.on('data', c => { text += c })
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text, json: () => JSON.parse(text) }))
  })
  req.on('error', reject)
  req.end(body ? JSON.stringify(body) : undefined)
})

async function main () {
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  const upstream = 'http://127.0.0.1:' + gateway.address().port + '/v1/'
  const shim = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'responses_shim.js')], { env: { ...process.env, SHIM_UPSTREAM: upstream, SHIM_KEY_FILE: keyFile, SHIM_PORT: '0', SHIM_LOG: logFile, SHIM_REASONING: 'low', SHIM_RETRY_SCALE: '0.01' } })
  let out = ''
  const port = await new Promise((resolve, reject) => {
    shim.stdout.on('data', (c) => { out += c; const m = /listening on 127\.0\.0\.1:(\d+)/.exec(out); if (m) resolve(Number(m[1])) })
    shim.stderr.on('data', (c) => { out += c })
    shim.on('exit', (code) => reject(new Error('shim exited ' + code + ': ' + out)))
  })
  try {
    // chat.completions becomes one streaming Responses call
    script = [{ events: [{ type: 'response.created' }, { type: 'response.output_text.delta', delta: 'x' }, completed('  Hello there.\nUser: next ')] }]
    let r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', stop: ['\nUser:'], max_tokens: 50, messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }, { role: 'assistant', content: 'yes' }, { role: 'user', content: '' }] })
    assert.strictEqual(r.status, 200, r.text)
    let j = r.json()
    assert.strictEqual(j.choices[0].message.content, 'Hello there.', 'cut at the stop sequence and trimmed')
    assert.strictEqual(j.choices[0].finish_reason, 'stop')
    assert.deepStrictEqual(j.usage, { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 })
    assert.strictEqual(j.object, 'chat.completion'); assert.strictEqual(j.id, 'chatcmpl-abc'); assert.strictEqual(j.model, 'm-real')
    let up = seen.pop()
    assert.strictEqual(up.url, '/v1/responses')
    assert.strictEqual(up.auth, 'Bearer ' + KEY, 'key read from the file, trimmed')
    assert.strictEqual(up.body.stream, true)
    assert.strictEqual(up.body.max_output_tokens, 50)
    assert.deepStrictEqual(up.body.reasoning, { effort: 'low' })
    assert.strictEqual(up.body.stop, undefined, 'stop is applied by the shim, not sent on')
    assert.deepStrictEqual(up.body.input, [
      { role: 'developer', content: [{ type: 'input_text', text: 'be brief' }] },
      { role: 'user', content: [{ type: 'input_text', text: 'hi' }, { type: 'input_image', image_url: 'data:image/png;base64,AA' }] },
      { role: 'assistant', content: [{ type: 'output_text', text: 'yes' }] }
    ])

    // an incomplete answer is reported as cut by length; text may come from deltas only
    script = [{ events: [{ type: 'response.output_text.delta', delta: 'par' }, { type: 'response.output_text.delta', delta: 'tial' }, { type: 'response.incomplete', response: { id: 'resp_2', status: 'incomplete', output: [], usage: {} } }] }]
    j = (await call(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'q' }] })).json()
    assert.deepStrictEqual([j.choices[0].message.content, j.choices[0].finish_reason], ['partial', 'length'])
    seen.length = 0

    // "queue full" is retried: two 429, one refusal inside the stream, then the answer
    script = [{ status: 429, body: '{"error":{"code":"gateway_queue_full"}}' }, { status: 429 }, { events: [{ type: 'response.failed', response: { error: { code: 'gateway_concurrency_limit' } } }] }, { events: [completed('done')] }]
    r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'q' }] })
    assert.strictEqual(r.json().choices[0].message.content, 'done')
    assert.strictEqual(seen.length, 4)
    seen.length = 0

    // a refusal inside the stream counts as "queue full" (eight retries), not as a broken gateway (three)
    const refusal = { events: [{ type: 'response.failed', response: { error: { code: 'gateway_concurrency_limit' } } }] }
    script = [refusal, refusal, refusal, refusal, refusal, { events: [completed('sixth')] }]
    r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'q' }] })
    assert.strictEqual(r.status, 200, r.text)
    assert.strictEqual(r.json().choices[0].message.content, 'sixth')
    seen.length = 0

    // an event cut in two by the network is put together again
    script = [{ cutFromEnd: 30, events: [{ type: 'response.output_text.delta', delta: 'a' }, completed('whole')] }]
    r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'q' }] })
    assert.strictEqual(r.json().choices[0].message.content, 'whole')
    seen.length = 0

    // a gateway that stays broken: three more attempts, then the error goes to the caller
    script = Array.from({ length: 6 }, () => ({ status: 503, body: '{"error":"down"}' }))
    r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'q' }] })
    assert.strictEqual(r.status, 503)
    assert.strictEqual(r.json().error.type, 'upstream_error')
    assert.strictEqual(seen.length, 4, 'one call and three retries')
    seen.length = 0

    // an error that a retry cannot fix is not retried
    script = [{ status: 400, body: '{"error":"bad"}' }, { events: [completed('never')] }]
    r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'q' }] })
    assert.strictEqual(r.status, 400); assert.strictEqual(seen.length, 1)
    seen.length = 0

    // a streaming chat caller gets the whole answer as one chunk
    script = [{ events: [completed('streamed')] }]
    r = await call(port, 'POST', '/v1/chat/completions', { model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] })
    assert.match(r.type, /text\/event-stream/)
    const chunks = r.text.split('\n\n').filter(Boolean)
    assert.strictEqual(JSON.parse(chunks[0].slice(6)).choices[0].delta.content, 'streamed')
    assert.strictEqual(JSON.parse(chunks[1].slice(6)).choices[0].finish_reason, 'stop')
    assert.strictEqual(chunks[2], 'data: [DONE]')

    // non-streaming /v1/responses: the final object, with output_text; the caller's reasoning wins
    script = [{ events: [completed('plain')] }]
    r = await call(port, 'POST', '/v1/responses', { model: 'm', stream: false, input: 'q', reasoning: { effort: 'high' } })
    j = r.json()
    assert.deepStrictEqual([j.status, j.output_text, j.id], ['completed', 'plain', 'resp_abc'])
    up = seen.pop()
    assert.deepStrictEqual([up.body.stream, up.body.input, up.body.reasoning.effort], [true, 'q', 'high'])

    // the rest
    r = await call(port, 'GET', '/v1/models'); assert.strictEqual(r.json().data[0].id, 'm-real')
    assert.strictEqual(seen.pop().auth, 'Bearer ' + KEY)
    r = await call(port, 'GET', '/health'); assert.strictEqual(r.json().ok, true)
    r = await call(port, 'POST', '/v1/embeddings', { input: 'x' }); assert.strictEqual(r.status, 404)
    const bad = await new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions' }, (res) => { res.resume(); resolve(res.statusCode) }); q.end('{not json') })
    assert.strictEqual(bad, 400)

    // the key is in neither the log file nor the console output
    const logged = fs.readFileSync(logFile, 'utf8')
    assert.match(logged, /chat \d+ ms wait=\d+ gen=\d+ lost=\d+ retries=3 /)
    assert.ok(!logged.includes(KEY) && !out.includes(KEY), 'key leaked into the log')
    console.log('RESULT PASS')
  } finally {
    shim.removeAllListeners('exit'); shim.kill(); gateway.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch(err => { console.error(err); process.exit(1) })
