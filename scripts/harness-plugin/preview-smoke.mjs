// Browser-only smoke test. Intercept every URL and keep clipboard writes in memory.
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {readFileSync as read} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const {chromium} = createRequire(resolve('deepseek-harness/apps/web/package.json'))('playwright')
const out=resolve(process.argv[2] || 'artifacts/harness-plugin/test','preview'), html=read(join(out,'download.html'),'utf8'), {templates}=JSON.parse(read(join(out,'commands.preview.json')))
const origin='http://127.0.0.1:18833',browser=await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_EXECUTABLE_PATH})
try {
 for(const [w,h] of [[1440,960],[390,844]]){
  const ctx=await browser.newContext({viewport:{width:w,height:h},locale:'zh-CN',acceptDownloads:true})
  const page=await ctx.newPage(),error=[]
  page.setDefaultTimeout(4500)
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){window.fixtureCopy=text}}}))
  page.on('pageerror',e=>error.push(e.message))
  const file=templates.windows && read(join(out,'../BenchGo-Plugin-Setup.exe'))
  await ctx.route('**/*',route=>{
    const url=route.request().url()
    if(url.startsWith(origin+'/download'))return route.fulfill({contentType:'text/html; charset=utf-8',body:url.endsWith('fixture')?html.replace('const pluginDistribution=null;',()=> 'const pluginDistribution='+JSON.stringify(templates)+';'):html})
    if(file && [templates.windows.setup,templates.windows.backup].includes(url))return route.fulfill({contentType:'application/octet-stream',headers:{'Content-Disposition':'attachment; filename="BenchGo-Plugin-Setup.exe"'},body:file})
    if(url.endsWith('.js'))return route.fulfill({contentType:'text/javascript',body:''})
    return route.abort()
  })
  const click=id=>page.locator('[data-product-id="'+id+'"]').click(), shot=async tag=>{await page.waitForTimeout(220);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),tag+' overflow');await page.screenshot({path:join(out,tag+'-'+w+'.png'),fullPage:true})}
  await page.goto(origin+'/download')
  await click('desktop')
  await page.locator('#platform-windows a.asset').first().waitFor()
  await shot('desktop')
  await click('android')
  const apk=page.locator('#platform-android a.asset').first()
  await apk.waitFor()
  assert.match(await apk.getAttribute('href'),/\.apk$/)
  await shot('android')
  await click('plugin')
  assert(await page.locator('#copy-command').isDisabled())
  assert(await page.locator('#setup').isHidden())
  await shot('plugin')
  console.log(w,'offline desktop, APK & unpublished plugin OK')
  await page.goto(origin+'/download?fixture')
  await click('plugin')
  for(const os of Object.keys(templates)){
    await page.selectOption('#plugin-os',os)
    for(const action of Object.keys(templates[os].commands)){
      await page.selectOption('#operation',action)
      await page.click('#copy-command')
      assert.equal(await page.evaluate(()=>window.fixtureCopy),templates[os].commands[action])
    }
    if(os==='windows'){
      for(const id of ['setup','setup-fallback']){
        const [dl]=await Promise.all([page.waitForEvent('download'),page.click('#'+id)])
        assert.equal(createHash('sha256').update(read(await dl.path())).digest('hex'),templates.windows.sha256)
        await dl.delete()
      }
    }else assert(await page.locator('#setup').isHidden())
  }
  assert.deepEqual(error,[])
  console.log(w, Object.keys(templates).length * 7, 'clipboard checks,', file ? 2 : 0, 'intercepted downloads hash OK')
  await ctx.close()
 }
}finally{await browser.close()}
