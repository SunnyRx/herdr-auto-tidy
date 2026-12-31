import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { join } from 'node:path';
import { agent, app, attached, canonical, detached, detail, hc, identity, isIdle, isMain,
  home, layout, localId, machineOf, record, sameConversation, sameProcess, sameTerminal, sessionEvidence, snapshot, store } from './lib.js';
import { protectedBy, identifySession } from './session.js';
import {defaults,effectiveRules,exempt,guardFavorites,hasUnread,idleFor} from './schedule.js';
import {defaultLanguage,translator} from './i18n.js';
import {diagnostics} from './diagnostics.mjs';

const tr=translator(defaultLanguage);

export function settings(env = process.env) {
  function duration(key, fallback, min = 1) {
    const n = Number(env[key.replace('ATTIC_', 'AUTOTIDY_')] ?? env[key] ?? fallback);
    if (!Number.isSafeInteger(n) || n < min || n > 2147483647) throw Error(tr('无效的时间设置 {0}',key));
    return n;
  }
  return {idle: duration('ATTIC_IDLE_MS', defaults.idle), grace: duration('ATTIC_GRACE_MS', defaults.grace),
    interval: duration('ATTIC_TICK_MS', defaults.interval, 30000)};
}

export const system = {
  snapshot, layout, detail, now: Date.now,
  park: address => app('do','terminal.park','--terminal',address),
  kill: address => JSON.parse(hc(['kill',address,'--json'])),
  protectedBy, identify:identifySession,
};

const fingerprint=t=>createHash('sha256').update(sessionEvidence(t)).digest('hex');
export function pending(t, pane, now) {
  return { ...identity(t), address:t.address, space:pane.space, tab:pane.tab, space_name:pane.space_name,
    fingerprint:fingerprint(t), status_ms:t.status_ms, turn:t.turn, status:t.status.state,
    unread:hasUnread(t,pane), requested_at:now, phase:'pending' };
}

function unchanged(t, p) {
  return sameConversation(t,p) && fingerprint(t)===p.fingerprint && t.status_ms === p.status_ms && t.status?.state === p.status &&
    t.turn === p.turn && Number.isSafeInteger(p.requested_at) && p.requested_at >= t.status_ms;
}
export function quiet(t, now, rules) {
  return agent(t) && isIdle(t.status.state) && t.created_ms > 0 && t.pid > 0 &&
    Number.isSafeInteger(t.status_ms) && t.status_ms >= t.created_ms && now - t.status_ms >= idleFor(t, rules) &&
    Number.isSafeInteger(t.turn) && Object.values(t.records ?? {}).every(r => isIdle(r?.state));
}
export function hasChildren(t, world) {
  if (world.parents?.some(p=>localId(p)===localId(t.address))) return true;
  for (const child of world.terminals.values()) {
    if (!child.parent) continue;
    // Remote cores can supply local parent IDs. Be conservative if ambiguous.
    if (child.parent === t.address || localId(child.parent) === localId(t.address)) return true;
  }
  return false;
}
export function matchesPane(t, pane) {
  return attached(t) && pane && isIdle(pane.status) && pane.app === canonical(t.status?.app) &&
    t.labels['herdr.space'] === localId(pane.space) && t.labels['herdr.tab'] === localId(pane.tab);
}
function inPane(t, pane) { return pane?.visible===false && !pane.children && matchesPane(t,pane); }

// No decision relies on an address alone. A lost connection never implies exit.
export function decide(t, pane, state, world, now, rules, starred) {
  const p = state.parked[t.address];
  const cool = state.cooldown[t.address];
  if (p) {
    if (!record(p) || p.address !== t.address || !sameTerminal(t,p)) return 'hold';
    if (attached(t) && pane) {
      if (p.phase === 'pending' && now-p.requested_at < 60000) return 'wait';
      return 'returned';
    }
    if (p.phase === 'held') return 'wait';
    if (!rules.autoClose || rules.mode==='direct' || exempt(t,pane,rules) || (rules.protectDone && p.unread)) return 'hold';
    if (!unchanged(t,p) || !quiet(t,now,rules) || starred || hasChildren(t,world)) return 'hold';
    if (!detached(t) || pane) return p.phase === 'pending' ? 'wait' : 'hold';
    if (p.phase === 'pending') return 'confirm';
    if (p.phase !== 'parked' || !Number.isSafeInteger(p.parked_at) || p.parked_at < p.requested_at ||
        !Number.isSafeInteger(p.deadline) || p.deadline <= p.parked_at) return 'hold';
    if (world.complete && now >= Math.max(p.deadline,p.parked_at+(p.grace ?? rules.grace))) return 'kill';
    return 'wait';
  }
  if (!rules.autoClose || !world.complete || exempt(t,pane,rules)) return 'wait';
  if (cool && (cool.core !== t.core || !Number.isSafeInteger(cool.at) || now - cool.at < idleFor(t, rules))) return 'wait';
  if (!quiet(t,now,rules) || !inPane(t,pane) || starred || hasChildren(t,world)) return 'wait';
  return rules.mode==='direct'?'close-live':'park';
}

function saveDecision(action, state, t, now, rules) {
  const p = state.parked[t.address];
  if (action === 'returned') {
    delete state.parked[t.address];
    state.cooldown[t.address] = {core:t.core, at:now};
  } else if (action === 'hold') {
    if (!record(p) || p.phase === 'held') return false;
    p.phase = 'held'; delete p.deadline;
  } else if (action === 'confirm') {
    p.phase = 'parked'; p.parked_at = now; p.grace = rules.grace; p.deadline = now + rules.grace;
  } else return false;
  return true;
}

// All potentially slow work (session lookup, layout) precedes a fresh Core
// snapshot and one last read of the on-disk archive immediately before action.
function inspect(address, files, io, rules, dry, report) {
  const state = files.readState();
  if (effectiveRules(state.schedule).revision!==rules.revision) return;
  const archive = files.readArchive();
  const before = io.snapshot().terminals.get(address);
  if (!before) return;
  const guard = guardFavorites(rules,files.favoritesInstalled);
  const starred = guard && io.protectedBy(before, archive);
  const pane = io.layout().panes.get(address);
  const world = io.snapshot();
  const t = world.terminals.get(address);
  if (!t || !sameProcess(t,identity(before)) || t.status_ms !== before.status_ms || t.turn !== before.turn ||
      t.status?.app !== before.status?.app || t.status?.state !== before.status?.state) return;
  const now = io.now();
  const action = decide(t,pane,state,world,now,rules,starred);
  if (action === 'wait') return;
  if (dry) { report('would-' + action,address); return; }
  if (saveDecision(action,state,t,now,rules)) {
    files.writeState(state); report(action,address); return;
  }
  if (!['park','kill','close-live'].includes(action)) return;
  if (!sameConversation(t,identity(before)) || exempt(before,pane,rules)) return;
  const fresh = {core:t.core,...io.detail(address)};
  if (fresh.address !== address || !sameConversation(fresh,identity(t)) || fresh.turn !== t.turn ||
      fresh.status_ms !== t.status_ms || fresh.status?.state !== t.status?.state ||
      decide(fresh,pane,state,world,io.now(),rules,starred) !== action) return;
  // Pin can change on a second client. The app, not necessarily Core, knows
  // about an unread result. Recheck both before park and either kind of close.
  const lastPane=io.layout().panes.get(address),last=io.snapshot();
  const target=last.terminals.get(address);
  const stamp=sessionEvidence(t);
  if (!target || last.cores.get(machineOf(address))!==t.core || !sameConversation(target,identity(t)) ||
      target.status_ms!==t.status_ms || target.turn!==t.turn || target.status?.state!==t.status.state ||
      [before,fresh,target].some(x=>sessionEvidence(x)!==stamp) ||
      ['space','tab','pane','status'].some(k=>lastPane?.[k]!==pane?.[k]) ||
      decide(target,lastPane,state,last,io.now(),rules,starred)!==action) return;
  if (guard!==guardFavorites(rules,files.favoritesInstalled) || JSON.stringify(files.readArchive()) !== JSON.stringify(archive) ||
      JSON.stringify(files.readState()) !== JSON.stringify(state)) return;
  if (action === 'park') {
    // Write intent before dispatch. An ambiguous response may still take effect.
    state.parked[address] = pending(t,pane,now);
    delete state.cooldown[address];
    files.writeState(state);
    io.park(address);
    report('pending',address);
    const afterPane = io.layout().panes.get(address);
    const after = io.snapshot();
    const other = after.terminals.get(address);
    if (!other || afterPane || !detached(other)) return;
    const protectedStar=guardFavorites(rules,files.favoritesInstalled) && io.protectedBy(other,files.readArchive());
    const result = decide(other,afterPane,state,after,io.now(),rules,protectedStar);
    if (saveDecision(result,state,other,io.now(),rules)) { files.writeState(state); report(result,address); }
  } else {
    const result = io.kill(address);
    if (result?.address !== address || result.state !== 'finished' || result.created_ms !== t.created_ms) {
      throw Error(tr('没有收到关闭确认'));
    }
    // Keep the finished record and scrollback. No `hc rm` for user terminals.
    delete state.parked[address];delete state.cooldown[address];
    files.writeState(state); report('finished',address);
  }
}

export function tick({files=store(), io=system, rules:base=settings(), dry=false, report=console.log, onRules}={}) {
  // --watch and --once also work when launched before either UI has been used.
  if (!dry) files.locked(()=>files.setup());
  const state = files.readState();
  const rules=effectiveRules(state.schedule,base);
  onRules?.(rules);
  files.readArchive();
  if(!rules.autoClose && !Object.keys(state.parked).length)return true;
  const world = io.snapshot();
  const panes = io.layout().panes;
  for (const t of world.terminals.values()) {
    const p = state.parked[t.address];
    // Cheap first pass. Never run a CLI per shell. A held item has no deadline.
    if (p?.phase === 'held' && !panes.has(t.address)) continue;
    const pane=panes.get(t.address);
    if (!p && !(rules.autoClose && quiet(t,io.now(),rules) && inPane(t,pane) && !exempt(t,pane,rules))) continue;
    const visit = () => inspect(t.address,files,io,rules,dry,report);
    if (dry) visit(); else files.locked(visit);
  }
  // Only forget an absent terminal when its own machine explicitly confirms exit.
  if (!dry) for (const [address, p] of Object.entries(state.parked)) {
    if (world.terminals.has(address) || !p.core || world.cores.get(machineOf(address)) !== p.core) continue;
    let ended;
    try { ended = io.detail(address); } catch { continue; }
    if (ended.address === address && ended.state === 'finished' && ended.created_ms === p.created_ms) {
      files.locked(() => {
        const latest=files.readState();
        if (latest.parked[address]?.created_ms === p.created_ms) {
          delete latest.parked[address]; files.writeState(latest);
        }
      });
    }
  }
  return world.complete;
}

// Wake on a changed policy, not on our own heartbeat or parking writes. Use
// the timer alone on filesystems which cannot be watched.
export function waitForRules(folder,files,rules) {
  return new Promise(resolve=>{
    let watcher;
    const wake=()=>{clearTimeout(timer);watcher?.close();resolve();};
    const timer=setTimeout(wake,rules.interval);
    const check=()=>{
      try { if(effectiveRules(files.readState().schedule).revision!==rules.revision)wake(); }
      catch { /* Check again at the next scan. */ }
    };
    try {
      watcher=watch(folder,(_,name)=>{if(!name || name==='reaper-state.json')check();});
      watcher.on('error',()=>watcher.close());
      check();
    } catch { /* Timer only. */ }
  });
}

if (isMain(import.meta.url)) {
  const mode = process.argv[2] || '--dry-run';
  if (!['--watch','--once','--dry-run'].includes(mode)) throw Error(tr('使用 --dry-run、--once 或 --watch'));
  const base = settings();
  let rules = effectiveRules(undefined,base);
  const files = store();
  const heartbeat = status => files.heartbeat({version:2,pid:process.pid,at:Date.now(),rules,status});
  const log=mode==='--dry-run'?()=>{}:diagnostics(join(home,'data','attic'));
  const report = (event,...args) => {
    if(typeof args[0]==='string')log(event,{remote:args[0].includes('/')});
    console.log(new Date().toISOString(),event,...args);
  };
  log('start');
  report(mode);
  do {
    let failed=false;
    try {
      const complete = tick({files,rules:base,dry:mode==='--dry-run',report,onRules:current=>{
        if(mode!=='--watch' || rules.revision!==current.revision)report('policy',current);
        rules=current;
      }});
      const status=!rules.autoClose?'paused':complete?'ok':'offline';
      if (mode === '--watch') heartbeat(status);
      log('scan',{status});
      report('scan complete');
    }
    catch (e) {
      failed=true;
      log('scan',{status:'skipped'},e);
      report('scan skipped', tr(String(e.code??'error')));
      if (mode === '--watch') try { heartbeat('skipped'); } catch { /* disk unavailable */ }
      if (mode !== '--watch') process.exitCode = 1;
    }
    if (mode !== '--watch') break;
    if(failed)await delay(Math.min(30000,rules.interval));
    else await waitForRules(join(home,'data','attic'),files,rules);
  } while (true);
}
