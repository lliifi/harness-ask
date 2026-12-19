import {appServer} from './codex-rpc.mjs'
const [id]=process.argv.slice(2)
if(!id) throw Error('usage: node src/probe-codex.mjs <thread-id>')
const server=appServer(20000)
try {
  await server.initialize()
  const {thread}=await server.rpc('thread/read',{threadId:id,includeTurns:false})
  const matched=thread?.id===id
  console.log({matched,cwd:thread?.cwd,status:thread?.status?.type})
  if(!matched) process.exitCode=1
} catch(error) {
  console.error(error.message)
  process.exitCode=1
} finally {
  server.close()
}
