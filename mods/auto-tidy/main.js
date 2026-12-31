import {h_flex,v_flex} from 'gpui-base';
import {agents,props,terminals,theme} from 'herdr';
import {Panel,location,report,statusName} from './panel.js';
import {closeTools,renderReview} from './close-ui.js';
import {dismissSettings,openSettings,policy,renderSettings,runner,summary} from './schedule-ui.js';
import {guardFavorites,isPinned} from './schedule.js';

const idle=status=>status==='idle'||status==='done';
function phase(p,terminal,tr) {
  if(!terminal || terminal.state!=='live')return tr('离线或已退出');
  if(terminal.status && !idle(terminal.status))return statusName(terminal.status,tr);
  if(p.phase==='pending')return tr('等待确认停放');
  if(p.phase!=='parked'||!p.deadline)return tr('已暂停自动关闭');
  const d=new Date(p.deadline);
  return tr('最早 {0} 关闭',`${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`);
}

export default class AutoTidy extends Panel {
  init(values,cx) {
    this.picked={parked:new Set(),live:new Set()};this.review=null;
    super.init(values,cx);
  }
  async load(cx) {
    const first=this.loading;
    await super.load(cx);
    if(first && !this.loading && !this.problem && this.schedule?.autoClose===true && !runner(terminals()))
      this.act('ensure','',cx);
  }
  handleCommand(command,cx) {
    if(command==='settings') {
      if(this.editor)dismissSettings(this,cx);
      else openSettings(this,cx);
    }
  }
  render() {
    const t=theme(),bare=props()?.bare===true;
    if(this.editor)return renderSettings(this,t,bare);
    if(this.review)return renderReview(this,t,bare);
    const {text,button,heading,row,body,page,tr}=this.controls(t,bare);
    if(this.loading)return page.child(body.child(text(tr('读取终端中…'))));
    let rules;
    try {rules=policy(this);} catch(e) {return page.child(body).child(text(tr(e.message),t.blocked).p(12));}
    const all=terminals(),byAddress=new Map(all.map(x=>[x.address,x]));
    const saved=new Set(this.items.map(i=>i.terminal));
    const live=agents();
    const pinned=new Set([...all,...live].filter(isPinned).map(x=>x.address));
    const protectedPin=address=>rules.protectPinned && pinned.has(address);
    const protectStars=guardFavorites(rules,()=>!!this.companion);
    const closable=address=>!(protectStars && saved.has(address)) && !protectedPin(address);
    const parked=this.parked.filter(p=>!live.some(a=>a.address===p.address) && !byAddress.get(p.address)?.labels?.['herdr.space']);
    const parkedTools=closeTools(this,t,'parked',parked.filter(p=>{
      const terminal=byAddress.get(p.address);
      return closable(p.address) && ['held','parked'].includes(p.phase) && terminal?.state==='live' && idle(terminal.status);
    }).map(p=>p.address),tr);
    const liveTools=closeTools(this,t,'live',live.filter(a=>closable(a.address) && idle(a.status) && !a.program?.shell).map(a=>a.address),tr);
    const status=(address,s)=>protectedPin(address)?tr('置顶保护中'):pinned.has(address)?`${tr('已置顶')} · ${s}`:s;
    const star=address=>saved.has(address)?text(tr('已收藏'),t.done):this.companion?button('star',address,tr('收藏')):null;
    body.child(heading(tr('已停放'),parked.length,parkedTools));
    if(!parked.length)body.child(text(tr('没有待找回的终端。')).py(6));
    for(const p of parked) {
      body.child(row('parked-'+p.address,p.title || p.address,location(p,tr),status(p.address,phase(p,byAddress.get(p.address),tr)),
        'restore',p.address,tr('找回'),star(p.address),parkedTools));
    }
    body.child(heading(tr('运行中'),live.length,liveTools));
    if(!live.length)body.child(text(tr('没有正在报告状态的 Agent。')).py(6));
    for(const a of live) {
      const state=a.status==='done' && rules.protectDone?tr('已完成 · 未查看'):statusName(a.status,tr);
      body.child(row('live-'+a.address,report(a,byAddress),location(a,tr),status(a.address,state),
        'focus',a.address,tr('前往'),star(a.address),liveTools));
    }
    const task=runner(all);
    const h=this.health;
    const verified=task && h?.version===2 && (!task.pid || task.pid===h.pid) && Date.now()-h.at<h.rules?.interval*2+60000 &&
      ['autoClose','mode','idle','localIdle','grace','protectDone','protectPinned','protectFavorites'].every(key=>h.rules[key]===rules[key]);
    const applied=verified && (h.rules.revision??0)===rules.revision;
    const worker=!rules.autoClose?'自动关闭已停用':!task?'自动整理未运行':!applied?'等待后台应用设置':
      h.status==='offline'?'机器离线，暂停整理':h.status==='skipped'?'上轮整理已跳过':'自动整理运行中';
    const schedule=summary(rules,tr);
    const line=text(tr(worker),!rules.autoClose?t.muted:applied && h.status==='ok'?t.done:t.blocked);
    const settings=h_flex().id('edit-settings').flex_none().px(6).py(5).rounded(5).items_center().cursor_pointer()
      .text_color(t.accent).text_size(12).hover(s=>s.bg(t.hover)).on_click((_,cx)=>openSettings(this,cx)).child(tr('设置'));
    return page.child(body).child(v_flex().flex_none().border_t(1).border_color(t.border).px(14).py(8).gap(2)
      .when(!bare,el=>el.bg(t.chrome))
      .child(h_flex().items_center().gap(4).child(line.flex_1())
        .when(!task && rules.autoClose,c=>c.child(button('start','',tr('启动整理')))).child(settings))
      .child(text(schedule,t.muted,11.5).id('rule-summary').tooltip(schedule)));
  }
}
