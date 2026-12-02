import { randomUUID } from 'node:crypto';
import {buildReport,validDay,applyPolish,POLISH_PROMPT_LIMIT,POLISH_PROMPT_SECTIONS,POLISH_PROMPT_DEFAULTS} from './weekly.js';
import {monthRange} from './timesheet.js';
import {originOf} from './destination.js';

// 桌面页面只调用这里列出的业务动作。凭据读取和远端请求留在主进程。
export class WorkbenchService {
  constructor(dependencies) { Object.assign(this, dependencies); this.submission = null; this.verifiedJira = null; this.createdIssues = new Map(); }
  /**
   * 只在本进程判断「这批真实文字会被发到哪里」。
   * 自定义档比对填写的地址；默认档读 CLI 的真实配置。可信名单来自主进程，页面无法自行授予。
   */
  async verifyDestination(candidate) {
    const trusted = this.trustedModelOrigins || [];
    if (candidate?.mode === 'custom') {
      const origin = originOf(candidate.url);
      return {
        approved: Boolean(origin) && trusted.includes(origin),
        origin,
        source: '自定义模型服务',
        reason: origin ? (trusted.includes(origin) ? '' : '该地址不在已核验的单位模型服务内（' + origin + '）') : '服务地址无法解析'
      };
    }
    let resolved = {origin: null, source: '未检测到', note: ''};
    try {
      if (typeof this.resolveDestination === 'function') resolved = await this.resolveDestination(candidate);
    } catch (error) { resolved = {origin: null, source: '检测失败', note: error.message}; }
    const approved = Boolean(resolved.origin) && trusted.includes(resolved.origin);
    return {
      approved,
      origin: resolved.origin,
      source: resolved.source,
      reason: approved ? '' : (resolved.note || (resolved.origin ? '当前去向 ' + resolved.origin + ' 不在已核验的单位模型服务内' : '无法确定模型服务去向'))
    };
  }
  /** 真正发送前重新核验一次，避免用很久以前保存的结论替代当前事实。 */
  async agentConfigForSending(config) {
    const agentConfig = {...config.agent};
    const verification = await this.verifyDestination(agentConfig);
    agentConfig.approvedInternal = verification.approved;
    return agentConfig;
  }
  /** 三段提示词：早期单条 weeklyPrompt 作为「本周工作总结」的兼容来源。 */
  polishPrompts(config) {
    const prompts = {...(config.weeklyPrompts || {})};
    if (!prompts.summary && typeof config.weeklyPrompt === 'string' && config.weeklyPrompt.trim()) prompts.summary = config.weeklyPrompt.trim();
    return prompts;
  }

  async scope(config) {
    const jira = config.jira || {};
    return {site:jira.url || 'https://unconfigured.invalid',project:'EXEPD',user:jira.userKey || jira.username || 'unconfigured'};
  }
  async client(config) {
    if (!config.jira?.keyRef) throw new Error('请先配置 JIRA 连接');
    return this.createJira({...config.jira,token:await this.secrets.get(config.jira.keyRef)});
  }
  publicConfig(config) {
    const copy = structuredClone(config);
    for (const section of ['jira','agent']) {
      if (copy[section]) {
        copy[section].hasToken = Boolean(copy[section].keyRef);
        delete copy[section].keyRef;
      }
    }
    for (const service of copy.modelServices || []) {
      service.hasToken = Boolean(service.keyRef);
      delete service.keyRef;
    }
    return copy;
  }
  async submitter(config) {
    if (!this.submission) this.submission = this.createSubmission(await this.client(config));
    return this.submission;
  }
  async call(command, data = {}) {
    const commands = new Set(['initialize','saveDraft','deleteDraft','deleteRecord','updateRecord','saveCommonTypes','searchIssues','getIssue','listTypes','searchMonthly','testJira','saveJira','listNotes','readNote','parseNote','chooseNotes','chooseExecutable','testAgent','saveAgent','agentStatus','suggest','bindMonth','startSubmission','getBatch','retry','returnToDrafts','openIssue','buildWeekly','saveWeekly','saveWeeklyPrompts','polishWeekly','loadTimesheet','saveExternalWorklogs','worklogTypes','plannerLoad','plannerSave','plannerImport','plannerExport','assistantLoad','assistantSave','aiChat','aiReview','saveReviewPrompt','jiraCreateMeta','jiraCreateIssue']);
    if (!commands.has(command)) throw new Error('不支持的工作台操作');
    const config = await this.store.loadConfig();
    // Earlier UI drafts saved a misspelled engine label. Normalize at the configuration boundary, retaining credential references.
    for (const setting of [config.agent, ...(config.modelServices || [])]) {
      if (setting?.engine === 'DSC CLI') setting.engine = 'DSH CLI';
    }
    const scope = await this.scope(config);
    if (command === 'initialize') {
      // 个人事项/需求池不和 JIRA 一起下发：数据量大且与工时无关，由前端用 plannerLoad 单独取一次。
      return {config:this.publicConfig(config),runtimes:this.discoverRuntimes?await this.discoverRuntimes():{},state:await this.store.load(scope),today:this.today?.() || new Date().toLocaleDateString('sv-SE')};
    }
    if (command === 'plannerLoad') return this.planner ? await this.planner.load() : null;
    if (command === 'plannerSave') {
      if (!this.planner) throw new Error('个人事项存储不可用');
      const saved = await this.planner.write(data.data);
      return {updatedAt:saved.updatedAt};
    }
    if (command === 'plannerImport') {
      if (!this.planner) throw new Error('个人事项存储不可用');
      let raw = data.json;
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw); }
        catch { throw Object.assign(new Error('这不是有效的 JSON 备份文件'), {code:'IMPORT_FORMAT'}); }
      }
      return this.planner.import(raw);
    }
    if (command === 'plannerExport') {
      if (!this.planner) throw new Error('个人事项存储不可用');
      if (typeof this.writeExport !== 'function') throw new Error('当前环境不支持导出到文件');
      const current = await this.planner.load();
      const name = '序事-事项与需求-' + (this.today?.() || new Date().toLocaleDateString('sv-SE')) + '.json';
      return this.writeExport(name, JSON.stringify(current.data, null, 2));
    }
    if (command === 'assistantLoad') {
      if (!this.assistant) throw new Error('AI 会话存储不可用');
      return this.assistant.load();
    }
    if (command === 'assistantSave') {
      if (!this.assistant) throw new Error('AI 会话存储不可用');
      const saved = await this.assistant.write(data.data);
      return {updatedAt: saved.updatedAt};
    }
    if (command === 'aiChat') {
      if (!['clarify','minutes','ticket'].includes(data.kind)) throw new Error('未知的助手类型');
      if (!config.agent) throw new Error('尚未配置 Agent，无法调用 AI 助手');
      const messages = Array.isArray(data.messages) ? data.messages : [];
      if (!messages.length) throw new Error('没有可发送的对话内容');
      return this.agent.assistant(
        {kind:data.kind,instruction:data.instruction,messages,context:data.context},
        await this.agentConfigForSending(config)
      );
    }
    if (command === 'aiReview') {
      if (!config.agent) throw new Error('尚未配置 Agent，无法调用 AI 点评');
      return this.agent.review({instruction:data.instruction,data:data.data,context:data.context},await this.agentConfigForSending(config));
    }
    if (command === 'saveReviewPrompt') {
      config.reviewPrompt=String(data.prompt||'').slice(0,4000);
      await this.store.saveConfig(config);
      return {saved:true,prompt:config.reviewPrompt};
    }
    if (command === 'jiraCreateMeta') {
      const client = await this.client(config);
      return {project:client.projectKey,types:await client.createMetaTypes()};
    }
    if (command === 'jiraCreateIssue') {
      const client = await this.client(config);
      const draft = data.draft && typeof data.draft === 'object' ? data.draft : {};
      const idempotencyKey = typeof data.idempotencyKey === 'string' ? data.idempotencyKey.slice(0,64) : '';
      if (idempotencyKey && this.createdIssues.has(idempotencyKey)) return this.createdIssues.get(idempotencyKey);
      const summary = String(draft.summary || '').trim();
      if (!summary) throw new Error('请先填写工单标题');
      if (summary.length > 250) throw new Error('工单标题不能超过 250 个字符');
      const types = await client.createMetaTypes();
      const type = types.find(item => item.id === String(draft.issueTypeId||'')) || types.find(item => item.name === String(draft.issueType||''));
      if (!type) throw new Error('这个项目里没有选中的工单类型，请重新选一次');
      const fields = {project:{key:client.projectKey},issuetype:{id:type.id},summary};
      const description = String(draft.description || '').trim();
      if (description) fields.description = description.slice(0, 20000);
      const priority = type.fields.find(field => field.id === 'priority');
      const priorityName = String(draft.priorityName || '').trim();
      if (priorityName && priority && priority.allowed.includes(priorityName)) fields.priority = {name:priorityName};
      const assignee = String(draft.assignee || '').trim();
      if (assignee) fields.assignee = {name:assignee};
      const parentKey = String(draft.parentKey || '').trim().toUpperCase();
      if (parentKey) {
        if (!/^[A-Z][A-Z0-9]+-\d+$/.test(parentKey)) throw new Error('父单号格式不对，应该像 EXEPD-123456');
        if (!type.subtask) throw new Error('只有子任务类型才能挂父单，这个类型不支持');
        fields.parent = {key:parentKey};
      } else if (type.subtask) {
        throw new Error('子任务必须填父单号');
      }
      const customFields = draft.customFields && typeof draft.customFields === 'object' ? draft.customFields : {};
      const missing = [];
      for (const field of type.fields) {
        if (!field.required || field.hasDefault) continue;
        if (['summary','description','project','issuetype','priority','assignee','parent','reporter'].includes(field.id)) continue;
        const value = customFields[field.id];
        if (typeof value === 'string' && value.trim()) fields[field.id] = value.trim().slice(0, 2000);
        else if (Object.prototype.hasOwnProperty.call(fields, field.id) === false) missing.push(field.name || field.id);
      }
      if (missing.length) throw new Error('这些字段 Jira 侧是必填，请先在草稿里补上：' + missing.join('、'));
      const created = await client.createIssue(fields);
      const site = String(config.jira?.url || '').replace(/\/+$/, '');
      const result = {key:created.key,summary:created.summary||summary,url:site ? site + '/browse/' + created.key : ''};
      if (idempotencyKey) this.createdIssues.set(idempotencyKey, result);
      return result;
    }
    if (command === 'testJira') {
      this.verifiedJira=null;
      const token = data.token || (data.url === config.jira?.url && data.username === config.jira?.username && config.jira.keyRef ? await this.secrets.get(config.jira.keyRef) : '');
      if (!token) throw new Error('请填写该站点账号的 API Token');
      const candidate = {url:data.url,username:data.username,token};
      const connection = await this.createJira(candidate).connect();
      this.verifiedJira = {...candidate,connection};
      return connection;
    }
    if (command === 'saveJira') {
      const candidate = this.verifiedJira;
      if (!candidate || candidate.url !== data.url || candidate.username !== data.username) throw new Error('请先测试当前连接');
      const keyRef = await this.secrets.put(candidate.token);
      const user = candidate.connection.user;
      config.jira = {url:candidate.url,username:user.name,keyRef,userKey:user.key || user.name,timeZone:user.timeZone,typeNames:(candidate.connection.types || []).map(type=>type.name)};
      await this.store.saveConfig(config);
      this.verifiedJira = null;
      this.submission = null;
      return this.publicConfig(config);
    }
    if (command === 'saveDraft') {
      const record = {...data.record,id:data.record.id || randomUUID()};
      if (!record.title?.trim()) throw new Error('请填写工作事项');
      return this.store.update(scope,state=>{
        const index=state.drafts.findIndex(row=>row.id===record.id);
        if(index<0) state.drafts.push(record); else state.drafts[index]=record;
      });
    }
    if (command === 'worklogTypes') {
      // 逐条读 Tempo 的「产品工时类型」属性，导入历史工时时用真实类型而不是靠标题猜。
      const ids=(Array.isArray(data.ids)?data.ids:[]).map(value=>String(value)).filter(Boolean).slice(0,400);
      if(!ids.length) return {};
      const jira=await this.client(config);
      const output={};
      const queue=ids.slice();
      const worker=async()=>{
        while(queue.length){
          const id=queue.shift();
          try{
            const tempo=await jira.call('/rest/tempo-timesheets/4/worklogs/'+encodeURIComponent(id));
            const attribute=tempo?.attributes?.['_产品工时类型_'];
            output[id]=typeof attribute==='string'?attribute:attribute?.value||'';
          }catch(error){
            output[id]='';
          }
        }
      };
      await Promise.all(Array.from({length:Math.min(6,ids.length)},worker));
      return output;
    }
    if (command === 'saveExternalWorklogs') {
      // 从 JIRA 拉回来的历史工时（非本工具填报）按月存一份，供月度分析直接使用。
      const month=String(data.month||'');
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('请选择有效月份');
      const records=(Array.isArray(data.records)?data.records:[]).map(record=>({
        id:String(record.id||''),
        day:String(record.day||''),
        hours:Number(record.hours||0),
        itemKey:String(record.itemKey||''),
        type:String(record.type||''),
        rawType:String(record.rawType||'')
      }));
      return this.store.update(scope,state=>{
        state.externalWorklogs=state.externalWorklogs || {};
        state.externalWorklogs[month]={fetchedAt:Date.now(),records};
      });
    }
    if (command === 'deleteDraft') return this.store.update(scope,state=>{state.drafts=state.drafts.filter(row=>row.id!==data.id);});
    if (command === 'deleteRecord') {
      if(typeof data.id!=='string'||!data.id.trim())throw new Error('请选择需要删除的填报记录');
      return (await this.submitter(config)).deleteRecord(data.id);
    }
    if (command === 'updateRecord') {
      if(typeof data.id!=='string'||!data.id.trim()||!data.changes||typeof data.changes!=='object'||Array.isArray(data.changes))throw new Error('请填写需要修改的记录内容');
      return (await this.submitter(config)).updateRecord(data.id,data.changes);
    }
    if (command === 'saveCommonTypes') { config.commonTypes=data.types;await this.store.saveConfig(config);return this.publicConfig(config); }
    if (command === 'chooseNotes') {
      const directory=await this.chooseDirectory();
      if(directory){config.notesDirectory=directory;await this.store.saveConfig(config);}
      return directory;
    }
    if (command === 'chooseExecutable') return this.chooseExecutable();
    if (['listNotes','readNote','parseNote'].includes(command)) {
      if(!config.notesDirectory) throw new Error('请先选择周文件所在文件夹');
      const notes=this.notesFactory(config.notesDirectory);
      if(command==='listNotes') return notes.list();
      if(command==='readNote') return notes.read(data.file);
      return notes.parse(data.file,{weekStart:data.weekStart});
    }
    if (command==='testAgent') {
      this.verifiedAgent=null;
      const candidate={...data.config,approvedInternal:false};
      // 可信目的地来自主进程中已核实的单位网关，页面字段无法自行授予权限。
      const verification=await this.verifyDestination(candidate);
      candidate.approvedInternal=verification.approved;
      candidate.verifiedDestinations=verification.origin?[verification.origin]:[];
      if(data.key) candidate.keyRef=await this.secrets.put(data.key);
      else {
        const saved=(config.modelServices||[]).find(service=>service.url===candidate.url && service.model===candidate.model);
        candidate.keyRef=saved?.keyRef || (candidate.url===config.agent?.url?config.agent.keyRef:undefined);
      }
      const result=await this.agent.test(candidate);
      this.verifiedAgent={candidate,fingerprint:JSON.stringify(data.config)};
      return {...result,destination:{approved:verification.approved,origin:verification.origin,source:verification.source,reason:verification.reason}};
    }
    if(command==='agentStatus'){
      const agent=config.agent;
      const ready=agent&&(agent.mode==='custom'?Boolean(agent.url&&agent.model):Boolean(agent.engine&&agent.executable));
      if(!ready) return {configured:false,approved:false,origin:null,reason:'尚未启用 Agent',mode:'',engine:'',model:''};
      const verification=await this.verifyDestination(agent);
      return {
        configured:true,
        approved:verification.approved,
        origin:verification.origin,
        source:verification.source,
        reason:verification.reason,
        mode:agent.mode,
        engine:agent.mode==='custom'?'直连模型服务':agent.engine,
        model:agent.mode==='custom'?agent.model:'CLI 默认模型'
      };
    }
    if(command==='saveAgent'){
      if(!this.verifiedAgent || this.verifiedAgent.fingerprint!==JSON.stringify(data.config)) throw new Error('请先检测当前引擎与模型');
      config.agent=this.verifiedAgent.candidate;
      if(config.agent.mode==='custom'){
        const services=config.modelServices ||= [];
        const saved=services.find(row=>row.url===config.agent.url && row.model===config.agent.model);
        if(saved) Object.assign(saved,config.agent);else services.push({...config.agent});
      }
      await this.store.saveConfig(config);this.verifiedAgent=null;return this.publicConfig(config);
    }
    if(command==='suggest'){
      if(!config.agent) throw new Error('尚未配置 Agent，可以继续手动填写');
      return this.agent.suggest(data.records,await this.agentConfigForSending(config));
    }
    if(command==='buildWeekly'){
      // 只读本地已登记工时，不触发任何远端请求；有草稿时优先返回草稿，除非页面明确要求重新生成。
      if(!validDay(data.from) || !validDay(data.to) || data.from > data.to) throw new Error('请选择有效的周报周期');
      const key = data.from + '~' + data.to;
      const state = await this.store.load(scope);
      const saved = state.settings?.weeklyDrafts?.[key];
      const useDraft = Boolean(saved) && data.regenerate !== true;
      return {key,from:data.from,to:data.to,draft:useDraft,report:useDraft?saved:buildReport({records:state.history || [],from:data.from,to:data.to})};
    }
    if(command==='saveWeekly'){
      if(!validDay(data.from) || !validDay(data.to) || data.from > data.to) throw new Error('请选择有效的周报周期');
      if(!data.report || typeof data.report !== 'object' || Array.isArray(data.report)) throw new Error('请先生成周报');
      const report = {...data.report,from:data.from,to:data.to};
      await this.store.update(scope,state=>{
        state.settings ||= {};
        state.settings.weeklyDrafts ||= {};
        state.settings.weeklyDrafts[data.from + '~' + data.to] = report;
      });
      return {saved:true,from:data.from,to:data.to};
    }
    if(command==='polishWeekly'){
      if(!data.report || typeof data.report !== 'object' || Array.isArray(data.report)) throw new Error('请先生成周报');
      if(!config.agent) throw new Error('尚未配置 Agent，可以继续手工编辑周报');
      return applyPolish(data.report,await this.agent.polishWeekly(data.report,await this.agentConfigForSending(config),this.polishPrompts(config)));
    }
    if(command==='saveWeeklyPrompts'){
      // 三段各自保存「怎么写」；与默认一致的不落盘，全部一致就清空。
      const input=data.prompts&&typeof data.prompts==='object'?data.prompts:{};
      const stored={};
      for(const {key,label} of POLISH_PROMPT_SECTIONS){
        const value=typeof input[key]==='string'?input[key].trim():'';
        if(value.length>POLISH_PROMPT_LIMIT) throw new Error('「'+label+'」的提示词请控制在 '+POLISH_PROMPT_LIMIT+' 字以内');
        if(value && value!==POLISH_PROMPT_DEFAULTS[key]) stored[key]=value;
      }
      const usingDefault=Object.keys(stored).length===0;
      if(usingDefault) delete config.weeklyPrompts; else config.weeklyPrompts=stored;
      delete config.weeklyPrompt; // 早期单条提示词已被三段配置取代
      await this.store.saveConfig(config);
      return {saved:true,usingDefault,prompts:stored};
    }
    if(command==='loadTimesheet'){
      // 工时表优先取服务器真实工时；连不上时退回本机记录并如实标注来源。
      const month=String(data.month||'');
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('请选择有效月份');
      const range=monthRange(month);
      try {
        const jira=await this.client(config);
        const {records,meta}=await jira.monthWorklogs({from:range.from,to:range.to});
        return {source:'jira',month,from:range.from,to:range.to,records,meta,total:records.length};
      } catch(error) {
        const state=await this.store.load(scope);
        const local=[...(state.drafts||[]),...(state.history||[])]
          .filter(row=>row.status!=='failed'&&String(row.day||'').startsWith(month))
          .map(row=>({key:String(row.issue||row.targetKey||row.task||'未关联工单'),day:row.day,hours:Number(row.hours||0),comment:row.title||'',id:String(row.worklogId||row.id||'')}));
        return {source:'local',month,from:range.from,to:range.to,records:local,meta:{},total:local.length,reason:error.message};
      }
    }
    if(command==='bindMonth'){
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(data.month)) throw new Error('请选择有效月份');
      const jira=await this.client(config), connection=await jira.connect(), issue=await jira.getIssue(data.issue);
      const fields=issue.fields || issue;
      const kind=fields.issuetype?.id || fields.typeId;
      const project=typeof fields.project==='string'?fields.project:fields.project?.key;
      const owner=fields.assigneeName || fields.assignee?.name;
      if(!['10001','10002'].includes(String(kind)) || project!=='EXEPD' || owner!==connection.user.name) throw new Error('请选择当前账号在 EXEPD 中经办的综合工时工单');
      return this.store.update(scope,state=>{state.bindings[data.month]={month:data.month,id:issue.id,key:issue.key,title:fields.summary || issue.title,source:'手动指定'};});
    }
    if(command==='startSubmission') return (await this.submitter(config)).start(data.records);
    if(command==='getBatch') return (await this.submitter(config)).getBatch(data.id);
    if(command==='retry') return (await this.submitter(config)).retry(data.batchId,data.itemId,{allowDuplicate:data.allowDuplicate===true});
    if(command==='returnToDrafts') return (await this.submitter(config)).returnToDrafts(data.batchId);
    const jira=await this.client(config);
    if(command==='searchIssues') return jira.searchIssues(data.query || '');
    if(command==='searchMonthly'){await jira.connect();return jira.searchMonthly(data.query || '');}
    if(command==='getIssue') {
      // 选工单只要「自己 + 子任务」：字段限定，两个请求并发，整体约 0.6 秒。
      const [issue,subtasks]=await Promise.all([
        jira.getIssue(data.key,{fields:'summary,issuetype,parent,project,assignee,created'}),
        jira.listSubtasks(data.key)
      ]);
      issue.subtasks=subtasks;
      return issue;
    }
    if(command==='listTypes') return jira.listTypes();
    if(command==='openIssue') {
      if(!/^EXEPD-\d+$/.test(data.key)) throw new Error('工单号无效');
      return this.openExternal(new URL('/browse/'+data.key,config.jira.url).href);
    }
  }
}
