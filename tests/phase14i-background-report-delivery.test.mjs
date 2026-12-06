import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(),'termagent-14i-'))
const providerConfig = baseUrl => ({provider:'openai-compatible',model:'mock-model',baseUrl})

test('14I task notification admission and consumption are idempotent and atomic with turn messages', async()=>{
  const root=await tmp(); const sessionsRoot=path.join(root,'sessions')
  try {
    const {SessionStore}=await import('../dist/session/store.js')
    const store=new SessionStore(sessionsRoot); const secondStore=new SessionStore(sessionsRoot); const parent=await store.create(root,'mock')
    const notification={taskId:'task-once',kind:'agent',status:'completed',summary:'child finished',outputPath:'/private/task-output.log',completedAt:123}
    const admissionResults=await Promise.all([store.appendTaskNotificationOnce(parent.id,notification),secondStore.appendTaskNotificationOnce(parent.id,notification)])
    assert.deepEqual(admissionResults.sort(),[false,true])
    const turn=await store.beginTurn(parent.id,root,[],'continue')
    const consumptionResults=await Promise.all([store.consumeTaskNotifications(parent.id,turn.id),secondStore.consumeTaskNotifications(parent.id,turn.id)])
    const admitted=consumptionResults.flat()
    assert.equal(admitted.length,1)
    assert.match(admitted[0].message.content,/<task-notification id="task-once" state="completed">/)
    assert.match(admitted[0].message.content,/output_path=\/private\/task-output\.log/)
    assert.equal((await store.consumeTaskNotifications(parent.id,turn.id)).length,0)
    const loaded=await store.load(parent.id)
    const visible=loaded.events.filter(event=>event.type==='message'&&event.data?.turnId===turn.id&&String(event.data?.message?.content||'').includes('task-once'))
    const consumed=loaded.events.filter(event=>event.type==='message'&&event.data?.taskNotification?.taskId==='task-once')
    assert.equal(visible.length,1)
    assert.equal(consumed.length,1)
    assert.equal(consumed[0]?.data?.turnId,turn.id)
    await store.commitTurn(parent.id,root,turn,admitted.map(item=>item.message))
  } finally { await fs.rm(root,{recursive:true,force:true}) }
})

test('14I Agent consumes a child completion at the next safe request boundary in the same turn', async()=>{
  const root=await tmp(); const sessionsRoot=path.join(root,'sessions')
  try {
    const {SessionStore}=await import('../dist/session/store.js')
    const {TaskManager}=await import('../dist/tasks/manager.js')
    const {Agent}=await import('../dist/agent/agent.js')
    const {ToolRegistry}=await import('../dist/tools/registry.js')
    const {PermissionGate}=await import('../dist/tools/permissions.js')
    const sessions=new SessionStore(sessionsRoot); const parent=await sessions.create(root,'mock')
    const manager=new TaskManager(path.join(root,'tasks'),false,sessionsRoot)
    const child=await manager.createAgent('inspect child task',root,providerConfig('http://127.0.0.1'),[],parent.id,{background:true})
    const captured=[]; let request=0
    const provider={id:'mock',model:'mock',config:{model:'mock',baseUrl:'http://127.0.0.1'},async*stream(messages){
      captured.push(messages.map(message=>({role:message.role,content:message.content})))
      if(request++===0){
        yield {type:'tool_call',call:{id:'complete-child',type:'function',function:{name:'complete_child',arguments:'{}'}}}
        yield {type:'done',finishReason:'tool_calls'}
      } else {
        yield {type:'text',delta:'I received the child result.'}
        yield {type:'done',finishReason:'stop'}
      }
    }}
    const tools=new ToolRegistry(new PermissionGate('auto'))
    tools.add({name:'complete_child',risk:'read',description:'Complete a child task for orchestration testing.',schema:{type:'object',properties:{},additionalProperties:false},execute:async()=>{
      await manager.finish(child.id,{status:'exited',result:'child completed while parent was active',ended:Date.now()})
      return {output:'child completion recorded'}
    }})
    const agent=new Agent(provider,tools,sessions,3,6000,1)
    await agent.run({sessionId:parent.id,messages:[],cwd:root,instructions:'',prompt:'continue parent work'})
    assert.equal(request,2,'the parent should use one follow-up request in its existing turn')
    const secondRequest=captured[1]||[]
    const notification=secondRequest.find(message=>message.role==='user'&&String(message.content).includes('<task-notification'))
    assert.ok(notification,'the second model request should receive the child notification')
    assert.match(String(notification.content),/child completed while parent was active/)
    const loaded=await sessions.load(parent.id)
    assert.equal(loaded.events.filter(event=>event.type==='message'&&event.data?.taskNotification?.taskId===child.id).length,1)
    assert.equal(loaded.events.filter(event=>event.type==='message'&&event.data?.turnId&&String(event.data?.message?.content||'').includes(child.id)).length,1)
  } finally { await fs.rm(root,{recursive:true,force:true}) }
})

test('14I recovery retries a terminal background notification without duplicating parent delivery', async()=>{
  const root=await tmp(); const sessionsRoot=path.join(root,'sessions')
  try {
    const {SessionStore}=await import('../dist/session/store.js')
    const {TaskManager}=await import('../dist/tasks/manager.js')
    const store=new SessionStore(sessionsRoot); const parent=await store.create(root,'mock')
    const manager=new TaskManager(path.join(root,'tasks'),false,sessionsRoot)
    const task=await manager.createAgent('recover completion delivery',root,providerConfig('http://127.0.0.1'),[],parent.id,{background:true})
    await manager.update(task.id,{status:'exited',result:'recovered child result',ended:Date.now()})
    await manager.recover()
    assert.equal((await manager.get(task.id)).parentNotified,true)
    await manager.recover()
    const loaded=await store.load(parent.id)
    assert.equal(loaded.events.filter(event=>event.type==='task.notification'&&event.data?.taskId===task.id).length,1)
  } finally { await fs.rm(root,{recursive:true,force:true}) }
})
