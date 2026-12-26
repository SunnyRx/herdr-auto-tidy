import {div} from 'gpui-kit';
import {h_flex,v_flex} from 'gpui-base';
import {appHome,checking,exec} from 'herdr';
import {uiText} from './language.js';

const local = entry => !entry.address.includes('/');
const unavailable = panel => panel.busy || panel.loading || panel.problem || checking();
const click = fn => (_,cx) => { cx.stop_propagation(); fn(cx); };

async function request(action,data) {
  const result=await exec('node',[appHome()+'/mods/auto-tidy/close.mjs',action,JSON.stringify(data)],{timeout:120000});
  if (result.code!==0) throw Error('请求未确认，请刷新核实');
  const reply=JSON.parse(result.stdout);
  if (!reply.ok) throw Error(reply.message || '请求未确认');
  return reply;
}

function review(panel,group,addresses,cx) {
  if (unavailable(panel) || panel.review || !addresses.length) return;
  panel.busy='preview'; panel.note='正在核对终端…'; cx.notify();
  cx.spawn(async cx=>{
    try {
      const {entries}=await request('preview',{group,addresses});
      if (!Array.isArray(entries) || entries.length!==addresses.length ||
          entries.some((e,i)=>e.address!==addresses[i] || !(e.stamp || e.skip))) throw Error('终端列表已变化，请刷新');
      // This list only exists in memory. A reload, a persisted tab prop or a
      // change to the live list cannot add a target to a pending confirmation.
      panel.review={group,entries,localOnly:false,canSave:!!panel.companion}; panel.note='';
    } catch (e) { panel.note=String(e.message ?? e); }
    finally { panel.busy=null; cx.notify(); }
  });
}

function confirm(panel,review,targets,cx,save=false) {
  if (unavailable(panel) || panel.review!==review || !targets.length) return;
  panel.busy='closing'; cx.notify();
  cx.spawn(async cx=>{
    const issues=[];
    let closed=0;
    for (const [i,{address,stamp}] of targets.entries()) {
      review.progress=tr=>tr('正在关闭 {0} / {1}',i+1,targets.length); cx.notify();
      try {
        const reply=await request('confirm',{group:review.group,address,stamp,save});
        if (!reply.closed) throw Error('未确认关闭');
        closed++;
        if (reply.warning) issues.push({address,skip:reply.warning});
      } catch (e) { issues.push({address,skip:String(e.message ?? e)}); }
    }
    panel.picked[review.group].clear();
    const missed=targets.length-closed;
    const summary=tr=>tr.zh?
      `已${save?'收藏并':''}关闭 ${closed} 个终端`+(missed?`，另有 ${missed} 个未确认关闭`:''):
      `${save?'Starred and closed':'Closed'} ${closed} terminal${closed===1?'':'s'}.`+(missed?` Unconfirmed closures: ${missed}.`:'');
    panel.review=issues.length ? {group:review.group,entries:issues,summary} : null;
    panel.note=summary;
    try { await panel.load(cx); } finally { panel.busy=null; cx.notify(); }
  });
}

function button(id,label,color,fn,tip=label) {
  return h_flex().id(id).h(26).px(6).flex_none().rounded(5).items_center().cursor_pointer()
    .text_size(12).text_color(color).accessibility_label(tip).tooltip(tip)
    .hover(s=>s.bg(color+'18')).on_click(click(fn)).child(label);
}

export function closeTools(panel,t,group,addresses,tr) {
  const picked=panel.picked[group], available=new Set(addresses);
  for (const address of picked) if (!available.has(address)) picked.delete(address);
  const update=(cx,change)=>{
    if (unavailable(panel) || panel.review) return;
    change(); panel.note=''; cx.notify();
  };
  const chosen=addresses.filter(a=>picked.has(a));
  const targets=chosen.length?chosen:addresses;
  const label=chosen.length?tr('关闭所选 ({0})',chosen.length):tr('全部关闭');
  return {
    available,picked,
    toolbar: addresses.length ? h_flex().items_center().gap(3)
      .child(button('select-'+group,tr(chosen.length?'清空选择':'全选'),t.muted,cx=>update(cx,()=>{
        if (chosen.length) picked.clear(); else addresses.forEach(a=>picked.add(a));
      })))
      .child(button('close-'+group,label,t.ansi1,cx=>review(panel,group,targets,cx),
        tr('关闭本组 {0} 个符合条件的 Agent，先核对名单',targets.length))) : null,
    box(address) {
      const yes=picked.has(address);
      return h_flex().id('pick-'+address).w(21).h(30).flex_none().items_center().justify_center().cursor_pointer()
        .accessibility_label(`${tr(yes?'取消选择':'选择')} ${address}`).tooltip(`${tr(yes?'取消选择':'选择')} ${address}`)
        .on_click(click(cx=>update(cx,()=>yes?picked.delete(address):picked.add(address))))
        .child(h_flex().size(14).rounded(3).items_center().justify_center().border_1().border_color(yes?t.accent:t.dim)
          .when(yes,el=>el.bg(t.accent).text_color(t.accent_foreground).text_size(11).child('✓')));
    },
    single: address => button('close-one-'+address,tr('关闭'),t.ansi1,cx=>review(panel,group,[address],cx),tr('结束终端 {0} 并释放内存',address)),
  };
}

export function renderReview(panel,t,bare) {
  const r=panel.review,tr=uiText();
  const ready=r.entries.filter(e=>!e.skip), here=ready.filter(local), remote=ready.length-here.length;
  const targets=r.localOnly ? here : ready;
  const cancel=cx=>{
    if (panel.busy || panel.review!==r) return;
    panel.review=null; cx.notify();
  };
  const list=v_flex().id('close-list').flex_1().min_h(0).overflow_y_scrollbar();
  for (const entry of r.entries) {
    if (r.localOnly && !local(entry)) continue;
    const detail=entry.skip ? `${tr('跳过')} · ${tr(entry.skip)}` : [local(entry)?tr('本机'):'',entry.address,entry.visible?tr('当前标签页'):'',
      entry.pinned?tr('已置顶'):'',entry.starred?tr('已收藏 · 保护已关'):'',entry.unread?tr('完成结果未查看'):''].filter(Boolean).join(' · ');
    list.child(v_flex().id('review-'+entry.address).flex_none().py(7).gap(2)
      .child(div().id('review-title-'+entry.address).truncate().text_color(t.foreground).tooltip(entry.title || entry.address).child(entry.title || entry.address))
      .child(div().text_size(11.5).text_color(entry.skip?t.blocked:t.muted).child(detail)));
  }
  const scope=tr(r.group==='parked'?'已停放':'运行中');
  const question=tr.zh?`确认关闭 ${targets.length} 个终端`:`Close ${targets.length} terminal${targets.length===1?'':'s'}?`;
  const title=r.summary?tr(r.summary):ready.length?`${scope} · ${question}`:tr('没有可以关闭的终端');
  return v_flex().id('tidy-review').track_focus(panel.focus).size_full().min_h(0).p(14).gap(10).text_size(13)
    .when(!bare,el=>el.bg(t.popover))
    .on_key_down((e,cx)=>{if(e.key==='escape'){cx.stop_propagation();cancel(cx);}})
    .child(div().text_color(t.foreground).font_semibold().flex_none().child(title))
    .when(ready.length>0,el=>el.child(h_flex().flex_none().items_center().justify_between()
      .child(div().text_size(12).text_color(t.muted).child(`${tr('本机')} ${here.length}   ·   ${tr('远程')} ${r.localOnly?0:remote}`))
      .when(here.length>0 && remote>0 && !panel.busy,line=>line.child(button('close-local',tr(r.localOnly?'包含远程':'仅本机'),t.accent,cx=>{
        if (panel.review!==r || panel.busy) return;
        panel.review={...r,localOnly:!r.localOnly}; cx.notify();
      }))))
      .child(div().text_size(12).text_color(t.blocked).flex_none().child(
        (here.length===0?tr('只释放远程机器的内存。'):'')+tr('将结束整个终端及其前台进程，未保存的输入可能丢失。关闭后无法直接找回。'))))
    .child(list)
    .when(r.canSave && !panel.busy && targets.length>0,el=>el.child(v_flex().flex_none().gap(5)
      .child(div().text_size(11.5).text_color(t.muted).child(tr('选择「收藏并关闭」时，只关闭成功保存且能识别原会话的终端。')))
      .child(button('save-close',tr('收藏并关闭 ({0})',targets.length),t.accent,cx=>confirm(panel,r,targets,cx,true)).bg(t.accent+'15').justify_center())))
    .child(h_flex().flex_none().border_t(1).border_color(t.border).pt(10).items_center().justify_between()
      .when(!panel.busy,el=>el.child(button('cancel-close',tr(ready.length?'取消':'返回'),t.muted,cancel)))
      .when(!panel.busy && targets.length>0,el=>el.child(button('confirm-close',tr('确认关闭 ({0})',targets.length),t.ansi1,cx=>confirm(panel,r,targets,cx)).bg(t.ansi1+'18').font_semibold()))
      .when(!!panel.busy,el=>el.child(div().text_color(t.muted).child(tr(r.progress || '正在更新…')))));
}
