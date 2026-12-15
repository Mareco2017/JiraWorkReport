export const template=`  <svg class="symbols" aria-hidden="true">
    <symbol id="todo-i-logo" viewBox="0 0 24 24"><rect x="4" y="4" width="14" height="16" rx="3"/><path d="M8 8h6m-6 4h4"/><circle cx="17" cy="16" r="5"/><path d="M17 13v3l2 1"/></symbol>
    <symbol id="todo-i-calendar" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4m8-4v4M4 11h16"/></symbol>
    <symbol id="todo-i-batch" viewBox="0 0 24 24"><path d="M8 5V3h12v14h-2"/><rect x="4" y="7" width="12" height="14" rx="2"/><path d="M7 11h6m-6 4h6m-6 3h4"/></symbol>
    <symbol id="todo-i-history" viewBox="0 0 24 24"><path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2"/></symbol>
    <symbol id="todo-i-todo" viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="m8 9 2 2 5-5M8 16h8"/></symbol>
    <symbol id="todo-i-settings" viewBox="0 0 24 24"><path d="m9 3-1 3-3 1-2 4 2 2v4l4 3 3-1 3 1 4-3v-4l2-2-2-4-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/></symbol>
    <symbol id="todo-i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
    <symbol id="todo-i-edit" viewBox="0 0 24 24"><path d="m14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14Z"/></symbol>
    <symbol id="todo-i-trash" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></symbol>
    <symbol id="todo-i-comment" viewBox="0 0 24 24"><path d="M20 15a3 3 0 0 1-3 3H8l-5 4V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3Z"/><path d="M7 8h9M7 12h6"/></symbol>
    <symbol id="todo-i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></symbol>
    <symbol id="todo-i-check" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></symbol>
    <symbol id="todo-i-alert" viewBox="0 0 24 24"><path d="M10 4 2 19h20L14 4a2.3 2.3 0 0 0-4 0ZM12 9v4m0 3v.1"/></symbol>
    <symbol id="todo-i-folder" viewBox="0 0 24 24"><path d="M3 7V5h6l2 2h10v13H3Z"/></symbol>
    <symbol id="todo-i-list" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1"/></symbol>
    <symbol id="todo-i-search" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></symbol>
    <symbol id="todo-i-filter" viewBox="0 0 24 24"><path d="M3 5h18l-7 8v6l-4 2v-8Z"/></symbol>
    <symbol id="todo-i-collapse" viewBox="0 0 24 24"><path d="M4 4h16v16H4ZM9 4v16m6-12-3 4 3 4"/></symbol>
    <symbol id="todo-i-expand" viewBox="0 0 24 24"><path d="M4 4h16v16H4ZM9 4v16m4-12 3 4-3 4"/></symbol>
    <symbol id="todo-i-chevron" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></symbol>
    <symbol id="todo-i-more" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></symbol>
  <symbol id="todo-i-chart" viewBox="0 0 24 24"><path d="M3 3v18h18M7 6h9m-5 5h10M7 16h6"/></symbol>
<symbol id="todo-i-fields" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/></symbol>
<symbol id="todo-i-group" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="6" rx="1"/><rect x="3" y="14" width="18" height="6" rx="1"/></symbol>
<symbol id="todo-i-sort" viewBox="0 0 24 24"><path d="M7 4v16m-4-4 4 4 4-4M17 20V4m-4 4 4-4 4 4"/></symbol></svg><div class="shell" id="shell">    <aside class="group-sidebar" id="groupSidebar" aria-label="项目列表">
      <header class="group-header"><h1>项目管理</h1><button class="icon-button" id="collapseGroups" aria-label="收起项目栏" title="收起项目栏"><svg><use href="#todo-i-collapse"/></svg></button></header>
      <label class="search-control project-search"><svg aria-hidden="true"><use href="#todo-i-search"/></svg><input type="search" id="findProject" placeholder="搜索项目" aria-label="搜索项目"></label><div class="group-nav" id="groupNav"></div>
      <div class="group-bottom-actions"><button class="add-group" id="addGroup">新建项目</button><button class="manage-groups" id="manageGroups">管理项目</button></div>
    </aside>
    <main class="main">
      <header class="topbar">
        <div class="page-heading"><button class="icon-button expand-groups" id="expandGroups" aria-label="展开项目栏" title="展开项目栏" hidden><svg><use href="#todo-i-expand"/></svg></button><h2 id="currentGroupTitle">全部</h2><span class="group-total" id="groupTotal"></span></div>
        <button class="primary" id="newRequirement"><svg><use href="#todo-i-plus"/></svg>新建</button>
      </header>
      <div class="toolbar"><div class="view-switch" role="tablist" aria-label="需求视图"><button role="tab" aria-selected="true" data-view="list" class="view-tab active"><svg aria-hidden="true"><use href="#todo-i-list"/></svg>列表</button><button role="tab" aria-selected="false" data-view="chart" class="view-tab"><svg aria-hidden="true"><use href="#todo-i-chart"/></svg>甘特图</button></div><div class="query-tools"><button class="search-trigger" id="tool-fields"><svg aria-hidden="true"><use href="#todo-i-fields"/></svg>字段管理</button><button class="search-trigger" id="tool-group"><svg aria-hidden="true"><use href="#todo-i-group"/></svg>分组方式</button><button class="search-trigger" id="tool-sort"><svg aria-hidden="true"><use href="#todo-i-sort"/></svg>排序</button><button class="search-trigger" id="tool-search"><svg aria-hidden="true"><use href="#todo-i-search"/></svg>搜索</button></div></div><div class="content-area pool" id="pool"></div></main></div>`;
