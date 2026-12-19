import {copyFileSync, constants, mkdirSync, readFileSync, writeFileSync, renameSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {homedir} from 'node:os'

const home=join(homedir(),'.gemini','config')
const config=join(home,'config.json')
const name='harness-ask'
const manifest=fileURLToPath(new URL('../.local/sidecars/harness-ask/sidecar.json',import.meta.url))
const spec=JSON.parse(readFileSync(manifest,'utf8'))
if(spec.command!==process.execPath || spec.args.length!==2 ||
   spec.args[0]!==fileURLToPath(new URL('./ask.mjs',import.meta.url)) || spec.args[1]!=='sidecar')
  throw Error('unexpected manifest')
const before=readFileSync(config)
const settings=JSON.parse(before)
settings.sidecars??={}
if(typeof settings.sidecars!=='object' || Array.isArray(settings.sidecars) ||
   Object.hasOwn(settings.sidecars,name)) throw Error('existing sidecar or incompatible settings')
const dir=join(home,'sidecars',name)
mkdirSync(join(home,'sidecars'),{recursive:true})
mkdirSync(dir)
writeFileSync(join(dir,'sidecar.json'),JSON.stringify(spec,null,2),{flag:'wx'})
settings.sidecars[name]={enabled:true}
const backup=config+'.before-ask-'+Date.now()
copyFileSync(config,backup,constants.COPYFILE_EXCL)
const temp=config+'.harness-ask.tmp'
writeFileSync(temp,JSON.stringify(settings,null,2)+'\n',{flag:'wx'})
if(!before.equals(readFileSync(config))) throw Error('settings changed during installation')
renameSync(temp,config)
console.log({backup,enabled:JSON.parse(readFileSync(config)).sidecars[name].enabled})
