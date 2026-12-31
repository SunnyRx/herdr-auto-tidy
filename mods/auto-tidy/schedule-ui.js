import {div} from 'gpui-kit';
import {h_flex,v_flex,Input,InputState,Switch} from 'gpui-base';
import {appHome,checking,exec,layout,terminals} from 'herdr';
import {defaults,duration,effectiveRules,HOUR,MINUTE,parseDuration} from './schedule.js';
import {uiText} from './language.js';

export const runner=all=>all.find(x=>x.name==='auto-tidy' && !x.address.includes('/') && x.state==='live');
export function policy(panel) {
  const base=panel.health?.rules;
  return effectiveRules(panel.schedule,base && !base.revision && base.idle && base.grace?base:defaults);
}
export function summary(r,tr) {
  if(!r.autoClose)return tr('不会自动停放或关闭终端');
  const idle=duration(r.idle,tr.zh);
  if(r.localIdle) {
    const local=duration(r.localIdle,tr.zh);
    return r.mode==='direct'
      ? tr('本机空闲 {0} / 远程 {1}后直接关闭',local,idle)
      : tr('本机 {0} / 远程 {1}后停放，再等 {2}关闭',local,idle,duration(r.grace,tr.zh));
  }
  return r.mode==='direct'?tr('空闲 {0}后直接关闭',idle):tr('空闲 {0}后停放，再等 {1}关闭',idle,duration(r.grace,tr.zh));
}
function field(ms) {
  const unit=ms%HOUR===0?HOUR:MINUTE;
  const input=InputState.new({value:String(ms/unit)});
  const f={unit,input};
  for(const event of ['change','focus','blur'])input.on(event,(_,cx)=>{
    if(event!=='change')f.focused=event==='focus';
    cx.notify();
  });
  return f;
}
function setField(f,ms) {
  f.unit=ms%HOUR===0?HOUR:MINUTE;
  f.input.set_value(String(ms/f.unit));
}
const read=f=>parseDuration(f.input.value(),f.unit);
function draftTimes(d) {
  // A hidden invalid field must never trap someone trying to turn off closing.
  const idle=read(d.idle) ?? (!d.autoClose?d.saved.idle:null);
  const grace=read(d.grace) ?? (!d.autoClose || d.mode==='direct'?d.saved.grace:null);
  const localIdle=!d.useLocalIdle?null:(read(d.localIdle) ?? (!d.autoClose?(d.saved.localIdle ?? 4*HOUR):null));
  return {idle,grace,localIdle};
}

export function openSettings(panel,cx) {
  if(panel.busy || panel.loading || panel.review || panel.editor || panel.problem || checking())return;
  let r;
  try {r=policy(panel);} catch(e) {panel.note=e.message;cx.notify();return;}
  panel.editor={saved:r,revision:r.revision,autoClose:r.autoClose,mode:r.mode,idle:field(r.idle),grace:field(r.grace),
    useLocalIdle:!!r.localIdle,localIdle:field(r.localIdle ?? 4*HOUR),
    protectDone:r.protectDone,protectPinned:r.protectPinned,protectFavorites:r.protectFavorites,foldSpaces:r.foldSpaces};
  panel.note='';cx.notify();
}
export function dismissSettings(panel,cx) {
  if(!panel.editor || panel.busy)return;
  const {idle,grace,localIdle}=panel.editor;
  panel.editor=null;
  for(const {input} of [idle,grace,localIdle]){input.blur();input.release();}
  cx.notify();
}
async function request(action,arg='') {
  const r=await exec('node',[appHome()+'/mods/auto-tidy/action.mjs',action,arg],{timeout:30000});
  if(r.code!==0)throw Error('操作未确认，请刷新检查');
  const result=JSON.parse(r.stdout);
  if(!result.ok)throw Error(result.message || '保存失败');
  return result;
}
function save(panel,draft,cx) {
  if(panel.busy || panel.editor!==draft || checking())return;
  const {revision,mode,autoClose,useLocalIdle,protectDone,protectPinned,foldSpaces}=draft;
  const protectFavorites=panel.companion?draft.protectFavorites:draft.saved.protectFavorites;
  const {idle,grace,localIdle}=draftTimes(draft);
  if(!idle || !grace || (useLocalIdle && !localIdle)) return;
  const body=JSON.stringify({version:1,revision,idle,grace,mode,autoClose,
    ...(useLocalIdle?{localIdle}:{}),protectDone,protectPinned,protectFavorites,foldSpaces});
  panel.busy='settings';draft.error='';cx.notify();
  cx.spawn(async cx=>{
    let saved=false;
    try {
      const r=await request('configure',body);
      if(r.schedule?.revision!==revision+1)throw Error('设置尚未确认，请返回后刷新');
      saved=true;
      panel.schedule=r.schedule;panel.note=r.message;
      if(autoClose && !runner(terminals())) {
        try { await request('start'); }
        catch {panel.note='设置已保存，后台启动未确认，请检查页脚。';}
      }
    } catch(e) { draft.error=String(e.message??e); }
    finally {
      await panel.load(cx);panel.busy=null;
      if(saved)dismissSettings(panel,cx);
      else cx.notify();
    }
  });
}

function supportsFolding(node) {
  return node?.content?.props?.autoTidyFold===true || !!node?.children?.some(supportsFolding);
}

export function renderSettings(panel,t,bare) {
  const d=panel.editor,tr=uiText();
  const modify=fn=>cx=>{
    if(panel.busy || panel.editor!==d)return;
    d.error='';fn();cx.notify();
  };
  const button=(id,label,fn,active=false)=>h_flex().id(id).h(30).px(8).rounded(6).flex_none()
    .items_center().justify_center().text_size(12).cursor_pointer().text_color(active?t.accent:t.muted)
    .bg(active?t.accent+'25':t.raised).when(active,el=>el.border_1().border_color(t.accent+'80'))
    .hover(s=>s.bg(t.hover)).on_click((_,cx)=>{
      cx.stop_propagation();if(!panel.busy && panel.editor===d)fn(cx);
    }).child(tr(label));
  const label=s=>div().text_size(13).text_color(t.foreground).font_medium().child(tr(s));
  const hint=(s,color=t.muted)=>div().text_color(color).text_size(12).child(tr(s));
  const toggle=(id,key,title,disabled=false)=>h_flex().items_center().justify_between().gap(8).flex_none()
    .child(label(title).when(disabled,el=>el.text_color(t.dim)))
    .child(Switch.new(id).checked(d[key]).disabled(disabled || !!panel.busy).accessibility_label(tr(title))
      .w(34).h(19).rounded(10).flex().flex_none().items_center().px(3).bg(!disabled && d[key]?t.accent:t.dim)
      .when(d[key],el=>el.justify_end()).child(div().size(13).rounded(7).bg(!disabled && d[key]?t.accent_foreground:t.background))
      .when(disabled,el=>el.opacity(0.48))
      .when(!disabled,el=>el.cursor_pointer().on_change((value,cx)=>modify(()=>{
        if(key!=='protectFavorites' || panel.companion)d[key]=value;
      })(cx))));
  const fieldRow=(name,f)=>h_flex().h(34).gap(4).items_center().flex_none()
    .child(Input.new(f.input).flex_1().min_w(0).h(32).px(9).rounded(6).border_1()
      .border_color(f.focused?t.accent:t.input).bg(t.background).text_size(13).text_color(t.foreground))
    .child(button(name+'-min','分钟',modify(()=>{f.unit=MINUTE;}),f.unit===MINUTE))
    .child(button(name+'-hour','小时',modify(()=>{f.unit=HOUR;}),f.unit===HOUR));
  const {idle,grace,localIdle}=draftTimes(d);
  const validTimes=!!idle && !!grace && (!d.useLocalIdle || !!localIdle);
  const body=v_flex().id('tidy-settings-body').flex_1().min_h(0).overflow_y_scrollbar().px(14).gap(13).py(8);
  body.child(v_flex().gap(6).flex_none()
    .child(toggle('auto-close','autoClose','到期自动关闭'))
    .child(hint(!d.autoClose?'停止自动停放和关闭，取消已停放终端的倒计时。':
       validTimes?summary({autoClose:true,mode:d.mode,idle,grace,localIdle:d.useLocalIdle?localIdle:undefined},tr):'请输入时长。',d.autoClose?t.accent:t.muted)));
  body.child(v_flex().gap(8).flex_none().child(label('空闲时长')).child(fieldRow('idle',d.idle))
    .child(h_flex().gap(4).items_center().children([30*MINUTE,HOUR,4*HOUR,12*HOUR,24*HOUR].map(ms=>
      button('preset-'+ms,ms<HOUR?'30m':`${ms/HOUR}h`,modify(()=>setField(d.idle,ms)),idle===ms)))));
  body.child(v_flex().gap(8).flex_none()
    .child(toggle('use-local-idle','useLocalIdle','本机单独设置空闲时长'))
    .child(hint('本机内存紧张时可设得更短，远程服务器继续沿用上方时长。'))
    .when(d.useLocalIdle,el=>el.child(fieldRow('local-idle',d.localIdle))
      .child(h_flex().gap(4).items_center().children([30*MINUTE,HOUR,2*HOUR,4*HOUR,8*HOUR].map(ms=>
        button('local-preset-'+ms,ms<HOUR?'30m':`${ms/HOUR}h`,modify(()=>setField(d.localIdle,ms)),localIdle===ms))))));
  body.child(v_flex().gap(8).flex_none().child(label('到期处理'))
    .child(h_flex().gap(5).child(button('direct','直接关闭',modify(()=>{d.mode='direct';}),d.mode==='direct').flex_1())
      .child(button('park','先停放再关闭',modify(()=>{d.mode='park';}),d.mode==='park').flex_1()))
    .when(d.mode==='park',el=>el.child(label('停放后再等待')).child(fieldRow('grace',d.grace))
      .child(hint('停放期间仍占用内存，可以找回原终端。')))
    .when(d.mode==='direct',el=>el.child(hint('跳过停放，结束整个终端。已停放的会话会保留。'))));
  body.child(v_flex().gap(7).flex_none().border_t(1).border_color(t.border).pt(12)
    .child(toggle('protect-done','protectDone','跳过未查看的完成结果（done）'))
    .child(hint(d.protectDone?'未查看时只允许手动关闭。查看后按原空闲时间计算。':'开启自动关闭时，未查看的结果也会被处理。'))
    .child(toggle('protect-pinned','protectPinned','保护置顶会话（Pin）').mt(5))
    .child(hint(d.protectPinned?'自动整理和手动关闭都会跳过 Herdr 置顶的会话。':'置顶会话也可以停放或关闭。'))
    .child(toggle('protect-favorites','protectFavorites','保护收藏会话（Favorites）',!panel.companion).mt(5))
    .child(hint(!panel.companion?'需要安装 Favorites 插件才能更改。已有收藏仍受保护。':d.protectFavorites?
      '自动整理和手动关闭都会跳过收藏。':'已收藏的终端也能关闭。仅限当前进程的收藏将无法恢复。',panel.companion && !d.protectFavorites?t.blocked:t.muted)));
  if(supportsFolding(layout()))body.child(v_flex().gap(7).flex_none().border_t(1).border_color(t.border).pt(12)
    .child(toggle('fold-spaces','foldSpaces','折叠空闲工作空间'))
    .child(hint('左栏按机器收起仅含空闲 Agent 的工作空间。点击数量可展开，进程照常运行。')));
  body.child(hint('适用于本机和远程。自动整理始终跳过当前标签页、普通 Shell 和带子终端的会话。').flex_none().pb(6));
  const error=d.error || (!validTimes?'时长至少为 1 分钟，须能换算为整分钟。':'');
  return v_flex().id('tidy-settings').track_focus(panel.focus).size_full().min_h(0).text_size(13)
    .when(!bare,el=>el.bg(t.popover))
    .on_key_down((event,cx)=>{if(event.key==='escape'){cx.stop_propagation();dismissSettings(panel,cx);}})
    .child(h_flex().h(42).flex_none().px(14).items_center().justify_between()
      .child(label('自动整理设置').font_semibold())
      .child(button('reset-time','恢复默认时长',modify(()=>{setField(d.idle,defaults.idle);setField(d.grace,defaults.grace);d.useLocalIdle=false;setField(d.localIdle,4*HOUR);})) ))
    .child(body)
    .when(!!error || d.autoClose,el=>el.child(hint(error || (d.mode==='direct'?
      '保存后可能立即关闭已到期的终端，未发送的输入会丢失。':
      '保存后可能立即停放已到期的终端。关闭时未发送的输入会丢失。'),t.blocked).px(14).py(7).flex_none()))
    .child(h_flex().flex_none().px(14).py(10).items_center().justify_between().border_t(1).border_color(t.border)
      .child(button('cancel-settings','取消',cx=>dismissSettings(panel,cx)))
      .child(button('save-settings',panel.busy?'保存中…':d.autoClose?'保存设置':'保存并停用',cx=>save(panel,d,cx),true)
        .when(!validTimes || !!panel.busy,el=>el.opacity(0.5))));
}
