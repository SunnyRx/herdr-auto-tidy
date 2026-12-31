import {join} from 'node:path';
import {jsonReply} from './i18n.js';
import {app,detail,hc,isMain,layout,snapshot,store} from './lib.js';
import {restore} from './bookmarks.js';
import {effectiveRules,updateSchedule} from './schedule.js';

const system={app,detail,hc,layout,snapshot,now:Date.now};
export function perform(action,target,files=store(),io=system) {
  if (!['start','ensure','restore','focus','configure'].includes(action)) throw Error('未知整理操作');
  return files.locked(()=>{
    if(action==='ensure') {
      // The default shown on a fresh install is not consent to run a worker.
      const schedule=files.readState().schedule;
      if(!schedule || !effectiveRules(schedule).autoClose)return {action:'disabled'};
      action='start';
    }
    files.setup();
    if(action==='configure') {
      const state=files.readState();
      const previous=effectiveRules(state.schedule),request=JSON.parse(target);
      const schedule=updateSchedule(state,{protectFavorites:previous.protectFavorites,...request});
      if(schedule.protectFavorites!==previous.protectFavorites && !files.favoritesInstalled())
        throw Error('需要安装完整的 Favorites 插件才能更改收藏保护');
      files.writeState(state);
      if(JSON.stringify(files.readState().schedule)!==JSON.stringify(schedule))throw Error('设置写入未确认，请刷新');
      return {action,schedule,message:schedule.autoClose?'已保存自动关闭设置':'已停用自动整理，仍可手动关闭'};
    }
    const world=io.snapshot();
    if (action==='start') {
      const live=[...world.terminals.values()].some(t=>!t.address.includes('/') && ['attic-reaper','auto-tidy'].includes(t.name));
      if (live) return {action,message:'自动整理已运行'};
      // A surviving child still makes its launcher ineligible for cleanup.
      io.hc(['run','--bg','--no-parent','--no-notify','--name','auto-tidy','--',
        process.execPath,join(import.meta.dirname,'reaper.mjs'),'--watch']);
      return {action,message:'已请求启动 AutoTidy'};
    }
    const t=world.terminals.get(target);
    if (!t) throw Error('终端离线或已退出');
    if (action==='focus') {
      if(!io.layout().panes.has(target)) throw Error('找不到窗格，请刷新');
      io.app('do','pane.focus','--terminal',target);
      return {action};
    }
    const state=files.readState();
    return restore(t,state.parked[target],files,state,io,true);
  });
}
if(isMain(import.meta.url)) {
  try { console.log(jsonReply({ok:true,...perform(...process.argv.slice(2,4))})); }
  catch(e) {console.log(jsonReply({ok:false,message:e.status!=null||e.code?'请检查 Herdr 窗口、机器连接和存档文件':e.message}));}
}
