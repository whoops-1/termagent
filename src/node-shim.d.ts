declare const process: any
declare const Buffer: any
declare module 'node:fs' { export const promises: any; export const createReadStream: any; export const readFileSync: any; export const realpathSync: any; export const closeSync: any }
declare module 'node:fs/promises' { export const readFile: any; export const stat: any; export const lstat: any }
declare module 'node:path' { const path: any; export default path; export = path }
declare module 'node:crypto' { const crypto: any; export default crypto }
declare module 'node:child_process' { export const spawn: any; export const spawnSync: any; export const execFile: any }
declare module 'node:readline/promises' { const readline: any; export default readline }
declare module 'node:process' { const process: any; export default process }
declare module 'node:test' { const test: any; export default test; export = test }
declare module 'node:assert/strict' { const assert: any; export default assert; export = assert }
declare module 'node:url' { export const pathToFileURL: any; export const fileURLToPath: any; export const URL: any }
declare module 'node:http' {
  const http: any
  export default http
  export type Server = any
  export type IncomingMessage = any
  export type ServerResponse = any
}

declare module 'node:os' { export const homedir: any; export const tmpdir: any; const os:any; export default os }

declare module 'node:util' { export const promisify: any }
declare module 'node:https' { const https: any; export default https }

declare module 'node:async_hooks' { export class AsyncLocalStorage<T> { getStore(): T | undefined; run<R>(store: T, callback: () => R): R } }
declare module 'node:dns/promises' { const dns: any; export default dns }
declare module 'node:net' { const net: any; export default net }

declare module 'node:stream' { export const pipeline: any; export const PassThrough: any }
declare module 'node:zlib' { const zlib: any; export default zlib }
