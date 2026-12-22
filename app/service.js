import {projectCommands,saveProject,openLink} from './projects.js';
import {projectLoad,joinTodo} from './project-todos.js';
import {selectMonth} from './worklogs.js';
import {PersonalTodoService,todoCommands} from './todos.js';
import {BatchImportService,todoEntryRecordId} from './batch-import.js';
import {refreshTodoDraft,todoWorkLogOrigin} from './todo-data.js';
import {
  RESPONSE_FORMATS,
  emptyAiConfig,
  normalizeBaseUrl,
  isHttpsUrl,
  validateProviderInput,
  validateModelInput,
  resolveDefaultModel,
  stripLegacyAiFields,
  publicAiConfig
} from './ai-config.js';
import { randomUUID } from 'node:crypto';

// 桌面页面只调用这里列出的业务动作。凭据读取和远端请求留在主进程。
export class WorkbenchService {
  constructor(dependencies) { Object.assign(this, dependencies); this.submission = null; this.verifiedJira = null; }
  async scope(config) {
    const jira = config.jira || {};
    // 旧连接配置没有项目字段，沿用本机原项目，确保仍读取原来的草稿和历史分区。
    return {site:jira.url || 'https://unconfigured.invalid',project:jira.projectKey || this.defaultProject || 'DEMO',user:jira.userKey || jira.username || 'unconfigured'};
  }
  async client(config) {
    if (!config.jira?.keyRef) throw new Error('请先配置 JIRA 连接');
    return this.createJira({...config.jira,project:(await this.scope(config)).project,token:await this.secrets.get(config.jira.keyRef)});
  }
  publicConfig(config) {
    const copy = structuredClone(config || {});
    delete copy.agent;
    delete copy.modelServices;
    if (copy.jira) {
      copy.jira.hasToken = Boolean(copy.jira.keyRef);
      delete copy.jira.keyRef;
    }
    copy.ai = publicAiConfig(copy.ai);
    return copy;
  }
  async removeSecretsSafely(refs) {
    if (!refs?.length || typeof this.secrets?.remove !== 'function') return;
    for (const ref of refs) {
      try { await this.secrets.remove(ref); }
      catch (err) { console.warn('旧凭据文件清理未完成：', err?.code || 'REMOVE_FAILED'); }
    }
  }
  async mutateConfig(change) {
    let removableLegacy = [];
    const apply = current => {
      const stripped = stripLegacyAiFields(current);
      if (stripped.removableKeyRefs.length) removableLegacy = stripped.removableKeyRefs;
      return change(current) || current;
    };
    let saved;
    if (typeof this.store.updateConfig === 'function') {
      saved = await this.store.updateConfig(apply);
    } else {
      const current = structuredClone(await this.store.loadConfig());
      saved = apply(current);
      await this.store.saveConfig(saved);
    }
    await this.removeSecretsSafely(removableLegacy);
    return saved;
  }
  async cleanupLegacyConfig(config) {
    const needsClean = Object.hasOwn(config || {}, 'agent') || Object.hasOwn(config || {}, 'modelServices');
    if (!needsClean) return config;
    const stripped = stripLegacyAiFields(config);
    if (!stripped.changed) return config;
    if (typeof this.store.updateConfig === 'function') {
      try {
        let removable = [];
        const updated = await this.store.updateConfig(current => {
          const info = stripLegacyAiFields(current);
          removable = info.removableKeyRefs;
          return current;
        });
        await this.removeSecretsSafely(removable);
        return updated;
      } catch (err) {
        console.warn('旧版模型配置清理未完成，已保留启动流程：', err?.code || 'CLEANUP_FAILED');
        return config;
      }
    }
    if (typeof this.store.saveConfig === 'function') {
      try {
        await this.store.saveConfig(config);
        await this.removeSecretsSafely(stripped.removableKeyRefs);
      } catch (err) {
        console.warn('旧版模型配置清理未完成，已保留启动流程：', err?.code || 'CLEANUP_FAILED');
      }
    }
    return config;
  }
  /** 统一校验 Base URL、改地址留空密钥确认及 HTTPS 缺密钥前置拦截（三接口共用）。 */
  resolveProviderAuth(config, { providerId, baseUrl, apiKey, confirmReuseKey }) {
    const normalizedUrl = normalizeBaseUrl(baseUrl);
    const providers = Array.isArray(config?.ai?.providers) ? config.ai.providers : [];
    const existing = providerId ? providers.find(p => p.id === providerId) : null;
    if (providerId && !existing) {
      throw Object.assign(new Error('供应商不存在或已被删除，请刷新列表后重试。'), { code: 'MODEL_CONFIGURATION' });
    }
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    let existingUrl = '';
    if (existing?.baseUrl) {
      try { existingUrl = normalizeBaseUrl(existing.baseUrl); } catch { existingUrl = existing.baseUrl; }
    }
    const urlChanged = Boolean(existing?.keyRef) && existingUrl !== normalizedUrl;
    if (urlChanged && !trimmedKey && confirmReuseKey !== true) {
      throw Object.assign(
        new Error('检测到请求地址已变更，请重新填写 API Key 或勾选确认沿用原密钥。'),
        { code: 'MODEL_URL_CHANGED_CONFIRM_REQUIRED', field: 'apiKey' }
      );
    }
    const reuseKeyRef = !trimmedKey && existing?.keyRef ? existing.keyRef : '';
    if (isHttpsUrl(normalizedUrl) && !trimmedKey && !reuseKeyRef) {
      throw Object.assign(new Error('HTTPS 供应商必须填写 API Key。'), { code: 'MODEL_KEY_MISSING', field: 'apiKey' });
    }
    return { normalizedUrl, existing, trimmedKey, reuseKeyRef };
  }
  async submitter(config) {
    if (!this.submission) this.submission = this.createSubmission(await this.client(config),{
      onItemSettled:item=>this.settleTodo(item),
      onItemRemoved:record=>this.releaseTodo(record),
      loadTodoEntries:()=>this.todoEntries()
    });
    return this.submission;
  }
  todoStore() {
    this.personalTodos ||= new PersonalTodoService({store:this.store,today:this.today,id:this.todoId,now:this.todoNow});
    return this.personalTodos;
  }
  /** 提交器只读取按笔索引的待办来源，不负责保存个人待办。 */
  async todoEntries() {
    const {state}=await this.todoStore().call('todoLoad');
    return new Map(state.todos.flatMap(todo=>(todo.workLogs||[]).map(entry=>[entry.id,{...todoWorkLogOrigin(entry,todo.title),state:entry.state,todoId:todo.id}])));
  }
  /** 提交成功的工时回写到对应的一笔，页面据此显示“已登记”。 */
  async settleTodo(item) {
    if(!item?.todoId || !item.todoEntryId) return null;
    return this.todoStore().markSubmitted(item.todoId,item.todoEntryId,{worklogId:item.worklogId,recordId:item.id,targetKey:item.targetKey,day:item.day});
  }
  async releaseTodo(record) {
    if(!record?.todoId || !record.todoEntryId) return null;
    return this.todoStore().markRecorded(record.todoId,record.todoEntryId);
  }
  /** 刷新待办来源时清理已删除待办/工时对应的未登记带入草稿。 */
  async syncTodoDrafts() {
    const {state}=await this.todoStore().call('todoLoad');
    const todoIds=new Set(state.todos.map(todo=>todo.id));
    const entryIds=new Set(state.todos.flatMap(todo=>(todo.workLogs||[]).map(entry=>entry.id)));
    let config,scope;
    try { config=await this.store.loadConfig(); scope=await this.scope(config); }
    catch { return {removed:[]}; }
    const removed=[];
    await this.store.update(scope,current=>{
      current.drafts=current.drafts.filter(draft=>{
        const fromTodo=draft.sourceKind==='todo'||String(draft.importSourceId||'').startsWith('todo:')||Boolean(draft.todoId||draft.todoEntryId);
        if(!fromTodo)return true;
        const todoGone=Boolean(draft.todoId)&&!todoIds.has(draft.todoId);
        const entryGone=Boolean(draft.todoEntryId)&&!entryIds.has(draft.todoEntryId);
        if(!todoGone&&!entryGone)return true;
        removed.push(draft.id);return false;
      });
    });
    return {removed};
  }
  /** 修改/删除待办工时时同步已带入未提交的草稿；已登记的删除先走远端。 */
  async changeWorkLog(command,data) {
    const todos=this.todoStore();
    const {state}=await todos.call('todoLoad');
    const todo=state.todos.find(row=>row.id===data.todoId);
    const entry=todo?.workLogs?.find(row=>row.id===data.entryId);
    if(!todo||!entry) throw Object.assign(new Error('工时记录不存在，请重新打开后重试'),{code:'TODO_VALIDATION',field:'entryId'});
    const recordId=entry.recordId||todoEntryRecordId(entry.id);
    if(command==='todoDeleteWorkLog'&&entry.state==='submitted'){
      if(!entry.recordId) throw new Error('找不到对应的填报记录，请先到填报记录中核对');
      const submission=await this.submitter(await this.store.loadConfig());
      await submission.deleteRecord(entry.recordId);
      return {state:await todos.deleteWorkLog(data.todoId,data.entryId,{force:true})};
    }
    if(command==='todoUpdateWorkLog'){
      const result=await todos.call(command,data);
      const updatedTodo=result.state.todos.find(row=>row.id===data.todoId);
      const updated=updatedTodo.workLogs.find(row=>row.id===data.entryId);
      await this.syncDraft(recordId,todoWorkLogOrigin(updated,updatedTodo.title));
      return result;
    }
    const config=await this.store.loadConfig(),scope=await this.scope(config);
    const stateForScope=await this.store.load(scope);
    if(stateForScope.batches.some(batch=>!batch.returnedToDrafts && batch.items.some(item=>item.todoEntryId===entry.id && ['waiting','creating','submitting','retrying','uncertain','success'].includes(item.status)))){
      throw new Error('这笔工时正在提交或结果待核对，请先到填报记录中核对。');
    }
    const result=await todos.call(command,data);
    await this.syncDraft(recordId,null);
    return result;
  }
  async syncDraft(recordId,patch) {
    const config=await this.store.loadConfig();
    const scope=await this.scope(config);
    await this.store.update(scope,state=>{
      const draft=state.drafts.find(row=>row.id===recordId);
      if(!draft)return;
      if(patch===null){state.drafts=state.drafts.filter(row=>row.id!==recordId);return;}
      refreshTodoDraft(draft,patch);
    });
  }
  async call(command, data = {}) {
    if(projectCommands.includes(command)){
      if(command==='projectLoad')return projectLoad(this.store,this.todoStore(),data);
      if(command==='requirementAddTodo')return joinTodo(this.store,this.todoStore(),data);
      if(command==='requirementOpenLink')return openLink(this.store,data,this.openExternal);
      return saveProject(this.store,command,data);
    }
    const commands = new Set([...todoCommands,'initialize','saveDraft','deleteDraft','deleteRecord','updateRecord','saveCommonTypes','searchIssues','getIssue','listOwnSubtasks','listTypes','searchMonthly','findMonthly','testJira','saveJira','listDocuments','readDocument','parseImport','importTodos','chooseNotes','aiSaveProvider','aiDeleteProvider','aiFetchModels','aiTestModel','aiSetDefaultModel','suggest','bindMonth','startSubmission','getBatch','retry','returnToDrafts','openIssue','syncTodoDrafts']);
    if (!commands.has(command)) throw new Error('不支持的工作台操作');
    if(todoCommands.includes(command)){
      const result=await (['todoUpdateWorkLog','todoDeleteWorkLog'].includes(command)
        ?this.changeWorkLog(command,data):this.todoStore().call(command,data));
      // 含已登记工时的返回路径也在这里裁剪，保留磁盘上的内部来源。
      const {groups,todos,groupOrderManual}=result.state;
      const state={groups,todos:todos.map(({sourceRequirementId,...item})=>item)};
      if(groupOrderManual!==undefined)state.groupOrderManual=groupOrderManual;
      return {...result,state};
    }
    if(command==='syncTodoDrafts')return this.syncTodoDrafts();
    let config = await this.store.loadConfig();
    if (command === 'initialize') {
      config = await this.cleanupLegacyConfig(config);
      const scope = await this.scope(config);
      return {config:this.publicConfig(config),state:await this.store.load(scope),today:this.today?.() || new Date().toLocaleDateString('sv-SE')};
    }
    const scope = await this.scope(config);
    if (command === 'testJira') {
      this.verifiedJira=null;
      const token = data.token || (data.url === config.jira?.url && data.username === config.jira?.username && config.jira.keyRef ? await this.secrets.get(config.jira.keyRef) : '');
      if (!token) throw new Error('请填写该站点账号的 API Token');
      const candidate = {url:data.url,username:data.username,token};
      const connection = await this.createJira({...candidate,project:scope.project}).connect();
      this.verifiedJira = {...candidate,connection};
      return connection;
    }
    if (command === 'saveJira') {
      const candidate = this.verifiedJira;
      if (!candidate || candidate.url !== data.url || candidate.username !== data.username) throw new Error('请先测试当前连接');
      const keyRef = await this.secrets.put(candidate.token);
      const user = candidate.connection.user;
      const updated = await this.mutateConfig(current => {
        current.jira = {url:candidate.url,projectKey:candidate.connection.project?.key || scope.project,username:user.name,keyRef,userKey:user.key || user.name,timeZone:user.timeZone,typeNames:(candidate.connection.types || []).map(type=>type.name)};
        return current;
      });
      this.verifiedJira = null;
      this.submission = null;
      return this.publicConfig(updated);
    }
    if (command === 'saveDraft') {
      const record = {...data.record,id:data.record.id || randomUUID()};
      if (!record.title?.trim()) throw new Error('请填写工作事项');
      return this.store.update(scope,state=>{
        const index=state.drafts.findIndex(row=>row.id===record.id);
        if(index<0) state.drafts.push(record); else state.drafts[index]=record;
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
    if (command === 'saveCommonTypes') {
      const updated = await this.mutateConfig(current => { current.commonTypes = data.types; return current; });
      return this.publicConfig(updated);
    }
    if (command === 'chooseNotes') {
      const directory=await this.chooseDirectory();
      if(directory){
        await this.mutateConfig(current => { current.notesDirectory = directory; return current; });
        this.batchImport?.clearPreview();
      }
      return directory;
    }
    if (['listDocuments','readDocument','parseImport','importTodos'].includes(command)) {
      this.batchImport ||= new BatchImportService({store:this.store,agent:this.agent,documentsFactory:this.documentsFactory});
      if(command==='parseImport')return this.batchImport.parse(data,config,scope);
      if(command==='importTodos'){
        const {state}=await this.todoStore().call('todoLoad');
        // 类型一律留空由用户手选，不再调用模型补类型。
        return this.batchImport.importTodos(data,state.todos,scope);
      }
      if(!config.notesDirectory)throw new Error('请先选择文档所在文件夹');
      if(command==='listDocuments')return {files:await this.documentsFactory(config.notesDirectory).list()};
      return this.batchImport.read(data.file,config,scope);
    }
    if (command === 'aiSaveProvider') {
      const rawProvider = data.provider || {};
      const parsed = validateProviderInput(rawProvider);
      const auth = this.resolveProviderAuth(config, {
        providerId: rawProvider.id,
        baseUrl: parsed.baseUrl,
        apiKey: data.apiKey,
        confirmReuseKey: data.confirmReuseKey
      });
      let newKeyRef = '';
      if (auth.trimmedKey) {
        newKeyRef = await this.secrets.put(auth.trimmedKey);
      }
      const nextKeyRef = newKeyRef || auth.reuseKeyRef || '';
      const providerId = auth.existing?.id || randomUUID();
      const oldKeyRefToDelete = newKeyRef && auth.existing?.keyRef && auth.existing.keyRef !== newKeyRef
        ? auth.existing.keyRef
        : '';

      let updated;
      try {
        updated = await this.mutateConfig(current => {
          current.ai = current.ai && typeof current.ai === 'object' ? current.ai : emptyAiConfig();
          current.ai.providers = Array.isArray(current.ai.providers) ? current.ai.providers : [];
          const nextEntry = {
            id: providerId,
            name: parsed.name,
            format: parsed.format,
            baseUrl: parsed.baseUrl,
            ...(nextKeyRef ? { keyRef: nextKeyRef } : {}),
            models: parsed.models
          };
          const index = current.ai.providers.findIndex(p => p.id === providerId);
          if (index < 0) current.ai.providers.push(nextEntry);
          else current.ai.providers[index] = nextEntry;

          if (parsed.defaultModelId) {
            current.ai.defaultModel = { providerId, modelId: parsed.defaultModelId };
          } else if (current.ai.defaultModel?.providerId === providerId) {
            // 该供应商原先持有全局默认模型，但本次保存移除了它或取消了默认标记
            current.ai.defaultModel = null;
          }
          return current;
        });
      } catch (error) {
        // 落盘失败时回滚刚写入的新凭据，防止产生孤儿密钥文件
        if (newKeyRef) await this.removeSecretsSafely([newKeyRef]);
        throw error;
      }
      if (oldKeyRefToDelete) await this.removeSecretsSafely([oldKeyRefToDelete]);
      return this.publicConfig(updated);
    }
    if (command === 'aiDeleteProvider') {
      const providerId = String(data.providerId || '');
      let removedKeyRef = '';
      const updated = await this.mutateConfig(current => {
        current.ai = current.ai && typeof current.ai === 'object' ? current.ai : emptyAiConfig();
        current.ai.providers = Array.isArray(current.ai.providers) ? current.ai.providers : [];
        const target = current.ai.providers.find(p => p.id === providerId);
        if (!target) {
          throw Object.assign(new Error('供应商不存在或已被删除。'), { code: 'MODEL_CONFIGURATION' });
        }
        removedKeyRef = target.keyRef || '';
        current.ai.providers = current.ai.providers.filter(p => p.id !== providerId);
        if (current.ai.defaultModel?.providerId === providerId) {
          current.ai.defaultModel = null;
        }
        return current;
      });
      if (removedKeyRef) await this.removeSecretsSafely([removedKeyRef]);
      return this.publicConfig(updated);
    }
    if (command === 'aiFetchModels') {
      const auth = this.resolveProviderAuth(config, {
        providerId: data.providerId,
        baseUrl: data.baseUrl,
        apiKey: data.apiKey,
        confirmReuseKey: data.confirmReuseKey
      });
      return this.agent.listModels({
        baseUrl: auth.normalizedUrl,
        apiKey: auth.trimmedKey,
        keyRef: auth.reuseKeyRef
      });
    }
    if (command === 'aiTestModel') {
      const format = String(data.format || '');
      if (!RESPONSE_FORMATS.includes(format)) {
        throw Object.assign(new Error('请选择有效的响应格式（OpenAI Chat Completions 或 OpenAI Responses）。'), { code: 'MODEL_CONFIGURATION', field: 'format' });
      }
      const model = validateModelInput(data.model);
      const auth = this.resolveProviderAuth(config, {
        providerId: data.providerId,
        baseUrl: data.baseUrl,
        apiKey: data.apiKey,
        confirmReuseKey: data.confirmReuseKey
      });
      return this.agent.test({
        baseUrl: auth.normalizedUrl,
        format,
        apiKey: auth.trimmedKey,
        keyRef: auth.reuseKeyRef,
        model
      });
    }
    if (command === 'aiSetDefaultModel') {
      const clear = data === null || (!data.providerId && !data.modelId);
      const updated = await this.mutateConfig(current => {
        current.ai = current.ai && typeof current.ai === 'object' ? current.ai : emptyAiConfig();
        current.ai.providers = Array.isArray(current.ai.providers) ? current.ai.providers : [];
        if (clear) {
          current.ai.defaultModel = null;
          return current;
        }
        const provider = current.ai.providers.find(p => p.id === data.providerId);
        const model = provider?.models?.find(m => m.id === data.modelId);
        if (!provider || !model) {
          throw Object.assign(new Error('目标供应商或模型不存在，无法设为默认模型。'), { code: 'MODEL_CONFIGURATION' });
        }
        current.ai.defaultModel = { providerId: provider.id, modelId: model.id };
        return current;
      });
      return this.publicConfig(updated);
    }
    if(command==='suggest'){
      const target = resolveDefaultModel(config);
      if(!target) throw Object.assign(new Error('尚未设置默认 AI 模型，请先前往「链接与配置」完成配置。'), { code: 'AI_UNCONFIGURED' });
      return this.agent.suggest(data.records, target);
    }
    if(command==='bindMonth'){
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(data.month)) throw new Error('请选择有效月份');
      const jira=await this.client(config), connection=await jira.connect(), issue=await jira.getIssue(data.issue);
      const fields=issue.fields || issue;
      const kind=fields.issuetype?.id || fields.typeId;
      const project=typeof fields.project==='string'?fields.project:fields.project?.key;
      const owner=fields.assigneeName || fields.assignee?.name;
      if(!['10001','10002'].includes(String(kind)) || project!==scope.project || owner!==connection.user.name) throw new Error('请选择当前账号在配置项目中经办的综合工时工单');
      return this.store.update(scope,state=>{state.bindings[data.month]={month:data.month,id:issue.id,key:issue.key,title:fields.summary || issue.title,source:'手动指定'};});
    }
    if(command==='startSubmission') return (await this.submitter(config)).start(data.records);
    if(command==='getBatch') return (await this.submitter(config)).getBatch(data.id);
    if(command==='retry') return (await this.submitter(config)).retry(data.batchId,data.itemId,{allowDuplicate:data.allowDuplicate===true});
    if(command==='returnToDrafts') return (await this.submitter(config)).returnToDrafts(data.batchId);
    const jira=await this.client(config);
    if(command==='searchIssues') return jira.searchIssues(data.query || '');
    if(command==='findMonthly'){
      const {user}=await jira.connect();
      return selectMonth(await jira.searchMonthly(),data.month,scope,user)||null;
    }
    if(command==='searchMonthly'){await jira.connect();return jira.searchMonthly(data.query || '');}
    if(command==='getIssue') return data.parent===true?jira.getWorklogParent(data.key):jira.getIssue(data.key);
    if(command==='listOwnSubtasks') return jira.listOwnSubtasks(data.parent);
    if(command==='listTypes') return jira.listTypes();
    if(command==='openIssue') {
      if(!/^[A-Z][A-Z0-9_]*-\d+$/.test(data.key) || !data.key.startsWith(scope.project+'-')) throw new Error('工单号无效');
      return this.openExternal(new URL('/browse/'+data.key,config.jira.url).href);
    }
  }
}
