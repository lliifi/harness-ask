import { Mailbox } from './mailbox.mjs'
const box = new Mailbox()
const task = {project:'demo',id:'CR-001',from:'dsh/dev',to:'codex/review',body:'请校对示例变更'}
box.ask(task)
let job = box.claim(task.project,task.to,0)
job = box.advance(job,'queued',60000)
console.log('模拟限额，恢复前可领取',!!box.claim(task.project,task.to,59999))
job = box.claim(task.project,task.to,60000)
for (const [state,proof] of [['received','ack-1'],['running','turn-1'],['done','模拟结果：补并发测试']]) {
  job = box.advance(job,state,proof)
  console.log(job.id,job.status)
}
console.table(box.inbox(task.project,task.from))
box.close()
