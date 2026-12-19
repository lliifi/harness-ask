import {existsSync,copyFileSync,constants,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const file=join(homedir(),'.gemini','config','hooks.json')
const script=fileURLToPath(new URL('./agy-hook.mjs',import.meta.url))
const before=existsSync(file)?readFileSync(file):null
const config=before?JSON.parse(before):{}
const key='harness-ask-identity'
const spec={PreToolUse:[{
  matcher:'^call_mcp_tool$|^mcp_harness[-_]ask_ask_.*$',
  hooks:[{type:'command',command:'"'+process.execPath.replaceAll('\\','/')+'" --no-warnings "'+script.replaceAll('\\','/')+'"',timeout:10}]
}]}
if(!config || typeof config!=='object' || Array.isArray(config)) throw Error('invalid hooks configuration')
if(Object.hasOwn(config,key)){
  if(JSON.stringify(config[key])!==JSON.stringify(spec)) throw Error('existing hook differs')
  console.log('already installed')
}else{
  config[key]=spec
  const data=JSON.stringify(config,null,2)+'\n'
  if(before){
    copyFileSync(file,file+'.before-ask-'+Date.now(),constants.COPYFILE_EXCL)
    writeFileSync(file+'.ask.tmp',data,{flag:'wx'})
    if(!before.equals(readFileSync(file))) throw Error('hooks changed')
    renameSync(file+'.ask.tmp',file)
  }else writeFileSync(file,data,{flag:'wx'})
  console.log('installed',key)
}
