import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {settings, tick, waitForRules} from '../mods/auto-tidy/reaper.mjs';
import {effectiveRules,parseDuration,MINUTE,HOUR} from '../mods/auto-tidy/schedule.js';
import {agent,store} from '../mods/auto-tidy/lib.js';
import {bookmark} from '../mods/auto-tidy/bookmarks.js';
import {perform as tidy} from '../mods/auto-tidy/action.mjs';
import {protectedBy,identifySession} from '../mods/auto-tidy/session.js';
import {preview,closeOne} from '../mods/auto-tidy/close.mjs';

const rules = settings({});
function fixture(ctx) {
  const dir = mkdtempSync(join(tmpdir(),'attic-test-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const files=store(dir);
  files.locked(()=>files.setup());
  const t={address:'m/t7', core:'c1', state:'live', pid:123, created_ms:50, reported:true,
    foreground:{name:'opencode',pid:456,cwd:'/work',argv:['opencode']},
    status:{app:'opencode',state:'idle'},title:'OC | Book',status_ms:100,turn:1,
    keep:true, labels:{'herdr.space':'sp1','herdr.tab':'tb1'}};
  const pane={space:'m/sp1',tab:'m/tb1',space_name:'demo',visible:false,app:'opencode',status:'idle'};
  const view={panes:new Map([[t.address,pane]]), spaces:[{id:'m/sp1',machine:'m'}]};
  const world={cores:new Map([['m','c1']]),terminals:new Map([[t.address,t]]),complete:true};
  const history=[];
  let now=rules.idle+100;
  const detach=()=>{ t.keep=false; t.labels={}; view.panes.delete(t.address); };
  const attach=()=>{ t.keep=true; t.labels={'herdr.space':'sp1','herdr.tab':'tb1'}; view.panes.set(t.address,pane); };
  const io={launchFolder:dir,verify:()=>true,snapshot:()=>structuredClone(world),layout:()=>structuredClone(view),now:()=>now,
    detail:()=>structuredClone(t),protectedBy,identify:()=>({session_id:'ses_book'}),
    park:a=>{history.push(['park',a]);detach();return {pending:true};},
    kill:a=>{history.push(['kill',a]);world.terminals.delete(a);return {...t,state:'finished'};},
    app:(...args)=>{history.push(args);return {terminal:'m/t8',space:'m/sp1',tab:'m/tb2'};},
    hc:args=>{history.push(args);attach();}};
  const scan=(dry=false)=>tick({files,io,rules,dry,report:()=>{}});
  const advance=n=>{now+=n;};
  const parked=()=>files.readState().parked[t.address];
  return {files,dir,t,pane,view,io,world,history,scan,advance,parked,detach,attach};
}

test('defaults, invalid durations and dry run', ctx=>{
  const f=fixture(ctx);
  assert.deepEqual(rules,{idle:86400000,grace:21600000,interval:300000});
  for (const bad of ['','0','-1','NaN','Infinity','0.1']) assert.throws(()=>settings({ATTIC_IDLE_MS:bad}));
  f.scan(true);assert.deepEqual(f.history,[]);assert.equal(f.parked(),undefined);
});
function star(f) {
  const item=bookmark(f.t,f.pane,f.io.identify(f.t),f.io.now());
  f.files.writeArchive({version:1,items:{[item.id]:item}});
}
function configure(f,overrides={}) {
  const revision=f.files.readState().schedule?.revision??0;
  const request={version:1,revision,autoClose:true,mode:'direct',idle:rules.idle,grace:rules.grace,...overrides};
  return tidy('configure',JSON.stringify(request),f.files,f.io).schedule;
}
function parkFixture(ctx,options={}) {
  const f=fixture(ctx);
  configure(f,{mode:'park',...options});
  return f;
}
test('new installs directly close at one day, protect unread and pinned agents, and leave folding off',ctx=>{
  const f=fixture(ctx);
  assert.deepEqual(effectiveRules(undefined),{...rules,revision:0,autoClose:true,mode:'direct',protectDone:true,protectPinned:true,protectFavorites:true,foldSpaces:false});
  f.advance(-1);f.scan();assert.deepEqual(f.history,[]);
  f.advance(1);f.scan();assert.deepEqual(f.history,[['kill',f.t.address]]);
});
test('previously saved durations, mode and disabled state survive the new defaults',ctx=>{
  const f=fixture(ctx),old={version:1,revision:3,autoClose:false,mode:'park',idle:23*MINUTE,grace:15*MINUTE};
  f.files.writeState({...f.files.readState(),schedule:old});f.scan();
  assert.deepEqual(effectiveRules(old),{...old,protectDone:true,protectPinned:true,protectFavorites:true,foldSpaces:false,interval:rules.interval});
  assert.deepEqual(f.history,[]);assert.deepEqual(f.files.readState().schedule,old);
});
for(const mode of ['direct','park']) {
  test(`${mode} checks both Herdr's unread indicator and Core, with an independent opt-out`,ctx=>{
    for(const source of ['app','core','both']) {
      const f=fixture(ctx);configure(f,{mode});
      if(source!=='core')f.pane.status='done';
      if(source!=='app')f.t.status.state='done';
      f.scan();assert.deepEqual(f.history,[]);assert.equal(f.parked(),undefined);
      configure(f,{mode,protectDone:false});f.scan();
      assert.deepEqual(f.history,[[mode==='direct'?'kill':'park',f.t.address]]);
    }
  });
  test(`${mode} respects the native Pin label even if done protection is off`,ctx=>{
    const f=fixture(ctx);f.t.labels['herdr.pinned']='1';configure(f,{mode,protectDone:false});f.scan();
    assert.deepEqual(f.history,[]);
    configure(f,{mode,protectPinned:false});f.pane.status='done';f.scan();assert.deepEqual(f.history,[]);
    f.pane.status='idle';f.scan();assert.deepEqual(f.history,[[mode==='direct'?'kill':'park',f.t.address]]);
  });
  test(`${mode} aborts on pin or unread status arriving during the final check`,ctx=>{
    for(const change of [f=>{f.pane.status='done';},f=>{f.t.labels['herdr.pinned']='1';}]) {
      const f=fixture(ctx);configure(f,{mode});const read=f.io.detail;
      f.io.detail=()=>{const result=read();change(f);return result;};
      f.scan();assert.deepEqual(f.history,[]);assert.equal(f.parked(),undefined);
    }
  });
}
test('a parked pin or newly protected unread result cancels the pending close',ctx=>{
  const pin=parkFixture(ctx);pin.scan();pin.t.labels['herdr.pinned']='1';pin.advance(rules.grace);pin.scan();
  assert.equal(pin.parked().phase,'held');assert.equal(pin.parked().deadline,undefined);assert.equal(pin.history.length,1);
  const unread=parkFixture(ctx,{protectDone:false});unread.pane.status='done';unread.scan();assert.ok(unread.parked().unread);
  configure(unread,{mode:'park'});unread.advance(rules.grace);unread.scan();
  assert.equal(unread.parked().phase,'held');assert.equal(unread.history.length,1);
});
test('unread secondary Core reports are protected, including after a park with protection off',ctx=>{
  const f=fixture(ctx);f.t.records={ses_other:{app:'opencode',state:'done'}};
  f.scan();assert.deepEqual(f.history,[]);assert.equal(plan(f,'live')[0].unread,true);
  configure(f,{mode:'park',protectDone:false});f.scan();assert.equal(f.parked().unread,true);
  delete f.t.records;configure(f,{mode:'park'});f.advance(rules.grace);f.scan();
  assert.equal(f.parked().phase,'held');assert.deepEqual(f.history,[['park',f.t.address]]);
});
test('pin protection covers manual review and confirmation, unread results remain explicitly closable',ctx=>{
  const f=fixture(ctx);f.pane.status='done';const [ready]=plan(f,'live');assert.equal(ready.unread,true);
  f.t.labels['herdr.pinned']='1';assert.match(plan(f,'live')[0].skip,/置顶/);
  assert.throws(()=>closeOne(ready,f.files,f.io),/置顶/);assert.deepEqual(f.history,[]);
  configure(f,{protectPinned:false});const [allow]=plan(f,'live');assert.equal(allow.pinned,true);
  configure(f,{protectPinned:true});assert.throws(()=>closeOne(allow,f.files,f.io),/置顶/);
  delete f.t.labels['herdr.pinned'];assert.ok(closeOne(plan(f,'live')[0],f.files,f.io).closed);
});
test('the time parser and writer reject invalid or stale settings without changing stored rules',ctx=>{
  const f=fixture(ctx);
  assert.equal(parseDuration('1.5',HOUR),90*MINUTE);assert.equal(parseDuration(' 45 ',MINUTE),45*MINUTE);
  assert.equal(parseDuration('1.1',HOUR),66*MINUTE);assert.equal(parseDuration('1.15000',HOUR),69*MINUTE);
  assert.equal(parseDuration('1.011',HOUR),null);assert.equal(parseDuration('1.05',MINUTE),null);
  for(const v of ['','0','-1','NaN','0.01','1e4','0x40','1.3m'])assert.equal(parseDuration(v,MINUTE),null);
  const first=configure(f,{idle:MINUTE});assert.equal(effectiveRules(first).interval,30000);
  for(const bad of [{version:2},{mode:'kill'},{idle:0},{idle:MINUTE+1},{idle:null},{grace:-1},{autoClose:'no'},
    {protectDone:null},{protectPinned:'no'},{protectFavorites:0},{foldSpaces:1},{revision:0}]) {
    assert.throws(()=>configure(f,bad));assert.deepEqual(f.files.readState().schedule,first);
  }
  f.files.writeState({...f.files.readState(),schedule:null});assert.throws(()=>f.scan(),/无效/);assert.deepEqual(f.history,[]);
});
test('the real filesystem can wake a waiting worker on save without restart',async ctx=>{
  const f=fixture(ctx);
  const w=waitForRules(f.dir,f.files,{revision:0,interval:5000});
  configure(f,{autoClose:false});const start=Date.now();await w;assert.ok(Date.now()-start<4500);
  assert.equal(store(f.dir).readState().schedule.autoClose,false);
});
for(const status of ['idle','done'])test(`direct close at the configured ${status} boundary does not park`,ctx=>{
  const f=fixture(ctx);f.pane.status=f.t.status.state=status;
  configure(f,{idle:37*MINUTE,protectDone:false});f.advance(37*MINUTE-rules.idle-1);f.scan();assert.deepEqual(f.history,[]);
  f.advance(1);const plan=[];tick({files:f.files,io:f.io,dry:true,report:(...e)=>plan.push(e)});
  assert.deepEqual(plan,[['would-close-live',f.t.address]]);assert.deepEqual(f.history,[]);
  f.scan();f.scan();assert.deepEqual(f.history,[['kill',f.t.address]]);assert.equal(f.parked(),undefined);
});
test('disabling automation keeps manual close available and never parks or kills',ctx=>{
  const f=fixture(ctx);configure(f,{autoClose:false});f.advance(7*rules.idle);f.scan();assert.deepEqual(f.history,[]);
  const [entry]=plan(f,'live');assert.ok(entry.stamp);assert.ok(closeOne(entry,f.files,f.io).closed);
});
test('custom idle and grace times apply separately, and a restored terminal gets a full new idle period',ctx=>{
  const f=fixture(ctx);configure(f,{mode:'park',idle:2*HOUR,grace:7*MINUTE});f.advance(2*HOUR-rules.idle);
  f.scan();assert.equal(f.parked().deadline,f.io.now()+7*MINUTE);f.advance(7*MINUTE-1);f.scan();assert.equal(f.history.length,1);
  tidy('restore',f.t.address,f.files,f.io);f.scan();configure(f,{idle:2*HOUR});
  f.advance(2*HOUR-1);f.scan();assert.equal(f.history.length,3);f.advance(1);f.scan();assert.deepEqual(f.history.at(-1),['kill',f.t.address]);
});
test('switching off or switching to direct cancels parked deadlines and never re-arms held records',ctx=>{
  for(const mode of [{autoClose:false,mode:'park'},{autoClose:true,mode:'direct'}]) {
    const f=parkFixture(ctx);f.scan();assert.ok(f.parked().deadline);
    configure(f,mode);assert.equal(f.parked().phase,'held');assert.equal(f.parked().deadline,undefined);
    configure(f,{mode:'park'});f.advance(2*rules.idle);f.scan();assert.deepEqual(f.history,[['park',f.t.address]]);
  }
});
test('a direct close reloads the last pane, live process and stored policy before acting',ctx=>{
  for(const change of [f=>{f.pane.visible=true;},f=>{f.pane.pane='other';},f=>{f.pane.children=1;},
    f=>{f.t.status.state='working';},f=>{f.t.foreground.pid++;},f=>{f.t.status.session_id='ses_other';},
    f=>{f.world.parents=['m/t7'];},f=>{f.world.complete=false;},f=>{f.world.cores.set('m','other');},
    f=>{const s=f.files.readState();s.schedule.autoClose=false;f.files.writeState(s);},
    f=>{f.files.writeArchive({version:1,items:{x:{id:'x',app:'opencode',starred:true,terminal:f.t.address,machine:'m'}}});}]) {
    const f=fixture(ctx);configure(f);const detail=f.io.detail;
    f.io.detail=()=>{const d=detail();change(f);return d;};f.scan();assert.deepEqual(f.history,[]);
  }
});
test('a setting saved between the first snapshot and inspection cancels the old scan',ctx=>{
  const f=fixture(ctx);configure(f);const snapshot=f.io.snapshot;
  f.io.snapshot=()=>{f.io.snapshot=snapshot;configure(f,{autoClose:false});return snapshot();};
  f.scan();assert.deepEqual(f.history,[]);assert.equal(f.files.readState().schedule.autoClose,false);
});
test('a pending park remains protected when disabled before Core confirms it',ctx=>{
  const f=parkFixture(ctx);f.io.park=()=>({pending:true});f.scan();assert.equal(f.parked().phase,'pending');
  configure(f,{autoClose:false});f.detach();configure(f);f.advance(7*rules.idle);f.scan();
  assert.deepEqual(f.history,[]);assert.equal(f.parked().phase,'held');assert.equal(f.parked().deadline,undefined);
});
test('a parked conversation cannot inherit a deadline after changing native ID in place',ctx=>{
  const f=parkFixture(ctx);f.t.status.session_id='ses_one';f.scan();f.advance(rules.grace);
  f.t.status.session_id='ses_two';f.scan();
  assert.deepEqual(f.history,[['park',f.t.address]]);assert.equal(f.parked().phase,'held');
});
test('a direct close respects all safety exclusions and never acts on disabled schedules',ctx=>{
  for(const key of ['working','blocked','error','shell','missingStatus','missingTime','child','temporaryChild','busyRecord','starred','incomplete','offline']) {
    const f=fixture(ctx);configure(f);changes[key](f);f.scan();assert.deepEqual(f.history,[],key);
  }
});
test('a standalone first scan initializes both files, while a dry run leaves no data',ctx=>{
  const f=fixture(ctx),dir=join(f.dir,'empty'),files=store(dir);
  const run=dry=>tick({files,io:f.io,rules,dry,report:()=>{}});
  run(true);assert.equal(existsSync(dir),false);
  run(false);assert.ok(existsSync(join(dir,'archive.json')));assert.deepEqual(files.readState().parked,{});
  f.advance(rules.grace);run(false);assert.deepEqual(f.history,[['kill','m/t7']]);
});
test('a child still reported by the window prevents parking even when missing from Core',ctx=>{
  const f=parkFixture(ctx);f.pane.children=1;f.scan();assert.deepEqual(f.history,[]);
});
for (const status of ['idle','done']) test(`${status}: 24 hours, six more hours, exactly one confirmed close`, ctx=>{
  const f=parkFixture(ctx,{protectDone:false}); f.t.status.state=f.pane.status=status;
  f.advance(-1);f.scan();assert.deepEqual(f.history,[]);
  f.advance(1);f.scan();assert.equal(f.parked().phase,'parked');
  f.advance(rules.grace-1);f.scan();assert.equal(f.history.length,1);
  f.advance(1);f.scan();f.scan();assert.equal(f.parked(),undefined);
  assert.deepEqual(f.history,[['park','m/t7'],['kill','m/t7']]);
});
test('pending is not success and has no running clock',ctx=>{
  const f=parkFixture(ctx);f.io.park=()=>({pending:true});f.scan();
  assert.equal(f.parked().phase,'pending');assert.equal(f.parked().deadline,undefined);
  f.advance(2*rules.grace); f.detach(); f.scan();
  assert.equal(f.parked().parked_at,f.io.now());assert.deepEqual(f.history,[]);
});
test('park rejected or never applied cannot close a visible terminal',ctx=>{
  const f=parkFixture(ctx); f.io.park=()=>{throw Error('no window');};
  assert.throws(()=>f.scan(),/no window/);f.advance(2*rules.grace);f.scan();
  assert.equal(f.parked(),undefined);assert.deepEqual(f.history,[]);
});
const changes = {
  working:f=>{f.t.status.state='working';}, blocked:f=>{f.t.status.state='blocked';},
  error:f=>{f.t.status.state='error';}, shell:f=>{f.t.foreground.name='pwsh.exe';},
  missingStatus:f=>{f.t.status=null;}, anotherTurn:f=>{f.t.turn++;},
  changedTitle:f=>{f.t.title='Other';}, recent:f=>{f.t.status_ms=f.io.now();},
  replaced:f=>{f.t.foreground.pid++;}, newCore:f=>{f.t.core='other';},
  child:f=>{f.world.terminals.set('m/t9',{address:'m/t9',parent:'t7',state:'live'});},
  temporaryChild:f=>{f.world.parents=['m/t7'];},
  busyRecord:f=>{f.t.records={child:{state:'working'}};},
  missingTime:f=>{f.t.status_ms=null;}, keep:f=>{f.t.keep=true;},
  relabelled:f=>{f.t.labels['herdr.space']='sp2';}, reattached:f=>f.attach(),
  incomplete:f=>{f.world.complete=false;}, offline:f=>{f.world.cores.clear();f.world.terminals.clear();},
  starred:f=>star(f),
};
for(const [condition,change] of Object.entries(changes)) test('no kill after '+condition,ctx=>{
  const f=parkFixture(ctx); f.scan(); f.advance(rules.grace); change(f); f.scan();
  assert.deepEqual(f.history,[['park','m/t7']]);
  if (condition==='offline') assert.ok(f.parked());
  if (condition==='reattached') {f.scan();assert.equal(f.history.length,1);}
});
test('skip shell residue, missing timestamps, children, focused panes and non-idle records before park',ctx=>{
  for (const key of ['shell','working','blocked','error','missingTime','child','busyRecord']) {
    const f=parkFixture(ctx);changes[key](f);f.scan();assert.deepEqual(f.history,[]);
  }
  const f=parkFixture(ctx);f.pane.visible=true;f.scan();assert.deepEqual(f.history,[]);
});
test('archive corrupted or absent stops the entire scan',ctx=>{
  const f=parkFixture(ctx);f.scan();f.advance(rules.grace);
  for(const text of ['{','{}','{"version":1,"items":[]}','{"version":1,"items":{"x":null}}']) {
    writeFileSync(join(f.dir,'archive.json'),text);assert.throws(()=>f.scan());
  }
  rmSync(join(f.dir,'archive.json'));assert.throws(()=>f.scan());assert.equal(f.history.length,1);
});
test('corrupt parked and cooldown entries stop automated and manual closes',ctx=>{
  for(const [key,value] of [['parked',null],['parked',false],['parked',{phase:'held'}],['cooldown',0],['cooldown',{core:'c1'}]]) {
    const f=fixture(ctx),state=f.files.readState(),[entry]=plan(f,'live');
    state[key][f.t.address]=value;f.files.writeState(state);
    assert.throws(()=>f.scan(),/停放记录/);
    assert.throws(()=>closeOne(entry,f.files,f.io),/停放记录/);
    assert.deepEqual(f.history,[]);
  }
});
test('two different values of the same session flag cannot authorize save and close',ctx=>{
  const f=fixture(ctx);f.files.favoritesInstalled=()=>true;
  f.t.foreground.argv.push('--session','ses_book','--session','ses_other');
  f.io.identify=(t,_,strict)=>identifySession(t,()=>'["ses_book","ses_other"]',strict);
  const [entry]=plan(f,'live');
  assert.throws(()=>closeOne({...entry,save:true},f.files,f.io),/原会话/);
  assert.deepEqual(f.history,[]);assert.deepEqual(f.files.readArchive().items,{});
});
test('bookmark added at final read aborts kill',ctx=>{
  const f=parkFixture(ctx);f.scan();f.advance(rules.grace);
  f.io.detail=()=>{f.files.writeArchive({version:1,items:{x:{id:'x',app:'opencode',terminal:'m/t7',machine:'m',starred:true}}});return f.t;};
  f.scan();assert.equal(f.history.length,1);
});
test('changed or unavailable final details stop kill',ctx=>{
  const f=parkFixture(ctx);f.scan();f.advance(rules.grace);
  f.io.detail=()=>({...f.t,status:{app:'opencode',state:'blocked'}});f.scan();
  f.io.detail=()=>{throw Error('offline');};assert.throws(()=>f.scan());assert.equal(f.history.length,1);
});
test('unconfirmed kill keeps the record',ctx=>{
  const f=parkFixture(ctx);f.scan();f.advance(rules.grace);f.io.kill=()=>null;
  assert.throws(()=>f.scan());assert.ok(f.parked());
});
test('restore uses original remote labels and grants a fresh idle interval',ctx=>{
  const f=parkFixture(ctx);f.scan();f.advance(rules.grace-1);tidy('restore',f.t.address,f.files,f.io);
  assert.deepEqual(f.history[1],['label','m/t7','herdr.space=sp1','herdr.tab=tb1']);
  f.scan();f.advance(rules.idle-1);f.scan();assert.equal(f.parked(),undefined);
  f.advance(1);f.scan();assert.equal(f.parked().phase,'parked');
});
test('a terminal that returned to its shell can be retrieved manually',ctx=>{
  const f=parkFixture(ctx);f.scan();f.t.foreground={name:'pwsh.exe',pid:123};f.t.status=null;
  f.scan();assert.equal(f.parked().phase,'held');
  tidy('restore',f.t.address,f.files,f.io);f.scan();assert.equal(f.parked(),undefined);
});
function plan(f,group='parked',addresses=[f.t.address]) {
  return preview({group,addresses},f.files,f.io).map(entry=>({...entry,group}));
}
test('only installed Favorites can opt out, stale installs and late uninstalls are safe',ctx=>{
  const f=fixture(ctx);star(f);
  f.files.favoritesInstalled=()=>false;
  assert.throws(()=>configure(f,{protectFavorites:false}),/Favorites/);
  assert.equal(f.files.readState().schedule,undefined);
  f.files.favoritesInstalled=()=>true;configure(f,{protectFavorites:false});
  const [entry]=plan(f,'live');assert.ok(entry.starred && entry.stamp);
  f.files.favoritesInstalled=()=>false;f.scan();assert.throws(()=>closeOne(entry,f.files,f.io),/收藏/);
  assert.equal(configure(f,{idle:HOUR}).protectFavorites,false);
  f.files.favoritesInstalled=()=>true;const read=f.io.detail;
  f.io.detail=()=>{f.files.favoritesInstalled=()=>false;return read();};
  f.scan();assert.deepEqual(f.history,[]);
});
test('a Pi session switched from another file is still protected by its reported UUID',ctx=>{
  const f=fixture(ctx),id='23456789-abcd-4321-abcd-123456789abc';
  f.t.status={app:'pi',state:'idle',session_id:id,title:'New title'};f.pane.app='pi';
  f.t.foreground={...f.t.foreground,name:'pi',argv:['pi','--session','/repo/A.jsonl']};
  f.files.writeArchive({version:1,items:{x:{id:'x',app:'pi',starred:true,terminal:'m/t99',machine:'m',core:'c1',
    session_id:'/repo/B.jsonl',pi_id:id,title:'Old title',cwd:'/work'}}});
  f.scan();assert.deepEqual(f.history,[]);assert.match(plan(f,'live')[0].skip,/收藏保护/);
});
for(const mode of ['direct','park'])test(`Favorites opt-out includes saved agents in ${mode} mode without deleting any bookmark`,ctx=>{
  const f=fixture(ctx);f.files.favoritesInstalled=()=>true;star(f);
  const archive=f.files.readArchive();f.scan();assert.deepEqual(f.history,[]);
  configure(f,{mode,protectFavorites:false});f.scan();
  if(mode==='park'){assert.equal(f.parked().phase,'parked');f.advance(rules.grace);f.scan();}
  assert.deepEqual(f.history.at(-1),['kill',f.t.address]);assert.deepEqual(f.files.readArchive(),archive);
});
test('an explicit close of an existing favorite can reuse an already verified bookmark with protection off',ctx=>{
  for(const save of [true,false]) {
    const f=fixture(ctx);f.files.favoritesInstalled=()=>true;configure(f,{protectFavorites:false});
    star(f);const archive=f.files.readArchive();
    const [entry]=plan(f,'live');assert.ok(entry.starred);
    assert.ok(closeOne({...entry,save},f.files,f.io).closed);assert.deepEqual(f.files.readArchive(),archive);
  }
});
test('starting AutoTidy from an agent never makes the worker its child',ctx=>{
  const f=fixture(ctx);
  tidy('start',null,f.files,f.io);
  const [args]=f.history;
  assert.ok(args.includes('--no-parent'));
  assert.ok(!args.includes('--outlive-parent'));
  assert.deepEqual(args.slice(-2),[join(import.meta.dirname,'../mods/auto-tidy/reaper.mjs'),'--watch']);
});
test('save and close persists the exact native ID before closing',ctx=>{
  for(const group of ['parked','live']) {
    const f=parkFixture(ctx);if(group==='parked')f.scan();
    const [entry]=plan(f,group);const kill=f.io.kill;f.files.favoritesInstalled=()=>true;
    f.io.kill=a=>{assert.equal(Object.values(f.files.readArchive().items)[0].session_id,'ses_book');return kill(a);};
    const result=closeOne({...entry,save:true},f.files,f.io);assert.ok(result.saved&&result.closed);
    assert.equal(f.parked(),undefined);
    assert.deepEqual(Object.values(f.files.readArchive().items)[0].resume_argv,['opencode','--session','ses_book']);
  }
});
for(const problem of ['missing','noSession','badId','existing','disk','readback','workAfterSave','removed','removedAfterSave'])test('save and close never degrades to ordinary kill on '+problem,ctx=>{
  const f=parkFixture(ctx);f.scan();const [entry]=plan(f);let checks=0;
  f.files.favoritesInstalled=()=>problem!=='missing' && (problem!=='removed'||++checks===1) && (problem!=='removedAfterSave'||++checks<3);
  if(problem==='noSession')f.io.identify=()=>null;
  if(problem==='badId')f.io.identify=()=>({session_id:'-bad'});
  if(problem==='existing')star(f);
  if(problem==='disk')f.files.writeArchive=()=>{throw Error('disk');};
  if(problem==='readback')f.files.writeArchive=()=>{};
  if(problem==='workAfterSave'){
    const save=f.files.writeArchive;f.files.writeArchive=a=>{save(a);f.t.status.state='working';};
  }
  assert.throws(()=>closeOne({...entry,save:true},f.files,f.io));assert.ok(f.parked());assert.deepEqual(f.history,[['park','m/t7']]);
});
test('manual close skips both clocks and removes only the approved parked record',ctx=>{
  for (const phase of ['held','parked']) {
    const f=parkFixture(ctx); f.scan();
    const state=f.files.readState();const p=state.parked[f.t.address];p.phase=phase;
    if (phase==='held') delete p.deadline;
    state.parked['m/t99']={...p,address:'m/t99'};
    state.cooldown[f.t.address]={core:f.t.core,at:f.io.now()};f.files.writeState(state);
    const entries=plan(f,'parked',[f.t.address,f.t.address,'m/t98']);
    assert.equal(entries.length,2);assert.ok(entries[0].stamp);assert.ok(entries[1].skip);
    assert.deepEqual(f.history,[['park','m/t7']]);assert.ok(closeOne(entries[0],f.files,f.io).closed);
    assert.equal(f.parked(),undefined);assert.ok(f.files.readState().parked['m/t99']);
    assert.equal(f.files.readState().cooldown[f.t.address],undefined);
    assert.throws(()=>closeOne(entries[0],f.files,f.io));assert.deepEqual(f.history,[['park','m/t7'],['kill','m/t7']]);
  }
});
test('manual live close accepts a reviewed active tab before 24h, with no park',ctx=>{
  const f=fixture(ctx);f.pane.visible=true;f.t.status_ms=f.io.now();
  const [entry]=plan(f,'live');assert.equal(entry.visible,true);assert.ok(entry.stamp);
  assert.ok(plan(f,'parked')[0].skip);assert.throws(()=>closeOne({...entry,group:'parked'},f.files,f.io));
  assert.throws(()=>closeOne({...entry,stamp:undefined},f.files,f.io));
  assert.throws(()=>closeOne({...entry,stamp:'wrong'},f.files,f.io));
  assert.ok(closeOne(entry,f.files,f.io).closed);assert.deepEqual(f.history,[['kill','m/t7']]);
});
test('no implicit all, wrong groups, pending parks, or active children',ctx=>{
  const f=parkFixture(ctx);assert.throws(()=>plan(f,'live',[]));assert.throws(()=>plan(f,'all'));
  f.pane.children=1;assert.ok(plan(f,'live')[0].skip);f.pane.children=0;
  f.io.park=()=>({pending:true});f.scan();f.detach();assert.ok(plan(f)[0].skip);assert.ok(plan(f,'live')[0].skip);
  assert.deepEqual(f.history,[]);
});
for (const [reason,change] of Object.entries(changes)) test('manual confirmation skips '+reason,ctx=>{
  const f=parkFixture(ctx);f.scan();const [entry]=plan(f);assert.ok(entry.stamp);change(f);
  assert.throws(()=>closeOne(entry,f.files,f.io));assert.ok(f.parked());assert.deepEqual(f.history,[['park','m/t7']]);
});
test('last-second archival, foreground and layout changes stop manual close',ctx=>{
  for(const change of ['archive','swap','pane','shell','newChild','replacedCore']) {
    const f=fixture(ctx);const [entry]=plan(f,'live');assert.ok(entry.stamp);
    const detail=f.io.detail;
    f.io.detail=address=>{
      const latest=detail(address);
      if(change==='archive') f.files.writeArchive({version:1,items:{x:{id:'x',app:'opencode',terminal:'m/t7',machine:'m',starred:true}}});
      if(change==='swap') latest.foreground.pid++;
      if(change==='shell') latest.foreground.name='zsh';
      if(change==='replacedCore') latest.core='other';
      return latest;
    };
    f.io.protectedBy=()=>{if(change==='pane') f.pane.visible=true;if(change==='newChild') f.world.parents=['t7'];return false;};
    assert.throws(()=>closeOne(entry,f.files,f.io));assert.deepEqual(f.history,[]);
  }
});
test('an ambiguous manual kill is checked once and leaves unconfirmed records intact',ctx=>{
  for(const finished of [false,true]) {
    const f=parkFixture(ctx);f.scan();const [entry]=plan(f);let calls=0;
    f.io.kill=()=>{calls++;if(finished) f.t.state='finished';throw Error('timeout');};
    if(finished) assert.ok(closeOne(entry,f.files,f.io).closed);else assert.throws(()=>closeOne(entry,f.files,f.io),/确认/);
    assert.equal(calls,1);assert.equal(!!f.parked(),!finished);
  }
});

test('recognizes pi-launcher.js and @opencode/cli wrapper interpreters on Windows',()=>{
  const base={state:'live',reported:true,foreground:{pid:99,name:'node.exe',argv:['node.exe','']}};
  assert.equal(agent({...base,status:{app:'pi'},foreground:{...base.foreground,argv:['node.exe','C:\\demo\\.pi\\agent\\bin\\pi-launcher.js']}}),true);
  assert.equal(agent({...base,status:{app:'pi'},foreground:{...base.foreground,argv:['node.exe','C:\\demo\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js']}}),true);
  assert.equal(agent({...base,status:{app:'opencode'},foreground:{...base.foreground,argv:['node.exe','C:\\demo\\node_modules\\@opencode\\cli\\bin\\opencode']}}),true);
  assert.equal(agent({...base,status:{app:'pi'},foreground:{...base.foreground,argv:['node.exe','C:\\demo\\random-script.js']}}),false);
});

test('localIdle applies a shorter idle timeout to local terminals without affecting remote machines',ctx=>{
  const f=fixture(ctx);
  // Add a local terminal alongside the remote terminal m/t7.
  const localT={...structuredClone(f.t),address:'t9',core:'local1',labels:{'herdr.space':'spL','herdr.tab':'tbL'}};
  const localPane={space:'spL',tab:'tbL',space_name:'local',visible:false,app:'opencode',status:'idle'};
  f.world.cores.set(null,'local1');
  f.world.terminals.set('t9',localT);
  f.view.panes.set('t9',localPane);
  const origDetail=f.io.detail;
  f.io.detail=addr=>structuredClone(addr==='t9'?localT:origDetail(addr));
  const origKill=f.io.kill;
  f.io.kill=addr=>{
    if(addr!=='t9')return origKill(addr);
    f.history.push(['kill','t9']);f.world.terminals.delete('t9');return {...localT,state:'finished'};
  };
  configure(f,{idle:24*HOUR,localIdle:2*HOUR});
  // At +3h from status_ms (100): local t9 is past 2h, remote m/t7 is still well under 24h.
  f.advance(-(rules.idle)+3*HOUR);
  f.scan();
  assert.deepEqual(f.history,[['kill','t9']]);
  assert.equal(f.world.terminals.has('m/t7'),true);
});

test('startup requires an explicitly enabled saved policy, and never starts a second worker',ctx=>{
  const f=fixture(ctx),ensure=()=>tidy('ensure','',f.files,f.io);
  assert.equal(ensure().action,'disabled');configure(f,{autoClose:false});assert.equal(ensure().action,'disabled');
  assert.equal(f.history.length,0);configure(f,{localIdle:HOUR});assert.equal(ensure().action,'start');
  f.world.terminals.set('t1',{address:'t1',name:'auto-tidy',argv:f.history[0].slice(-3)});
  ensure();assert.equal(f.history.length,1);assert.equal(f.files.readState().schedule.localIdle,HOUR);
});
