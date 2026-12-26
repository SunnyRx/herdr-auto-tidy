// A preview never ends a process. Confirmation binds one terminal to the
// exact conversation, activity and location the user reviewed.
import {createHash} from 'node:crypto';
import {jsonReply} from './i18n.js';
import {detached, identity, isMain, machineOf, sameConversation, sessionEvidence, store, titleOf} from './lib.js';
import {bookmark} from './bookmarks.js';
import {hasChildren, matchesPane, quiet, system} from './reaper.mjs';
import {effectiveRules,guardFavorites,hasUnread,isPinned} from './schedule.js';

function checkGroup(group) {
  if (group !== 'parked' && group !== 'live') throw Error('请选择已停放或运行中的对话');
}

function inspect(group, address, t, world, view, state, now) {
  if (!t || t.address !== address || !t.core || t.core !== world.cores.get(machineOf(address)))
    throw Error('机器离线或终端已退出');
  if (!world.complete) throw Error('有机器离线，无法核实子终端');
  if (!quiet(t,now,{idle:0})) throw Error('仅允许关闭状态明确的空闲或已完成 Agent');
  const pane = view.panes.get(address), p = state.parked[address];
  const pinned=isPinned(t) || isPinned(pane);
  if (pinned && effectiveRules(state.schedule).protectPinned) throw Error('已置顶，取消置顶后才能关闭');
  if (hasChildren(t,world) || pane?.children) throw Error('仍有关联的子终端');
  if (group === 'parked') {
    if (pane || !detached(t) || p?.address !== address || !['held','parked'].includes(p.phase) || !sameConversation(t,p))
      throw Error('停放记录与当前进程不符，请先找回核实');
  } else if (p || !matchesPane(t,pane)) {
    throw Error('窗格已变化，请刷新');
  }
  // Pass only a short comparison value back through the Windows command line.
  const stamp = createHash('sha256').update(JSON.stringify([group,address,identity(t),t.turn,t.status_ms,
    t.status.state,sessionEvidence(t),p?.requested_at,p?.phase,
    pane?.space,pane?.tab,pane?.pane,!!pane?.visible,pane?.status,pinned,state.schedule?.revision])).digest('hex');
  return {address,title:titleOf(t) || address,visible:!!pane?.visible,stamp,pinned,
    unread:hasUnread(t,pane) || !!p?.unread};
}

function message(e) {
  return e.code || e.status != null ? '无法核实终端，请检查连接和存档' : e.message;
}

export function preview({group,addresses},files=store(),io=system) {
  checkGroup(group);
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(a=>typeof a!=='string' || !a))
    throw Error('未选择要关闭的终端');
  const archive=files.readArchive(), state=files.readState();
  const view=io.layout(), world=io.snapshot();
  return [...new Set(addresses)].map(address=>{
    try {
      const t=world.terminals.get(address);
      const entry=inspect(group,address,t,world,view,state,io.now());
      entry.starred=io.protectedBy(t,archive);
      if (entry.starred && guardFavorites(effectiveRules(state.schedule),files.favoritesInstalled)) throw Error('收藏保护中');
      return entry;
    } catch (e) { return {address,skip:message(e)}; }
  });
}

export function closeOne({group,address,stamp,save=false},files=store(),io=system) {
  checkGroup(group);
  if (typeof save!=='boolean') throw Error('无效的收藏选项');
  if (typeof address !== 'string' || !address || typeof stamp !== 'string' || !stamp) throw Error('请重新确认关闭对象');
  return files.locked(()=>{
    const archive=files.readArchive(), state=files.readState();
    const validate=(t,world,view)=>{
      if (inspect(group,address,t,world,view,state,io.now()).stamp !== stamp) throw Error('会话、位置或活动状态已变化');
    };
    const before=io.snapshot(), t=before.terminals.get(address);
    validate(t,before,io.layout());
    const rules=effectiveRules(state.schedule),starred=io.protectedBy(t,archive);
    if (starred && guardFavorites(rules,files.favoritesInstalled)) throw Error('收藏保护中');
    // A failed bookmark request must never fall through to an ordinary close.
    let session;
    if (save) {
      if (!files.favoritesInstalled()) throw Error('Favorites 不可用，已保留终端');
      session=io.identify(t,undefined,true);
      if (!session) throw Error('无法确认可恢复的原会话，已保留终端');
    }
    // Session lookup can be slow. Check the pane, all child relationships,
    // foreground process and files again before sending a single explicit kill.
    const view=io.layout(), world=io.snapshot();
    validate(world.terminals.get(address),world,view);
    const fresh={core:t.core,...io.detail(address)};
    validate(fresh,world,view);
    if (JSON.stringify(files.readArchive()) !== JSON.stringify(archive) ||
        JSON.stringify(files.readState()) !== JSON.stringify(state)) throw Error('收藏或停放记录已变化');

    if (save) {
      const item=bookmark(fresh,view.panes.get(address) ?? state.parked[address],session,io.now());
      if (!item.can_resume || !item.cwd || !files.favoritesInstalled()) throw Error('无法安全收藏，已保留终端');
      const existing=archive.items[item.id];
      if (existing) {
        if (!starred || !existing.starred || existing.core!==t.core || existing.session_id!==item.session_id ||
            existing.pi_id!==item.pi_id || existing.cwd!==item.cwd || !existing.can_resume)
          throw Error('原收藏与当前会话不符，已保留终端');
      } else {
        archive.items[item.id]=item;
        files.writeArchive(archive);
      }
      if (JSON.stringify(files.readArchive())!==JSON.stringify(archive)) throw Error('收藏写入未确认，已保留终端');
      // If anything changes after verifying the bookmark, retain both the
      // saved item and its process.
      const lastView=io.layout(),last=io.snapshot();
      validate(last.terminals.get(address),last,lastView);
      validate({core:t.core,...io.detail(address)},last,lastView);
      if (!files.favoritesInstalled() || JSON.stringify(files.readArchive())!==JSON.stringify(archive) || JSON.stringify(files.readState())!==JSON.stringify(state))
        throw Error('收藏插件或存档已变化，已保留终端');
    }

    if (starred && guardFavorites(rules,files.favoritesInstalled)) throw Error('收藏保护状态已变化，已保留终端');
    const ended=r=>r?.address===address && r.created_ms===t.created_ms && r.state==='finished';
    let result;
    try { result=io.kill(address); } catch { /* The Core may have accepted the request. */ }
    if (!ended(result)) {
      try { result=io.detail(address); } catch { /* Do not replay a kill. */ }
      if (!ended(result)) throw Error('未能确认关闭，请刷新核实');
    }
    // Retain the Core's finished terminal and the agent's own conversation files.
    if (state.parked[address] || state.cooldown[address]) {
      delete state.parked[address]; delete state.cooldown[address];
      try { files.writeState(state); }
      catch { return {closed:true,warning:'已关闭，停放记录待刷新'}; }
    }
    return {closed:true,saved:save};
  });
}

if (isMain(import.meta.url)) {
  try {
    const [action,json]=process.argv.slice(2), request=JSON.parse(json);
    if (action==='preview') console.log(jsonReply({ok:true,entries:preview(request)}));
    else if (action==='confirm') console.log(jsonReply({ok:true,...closeOne(request)}));
    else throw Error('未知关闭操作');
  } catch (e) { console.log(jsonReply({ok:false,message:message(e)})); }
}
