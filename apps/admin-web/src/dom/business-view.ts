import { AdminAuthController } from '../core/controller.js';
import { AdminRole } from '../core/api.js';
import { BusinessApi, BusinessApiError, businessError, BusinessReports, Entitlement, FinanceList, FinanceMessage, FinanceRequest, FinanceRoom, Notices, Report } from '../core/business-api.js';
import { ShellLayout } from './shell-layout.js';
import { ShellHost } from './view.js';
import { h, svg } from './dom.js';
import { BusinessOps } from './business-ops.js';
const BASE='/v1/admin/business';
const stateText:Record<string,string>={PENDING:'Chờ kiểm tra',CONFIRMED:'Đã xác nhận',REJECTED:'Từ chối',CANCELLED:'Đã hủy'};
const tabs=[['overview','Tổng quan','◫'],['finance','Tài chính','₫'],['orders','Đơn hàng','▤'],['chat','Chat','◌'],['notifications','Thông báo','♧'],['ops','Vận hành','◇']] as const;
/** Issue #237: what each tab needs, so a 403 says WHICH grant is missing (the server decides again on every call). */
const tabNeeds:Record<string,string>={overview:'Tổng quan cần quyền chức năng "Báo cáo" (report.read) và quyền xem ứng dụng Quán/Shipper tương ứng với từng báo cáo.',finance:'Tài chính cần quyền chức năng "Ví / tài chính" (wallet.read).',orders:'Đơn hàng cần quyền xem ứng dụng Quán hoặc Shipper.',chat:'Chat cần quyền chức năng "Ví / tài chính" (wallet.read).',notifications:'Thông báo cần quyền chức năng "Ví / tài chính" (wallet.read).',ops:'Vận hành cần quyền chức năng "Báo cáo" (report.read) và quyền xem ứng dụng Quán hoặc Shipper.'};
const time=(s:string)=>new Date(s).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit'});
const money=(n:number)=>n.toLocaleString('vi-VN')+' đ';
/** Chart axis label: ISO day (yyyy-mm-dd) -> dd/mm; anything else is shortened as-is. */
const shortDay=(v:string|number|null|undefined)=>{const s=String(v??'');const m=/^\d{4}-(\d{2})-(\d{2})/.exec(s);return m?`${m[2]}/${m[1]}`:s.slice(0,5);};
/** Display-only Vietnamese labels for order status codes. Unknown codes keep the raw code so nothing is hidden. */
const ORDER_STATUS_VI:Record<string,string>={NEW:'Mới',CONFIRMED:'Đã xác nhận',SEARCHING:'Đang tìm shipper',ASSIGNED:'Shipper đã nhận',PICKED_UP:'Đã lấy hàng',DELIVERED:'Đã giao',COMPLETED:'Hoàn tất',NOT_COMPLETED:'Không hoàn tất',CANCELLED_BY_CUSTOMER:'Khách hủy',CANCELLED_BY_SHOP:'Quán hủy',CANCELLED_BY_SHIPPER:'Shipper hủy',CANCELLED_BY_SYSTEM:'Hệ thống hủy',CANCELLED_BY_ADMIN:'Quản trị hủy'};
const orderStatusText=(code:string)=>ORDER_STATUS_VI[code]??code;
/** Chip tone by meaning: finished = green, cancelled/not completed = pale red, anything else in progress = yellow. Text always carries the meaning too. */
const orderTone=(status:string,code:string)=>code==='COMPLETED'||code==='DELIVERED'?'biz-st-ok':status.startsWith('CANCELLED')||code==='NOT_COMPLETED'?'biz-st-cancel':'biz-st-pending';
const dayKey=(iso:string)=>new Date(iso).toLocaleDateString('en-CA',{timeZone:'Asia/Ho_Chi_Minh'});
const dayLabel=(iso:string)=>{const k=dayKey(iso);if(k===dayKey(new Date().toISOString()))return 'Hôm nay';if(k===dayKey(new Date(Date.now()-86400000).toISOString()))return 'Hôm qua';return new Date(iso).toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric'});};
function button(label:string,run:()=>void,kind=''):HTMLButtonElement{const b=h('button',{type:'button',class:'business-button '+kind},label);b.onclick=run;return b;}
function format(value:number|string|null|undefined,kind='count'):string {
  if(value===null||value===undefined)return '—';if(typeof value==='string')return value;
  return kind.includes('vnd')?money(value):kind==='percent'?value.toLocaleString('vi-VN')+'%':kind==='seconds'?value.toLocaleString('vi-VN')+' giây':value.toLocaleString('vi-VN');
}
export class BusinessDashboard implements ShellHost {
  private readonly api:BusinessApi;
  private host:HTMLElement|undefined;private content=h('main',{class:'business-content',tabindex:'-1'});private error=h('p',{class:'business-error',role:'alert',hidden:true});
  private updated=h('span',{class:'business-updated'});private badge=h('span',{class:'business-badge'});
  private timer:number|undefined;private generation=0;private mountEpoch=0;private busy=false;private isSystem=false;
  private range='today';private from='';private to='';private detailId:string|undefined;private pollRoom:(()=>Promise<void>)|undefined;
  private navButtons=new Map<string,HTMLButtonElement>();private orderSnapshot='';
  constructor(private readonly auth:AdminAuthController){this.api=new BusinessApi(auth);}
  mount({layout,role}:{layout:ShellLayout;role:AdminRole}):void {
    ++this.mountEpoch;this.busy=false;this.isSystem=false;
    this.isSystem=role==='SYSTEM';
    this.host=layout.root;this.host.className='business-shell';
    const heading=h('div',{},h('p',{class:'business-eyebrow'},'11SHIP BUSINESS'),h('h1',{},'Điều hành kinh doanh'));
    const theme=button('Sáng / tối',()=>{const dark=this.host?.dataset.theme!=='dark';if(this.host)this.host.dataset.theme=dark?'dark':'light';try{localStorage.setItem('11business.theme',dark?'dark':'light');}catch{/* optional */}});
    try{this.host.dataset.theme=localStorage.getItem('11business.theme')??(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');}catch{this.host.dataset.theme='light';}
    const logout=button('Đăng xuất',()=>void this.logout());
    const nav=h('nav',{class:'business-nav','aria-label':'Điều hướng chính'});
    this.navButtons.clear();for(const [name,label,icon]of tabs){const b=button('',()=>this.navigate(name));b.append(h('span',{'aria-hidden':'true'},icon),h('span',{},label));if(name==='notifications')b.append(this.badge);this.navButtons.set(name,b);nav.append(b);}
    this.host.replaceChildren(h('header',{class:'business-header'},heading,h('div',{class:'business-actions'},theme,logout)),h('div',{class:'business-status'},h('span',{},role==='SYSTEM'?'Tài khoản hệ thống':'Quản trị viên'),this.updated,button('Làm mới',()=>void this.refresh(true))),this.error,this.content,nav);
    window.addEventListener('popstate',this.pop);
    void this.refresh(true);
    this.timer=window.setInterval(()=>void this.refresh(false),30000);
    void this.restorePush();
  }
  unmount():void{this.mountEpoch++;this.generation++;this.busy=false;this.isSystem=false;if(this.timer)clearInterval(this.timer);this.timer=undefined;window.removeEventListener('popstate',this.pop);this.clearSensitiveView();this.host=undefined;this.api.clear();this.pollRoom=undefined;}
  resume():void{void this.refresh(true);}
  clearSensitiveView():void{this.content.replaceChildren();this.detailId=undefined;this.pollRoom=undefined;}
  private readonly pop=()=>void this.refresh(true);
  private tab():string{return tabs.some(t=>t[0]===location.pathname.split('/')[2])?location.pathname.split('/')[2]!:'overview';}
  private navigate(tab:string,request?:string):void{history.pushState(null,'',`/business/${tab}${request?'?request='+encodeURIComponent(request):''}`);this.detailId=undefined;this.pollRoom=undefined;void this.refresh(true);}
  private current(epoch:number):boolean{return !!this.host&&epoch===this.mountEpoch;}
  private showError(e:unknown):void{if(!this.host)return;const forbidden=e instanceof BusinessApiError&&e.status===403;if(forbidden)this.clearSensitiveView();this.error.hidden=false;this.error.textContent=businessError(e)+(forbidden?' '+(tabNeeds[this.tab()]??'')+' Các mục khác vẫn dùng bình thường.':'');}
  private async logout():Promise<void>{try{await this.api.call(BASE+'/push/unsubscribe',{});}catch{/* session-bound subscriptions also stop on server logout */}try{const r=await navigator.serviceWorker?.getRegistration('/business/');await(await r?.pushManager.getSubscription())?.unsubscribe();}catch{/* best effort cleanup of this browser endpoint */}await this.auth.logout();}
  private async refresh(force:boolean):Promise<void>{
    if(!this.host||this.busy||document.visibilityState==='hidden')return;
    const active=document.activeElement;
    if(!force&&(active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement)&&!this.pollRoom)return;
    const epoch=this.mountEpoch;const target=location.pathname+location.search;
    this.busy=true;const gen=++this.generation;this.error.hidden=true;
    for(const [name,b]of this.navButtons){b.setAttribute('aria-current',name===this.tab()?'page':'false');}
    try{
      const tab=this.tab();
      if(tab==='overview')await this.overview();
      else if(tab==='finance'||tab==='chat'){
        const request=new URLSearchParams(location.search).get('request');
        if(request&&/^[0-9a-f-]{36}$/.test(request))await this.room(request,force);else await this.requests(tab==='finance');
      }else if(tab==='orders'){if(this.detailId&&!force)await this.orderDetail(this.detailId,true);else await this.orders();}
      else if(tab==='ops')await this.opsTab(epoch);else await this.notifications();
      if(this.host&&gen===this.generation)this.updated.textContent='Cập nhật '+new Date().toLocaleTimeString('vi-VN');
    }catch(e){if(this.current(epoch))this.showError(e);}finally{if(this.current(epoch))this.busy=false;}
    if(!this.current(epoch))return;
    if(this.host&&target!==location.pathname+location.search){void this.refresh(true);return;}
    if(this.host)void this.api.call<Notices>(BASE+'/notifications').then(n=>{if(this.current(epoch))this.badge.textContent=n.unread?String(n.unread):'';}).catch(()=>undefined);
  }
  private filters():HTMLElement{
    const select=h('select',{'aria-label':'Khoảng thời gian'});
    for(const [v,label]of [['today','Hôm nay'],['yesterday','Hôm qua'],['7d','7 ngày'],['month','Tháng này'],['custom','Chọn ngày']])select.append(h('option',{value:v},label));select.value=this.range;
    const from=h('input',{type:'date','aria-label':'Từ ngày',value:this.from});const to=h('input',{type:'date','aria-label':'Đến ngày',value:this.to});
    const apply=button('Xem',()=>{this.range=select.value;this.from=from.value;this.to=to.value;void this.refresh(true);});
    select.onchange=()=>{from.hidden=to.hidden=select.value!=='custom';if(select.value!=='custom'){this.range=select.value;void this.refresh(true);}};
    from.hidden=to.hidden=this.range!=='custom';return h('div',{class:'business-filters biz-filter-row'},select,from,to,apply);
  }
  private query():string{const q=new URLSearchParams({range:this.range});if(this.range==='custom'){q.set('from',this.from);q.set('to',this.to);}return q.toString();}
  private tile(label:string,value:number|string|null|undefined,kind='count',previous?:number|string|null):HTMLElement {
    // Delta only when the value differs from the previous period: an arrow and colour (plus text) mark the direction; no "no change" line.
    let delta='';let dir:'up'|'down'|'' ='';
    if(typeof value==='number'&&typeof previous==='number'&&value!==previous){
      if(previous===0)delta='Kỳ trước: 0';
      else{dir=value>previous?'up':'down';delta=`${value>previous?'+':''}${((value-previous)/Math.abs(previous)*100).toLocaleString('vi-VN',{maximumFractionDigits:1})}% so với kỳ trước`;}
    }
    const tile=h('article',{class:'business-tile'},h('p',{},label),h('strong',{},format(value,kind)));
    if(delta)tile.append(h('small',{class:'biz-delta'+(dir?' biz-'+dir:'')},h('span',{'aria-hidden':'true'},dir==='up'?'▲ ':dir==='down'?'▼ ':''),delta));
    return tile;
  }
  private reportPanel(r:Report,previous?:Report,titled=true):HTMLElement{
    const grid=h('div',{class:'business-grid'});
    for(const s of r.summary){if(['goods'].includes(s.key))continue;const old=previous?.summary.find(p=>p.key===s.key)?.value;const tile=this.tile(s.label,s.value,s.format,old);if(s.note)tile.append(h('small',{class:'biz-note'},s.note));grid.append(tile);}
    const heading=titled?h('h2',{},r.title.replace(' (delivery)','')):undefined;
    const panel=h('section',{class:'business-panel'},heading,h('p',{class:'business-muted biz-basis'},r.basisLabel),grid);
    panel.append(...this.reportTable(r));return panel;
  }
  private reportTable(r:Report):HTMLElement[]{
    const out:HTMLElement[]=[];
    if(r.rows.length){const table=h('table',{},h('thead',{},h('tr',{},...r.columns.map(c=>h('th',{scope:'col'},c.label)))));table.append(h('tbody',{},...r.rows.map(row=>h('tr',{},...row.cells.map((v,i)=>h('td',{},format(v,r.columns[i]?.format)))))));out.push(h('div',{class:'business-table'},table));}
    if(r.truncated)out.push(h('p',{},'Đang hiển thị 100 dòng đầu. Xem báo cáo đầy đủ trong Web Admin.'));
    return out;
  }
  /** Finance money report: grouped tiles (balances, cash flow, pending, reconciliation). Same data as the summary; no extra frame. */
  private moneyBlock(r:Report,previous?:Report):HTMLElement{
    type S=Report['summary'][number];
    const prev=(key:string)=>previous?.summary.find(p=>p.key===key)?.value;
    const groups:[string,string[]][]=[['Số dư',['balance','held','available']],['Dòng tiền kỳ này',['topup','commission','adjustment','withdrawal']],['Chờ xử lý',['pending_topups','withdrawal_pending','withdrawal_unknown']],['Đối soát',['recon_ledger','recon_wallets','recon_diff']]];
    const used=new Set(groups.flatMap(g=>g[1]));
    const tileOf=(s:S):HTMLElement=>{const t=this.tile(s.label,s.value,s.format,prev(s.key));if(s.note)t.append(h('small',{class:'biz-note'},s.note));if(s.key==='recon_diff')t.classList.add(s.value===0?'biz-ok':'biz-bad');return t;};
    const pick=(keys:string[])=>keys.map(k=>r.summary.find(s=>s.key===k)).filter((s):s is S=>s!==undefined);
    const block=h('div',{class:'biz-fin'},h('h3',{class:'biz-block-title'},r.title),h('p',{class:'business-muted biz-basis'},r.basisLabel));
    for(const [title,keys] of groups){const items=pick(keys);if(items.length)block.append(this.group(title,...items.map(tileOf)));}
    const rest=r.summary.filter(s=>s.key!=='goods'&&!used.has(s.key));if(rest.length)block.append(this.group('Khác',...rest.map(tileOf)));
    block.append(...this.reportTable(r));return block;
  }
  private async overview():Promise<void>{
    const epoch=this.mountEpoch;
    const d=await this.api.call<BusinessReports>(BASE+'/reports?'+this.query());if(!this.current(epoch))return;
    const t=d.trade;const old=d.previous_trade;
    const period=`${d.period.from_day} → ${d.period.to_day} · ${d.comparison_label}`;
    const filters=this.filters();filters.classList.add('biz-filter-row');
    const sections=h('div',{class:'biz-ov'},filters,h('p',{class:'biz-period',title:period},period));
    sections.append(this.group('Giao dịch & doanh thu',this.tile('Giao dịch tạo mới',t.transactions,'count',old.transactions),this.tile('Giá trị tiền hàng',t.goods_vnd,'vnd',old.goods_vnd)),h('p',{class:'biz-note'},t.goods_note));
    const moneyReport=d.reports.money;if(moneyReport?.current){const s=moneyReport.current.summary;sections.append(this.group('Ví & hoa hồng',...s.filter(x=>['commission','topup','balance','held'].includes(x.key)).map(x=>this.tile(x.label,x.value,x.format,moneyReport.previous?.summary.find(y=>y.key===x.key)?.value))));}
    const delivery=d.reports.deliveries;if(delivery?.current){sections.append(this.chart(delivery.current));}
    const ranking=h('section',{class:'business-panel biz-rank'},h('h2',{},'Quán có nhiều giao dịch'));
    if(!t.ranking.length)ranking.append(h('p',{class:'biz-empty'},'Chưa có giao dịch trong kỳ.'));
    for(const [i,r]of t.ranking.entries())ranking.append(h('div',{class:'business-ranking'},h('strong',{},`${i+1}. ${r.name}`),h('span',{class:'biz-num'},`${r.orders} giao dịch`),h('span',{class:'biz-num'},money(r.goods_vnd))));
    if(t.ranking_truncated)ranking.append(h('p',{class:'business-muted'},'Đang hiển thị 100 quán đầu. Xem báo cáo Web Admin để xem tiếp.'));
    sections.append(ranking);
    sections.append(this.group('Vận hành',this.tile('Tổng quán',t.shops),this.tile('Quán đã kích hoạt',t.active_shops),this.tile('Tổng shipper',t.shippers),this.tile('Shipper đang online',t.online_shippers)));
    sections.append(this.group('Chất lượng',this.tile('Đánh giá',t.quality.reviews),this.tile('Điểm trung bình',t.quality.average_stars),this.tile('Khiếu nại trong kỳ',t.quality.complaints),this.tile('Xử lý khiếu nại trung bình',t.quality.average_resolution_seconds,'seconds')));
    for(const key of ['deliveries','shippers','quality']){const item=d.reports[key];if(item?.current){sections.append(h('details',{class:'business-details biz-ov-details'},h('summary',{},item.current.title.replace(' (delivery)','')),this.reportPanel(item.current,item.previous,false)));}}
    sections.append(h('a',{href:'/reports'},'Mở báo cáo Web Admin'));
    this.content.replaceChildren(sections);
  }
  private group(title:string,...tiles:HTMLElement[]):HTMLElement{return h('section',{class:'biz-group'},h('h3',{class:'biz-group-title'},title),h('div',{class:'biz-kpis'},...tiles));}
  private chart(r:Report):HTMLElement {
    const values=r.rows.map(x=>Number(x.cells[1]??0));const title=h('h2',{},'Lượt giao theo ngày');
    if(!values.some(v=>v>0))return h('section',{class:'business-panel biz-chart biz-chart-empty'},title,h('p',{class:'biz-empty'},'Chưa có lượt giao trong kỳ.'));
    const max=Math.max(1,...values);const n=r.rows.length;const slot=560/n;const every=Math.ceil(n/7);
    const chart=svg('svg',{viewBox:'0 0 600 200',role:'img','aria-label':'Biểu đồ lượt giao theo ngày'});
    chart.append(svg('line',{x1:'28',y1:'160',x2:'592',y2:'160',stroke:'currentColor','stroke-opacity':'.25'}));
    r.rows.forEach((row,i)=>{const value=values[i]??0;const x=28+i*slot;const barH=value/max*140;const bw=Math.max(2,Math.min(slot*0.7,40));const bar=svg('rect',{x:String(x+(slot-bw)/2),y:String(160-barH),width:String(bw),height:String(barH),rx:'3',fill:'currentColor'});const tip=svg('title',{});tip.textContent=`${row.cells[0]}: ${value} lượt giao`;bar.append(tip);chart.append(bar);
      if(i%every===0){const label=svg('text',{x:String(x+slot/2),y:'183','text-anchor':'middle','font-size':'11',fill:'currentColor'});label.textContent=shortDay(row.cells[0]);chart.append(label);}});
    return h('section',{class:'business-panel biz-chart'},title,chart,h('p',{class:'business-muted'},`Mỗi cột là một ngày · cao nhất ${max} lượt. Lượt giao tính riêng với giao dịch tạo mới.`));
  }
  private async requests(finance:boolean,before?:string,append=false):Promise<void>{
    const epoch=this.mountEpoch;
    this.detailId=undefined;this.pollRoom=undefined;
    const query=new URLSearchParams();if(before)query.set('before',before);
    const list=await this.api.call<FinanceList>(BASE+'/requests?'+query);if(!this.current(epoch))return;
    const panel=h('section',{class:'business-panel'},h('h2',{},finance?'Yêu cầu thanh toán và quyền thực đơn':'Trao đổi tài chính'));
    if(finance){
      panel.append(h('p',{class:'business-muted'},'Chỉ xác nhận sau khi kiểm tra tiền thực nhận. Tin nhắn không thay thế sao kê.'),h('div',{class:'biz-chips'},h('a',{href:'/finance/withdrawals',class:'biz-chip biz-chip-action'},'Xử lý rút ví'),h('a',{href:'/finance/reconciliation',class:'biz-chip biz-chip-action'},'Đối soát ví')));
      const d=await this.api.call<BusinessReports>(BASE+'/reports?'+this.query()).catch(error=>{if(error instanceof BusinessApiError&&error.status===403)return undefined;throw error;});
      if(!this.current(epoch))return;
      if(d?.reports.money?.current)panel.append(this.filters(),this.moneyBlock(d.reports.money.current,d.reports.money.previous));
      if(d?.trade.shop_payments.status==='OK')panel.append(this.tile('Thanh toán quán đã xác nhận',d.trade.shop_payments.confirmed_vnd,'vnd'),h('p',{class:'business-muted'},'Ghi nhận tiền thực nhận theo ngày xác nhận. Không tạo ví hoặc tự mở tài khoản quán.'));
    }
    if(finance){panel.append(this.manualEntitlement());if(this.isSystem)panel.append(await this.policyForm());}
    if(!list.items.length)panel.append(h('p',{},'Không có yêu cầu.'));
    for(const r of list.items)panel.append(this.requestCard(r));
    if(list.next_before)panel.append(button('Xem tiếp',()=>void this.requests(finance,list.next_before!,true).catch(e=>this.showError(e))));
    if(append)this.content.append(panel);else this.content.replaceChildren(panel);
  }
  private requestCard(r:FinanceRequest):HTMLElement{
    const tone=r.state==='PENDING'?'biz-st-pending':r.state==='CONFIRMED'?'biz-st-ok':'biz-st-off';
    const card=h('button',{type:'button',class:'business-button business-request biz-req'},
      h('span',{class:'biz-req-top'},h('span',{class:'biz-req-label'},r.label),h('strong',{class:'biz-req-amount'},money(r.amount_requested_vnd))),
      h('span',{class:'biz-req-meta'},h('span',{class:'biz-state '+tone},stateText[r.state]??r.state),h('small',{class:'biz-time'},time(r.created_at)),r.unread?h('span',{class:'biz-unread'},String(r.unread),h('span',{class:'biz-sr'},' chưa đọc')):undefined));
    card.onclick=()=>this.navigate('chat',r.request_id);return card;}
  private async room(id:string,force:boolean):Promise<void>{
    const epoch=this.mountEpoch;
    if(this.detailId===id&&this.pollRoom&&!force){await this.pollRoom();return;}
    const room=await this.api.call<FinanceRoom>(BASE+'/requests/'+id);if(!this.current(epoch))return;this.detailId=id;
    const request=room.request;
    const messages=h('div',{class:'business-messages','aria-live':'polite'});
    const history=new Map<string,FinanceMessage>();
    const render=(r:FinanceRoom)=>{for(const m of r.messages.items)history.set(m.sequence,m);messages.replaceChildren(...[...history.values()].sort((a,b)=>BigInt(a.sequence)<BigInt(b.sequence)?-1:1).map(m=>h('article',{class:'business-message '+(m.role==='SYSTEM_EVENT'?'business-event':'')},h('small',{},`${m.sender_name??({SYSTEM_EVENT:'Thông báo',SHIPPER:'Shipper',SHOP:'Quán',ADMIN:'Quản trị',SYSTEM:'Hệ thống'} as Record<string,string>)[m.role]??m.role} · ${time(m.created_at)}`),h('p',{},m.body))));};render(room);
    const panel=h('section',{class:'business-panel'},button('← Danh sách',()=>this.navigate('chat')),h('h2',{},request.label),h('p',{},`${money(request.amount_requested_vnd)} · ${stateText[request.state]??request.state}`),messages);
    if(request.kind==='TOPUP')panel.append(h('a',{href:'/finance/topups/'+request.request_id},'Xem hồ sơ nạp ví'));
    if(request.actual_amount_vnd!==null)panel.append(h('p',{},'Tiền thực nhận: '+money(request.actual_amount_vnd)));
    let olderCursor=room.messages.next_before;
    if(olderCursor){const older=button('Xem tin cũ hơn',()=>{if(!olderCursor)return;older.disabled=true;void this.api.call<FinanceRoom>(BASE+'/requests/'+id+'?before='+olderCursor).then(r=>{if(!this.current(epoch)||this.detailId!==id)return;render(r);olderCursor=r.messages.next_before;if(!olderCursor)older.remove();}).catch(e=>this.showError(e)).finally(()=>{older.disabled=false;});});panel.insertBefore(older,messages);}
    if(request.state==='PENDING'&&room.capabilities.can_send){
      const input=h('textarea',{'aria-label':'Tin nhắn',placeholder:'Nhập trao đổi…',rows:'3',required:true});
      const send=h('button',{type:'submit',class:'business-button business-primary'},'Gửi tin nhắn');const form=h('form',{},input,send);
      form.onsubmit=e=>{e.preventDefault();if(!input.value.trim())return;if([...new Intl.Segmenter('vi',{granularity:'grapheme'}).segment(input.value.trim())].length>500){this.error.hidden=false;this.error.textContent='Tin nhắn tối đa 500 ký tự.';return;}send.disabled=true;void this.api.call(BASE+'/requests/'+id+'/messages',{body:input.value.trim()}).then(async()=>{input.value='';await update();}).catch(e=>this.showError(e)).finally(()=>{send.disabled=false;});};panel.append(form);
    }else if(request.state!=='PENDING')panel.append(h('p',{},'Yêu cầu đã kết thúc. Lịch sử trao đổi được giữ lại.'));
    if(request.state==='PENDING'&&room.capabilities.can_record)panel.append(await this.settlement(request));
    if(request.reported_at)panel.append(h('p',{},'Đã báo chuyển khoản: '+time(request.reported_at)));
    if(room.entitlement)panel.append(this.entitlementForm(room.entitlement,room.capabilities.can_manage_entitlement));
    const update=async()=>{const r=await this.api.call<FinanceRoom>(BASE+'/requests/'+id);if(!this.current(epoch)||this.detailId!==id)return;if(JSON.stringify([r.request,r.capabilities,r.entitlement])!==JSON.stringify([room.request,room.capabilities,room.entitlement])){this.detailId=undefined;this.pollRoom=undefined;await this.room(id,true);return;}render(r);await this.markRead(r);};
    if(!this.current(epoch))return;
    this.pollRoom=update;this.content.replaceChildren(panel);await this.markRead(room);
  }
  private async markRead(r:FinanceRoom):Promise<void>{const seq=r.messages.items.at(-1)?.sequence;if(seq)await this.api.call(BASE+'/requests/'+r.request.request_id+'/read',{sequence:seq});}
  private async settlement(r:FinanceRequest):Promise<HTMLElement>{
    const accounts=await this.api.call<{accounts:{account_id:string;bank_id:string;account_number:string;account_holder:string;can_receive:boolean}[]}>(BASE+'/receiving-accounts');
    const box=h('details',{class:'business-details'},h('summary',{},'Kiểm tra và xử lý thanh toán'));
    const amount=h('input',{type:'number',inputmode:'numeric',min:'1',step:'1',required:true,value:String(r.amount_requested_vnd)});
    const account=h('select',{required:true});for(const a of accounts.accounts.filter(a=>a.can_receive))account.append(h('option',{value:a.account_id},`${a.bank_id} · ${a.account_number} · ${a.account_holder}`));
    const transaction=h('input',{type:'text',maxlength:'128',required:true,autocomplete:'off'});
    const at=h('input',{type:'datetime-local',required:true});
    const submit=h('button',{type:'submit',class:'business-button business-primary'},'Xác nhận đã nhận tiền');
    const form=h('form',{},h('p',{},'Đối chiếu sao kê và nhập thông tin thực nhận. Thao tác này ghi nhận thanh toán.'),h('label',{},'Số tiền thực nhận (đ)',amount),h('label',{},'Tài khoản nhận',account),h('label',{},'Mã giao dịch trên sao kê',transaction),h('label',{},'Thời điểm giao dịch (giờ trên thiết bị)',at),submit);
    const base=r.kind==='TOPUP'?'/v1/admin/finance/topup-requests/'+r.request_id:BASE+'/requests/'+r.request_id;
    form.onsubmit=e=>{e.preventDefault();const a=accounts.accounts.find(x=>x.account_id===account.value);if(!a)return;submit.disabled=true;const body={expected_version:r.version,actual_amount_vnd:Number(amount.value),bank_id:a.bank_id,system_owned_account_id:a.account_id,canonical_transaction_id:transaction.value.trim(),received_at:new Date(at.value).toISOString()};void this.api.call(base+'/confirm',body).then(()=>{this.detailId=undefined;void this.refresh(true);}).catch(e=>this.showError(e)).finally(()=>{submit.disabled=false;});};
    const reason=h('select',{'aria-label':'Lý do từ chối',required:true},h('option',{value:'',disabled:true,selected:true},'Chọn lý do từ chối'));
    for(const [v,t]of [['NOT_RECEIVED','Chưa nhận tiền'],['AMOUNT_MISMATCH','Số tiền chưa khớp'],['DUPLICATE_REQUEST','Yêu cầu trùng'],['INVALID_REQUEST','Thông tin chưa hợp lệ'],['OTHER','Cần trao đổi thêm']])reason.append(h('option',{value:v},t));
    const reject=button('Từ chối yêu cầu',()=>{
      if(!reason.reportValidity())return;
      const message = [
        'Xác nhận từ chối yêu cầu?',
        `Mã hồ sơ: ${r.request_id}`,
        `Đối tượng: ${r.label}`,
        `Số tiền: ${money(r.amount_requested_vnd)}`,
        `Lý do: ${reason.selectedOptions[0].text}`,
      ].join('\n');
      if(!window.confirm(message))return;
      reject.disabled=true;
      void this.api.call(base+'/reject',{expected_version:r.version,reason_code:reason.value})
        .then(()=>{this.detailId=undefined;void this.refresh(true);}).catch(e=>this.showError(e)).finally(()=>{reject.disabled=false;});
    },'business-danger');
    box.append(form,h('hr'),reason,reject);return box;
  }
  private entitlementForm(e:Entitlement,canManage:boolean):HTMLElement {
    const box=h('section',{class:'business-panel'},h('h3',{},'Quyền mở rộng thực đơn'),h('p',{},e.expanded?'Đã được cấp, không có ngày hết hạn.':'Chưa có quyền mở rộng. Món đang hiển thị được giữ nguyên.'));
    for(const row of e.history)box.append(h('p',{},`${row.action==='GRANT'?'Cấp':'Thu hồi'} · ${time(row.created_at)} · ${row.reason}`));
    if(canManage){
      const reason=h('textarea',{'aria-label':'Lý do cấp hoặc thu hồi quyền',required:true,rows:'2'});
      const submit=h('button',{type:'submit',class:'business-button'},e.expanded?'Thu hồi quyền mở rộng':'Cấp quyền mở rộng');
      const form=h('form',{},h('p',{},'Thao tác riêng, không ghi nhận tiền và không mở lại chat. Bắt buộc có lý do.'),reason,submit);
      form.onsubmit=event=>{event.preventDefault();const text=reason.value.trim();if([...text].length<3||[...text].length>300){this.error.hidden=false;this.error.textContent='Lý do cần từ 3 đến 300 ký tự.';return;}submit.disabled=true;
        void this.api.call(BASE+'/shops/'+e.shop_id+'/entitlement',{action:e.expanded?'REVOKE':'GRANT',reason:text,expected_version:e.version}).then(()=>{this.detailId=undefined;void this.refresh(true);}).catch(error=>this.showError(error)).finally(()=>{submit.disabled=false;});};box.append(form);
    }return box;
  }
  private manualEntitlement():HTMLElement {
    const id=h('input',{'aria-label':'Mã quán',placeholder:'Mã quán (UUID)',required:true});
    const fieldError=h('p',{class:'business-error biz-field-error',role:'alert',hidden:true});
    const result=h('div');const form=h('form',{},h('label',{},'Tra cứu quyền của quán (cần quyền quản lý)',id),fieldError,h('button',{type:'submit',class:'business-button'},'Xem quyền'));
    const epoch=this.mountEpoch;
    id.oninput=()=>{fieldError.hidden=true;id.removeAttribute('aria-invalid');};
    form.onsubmit=e=>{e.preventDefault();const shopId=id.value.trim();
      if(!/^[0-9a-f-]{36}$/.test(shopId)){fieldError.textContent='Mã quán là UUID 36 ký tự, lấy trong chi tiết quán.';fieldError.hidden=false;id.setAttribute('aria-invalid','true');id.focus();return;}
      void this.api.call<Entitlement>(BASE+'/shops/'+shopId+'/entitlement').then(data=>{if(this.current(epoch))result.replaceChildren(this.entitlementForm(data,true));}).catch(error=>this.showError(error));};return h('details',{class:'biz-fold'},h('summary',{},'Quyền thực đơn theo quán'),form,result);
  }
  private async policyForm():Promise<HTMLElement> {
    const p=await this.api.call<{visible_limit:number;messages_per_minute:number;version:number}>(BASE+'/policy');
    const limit=h('input',{type:'number',min:'1',max:'300',required:true,value:String(p.visible_limit),'aria-label':'Số món miễn phí đang hiển thị'});
    const rate=h('input',{type:'number',min:'1',max:'60',required:true,value:String(p.messages_per_minute),'aria-label':'Tin nhắn mỗi phút'});
    const reason=h('input',{required:true,'aria-label':'Lý do đổi chính sách'});const submit=h('button',{type:'submit',class:'business-button'},'Lưu chính sách');
    const form=h('form',{},h('label',{},'Giới hạn món hiển thị khi chưa mở rộng',limit),h('label',{},'Giới hạn tin nhắn mỗi người mỗi phút',rate),h('label',{},'Lý do',reason),submit);
    form.onsubmit=e=>{e.preventDefault();submit.disabled=true;void this.api.call(BASE+'/policy',{visible_limit:Number(limit.value),messages_per_minute:Number(rate.value),expected_version:p.version,reason:reason.value.trim()}).then(()=>void this.refresh(true)).catch(error=>this.showError(error)).finally(()=>{submit.disabled=false;});};return h('details',{class:'biz-fold'},h('summary',{},'Chính sách thực đơn và trao đổi (SYSTEM)'),form);
  }
  private async notifications(before?:string,append=false):Promise<void>{
    const epoch=this.mountEpoch;
    const d=await this.api.call<Notices>(BASE+'/notifications'+(before?'?before='+before:''));if(!this.current(epoch))return;
    const panel=h('section',{class:'business-panel'},h('h2',{},`Thông báo · ${d.unread} chưa đọc`),h('div',{class:'biz-actions-row'},button('Bật thông báo đẩy',()=>void this.enablePush(),'business-primary'),button('Tắt trên thiết bị này',()=>void this.disablePush(),'biz-btn-secondary')),h('p',{class:'business-muted biz-desc'},'Thông báo trên màn hình khóa chỉ báo có cập nhật mới. Mở ứng dụng để xem chi tiết.'));
    let lastDay='';
    for(const n of d.items){const day=dayKey(n.created_at);if(day!==lastDay){lastDay=day;panel.append(h('h3',{class:'biz-group-title'},dayLabel(n.created_at)));}const label=({MESSAGE:'Có tin nhắn mới',CREATED:'Có yêu cầu mới',STATE:'Yêu cầu đổi trạng thái',OVERDUE:'Yêu cầu chờ quá lâu'} as Record<string,string>)[n.kind]??'Có cập nhật';
      const row=h('button',{type:'button',class:'business-button biz-notice'},h('span',{class:'biz-dot'+(n.unread?' biz-dot-on':''),'aria-hidden':'true'}),h('span',{class:'biz-notice-main'},h('span',{class:'biz-notice-title'+(n.unread?' biz-unread-text':'')},label),h('span',{class:'biz-sr'},n.unread?' Chưa đọc. ':'')),h('small',{class:'biz-time biz-notice-time'},time(n.created_at)));row.onclick=()=>this.navigate('chat',n.request_id);panel.append(row);}
    if(!d.items.length)panel.append(h('p',{class:'biz-empty'},'Chưa có thông báo.'));if(d.next_before)panel.append(button('Xem tiếp',()=>void this.notifications(d.next_before!,true).catch(e=>this.showError(e))));
    if(append)this.content.append(panel);else this.content.replaceChildren(panel);
  }
  private ops?:BusinessOps;
  private async opsTab(epoch:number):Promise<void>{this.ops=new BusinessOps({api:this.api,content:this.content,current:()=>this.current(epoch),fail:e=>this.showError(e),isSystem:()=>this.isSystem});await this.ops.load();}
  private async orders(offset=0,append=false):Promise<void>{
    const epoch=this.mountEpoch;
    this.detailId=undefined;this.pollRoom=undefined;this.orderSnapshot='';
    const d=await this.api.call<{items:{order_id:string;display_code?:string;shop_name:string;items_total_vnd:number;display_status?:string;status:string;created_at?:string}[];total:number}>('/v1/admin/orders?limit=20&offset='+offset);if(!this.current(epoch))return;
    const panel=h('section',{class:'business-panel'},h('div',{class:'biz-card-head'},h('h2',{},'Đơn món'),h('span',{class:'biz-count-badge',title:'Tổng số đơn'},String(d.total))),h('p',{class:'business-muted biz-desc'},'Đơn món tính riêng với các lượt tìm shipper.'));
    for(const o of d.items){const code=o.display_status??o.status;const card=h('button',{type:'button',class:'business-button business-request biz-req'},h('span',{class:'biz-req-top'},h('span',{class:'biz-req-label'},o.shop_name),h('strong',{class:'biz-req-amount'},money(o.items_total_vnd))),h('span',{class:'biz-req-meta'},h('span',{class:'biz-state '+orderTone(o.status,code)},orderStatusText(code)),o.created_at?h('small',{class:'biz-time'},time(o.created_at)):undefined));card.onclick=()=>void this.orderDetail(o.order_id).catch(e=>this.showError(e));panel.append(card);}
    if(offset+20<d.total)panel.append(button('Xem tiếp',()=>void this.orders(offset+20,true).catch(e=>this.showError(e))));if(append)this.content.append(panel);else this.content.replaceChildren(panel);
  }
  /** Silent = the 30 s refresh of the order already open: no DOM change when nothing changed; otherwise re-render and keep the draft, scroll and focus. */
  private async orderDetail(id:string,silent=false):Promise<void>{
    const epoch=this.mountEpoch;
    const d=await this.api.call<{shop:{name:string};recipient:{name:string;address_text:string};money:{items_total_vnd:number;fee:{amount_vnd:number|null}};display_status:string;created_at:string;version:number;can?:string[];items:{name:string;quantity:number;unit_price_vnd:number}[]}>('/v1/admin/orders/'+id);if(!this.current(epoch))return;
    if(silent&&this.detailId!==id)return;
    const snapshot=JSON.stringify(d);
    if(silent&&snapshot===this.orderSnapshot)return;
    const keep=silent?this.keepDraft():undefined;
    this.detailId=id;this.orderSnapshot=snapshot;
    const panel=h('section',{class:'business-panel'},button('← Đơn hàng',()=>void this.orders()),h('h2',{},'Chi tiết đơn hàng'));
    panel.append(h('p',{},d.shop.name),h('p',{},d.display_status),h('p',{},d.recipient.name+' · '+d.recipient.address_text),h('p',{},'Tiền hàng: '+money(d.money.items_total_vnd)),h('p',{},'Phí vận chuyển: '+format(d.money.fee.amount_vnd,'vnd')),h('p',{},time(d.created_at)));
    for(const item of d.items)panel.append(h('p',{},`${item.quantity} × ${item.name} · ${money(item.unit_price_vnd)}`));
    const allowed=(d.can??[]).filter((name):name is 'cancel-order'|'close-not-completed'=>name==='cancel-order'||name==='close-not-completed');
    if(allowed.length)panel.append(this.orderActions(id,d.version,allowed));
    else panel.append(h('p',{class:'business-muted'},'Chỉ xem: tài khoản này không có thao tác xử lý đơn ở trạng thái hiện tại.'));
    panel.append(h('a',{href:'/operations/orders'},'Mở quản lý đơn hàng trong Web Admin'));this.content.replaceChildren(panel);keep?.();
  }
  /** Captures what a silent re-render must not lose: typed reasons, scroll position and the focused control (matched by label/text). */
  private keepDraft():()=>void{
    const drafts=Array.from(this.content.querySelectorAll('textarea')).map(t=>t.value);
    const active=document.activeElement;
    const key=active instanceof HTMLElement&&this.content.contains(active)?active.tagName+'|'+(active.getAttribute('aria-label')??active.textContent??''):'';
    const y=window.scrollY;
    return()=>{
      Array.from(this.content.querySelectorAll('textarea')).forEach((t,i)=>{if(drafts[i]!==undefined)t.value=drafts[i]!;});
      if(key){const el=Array.from(this.content.querySelectorAll<HTMLElement>('button,textarea,input,select,a')).find(e=>e.tagName+'|'+(e.getAttribute('aria-label')??e.textContent??'')===key);el?.focus();}
      window.scrollTo(0,y);
    };
  }
  /** Issue #236: only the actions the SERVER put in `can` for this actor, state and right. The reason is mandatory and one key belongs to one intent (a retry reuses it). */
  private orderActions(id:string,version:number,names:('cancel-order'|'close-not-completed')[]):HTMLElement{
    const label={'cancel-order':'Hủy đơn món','close-not-completed':'Đóng "Không hoàn tất"'} as const;
    const hint={'cancel-order':'Chỉ hủy được khi shipper chưa lấy hàng. Việc này kết thúc lần giao đang chạy và được ghi vào nhật ký kiểm toán.','close-not-completed':'Chỉ đóng khi giao thất bại và hàng đã về quán hoặc đã được xử lý. Không tự bồi thường hay hoàn tiền.'} as const;
    const box=h('section',{class:'business-panel'},h('h3',{},'Xử lý ngoại lệ'));
    for(const name of names){
      const reason=h('textarea',{rows:'3',maxlength:'300','aria-label':'Lý do cho '+label[name],placeholder:'Lý do (bắt buộc)'}) as HTMLTextAreaElement;
      const submit=button('Xác nhận: '+label[name],()=>{},'business-danger') as HTMLButtonElement;
      submit.onclick=()=>{
        const text=reason.value.normalize('NFC').replace(/\s+/gu,' ').trim();
        if(!text||[...text].length>300){this.error.hidden=false;this.error.textContent=!text?'Lý do là bắt buộc.':'Lý do tối đa 300 ký tự.';return;}
        if(!window.confirm(label[name]+'?\n'+hint[name]))return;
        submit.disabled=true;
        void this.api.call(`/v1/admin/orders/${id}/actions/${name}`,{expected_version:version,reason:text}).then(()=>{this.error.hidden=false;this.error.textContent='Đã cập nhật.';return this.orderDetail(id);}).catch(error=>{if(error instanceof BusinessApiError&&(error.code==='VERSION_CONFLICT'||error.code==='ORDER_STATE_CONFLICT'||error.code==='ADMIN_ACTION_NOT_ALLOWED'||error.code==='AFTER_PICKUP_NO_CANCEL'||error.code==='RECALL_BLOCKED_GOODS_OUT')){this.showError(error);void this.orderDetail(id).catch(()=>undefined).then(()=>{this.error.hidden=false;this.error.textContent=error.code==='AFTER_PICKUP_NO_CANCEL'?'Shipper đã lấy hàng nên không hủy đơn món được nữa.':'Trạng thái đơn đã thay đổi; đã tải lại. Kiểm tra rồi thử lại nếu còn phù hợp.';});return;}this.showError(error);}).finally(()=>{submit.disabled=false;});
      };
      box.append(h('p',{},hint[name]),reason,submit);
    }
    return box;
  }
  private async registerWorker():Promise<ServiceWorkerRegistration|undefined>{if(!('serviceWorker'in navigator)||!window.isSecureContext)return;return navigator.serviceWorker.register('/business-sw.js',{scope:'/business/'}).catch(()=>undefined);}
  private async restorePush():Promise<void>{
    try {const registration=await this.registerWorker();if(!registration||!('Notification'in window)||Notification.permission!=='granted')return;
      const sub=await registration.pushManager.getSubscription();if(sub){const j=sub.toJSON();await this.api.call(BASE+'/push/subscribe',{endpoint:j.endpoint,keys:j.keys});}
    }catch{/* Inbox remains authoritative when a provider or configuration is unavailable. */}
  }
  private async enablePush():Promise<void>{
    try{
      if(!('Notification'in window)||!('PushManager'in window))throw new Error('unsupported');
      const permission=await Notification.requestPermission();if(permission!=='granted'){this.error.hidden=false;this.error.textContent='Chưa bật thông báo. Bạn vẫn xem được mọi yêu cầu trong danh sách chờ.';return;}
      const settings=await this.api.call<{configured:boolean;public_key:string|null}>(BASE+'/push');if(!settings.configured||!settings.public_key){this.error.hidden=false;this.error.textContent='Chưa cấu hình thông báo đẩy. Danh sách chờ vẫn hoạt động.';return;}
      await this.registerWorker();const registration=await navigator.serviceWorker.ready;
      const key=Uint8Array.from(atob(settings.public_key.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
      const s=await registration.pushManager.getSubscription()??await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      const j=s.toJSON();await this.api.call(BASE+'/push/subscribe',{endpoint:j.endpoint,keys:j.keys});this.error.hidden=false;this.error.textContent='Đã bật thông báo trên thiết bị này.';
    }catch(e){this.showError(e);}
  }
  private async disablePush():Promise<void>{try{await this.api.call(BASE+'/push/unsubscribe',{});const r=await this.registerWorker();await(await r?.pushManager.getSubscription())?.unsubscribe();this.error.hidden=false;this.error.textContent='Đã tắt thông báo trên thiết bị này.';}catch(e){this.showError(e);}}
}
