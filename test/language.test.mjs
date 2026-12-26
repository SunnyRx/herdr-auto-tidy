import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {compatible,favoritesFiles,fileStamp} from '../mods/auto-tidy/companion.js';

const mods=['auto-tidy'];
const labels={
  'auto-tidy':['Settings','设置'],
};

// Load the actual panel with an in-memory Herdr host. A language click may
// change the shared preference, but must never dispatch another action.
let language,seen,click,requests;
const ctx={notify(){},stop_propagation(){},focus_handle:()=>({}),spawn:fn=>fn(ctx)};
const pending=()=>new Promise(()=>{});
function element(){
  let id;
  const node=new Proxy({}, {get:(_,method)=>(...args)=>{
    if(method==='id')id=args[0];
    if(method==='when' && args[0])args[1](node);
    if(method==='on_click' && id==='session-language')click=args[0];
    if(['child','accessibility_label','tooltip'].includes(method) && typeof args[0]==='string')seen.push(args[0]);
    return node;
  }});
  return node;
}
globalThis.languageTestHost={
  View:class {},div:element,h_flex:element,v_flex:element,Input:{new:element},Switch:{new:element},
  InputState:{new:()=>({value:()=>'',on(){},release(){}})},
  shared:key=>key==='herdr.sessionMods.language'?language:null,
  setShared:(key,value)=>{assert.equal(key,'herdr.sessionMods.language');language=value;},
  checking:()=>false,props:()=>({}),layout:()=>({}),theme:()=>({}),appHome:()=>'/demo',
  agents:()=>[{address:'t1',title:'Example',status:'idle',app:'codex'}],terminals:()=>[],
  nextCommand:pending,watchFolder:pending,focused:()=>null,closeOverlay(){},
  readTextFile:async file=>file.endsWith('recent.json')?JSON.stringify({version:1,recent:[],enabled:false}):null,
  exec:async()=>{requests++;return {code:0,stdout:JSON.stringify({ok:true})};},
};
registerHooks({resolve(specifier,context,next){
  if(!['herdr','gpui-kit','gpui-base'].includes(specifier))return next(specifier,context);
  const code=`export const {${Object.keys(globalThis.languageTestHost).join(',')}}=globalThis.languageTestHost`;
  return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(code)};
}});

for(const id of mods){
  const folder=new URL(`../mods/${id}/`,import.meta.url);
  const {translator,messages,jsonReply}=await import(new URL('i18n.js',folder));
  const {default:Panel}=await import(new URL('main.js',folder));
  test('AutoTidy can display replies from both versions of Favorites',()=>{
    const en=translator('en'),zh=translator('zh');
    for(const message of ['已收藏，恢复前会核实原生历史','已收藏当前进程。未确认会话 ID，退出后无法自动恢复',
      '当前终端没有可确认的前台 Agent','找不到原工作空间','会话已变化，请重新收藏','操作未确认，请检查 Herdr 窗口、机器连接和存档文件']){
      assert.doesNotMatch(en(message),/\p{Script=Han}/u);
      assert.equal(zh(en(message)),message);
    }
  });
  test(`${id} defaults to English, switches in place and remembers the choice`,async()=>{
    const [en,zh]=labels[id];
    language=undefined;requests=0;
    const mount=async()=>{
      const panel=new Panel();panel.init({},ctx);
      await new Promise(resolve=>setImmediate(resolve));
      return panel;
    };
    const render=panel=>{seen=[];click=null;panel.render(ctx);assert.ok(click);};
    const panel=await mount();render(panel);
    assert.ok(seen.includes(en));assert.ok(seen.includes('Refresh'));
    assert.deepEqual(seen.filter(s=>/\p{Script=Han}/u.test(s)),['中文']);
    const before=requests;
    click({},ctx);render(panel);
    assert.equal(language,'zh');assert.ok(seen.includes(zh));assert.ok(seen.includes('刷新'));
    assert.equal(requests,before);
    const reopened=await mount();render(reopened);assert.ok(seen.includes(zh));
    click({},ctx);render(panel);assert.ok(seen.includes(en));
    language='unsupported';render(panel);assert.ok(seen.includes(en));
    panel.close?.();reopened.close?.();
  });
  test(`${id} translates both helper formats while preserving session data`,()=>{
    const en=translator('en'),zh=translator('zh');
    for(const [source,translated] of Object.entries(messages)){
      assert.equal(en(source),translated);assert.equal(zh(translated),source);
      assert.doesNotMatch(translated,/\p{Script=Han}/u);
      const args=s=>(s.match(/\{\d+\}/g)??[]).sort();
      assert.deepEqual(args(source),args(translated));
    }
    const raw={message:'终端列表不完整',entries:[{title:'本机',address:'t1',stamp:'收藏',skip:'终端地址不符'}]};
    const result=JSON.parse(jsonReply(raw));
    assert.equal(result.message,'The terminal list is incomplete.');
    assert.equal(zh(result.entries[0].skip),raw.entries[0].skip);
    assert.deepEqual(result.entries[0],{...raw.entries[0],skip:'The terminal address changed.'});
    const manifest=JSON.parse(readFileSync(new URL('mod.json',folder)));
    for(const item of manifest.palette){
      assert.doesNotMatch(item.title,/\p{Script=Han}/u);assert.match(item.words,/\p{Script=Han}/u);
    }
  });
}

test('accept a complete older Favorites without accepting a broken localized copy',()=>{
  const locale=['language.js','i18n.js','english.js'];
  const files=favoritesFiles.map(name=>name==='mod.json'?JSON.stringify({palette:[{command:'mod.open',args:{name:'favorites'}}]}):'{}');
  const marker=contents=>JSON.stringify({protocol:'herdr-favorites',version:1,
    files:Object.fromEntries(favoritesFiles.flatMap((name,i)=>contents[i] ? [[name,fileStamp(contents[i])]] : []))});
  const older=files.map((s,i)=>locale.includes(favoritesFiles[i])?null:s);
  assert.equal(compatible('favorites',marker(older),older),true);
  older[favoritesFiles.indexOf('action.mjs')]="import './i18n.js';";
  assert.equal(compatible('favorites',marker(older),older),false);
  assert.equal(compatible('favorites',marker(files),files),true);
  for(const missing of locale){
    const broken=files.map((s,i)=>favoritesFiles[i]===missing?null:s);
    assert.equal(compatible('favorites',marker(files),broken),false);
    assert.equal(compatible('favorites',marker(broken),broken),false);
  }
});
