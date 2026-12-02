/**
 * 桌面贴边悬浮与置顶。
 *
 * 几何计算是纯函数，便于离线验证；窗口副作用集中在一个状态机里：
 *   normal  --拖到边缘-->  snapped（贴边齐边）  --鼠标离开 900ms-->  collapsed（收成边缘细条）
 *   collapsed --鼠标移到细条上-->  snapped（滑出）
 *   snapped --拖离边缘-->  normal
 *
 * 收起后不留带标题栏的小窗，而是把主窗口隐掉、只在该边缘露出一条 14px 的细条（frameless 小窗），
 * 鼠标移到细条上再把主窗口滑出来。细条窗口由主进程创建，这里只通过 panel.show/hide 两个钩子调用。
 *
 * 约定：贴边期间强制置顶，否则细条会被其他窗口盖住、鼠标再也移不进去；
 * 离开贴边后恢复用户自己选的置顶状态。
 */

export const EDGE_SNAP = 12; // 距离屏幕边缘多少像素内自动吸附
export const PANEL = 14; // 收起后留在屏幕边缘的细条厚度
export const PANEL_RATIO = 0.34; // 细条长度占窗口对应边长的比例
const PANEL_MIN = 180;
const PANEL_MAX = 420;
export const COLLAPSE_DELAY = 900; // 鼠标离开多久后收起
const WATCH_INTERVAL = 200;
const MIN_WIDTH = 1024;
const MIN_HEIGHT = 720;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function edges(bounds, area) {
  return [
    {edge: 'left', distance: Math.abs(bounds.x - area.x)},
    {edge: 'right', distance: Math.abs(area.x + area.width - (bounds.x + bounds.width))},
    {edge: 'top', distance: Math.abs(bounds.y - area.y)},
    {edge: 'bottom', distance: Math.abs(area.y + area.height - (bounds.y + bounds.height))}
  ].sort((a, b) => a.distance - b.distance);
}

/** 最近的屏幕边缘（不看距离多少）。 */
export function nearestEdge(bounds, area) {
  return edges(bounds, area)[0].edge;
}

/** 在吸附阈值内才返回边缘，否则 null —— 用于判断「用户是否把窗口拖到了边上」。 */
export function snapEdge(bounds, area, threshold = EDGE_SNAP) {
  const nearest = edges(bounds, area)[0];
  return nearest.distance <= threshold ? nearest.edge : null;
}

/** 齐边：只挪位置、不改大小。 */
export function flushBounds(bounds, area, edge) {
  const next = {...bounds};
  if (edge === 'left') next.x = area.x;
  if (edge === 'right') next.x = area.x + area.width - bounds.width;
  if (edge === 'top') next.y = area.y;
  if (edge === 'bottom') next.y = area.y + area.height - bounds.height;
  return next;
}

/**
 * 收起后露在屏幕边缘的细条：厚度固定，长度取窗口对应边长的 1/3 左右，
 * 并在窗口原来的跨度上居中，让人一眼看出「是从这里收起来的」。
 */
export function panelBounds(bounds, area, edge, thickness = PANEL) {
  const thick = Math.max(4, Math.round(thickness));
  if (edge === 'left' || edge === 'right') {
    const length = clamp(Math.round(bounds.height * PANEL_RATIO), Math.min(PANEL_MIN, area.height), Math.min(PANEL_MAX, area.height));
    const y = clamp(Math.round(bounds.y + (bounds.height - length) / 2), area.y, area.y + Math.max(area.height - length, 0));
    return {x: edge === 'left' ? area.x : area.x + area.width - thick, y, width: thick, height: length};
  }
  const length = clamp(Math.round(bounds.width * PANEL_RATIO), Math.min(PANEL_MIN, area.width), Math.min(PANEL_MAX, area.width));
  const x = clamp(Math.round(bounds.x + (bounds.width - length) / 2), area.x, area.x + Math.max(area.width - length, 0));
  return {x, y: edge === 'top' ? area.y : area.y + area.height - thick, width: length, height: thick};
}

/** 上次的窗口位置可能落在已拔掉的显示器上，这里拉回主屏可用区域。 */
export function sanitizeBounds(bounds, areas, fallback) {
  if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return fallback;
  const widest = Math.max(...areas.map(area => area.width), MIN_WIDTH);
  const tallest = Math.max(...areas.map(area => area.height), MIN_HEIGHT);
  // 上限取屏幕可用区域，避免上次异常尺寸（比如被系统按 DPI 放大过）一直留在配置里。
  const width = clamp(Math.round(bounds.width) || fallback.width, MIN_WIDTH, widest);
  const height = clamp(Math.round(bounds.height) || fallback.height, MIN_HEIGHT, tallest);
  // 挑出与窗口重叠最多的那块屏幕，把窗口整块夹回它的可用区域：
  // 只保留「部分可见」会让窗口有一半在屏幕外，用户再也点不到贴边按钮。
  const host = areas
    .map(area => ({
      area,
      overlap: Math.max(0, Math.min(bounds.x + width, area.x + area.width) - Math.max(bounds.x, area.x))
        * Math.max(0, Math.min(bounds.y + height, area.y + area.height) - Math.max(bounds.y, area.y))
    }))
    .sort((left, right) => right.overlap - left.overlap)[0];
  if (!host || !host.overlap) return fallback;
  const {x: areaX, y: areaY, width: areaWidth, height: areaHeight} = host.area;
  return {
    x: Math.round(clamp(bounds.x, areaX, areaX + Math.max(areaWidth - width, 0))),
    y: Math.round(clamp(bounds.y, areaY, areaY + Math.max(areaHeight - height, 0))),
    width,
    height
  };
}

export function pointInside(point, bounds, margin = 0) {
  return point.x >= bounds.x - margin
    && point.x <= bounds.x + bounds.width + margin
    && point.y >= bounds.y - margin
    && point.y <= bounds.y + bounds.height + margin;
}

/** 两个位置的差异是否超出系统微调范围（边框、取整都会产生 1–2px 偏差）。 */
export function boundsMoved(actual, expected, tolerance = 2) {
  return Math.abs(actual.x - expected.x) > tolerance
    || Math.abs(actual.y - expected.y) > tolerance
    || Math.abs(actual.width - expected.width) > tolerance
    || Math.abs(actual.height - expected.height) > tolerance;
}

export function createWindowDock({win, screen, config, persist = () => {}, panel = {}}) {
  const showPanel = (rect, edge) => {
    try { return panel.show ? panel.show(rect, edge) !== false : false; } catch { return false; }
  };
  const hidePanel = () => {
    try { panel.hide?.(); } catch {}
  };
  let mode = 'normal';
  let edge = null;
  let expanded = null; // 贴边展开时的窗口位置，用于从细条滑出
  let panelRect = null; // 收起时露在屏幕上的细条位置
  let pin = Boolean(config.windowPinned);
  let watchTimer = null;
  let outsideSince = 0;
  let blurredSince = 0;
  let applying = false;
  let baseBounds = null; // 程序上一次摆放的位置：位置没变就不算拖动
  let persistTimer = null;
  let moveTimer = null;
  let armedAt = 0; // 启动时窗口就贴着屏幕边，不能把首次摆放当成用户拖动

  const areaOf = () => screen.getDisplayMatching(win.getBounds()).workArea;
  const guarded = action => {
    applying = true;
    try { action(); } finally {
      // 记下「我们自己摆到哪儿」，之后位置没变就不当作用户拖动。
      if (!win.isDestroyed()) baseBounds = {...win.getBounds()};
      setTimeout(() => { applying = false; }, 400);
    }
  };
  const remember = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      if (mode === 'normal') config.windowBounds = win.getBounds();
      persist();
    }, 400);
  };
  const notify = () => {
    if (win.isDestroyed()) return;
    try { win.webContents.send('workbench:window', state()); } catch {}
  };

  function state() {
    return {
      pin,
      mode,
      docked: mode !== 'normal',
      edge,
      panel: panelRect ? {...panelRect} : null,
      alwaysOnTop: win.isDestroyed() ? false : win.isAlwaysOnTop(),
      bounds: win.isDestroyed() ? null : win.getBounds()
    };
  }

  function startWatch() {
    if (watchTimer) return;
    outsideSince = 0;
    blurredSince = 0;
    watchTimer = setInterval(() => {
      if (win.isDestroyed() || mode === 'normal') return;
      const cursor = screen.getCursorScreenPoint();
      if (mode === 'collapsed') {
        // 主窗口被外部（任务栏、App 激活）重新显示时，别再留着细条。
        if (win.isVisible()) { expand(); return; }
        if (!panelRect) { expand(); return; }
        if (pointInside(cursor, panelRect, 6)) expand();
        return;
      }
      const inside = pointInside(cursor, win.getBounds(), 2);
      // 置顶 = 常驻可见，此时不自动收起。
      if (pin) { outsideSince = 0; blurredSince = 0; return; }
      // 窗口差不多占满屏幕时，鼠标很难「离开窗口」，所以切走焦点也算离开。
      const leaveReason = !inside || blurredSince;
      if (!leaveReason) { outsideSince = 0; return; }
      if (!outsideSince) { outsideSince = Date.now(); return; }
      const waited = Date.now() - outsideSince;
      if (waited >= COLLAPSE_DELAY && (!inside || waited >= COLLAPSE_DELAY * 2)) collapse();
    }, WATCH_INTERVAL);
  }

  function stopWatch() {
    clearInterval(watchTimer);
    watchTimer = null;
    outsideSince = 0;
    blurredSince = 0;
  }

  function applyPin(value) {
    guarded(() => win.setAlwaysOnTop(value, 'floating'));
  }

  function snapTo(nextEdge, bounds) {
    const target = flushBounds(bounds, areaOf(), nextEdge);
    guarded(() => win.setBounds(target, false));
    mode = 'snapped';
    edge = nextEdge;
    expanded = {...target};
    panelRect = null;
    config.windowDockEdge = nextEdge; // 下次「贴边」按钮沿用这条边
    persist();
    applyPin(true); // 贴边期间始终置顶，细条才不会被盖住
    startWatch();
    notify();
    return state();
  }

  function collapse() {
    if (mode !== 'snapped' || !expanded) return state();
    const strip = panelBounds(expanded, areaOf(), edge);
    // 细条没起来就别把主窗口藏了，否则用户会以为程序没了。
    if (!showPanel(strip, edge)) return state();
    const backup = {...expanded};
    mode = 'collapsed';
    panelRect = {...strip};
    startWatch(); // 兜底：确保悬停监听仍在跑
    guarded(() => win.hide());
    expanded = backup;
    notify();
    return state();
  }

  function expand() {
    if (mode !== 'collapsed' || !expanded) return state();
    const target = {...expanded};
    mode = 'snapped';
    panelRect = null;
    hidePanel();
    guarded(() => {
      win.setMinimumSize(MIN_WIDTH, MIN_HEIGHT);
      if (win.isMinimized()) win.restore();
      // 鼠标划过细条就展开，不抢焦点；要输入时点一下窗口即可。
      if (typeof win.showInactive === 'function') win.showInactive();
    });
    // 窗口隐藏时 setBounds 会被系统改写（实测会变成最大化尺寸），所以显示之后再摆一遍并核对。
    guarded(() => win.setBounds(target, false));
    if (!win.isDestroyed() && boundsMoved(win.getBounds(), target, 1)) guarded(() => win.setBounds(target, false));
    if (!win.isDestroyed()){
      if (!win.isVisible()) win.show();
      win.setAlwaysOnTop(true, 'floating'); // 仍处于贴边状态，保持置顶
    }
    outsideSince = 0;
    blurredSince = 0;
    notify();
    return state();
  }

  function leaveDock() {
    if (mode === 'normal') return state();
    if (mode === 'collapsed') expand();
    hidePanel();
    panelRect = null;
    mode = 'normal';
    edge = null;
    stopWatch();
    if (!pin) applyPin(false); // 回到用户自己选的置顶状态
    notify();
    remember();
    return state();
  }

  /** 退出贴边但不动窗口位置。 */
  function resetDock() {
    hidePanel();
    panelRect = null;
    mode = 'normal';
    edge = null;
    expanded = null;
    stopWatch();
    if (!pin) applyPin(false);
    notify();
    remember();
  }

  function handleMoved() {
    // 收起后主窗口是隐藏的，细条也不可拖：任何移动事件都不该改状态，否则监听会被意外停掉。
    if (mode === 'collapsed') return;
    if (applying || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    const bounds = win.getBounds();
    const near = snapEdge(bounds, areaOf(), EDGE_SNAP);
    if (near) {
      if (mode === 'snapped' && edge === near) { expanded = {...flushBounds(bounds, areaOf(), near)}; return; }
      snapTo(near, bounds);
      return;
    }
    leaveDock();
  }

  return {
    state,
    attach() {
      // Windows 上程序化移动窗口不一定触发 'moved'，所以 'move' 也听，停手 350ms 再判定。
      const onMoveSignal = () => {
        if (applying || win.isDestroyed() || Date.now() < armedAt) return;
        // 窗口位置和程序上次摆放的一致 → 只是系统重绘/激活，不是拖动。
        if (baseBounds && !boundsMoved(win.getBounds(), baseBounds, 2)) return;
        clearTimeout(moveTimer);
        moveTimer = setTimeout(handleMoved, 350);
      };
      // 刚启动时窗口本来就贴边（默认尺寸几乎占满屏幕），先静默一会儿再接受拖动信号。
      armedAt = Date.now() + 1500;
      baseBounds = {...win.getBounds()};
      win.on('move', onMoveSignal);
      win.on('moved', onMoveSignal);
      win.on('resized', () => {
        if (applying || win.isDestroyed()) return;
        // 收起期间尺寸不可信（系统会把隐藏窗口的 bounds 改写），别污染滑出用的位置。
        if (mode === 'collapsed') return;
        if (mode === 'snapped') expanded = {...win.getBounds()};
        else if (mode === 'normal') remember();
      });
      win.on('blur', () => {
        if (mode === 'snapped') blurredSince = Date.now();
      });
      win.on('focus', () => { blurredSince = 0; });
      win.on('closed', () => {
        stopWatch();
        clearTimeout(persistTimer);
        clearTimeout(moveTimer);
        hidePanel();
      });
      if (pin) win.setAlwaysOnTop(true, 'floating');
      return state();
    },
    /** 置顶开关：用户显式选择；置顶时同时不自动收起（常驻可见）。 */
    togglePin() {
      pin = !pin;
      config.windowPinned = pin;
      guarded(() => win.setAlwaysOnTop(pin || mode !== 'normal', 'floating'));
      if (pin && mode === 'collapsed') expand();
      persist();
      notify();
      return state();
    },
    /** 不用拖拽也能贴边：贴到上次用过的那条边（默认右侧），随后照常自动收起。 */
    dockNow() {
      if (win.isMaximized() || win.isFullScreen()) return state();
      const preferred = ['left', 'right', 'top', 'bottom'].includes(config.windowDockEdge) ? config.windowDockEdge : 'right';
      return snapTo(preferred, win.getBounds());
    },
    undock() {
      return leaveDock();
    },
    expand,
    collapse,
    /** 细条被点击/悬停时调用：从收起状态滑回窗口。 */
    expandFromPanel: expand
  };
}
