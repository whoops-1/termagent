import test from 'node:test'
import assert from 'node:assert/strict'

const { LspJsonRpcTransport } = await import('../../dist/lsp/index.js')

function frame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, 'ascii'), body])
}

function fakeStdin(onWrite = () => {}) {
  const writes = []
  return {
    writes,
    stdin: {
      write(payload, callback) {
        const bytes = Buffer.from(payload)
        writes.push(bytes)
        onWrite(bytes, callback)
        return true
      },
    },
  }
}

async function until(predicate, timeoutMs = 500) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  return predicate()
}

test('16A.1 transport: parses fragmented Content-Length frames and counts UTF-8 bytes', async () => {
  const { stdin, writes } = fakeStdin((_bytes, callback) => queueMicrotask(() => callback(null)))
  const messages = []
  const failures = []
  const transport = new LspJsonRpcTransport(stdin, {
    onMessage: message => messages.push(message),
    onFailure: error => failures.push(error),
  })
  try {
    const pending = transport.request('fixture/echo', { text: 'café 🧪' }, { timeoutMs: 500 })
    assert.equal(await until(() => writes.length === 1), true)
    const outbound = writes[0]
    const boundary = outbound.indexOf('\r\n\r\n')
    const header = outbound.subarray(0, boundary).toString('ascii')
    const declared = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1])
    assert.equal(declared, outbound.byteLength - boundary - 4)
    const id = JSON.parse(outbound.subarray(boundary + 4).toString('utf8')).id
    const response = frame({ jsonrpc: '2.0', id, result: { text: 'café 🧪' } })
    transport.feed(response.subarray(0, 7))
    transport.feed(response.subarray(7, 19))
    transport.feed(response.subarray(19, 31))
    transport.feed(response.subarray(31))
    assert.deepEqual(await pending, { text: 'café 🧪' })
    assert.deepEqual(failures, [])
  } finally {
    transport.dispose()
  }
})

test('16A.1 transport: parses several complete frames from one stdout chunk', () => {
  const { stdin } = fakeStdin((_bytes, callback) => callback(null))
  const messages = []
  const failures = []
  const transport = new LspJsonRpcTransport(stdin, {
    onMessage: message => messages.push(message),
    onFailure: error => failures.push(error),
  })
  const first = frame({ jsonrpc: '2.0', method: 'window/logMessage', params: { message: 'one' } })
  const second = frame({ jsonrpc: '2.0', method: 'window/logMessage', params: { message: 'two' } })
  transport.feed(Buffer.concat([first, second]))
  assert.deepEqual(messages.map(message => message.params.message), ['one', 'two'])
  assert.deepEqual(failures, [])
  transport.dispose()
})

test('16A.1 transport: rejects duplicate Content-Length headers and fails pending requests', async () => {
  const { stdin, writes } = fakeStdin((_bytes, callback) => queueMicrotask(() => callback(null)))
  const failures = []
  const transport = new LspJsonRpcTransport(stdin, {
    onMessage() {},
    onFailure: error => failures.push(error),
  })
  const pending = transport.request('fixture/wait', {}, { timeoutMs: 1_000 })
  assert.equal(await until(() => writes.length === 1), true)
  transport.feed(Buffer.from('Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}', 'ascii'))
  await assert.rejects(pending, /duplicate Content-Length/i)
  assert.equal(transport.isClosed, true)
  assert.match(failures[0].message, /duplicate Content-Length/i)
})

test('16A.1 transport: a stalled stdin write fails the transport rather than risking frame corruption', async () => {
  const { stdin } = fakeStdin(() => {})
  const failures = []
  const transport = new LspJsonRpcTransport(stdin, {
    writeTimeoutMs: 100,
    onMessage() {},
    onFailure: error => failures.push(error),
  })
  await assert.rejects(transport.notify('initialized', {}), /write timed out/i)
  assert.equal(transport.isClosed, true)
  assert.match(failures[0].message, /write timed out/i)
})

test('16A.1 transport: rejects an over-limit frame before buffering its body', () => {
  const { stdin } = fakeStdin((_bytes, callback) => callback(null))
  const failures = []
  const transport = new LspJsonRpcTransport(stdin, {
    maxMessageBytes: 1_024,
    onMessage() {},
    onFailure: error => failures.push(error),
  })
  transport.feed(Buffer.from('Content-Length: 1025\r\n\r\n', 'ascii'))
  assert.equal(transport.isClosed, true)
  assert.match(failures[0].message, /exceeded 1024 bytes/i)
})

test('16A.1 transport: bounds the number of outstanding JSON-RPC requests', async () => {
  const { stdin } = fakeStdin((_bytes, callback) => callback(null))
  const transport = new LspJsonRpcTransport(stdin, {
    maxPendingRequests: 1,
    onMessage() {},
    onFailure() {},
  })
  const pending = transport.request('fixture/hang', {}, { timeoutMs: 1_000 })
  await assert.rejects(transport.request('fixture/second', {}), /pending requests/i)
  transport.dispose()
  await assert.rejects(pending, /LSP transport closed/i)
})
