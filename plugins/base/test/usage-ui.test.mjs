import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url),{transformSync}=require('esbuild');
const source=readFileSync(new URL('../client/usage.jsx',import.meta.url),'utf8'),theme=readFileSync(new URL('../client/usage-theme.css',import.meta.url),'utf8'),code=transformSync(source,{loader:'jsx',format:'cjs'}).code;
const data={summary:{totalTokens:1234567,inputTokens:1200000,outputTokens:34567,cacheHitRate:.5,tokensPerSecond:5,calls:1,measuredCalls:1},groups:[],records:[{id:'1',time:'2026-10-16',tool:'codex',model:'gpt-test',totalTokens:1234567,inputTokens:1200000,outputTokens:34567,cacheReadTokens:0,status:'completed'}],recordCount:123,page:1,pageCount:3};let values=['history',1,true,1,{start:'2026-10-16',end:'2026-10-16'},{key:'2026-10-16:2026-10-16:1',value:data},'',false,0],cursor=0;const actions=[];
const react={createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(x=>x!==false&&x!=null)}),useState:initial=>{const id=cursor++;return [values[id],value=>actions.push({id,value})]},useEffect(){},useRef:()=>({current:false})};
const module={exports:{}};runInNewContext(code,{module,exports:module.exports,URL,Date,Intl,document:{},require:id=>id==='react'?react:id.includes('ui-primitives')?new Proxy({},{get:(_,n)=>n}):id.includes('usage-chart')?{UsageCharts:'UsageCharts'}:id.includes('usage-state')?{formatTokens:v=>v===1234567?'1.23M':String(v??'未提供')}:id.includes('iconsax')?{UIIcon:'UIIcon'}:{default:''}});

test('usage shows group member names and flags an incomplete total', () => {
  cursor = 0;
  values[5] = {
    ...values[5],
    value: { ...data, devices: [{ id: 'one', name: '桌面' }, { id: 'two', name: '服务器' }], partial: true },
  };
  const notes = node => node && typeof node === 'object'
    ? [...(node.props.className === 'cmd-usage-note' ? [node] : []), ...node.children.flatMap(notes)]
    : [];
  try {
    const rendered = notes(module.exports.UsageDialog());
    assert(rendered.some(note => note.children.join('') === '组内设备 桌面、服务器'));
    assert(rendered.some(note => note.props.role === 'status' && note.children.join('') === '部分设备的用量不可用，汇总不完整。'));
  } finally {
    values[5] = { ...values[5], value: data };
    cursor = 0;
  }
});
test('usage history renders accessible table and server page controls',()=>{const tree=module.exports.UsageDialog();const nodes=x=>x&&typeof x==='object'?[x,...x.children.flatMap(nodes)]:[];const all=nodes(tree),table=all.find(n=>n.type==='table'&&n.props['aria-label']==='详细使用记录');assert(table);const next=all.find(n=>n.type==='button'&&n.props['aria-label']==='下一页');assert.equal(next.props.disabled,false);next.props.onClick();assert.deepEqual(actions.at(-1),{id:1,value:2});assert.equal(all.find(n=>n.type==='button'&&n.props['aria-label']==='上一页').props.disabled,true);assert(source.indexOf('cmd-usage-segment')<source.indexOf('className="cmd-usage-refresh"'));assert.match(source,/usage-theme\.css/);assert.match(theme,/--dsw-alias-label-primary/);assert.match(theme,/--dsw-alias-bg-layer-1/);assert(all.some(n=>n.type==='UsageCharts'));assert(!all.some(n=>n.type==='th'&&n.children.some(text=>String(text).includes('最大上下文'))));assert(!all.some(n=>n.type==='Coverage'));});
