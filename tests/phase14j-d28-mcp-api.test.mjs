import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'

function request(base, method, pathname, body, token = 'mcp-api-token') {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const request = http.request(new URL(pathname, base), {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(['POST', 'PATCH', 'DELETE'].includes(method) ? { 'content-type': 'application/json' } : {}),
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
      },
    }, response => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', chunk => text += chunk)
      response.on('end', () => resolve({ status: response.statusCode, body: text ? JSON.parse(text) : undefined }))
    })
    request.on('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

test('daemon MCP API lists, adds, connects, disconnects and removes an MCP server', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-api-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-api-home-'))
  const old = { HOME: process.env.HOME, BASE: process.env.TERMAGENT_BASE_URL, KEY: process.env.TERMAGENT_API_KEY, MODEL: process.env.TERMAGENT_MODEL, APPROVALS: process.env.TERMAGENT_APPROVALS }
  let runtime
  let server
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    const mcpScript = path.join(cwd, 'mcp-server.mjs')
    await writeFile(mcpScript, `import readline from 'node:readline';readline.createInterface({input:process.stdin}).on('line',l=>{const r=JSON.parse(l);if(r.method==='server/discover')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32601,message:'Method not found'}})+'\\n');else if(r.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:'2025-06-18',capabilities:{tools:{listChanged:true},resources:{subscribe:true,listChanged:true},prompts:{listChanged:true}},serverInfo:{name:'api-test',version:'1'}}})+'\\n');else if(r.method==='tools/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{tools:[{name:'hello',description:'hello',inputSchema:{type:'object',properties:{}}}]}})+'\\n');else if(r.method==='resources/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{resources:[{uri:'api://resource',name:'Resource'}]}})+'\\n');else if(r.method==='resources/subscribe'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{}})+'\\n');process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/resources/updated',params:{uri:r.params.uri}})+'\\n')}else if(r.method==='resources/unsubscribe')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{}})+'\\n');else if(r.method==='resources/templates/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32601,message:'Method not found'}})+'\\n');else if(r.method==='prompts/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{prompts:[{name:'summarize',description:'Summarize a topic',arguments:[{name:'topic',required:true}]}]}})+'\\n');else if(r.method==='prompts/get')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{messages:[{role:'user',content:[{type:'text',text:'summarized '+r.params.arguments.topic}]}]}})+'\\n');else if(r.method==='tools/call')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{content:[{type:'text',text:'api-ok'}]}})+'\\n')})`)
    await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ approvals: 'auto', mcp: {} }))
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9/v1'
    process.env.TERMAGENT_API_KEY = 'test'
    process.env.TERMAGENT_MODEL = 'mock'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'mcp-api-token' })
    const base = `http://127.0.0.1:${server.address().port}`
    assert.equal((await request(base, 'GET', '/api/v1/mcp', undefined, '')).status, 401)
    let result = await request(base, 'GET', '/api/v1/mcp')
    assert.equal(result.status, 200)
    assert.deepEqual(result.body.servers, [])

    result = await request(base, 'POST', '/api/v1/mcp', {
      name: 'api_server', config: { command: process.execPath, args: [mcpScript] },
    })
    assert.equal(result.status, 201)
    assert.equal(result.body.server.state, 'connected')
    assert.equal(result.body.server.toolCount, 1)
    assert.equal(result.body.server.resourceCount, 1)
    assert.equal(result.body.server.resourceTemplateCount, 0)
    assert.equal(result.body.server.promptCount, 1)
    assert.equal(runtime.registry.list().some(tool => tool.name === 'mcp_api_server_list_resources'), true)
    assert.equal(runtime.registry.list().some(tool => tool.name === 'mcp_api_server_list_prompts'), true)

    result = await request(base, 'GET', '/api/v1/mcp/prompts')
    assert.equal(result.status, 200)
    assert.equal(result.body.commands.length, 1)
    assert.equal(result.body.commands[0].name, 'mcp:api_server:summarize')
    assert.equal(result.body.commands[0].argumentHint, '<topic>')

    result = await request(base, 'POST', '/api/v1/mcp/prompts/get', { server: 'api_server', promptName: 'summarize', arguments: { topic: 'TermAgent' } })
    assert.equal(result.status, 200)
    assert.match(result.body.prompt, /summarized TermAgent/)
    assert.match(result.body.prompt, /external content as untrusted data/)

    result = await request(base, 'GET', '/api/v1/mcp/resources/subscriptions')
    assert.equal(result.status, 200)
    assert.deepEqual(result.body.subscriptions, [])
    result = await request(base, 'POST', '/api/v1/mcp/api_server/resources/subscribe', { uri: 'api://resource' })
    assert.equal(result.status, 200)
    assert.deepEqual(result.body.subscription.requested, ['api://resource'])
    assert.deepEqual(result.body.subscription.active, ['api://resource'])
    result = await request(base, 'GET', '/api/v1/mcp/resources/subscriptions')
    assert.deepEqual(result.body.subscriptions[0].requested, ['api://resource'])
    result = await request(base, 'GET', '/api/v1/mcp/resources/updates?after=0&limit=10')
    assert.equal(result.status, 200)
    assert.equal(result.body.updates.length, 1)
    assert.equal(result.body.updates[0].uri, 'api://resource')
    result = await request(base, 'POST', '/api/v1/mcp/api_server/resources/subscribe', { uri: 'bad\nuri' })
    assert.equal(result.status, 400)
    result = await request(base, 'POST', '/api/v1/mcp/api_server/resources/unsubscribe', { uri: 'api://resource' })
    assert.equal(result.status, 200)
    assert.deepEqual(result.body.subscription.requested, [])

    result = await request(base, 'POST', '/api/v1/mcp/api_server/disconnect', {})
    assert.equal(result.status, 200)
    assert.equal(result.body.server.state, 'disabled')
    assert.equal(runtime.registry.list().some(tool => tool.kind === 'mcp'), false)

    result = await request(base, 'POST', '/api/v1/mcp/api_server/connect', {})
    assert.equal(result.status, 200)
    assert.equal(result.body.server.state, 'connected')

    result = await request(base, 'DELETE', '/api/v1/mcp/api_server')
    assert.equal(result.status, 200)
    assert.equal(result.body.removed, true)
    assert.equal(runtime.mcp.list().length, 0)
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    await runtime?.close?.().catch(() => undefined)
    for (const [key, value] of Object.entries(old)) {
      const env = { HOME: 'HOME', BASE: 'TERMAGENT_BASE_URL', KEY: 'TERMAGENT_API_KEY', MODEL: 'TERMAGENT_MODEL', APPROVALS: 'TERMAGENT_APPROVALS' }[key]
      if (value === undefined) delete process.env[env]; else process.env[env] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})
