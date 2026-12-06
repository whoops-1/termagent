import { SessionStore } from '../../dist/session/store.js'

const [mode, sessionsRoot, sessionId, workerId, turnId] = process.argv.slice(2)
if (!mode || !sessionsRoot || !sessionId || !workerId) {
  throw new Error('Expected mode, sessionsRoot, sessionId, and workerId')
}

const store = new SessionStore(sessionsRoot)

if (mode === 'admit') {
  const shared = Array.from({ length: 8 }, (_, index) => ({
    taskId: `shared-${index}`,
    kind: 'agent',
    status: 'completed',
    summary: `shared completion ${index}`,
    completedAt: Date.now(),
  }))
  const unique = Array.from({ length: 12 }, (_, index) => ({
    taskId: `${workerId}-${index}`,
    kind: 'agent',
    status: 'completed',
    summary: `completion from ${workerId} #${index}`,
    completedAt: Date.now(),
  }))
  const results = await Promise.all([...shared, ...unique].map(item => store.appendTaskNotificationOnce(sessionId, item)))
  process.stdout.write(JSON.stringify({ admitted: results.filter(Boolean).length, rejectedAsDuplicate: results.filter(value => !value).length }))
} else if (mode === 'consume') {
  const result = await store.consumeTaskNotifications(sessionId, turnId)
  process.stdout.write(JSON.stringify({ consumed: result.length, taskIds: result.map(item => item.notification.taskId) }))
} else {
  throw new Error(`Unknown worker mode: ${mode}`)
}
