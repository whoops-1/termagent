/** Deterministic HTTP/SSE utilities shared by provider adapter conformance tests. */
export function fragmentedSseResponse(events, chunkSizes = [1, 2, 5, 3, 8, 13]) {
  const text = events.map(event => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\r\n\r\n`).join('')
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  let chunkIndex = 0

  return new Response(new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close()
        return
      }
      const size = Math.max(1, chunkSizes[chunkIndex++ % chunkSizes.length] ?? 7)
      controller.enqueue(bytes.slice(offset, offset + size))
      offset += size
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
}

export async function collectProviderEvents(provider, messages, tools = [], signal = new AbortController().signal) {
  const events = []
  for await (const event of provider.stream(messages, tools, signal)) events.push(event)
  return events
}

export function createToolSchema() {
  return [{
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  }]
}

export function waitFor(check, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (check()) return resolve()
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'))
      setTimeout(poll, 2)
    }
    poll()
  })
}
