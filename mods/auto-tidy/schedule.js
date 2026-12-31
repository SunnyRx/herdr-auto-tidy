// Shared by the GPUI view and the worker. Persist whole minutes as milliseconds.
export const MINUTE=60000, HOUR=60*MINUTE;
export const defaults={idle:24*HOUR,grace:6*HOUR,interval:5*MINUTE};
const preferences={protectDone:true,protectPinned:true,protectFavorites:true,foldSpaces:false};
export const idleFor=(t,rules)=>!t?.address?.includes('/') && rules.localIdle ? rules.localIdle : rules.idle;

// Only a complete installation can opt out. An update or an uninstall must
// never silently make previously protected terminals eligible for a kill.
export const guardFavorites=(rules,installed)=>rules.protectFavorites || !installed();

// Herdr's Pin button writes a label shared by all clients. AgentInfo also
// exposes the decoded flag. The CLI's terminal.list/get only carry the label.
export function isPinned(t) {
  return t?.pinned===true || !!t?.labels?.['herdr.pinned'];
}
export function hasUnread(t,pane) {
  return pane?.status==='done' || t.status?.state==='done' || Object.values(t.records??{}).some(r=>r?.state==='done');
}
export function exempt(t,pane,rules) {
  return (rules.protectPinned && (isPinned(t) || isPinned(pane))) ||
    (rules.protectDone && hasUnread(t,pane));
}

function validTime(ms) {
  return Number.isSafeInteger(ms) && ms>=MINUTE && ms%MINUTE===0 && ms<=Number.MAX_SAFE_INTEGER/2;
}
export function parseDuration(value,unit) {
  const text=String(value).trim();
  // A finite decimal number of hours that represents whole minutes is a
  // multiple of 0.05. Work in hundredths so 1.1 hours is exactly 66 minutes.
  const parts=/^(\d+)(?:\.(\d{1,2})0*)?$/.exec(text);
  if(!parts || ![MINUTE,HOUR].includes(unit))return null;
  const hundredths=Number(parts[1])*100+Number((parts[2]??'').padEnd(2,'0'));
  const ms=hundredths*(unit/100);
  return validTime(ms)?ms:null;
}
export function duration(ms,zh=true) {
  if(!zh) {
    const [n,unit]=ms%HOUR===0?[ms/HOUR,'hour']:ms%MINUTE===0?[ms/MINUTE,'minute']:[ms/1000,'second'];
    return `${n} ${unit}${n===1?'':'s'}`;
  }
  if(ms%HOUR===0)return `${ms/HOUR} 小时`;
  if(ms%MINUTE!==0)return `${ms/1000} 秒`;
  return `${ms/MINUTE} 分钟`;
}
export function validateSchedule(config) {
  if(config?.version!==1 || !Number.isSafeInteger(config.revision) || config.revision<1 ||
    typeof config.autoClose!=='boolean' || !['direct','park'].includes(config.mode) ||
    !validTime(config.idle) || !validTime(config.grace) ||
    (config.localIdle!==undefined && config.localIdle!==null && !validTime(config.localIdle)))
    throw Error('整理设置无效，已暂停自动操作');
  const {version,revision,autoClose,mode,idle,grace}=config;
  const rules={version,revision,autoClose,mode,idle,grace};
  if(config.localIdle)rules.localIdle=config.localIdle;
  for(const [key,fallback] of Object.entries(preferences)) {
    const value=config[key]===undefined?fallback:config[key];
    if(typeof value!=='boolean')throw Error('整理设置无效，已暂停自动操作');
    rules[key]=value;
  }
  return rules;
}
export function effectiveRules(config,base=defaults) {
  // A saved v1 policy keeps its original mode and durations.
  if(config===undefined)return {...base,...preferences,revision:0,autoClose:true,mode:'direct'};
  const rules=validateSchedule(config);
  if(!rules.autoClose)return {...rules,interval:base.interval};
  const shortestIdle=rules.localIdle?Math.min(rules.idle,rules.localIdle):rules.idle;
  const shortest=rules.mode==='direct'?shortestIdle:Math.min(shortestIdle,rules.grace);
  const interval=Math.min(base.interval,Math.max(30000,Math.floor(shortest/10)));
  return {...rules,interval};
}
export function updateSchedule(state,request) {
  const revision=effectiveRules(state.schedule).revision;
  if(request?.revision!==revision)throw Error('其他窗口已更新设置，请返回后重新打开');
  const next=validateSchedule({...request,revision:revision+1});
  // Direct closing only applies to attached agents. Preserve any unread state
  // we could observe before parking, even if Core only reported idle.
  for(const item of Object.values(state.parked)) {
    if(!['pending','parked'].includes(item?.phase))continue;
    if(!next.autoClose || next.mode==='direct' || (next.protectDone && (item.unread || item.status==='done'))) {
      item.phase='held';delete item.deadline;
    }
  }
  state.schedule=next;
  return next;
}
