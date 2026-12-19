// Disposable sender for smoke-queue --disconnect. Only the isolated lab is addressable.
import {resolve} from 'node:path'
import {Mailbox} from './mailbox.mjs'
import {codex} from './adapters.mjs'
import {deliver} from './delivery.mjs'

const root=resolve('.local/disconnect-lab')
const db=new Mailbox(resolve(root,'queue.sqlite'))
const job=db.get('queue-lab','queue-01')
if(job?.status!=='queued'||job.recipient!=='codex/lab'||!/^ping:[a-f0-9]{8}$/.test(job.body))
  throw Error('missing isolated challenge')
const {native}=db.db.prepare('SELECT native FROM bindings WHERE project=? AND address=?')
  .get(job.project,job.recipient)
const adapter=codex(native,resolve(root,'empty'))
await deliver(db,job,{...adapter,async send(prompt){
  await adapter.send(prompt)
  process.exit(73)
}})
