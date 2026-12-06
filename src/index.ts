#!/usr/bin/env node
import process from 'node:process'
import path from 'node:path'
import { getLspWorkspaceTrust, loadLspWorkspaceConfiguration, setLspWorkspaceTrusted } from './lsp/config.js'
import { inspectLspCatalog, isTermuxEnvironment } from './lsp/catalog.js'
import { start } from './cli/repl.js'
import { VERSION } from './version.js'
import { doctor } from './doctor.js'

const args=process.argv.slice(2)
const value=(flag:string)=>{const i=args.indexOf(flag);return i>=0?args[i+1]:undefined}
const resume=value('--resume')
if(args.includes('--version')){console.log(VERSION);process.exit(0)}
if(args[0]==='lsp'){
  const action=args[1]||'status'
  const workspace=path.resolve(value('--path')||process.cwd())
  const termuxHost=isTermuxEnvironment()
  try{
    if(!['trust','untrust','status','list'].includes(action))throw new Error('Usage: termagent lsp [list|status|trust|untrust] [--path <workspace>]')
    if(action==='list'){
      const [catalog,configuration]=await Promise.all([inspectLspCatalog(workspace),loadLspWorkspaceConfiguration(workspace)])
      let available=0
      for(const entry of catalog){
        if(entry.available)available++
        const state=!entry.available?'missing':entry.eligible?'available':'installed (not selected)'
        const enabled=configuration.serverIds.includes(entry.id)
        const suffix=entry.available?` · ${entry.executable}${!entry.eligible?' · '+entry.reason:''}${entry.supplemental&&!enabled?' · manual opt-in (overlapping extensions)':''}`:` · ${entry.reason}`
        console.log(`${enabled?'[enabled]': '[catalog]'} ${entry.id.padEnd(24)} ${state}${suffix}`)
        if(!entry.available){const termuxInstall=termuxHost?entry.termuxInstall:undefined;const install=termuxInstall||entry.install;console.log(`  requires: ${entry.requirement}\n  install${termuxInstall?' (Termux)':''}:  ${install}`)}
      }
      console.log(`\n${available}/${catalog.length} server executables available; ${configuration.serverIds.length} active definitions`)
      console.log(`host: ${termuxHost?'Termux/Android':process.platform}/${process.arch}`)
      console.log('No language server is started by this command. TermAgent does not download or install catalog entries; project-local Node binaries are activated only after this exact workspace is trusted. Termux hints use verified packages where available; other entries require a compatible executable for this device ABI.')
      if(configuration.projectConfigIgnored)console.log('Project LSP configuration is ignored until this exact workspace is trusted.')
      process.exit(0)
    }
    const snapshot=action==='trust'
      ? await setLspWorkspaceTrusted(workspace,true)
      : action==='untrust'
        ? await setLspWorkspaceTrusted(workspace,false)
        : await getLspWorkspaceTrust(workspace)
    console.log(`workspace: ${snapshot.workspaceRoot}`)
    console.log(`project configuration: ${snapshot.trusted?'trusted':'not trusted'}`)
    console.log(`user-level servers: ${snapshot.globalServerIds.length?snapshot.globalServerIds.join(', '):'(none)'}`)
    console.log(`workspace servers: ${snapshot.projectServerIds.length?snapshot.projectServerIds.join(', '):'(none)'}`)
    console.log(`active server definitions: ${snapshot.serverIds.length?snapshot.serverIds.join(', '):'(none)'}`)
    if(snapshot.projectConfigIgnored)console.log('note: project LSP configuration exists but was ignored; run `termagent lsp trust` to enable it')
    if(action!=='status')console.log('restart TermAgent to apply the trust change')
    process.exit(0)
  }catch(error){console.error(error instanceof Error?error.message:String(error));process.exit(1)}
}
if(args.includes('--doctor')){try{const report=await doctor(process.cwd());if(args.includes('--json')){console.log(JSON.stringify(report,null,2))}else{for(const group of ['environment','configuration','migration','marketplaces','plugins','skills','storage']){const rows=report.checks.filter(item=>item.group===group);if(!rows.length)continue;console.log(`\n${group.toUpperCase()}`);for(const item of rows){console.log(`${item.status==='ok'?'✓':item.status==='warn'?'!':'✗'} ${item.label}: ${item.value}${item.detail?` · ${item.detail}`:''}`);if(item.remediation)console.log(`  → ${item.remediation}`)}} console.log(`\ndoctor: ${report.counts.ok} ok · ${report.counts.warn} warnings · ${report.counts.error} errors`)} process.exit(report.ok?0:1)}catch(e){console.error(e instanceof Error ? e.stack || e.message : String(e));process.exit(1)} }
if(args.includes('--help')){console.log('termagent [--resume <id>] [--doctor [--json]] [lsp list|status|trust|untrust [--path <workspace>]] [--serve] [--host <host>] [--port <port>] [--token <token>] [--require-pairing] [--allow-remote --tls-cert <file> --tls-key <file> --public-origin <https-origin>] [--auth-store <file>] [--task-worker <id>] [--version]\n\nInteractive: raw terminal editor with multiline input, history, paste, completion, and keyboard shortcuts\nWeb View defaults to loopback-only. Remote access requires explicit HTTPS device pairing; a reverse proxy may terminate TLS while TermAgent binds to loopback.') ;process.exit(0)}
if(args.includes('--task-worker')){const id=value('--task-worker');import('./tasks/worker.js').then(m=>m.runTaskWorker(id!)).catch(e=>{console.error(e?.stack||e);process.exitCode=1})}
else if(args.includes('--serve')){import('./server/index.js').then(m=>m.serve(process.cwd(),{
  host:value('--host')||process.env.TERMAGENT_SERVER_HOST||'127.0.0.1',
  port:Number(value('--port')||process.env.TERMAGENT_SERVER_PORT||4096),
  token:value('--token')||process.env.TERMAGENT_SERVER_TOKEN,
  allowRemote:args.includes('--allow-remote')||process.env.TERMAGENT_SERVER_ALLOW_REMOTE==='1',
  requirePairing:args.includes('--require-pairing')||process.env.TERMAGENT_SERVER_REQUIRE_PAIRING==='1',
  tlsCertFile:value('--tls-cert')||process.env.TERMAGENT_SERVER_TLS_CERT,
  tlsKeyFile:value('--tls-key')||process.env.TERMAGENT_SERVER_TLS_KEY,
  publicOrigin:value('--public-origin')||process.env.TERMAGENT_SERVER_PUBLIC_ORIGIN,
  authStorePath:value('--auth-store')||process.env.TERMAGENT_SERVER_AUTH_STORE,
})).catch(e=>{console.error(e?.stack||e);process.exit(1)})}
else start(process.cwd(),resume).catch(e=>{console.error(e?.stack||e);process.exit(1)})
