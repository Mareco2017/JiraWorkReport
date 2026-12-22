import {mountProvidersView} from './settings/providers-view.js';
import {attachIssueClear,refreshIssueClear} from './issue-input.js';

const text = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const field = (label,id,value='',options='') => `<label class="setting-field"><span>${label}</span><input class="setting-control" id="${id}" value="${text(value)}" ${options}></label>`;
const facts = pairs => '<dl class="setting-facts">'+pairs.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+text(value)+'</dd></div>').join('')+'</dl>';

/** 挂载「链接与配置」二级子侧栏外壳及独立的「JIRA配置」「供应商及模型」子页。 */
export async function mountSettings({host,call,refresh,getSnapshot,toast,onResume,subPage='jira',editJira=false}) {
  if(!document.getElementById('settingsViewStyle')) {
    const link=document.createElement('link');link.id='settingsViewStyle';link.rel='stylesheet';link.href=new URL('./settings-view.css',import.meta.url).href;document.head.append(link);
  }
  host.classList.add('settings-host','settings-product');
  const jiraPane=host.querySelector('#settingsJiraPane'),modelsPane=host.querySelector('#settingsModelsPane');
  const jiraHost=host.querySelector('#jiraHost');
  const $ = selector=>host.querySelector(selector);

  let activeSubPage=subPage==='models'?'models':'jira';
  let jiraEditing=editJira||!getSnapshot().config.jira, jiraTested=false, jiraBusy=false, jiraMessage='',jiraTone='';
  let jiraDraft={url:getSnapshot().config.jira?.url || '',username:getSnapshot().config.jira?.username || '',token:''};
  let month=getSnapshot().today.slice(0,7),monthEditing=false,monthSelected=null,monthRows=[],monthMessage='',monthTimer;

  function notice(message,tone='') {return message?'<div class="setting-notice '+tone+'" role="status">'+text(message)+'</div>':'';}
  function watchError(action) {return async event=>{try{await action(event);}catch(error){toast(error.message);}};}
  async function updateSnapshot(){await refresh();updateSubDots();}

  function updateSubDots() {
    const cfg=getSnapshot().config||{};
    const jiraDot=$('[data-dot="jira"]');
    if(jiraDot){
      const ready=Boolean(cfg.jira);
      jiraDot.className='settings-sub-dot'+(jiraTested?' warn':(ready?' ready':''));
      jiraDot.title=jiraTested?'待保存':(ready?'已连接':'未配置');
    }
    const aiDot=$('[data-dot="models"]');
    if(aiDot){
      const ai=cfg.ai||{};
      const providers=Array.isArray(ai.providers)?ai.providers:[];
      const def=ai.defaultModel;
      const hasDefault=Boolean(def&&providers.some(p=>p.id===def.providerId&&(p.models||[]).some(m=>m.id===def.modelId)));
      aiDot.className='settings-sub-dot'+(hasDefault?' ready':(providers.length?' warn':''));
      aiDot.title=hasDefault?'已就绪':(providers.length?'未设置默认模型':'未配置');
    }
  }

  const providersView=mountProvidersView({pane:modelsPane,call,refresh,getSnapshot,onStatusChange:updateSubDots});

  function showSubPage(next,{editJira:nextEditJira=false}={}) {
    activeSubPage=next==='models'?'models':'jira';
    host.querySelectorAll('[data-settings-tab]').forEach(btn=>{
      const selected=btn.getAttribute('data-settings-tab')===activeSubPage;
      btn.classList.toggle('active',selected);
      btn.setAttribute('aria-current',selected?'page':'false');
    });
    jiraPane.hidden=activeSubPage!=='jira';
    modelsPane.hidden=activeSubPage!=='models';
    if(activeSubPage==='jira'){
      if(nextEditJira){
        const saved=getSnapshot().config.jira;
        jiraDraft={url:saved?.url||'',username:saved?.username||'',token:''};
        jiraEditing=true;jiraTested=false;jiraMessage='';
      }
      paintJira();
    }else{
      providersView.showList();
    }
    updateSubDots();
  }

  host.querySelectorAll('[data-settings-tab]').forEach(btn=>{
    btn.onclick=()=>showSubPage(btn.getAttribute('data-settings-tab'));
  });

  function paintJira() {
    const saved=getSnapshot().config.jira;
    const status=jiraBusy?'测试中':jiraTested?'待保存':saved?'已连接':'未配置';
    const badgeClass=jiraBusy?'busy':(jiraTested?'warn':(saved&&!jiraEditing?'ready':''));
    jiraHost.innerHTML='<section class="setting-panel"><header class="setting-head"><div class="setting-heading"><h2>JIRA 连接</h2><span class="setting-badge '+badgeClass+'">'+status+'</span></div><div class="setting-actions" data-jira-actions></div></header><div class="setting-body" data-jira-body></div><footer class="setting-foot" data-jira-footer></footer></section><section class="setting-month" id="monthHost"></section>';
    const actions=$('[data-jira-actions]'),body=$('[data-jira-body]'),footer=$('[data-jira-footer]');
    if(jiraEditing) {
      body.innerHTML='<div class="setting-form">'+field('站点地址','jiraUrl',jiraDraft.url,'type="url" placeholder="https://jira.example.com" autocomplete="off"')+field('用户名','jiraUsername',jiraDraft.username,'autocomplete="off"')+field('API Token','jiraToken',jiraDraft.token,'type="password" autocomplete="new-password" placeholder="'+(saved?'沿用当前账号已保存的凭据':'填写个人 API Token')+'"')+'</div>'+notice(jiraMessage,jiraTone);
      footer.innerHTML='<button class="setting-button" data-test-jira>测试连接</button><button class="setting-button setting-primary" data-save-jira '+(!jiraTested||jiraBusy?'disabled':'')+'>保存</button>'+(saved?'<button class="setting-link" data-cancel-jira>取消</button>':'');
      for(const [id,key] of [['jiraUrl','url'],['jiraUsername','username'],['jiraToken','token']]) $("#"+id).oninput=event=>{
        jiraDraft[key]=event.target.value;jiraTested=false;
        $('[data-save-jira]').disabled=true;
        const badge=jiraHost.querySelector('.setting-badge');
        if(badge){badge.textContent=saved?'已连接':'未配置';badge.className='setting-badge';}
        updateSubDots();
        if(jiraMessage){jiraMessage='';body.querySelector('.setting-notice')?.remove();}
      };
      $('[data-save-jira]').onclick=saveJira;
      if(saved) $('[data-cancel-jira]').onclick=()=>{jiraEditing=false;jiraTested=false;jiraDraft.token='';jiraMessage='';paintJira();};
    } else {
      body.innerHTML=facts([['站点地址',saved.url],['用户名',saved.username],['API Token','已保存']])+notice(jiraMessage,jiraTone);
      actions.innerHTML='<button class="setting-button" data-edit-jira>编辑连接</button><button class="setting-button" data-test-jira>测试连接</button>'+(onResume?'<button class="setting-button setting-primary" data-resume>返回本次提交</button>':'');
      footer.hidden=true;
      $('[data-edit-jira]').onclick=()=>{jiraDraft={url:saved.url,username:saved.username,token:''};jiraEditing=true;jiraTested=false;jiraMessage='';paintJira();};
      if(onResume) $('[data-resume]').onclick=watchError(()=>onResume());
    }
    $('[data-test-jira]').disabled=jiraBusy;
    $('[data-test-jira]').onclick=testJira;
    for(const input of body.querySelectorAll('input'))input.disabled=jiraBusy;
    updateSubDots();
    paintMonth();
  }
  async function testJira() {
    jiraBusy=true;jiraMessage='';paintJira();
    try {
      const result=await call('testJira',{...jiraDraft});
      jiraTested=jiraEditing;jiraTone='success';jiraMessage='连接成功 · '+result.user.name;
    } catch(error) {jiraTone='error';jiraMessage=error.message;jiraTested=false;}
    finally {jiraBusy=false;paintJira();}
  }
  async function saveJira() {
    try {
      await call('saveJira',{url:jiraDraft.url,username:jiraDraft.username});
      await updateSnapshot();jiraEditing=false;jiraDraft.token='';jiraTested=false;jiraTone='success';jiraMessage='JIRA 连接已保存。';paintJira();
    } catch(error) {jiraTone='error';jiraMessage=error.message;paintJira();}
  }

  function paintMonth() {
    const connected=Boolean(getSnapshot().config.jira),binding=getSnapshot().state.bindings?.[month];
    const monthHost=$('#monthHost');
    const currentYear=Number(getSnapshot().today.slice(0,4));
    monthHost.innerHTML='<div class="setting-month-head"><h3>月度工单</h3><div class="setting-month-controls"><select aria-label="年份" id="monthYear">'+Array.from({length:Math.max(1,currentYear-2019)},(_,i)=>currentYear-i).map(year=>'<option '+(year===Number(month.slice(0,4))?'selected':'')+'>'+year+'</option>').join('')+'</select><select aria-label="月份" id="monthNumber">'+Array.from({length:12},(_,i)=>'<option value="'+String(i+1).padStart(2,'0')+'" '+(i+1===Number(month.slice(5))?'selected':'')+'>'+(i+1)+' 月</option>').join('')+'</select></div></div>';
    if(monthEditing&&connected) {
      const editor=document.createElement('div');editor.className='setting-month-editor';
      editor.innerHTML='<div class="setting-month-query">'+field('关联工单','monthlySearch','','placeholder="输入工单号或名称" autocomplete="off"')+'</div><div class="setting-month-results" role="group" aria-label="候选工单"></div><p class="setting-help" role="status">'+text(monthMessage)+'</p><div class="setting-actions setting-month-actions"><button class="setting-link" data-cancel-month>取消</button><button class="setting-button setting-primary" data-save-month disabled>确认</button></div>';
      monthHost.append(editor);
      attachIssueClear($('#monthlySearch'));
      $('#monthlySearch').oninput=event=>{
        clearTimeout(monthTimer);monthSelected=null;$('[data-save-month]').disabled=true;
        $('.setting-month-results').replaceChildren();monthMessage='';$('.setting-month-editor .setting-help').textContent='';
        const query=event.target.value;
        if(query.trim())monthTimer=setTimeout(()=>searchMonth(query),250);
      };
      $('#monthlySearch').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();clearTimeout(monthTimer);if(event.target.value.trim())searchMonth(event.target.value);}};
      $('[data-cancel-month]').onclick=()=>{clearTimeout(monthTimer);monthEditing=false;monthMessage='';paintMonth();};
      $('[data-save-month]').onclick=async()=>{
        try {await call('bindMonth',{month,issue:monthSelected.key});await updateSnapshot();monthEditing=false;monthMessage='';paintMonth();}
        catch(error){monthMessage=error.message;$('.setting-month-editor .setting-help').textContent=monthMessage;}
      };
    } else {
      const row=document.createElement('div');row.className='setting-month-row';
      row.innerHTML=binding?'<div class="setting-month-description"><span class="setting-month-key">'+text(binding.key)+'</span><strong>'+text(binding.title)+'</strong><span class="setting-source">'+text(binding.source)+'</span></div>':'<p class="setting-help">'+(connected?'尚未关联。提交时将查找该月工单，缺少时自动创建。':'连接 JIRA 后可配置月度工单。')+'</p>';
      const edit=document.createElement('button');edit.className='setting-button';edit.textContent=binding?'更换工单':'配置工单';edit.disabled=!connected;
      edit.onclick=async()=>{monthEditing=true;monthSelected=null;paintMonth();await searchMonth('');$('#monthlySearch')?.focus();};row.append(edit);monthHost.append(row);
    }
    for(const select of monthHost.querySelectorAll('select')) select.onchange=()=>{clearTimeout(monthTimer);month=$('#monthYear').value+'-'+$('#monthNumber').value;monthEditing=false;monthSelected=null;paintMonth();};
  }
  async function searchMonth(query) {
    if($('.setting-month-editor .setting-help'))$('.setting-month-editor .setting-help').textContent='正在查询…';
    try {
      monthRows=await call('searchMonthly',{query});
      const results=$('.setting-month-results');if(!results)return;
      if($('#monthlySearch').value!==query)return;
      results.replaceChildren();
      for(const row of monthRows) {
        const button=document.createElement('button');button.type='button';button.className='setting-month-option';button.textContent=row.key+'　'+(row.title||row.fields?.summary||'');
        button.onclick=()=>{
          monthSelected=row;const input=$('#monthlySearch');input.value=row.key+' · '+(row.title||row.fields?.summary||'');refreshIssueClear(input);
          results.replaceChildren();monthMessage='';$('.setting-month-editor .setting-help').textContent='';$('[data-save-month]').disabled=false;
        };results.append(button);
      }
      $('.setting-month-editor .setting-help').textContent=monthRows.length?'':'未找到可关联的本人综合工时工单。';
    } catch(error){if($('.setting-month-editor .setting-help'))$('.setting-month-editor .setting-help').textContent=error.message;}
  }

  paintJira();
  showSubPage(activeSubPage,{editJira});

  return {
    switchView(options={}) {
      showSubPage(options.subPage||activeSubPage,{editJira:Boolean(options.editJira)});
    },
    dispose() {
      clearTimeout(monthTimer);
      providersView.dispose();
      host.classList.remove('settings-host','settings-product');
    }
  };
}
