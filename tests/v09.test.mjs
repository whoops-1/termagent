import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,readFile} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {interpolateCommandTemplate} from '../dist/agent/interpolation.js'
import {SessionStore} from '../dist/session/store.js'

test('command interpolation injects arguments, shell output and file references', async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'termagent-v09-'))
  await writeFile(path.join(dir,'src.txt'),'hello from file')
  const out=await interpolateCommandTemplate('args=$ARGUMENTS first=$1 shell=!`printf shell-ok` file=@src.txt',['one','two'],dir,12000,undefined,async command=>command==='printf shell-ok'?'shell-ok':'')
  assert.match(out,/args=one two/); assert.match(out,/first=one/); assert.match(out,/shell-ok/); assert.match(out,/hello from file/)
})

test('checkpoint can be listed and restored without mutating session history', async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'termagent-cp-')); const store=new SessionStore(dir)
  const s=await store.create(dir,'mock/model'); const messages=[{role:'system',content:'s'},{role:'user',content:'one'},{role:'assistant',content:'two'}]
  for(const m of messages) await store.append(s.id,{type:'message',ts:Date.now(),data:m})
  const cp=await store.checkpoint(s.id,messages,{label:'before-edit'})
  await store.append(s.id,{type:'message',ts:Date.now(),data:{role:'user',content:'after'}})
  const cps=await store.listCheckpoints(s.id); assert.equal(cps.length,1)
  const restored=await store.restoreCheckpoint(s.id,cp.id); assert.equal(restored.messages.length,3); assert.equal(restored.messages.at(-1).content,'two')
  const history=(await readFile(store.file(s.id),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
  assert.ok(history.some(event=>event.type==='message'&&event.data?.content==='after'),'workspace restore must not roll back the append-only session log')
  assert.ok(history.some(event=>event.type==='checkpoint.restore'),'checkpoint restore must append a semantic restore event')
  assert.deepEqual(history.map(event=>event.sequence),Array.from({length:history.length},(_,index)=>index+1))
})
