/* ============================================================
 * 桌面小部件 - 渲染进程逻辑
 * 功能：快捷方式管理、自定义图标、拖拽移动、缩放、透明度、触摸/高清适配
 * 操作入口：右键 / 长按 弹出菜单（主界面不显示任何按钮）
 * ============================================================ */

/* 预设图标 → 内联 SVG symbol id（线条图标，见 index.html #svgDefs）
 * 不用 emoji：emoji 在 Windows/触摸屏上的渲染风格不可控。 */
const ICONS = {
  book: 'i-book', plus: 'i-plus', mail: 'i-mail', shield: 'i-shield',
  board: 'i-board', camera: 'i-camera', folder: 'i-folder', link: 'i-link',
  app: 'i-gear', star: 'i-star',
  /* 希沃桌面工具（v2.6.0）：不在预设下拉里露出，由工具选择器自动套用 */
  's-annotate': 'i-seewo-annotate', 's-calendar': 'i-seewo-calendar',
  's-random': 'i-seewo-random', 's-people': 'i-seewo-people',
  's-magnifier': 'i-seewo-magnifier', 's-timer': 'i-seewo-timer',
  's-half': 'i-seewo-half', 's-screenshot': 'i-seewo-screenshot'
};

/* 希沃桌面工具（v2.6.0）：类型选「希沃桌面工具」时可选的八个工具。
 * 目标格式 seewo:<id>，主进程在希沃安装目录里按关键字搜对应工具 exe；
 * 顺序对齐用户给的侧边栏截图。 */
const SEEWO_TOOLS = [
  { id: 'annotate',   name: '批注',     icon: 's-annotate' },
  { id: 'calendar',   name: '日历',     icon: 's-calendar' },
  { id: 'random',     name: '随机抽选', icon: 's-random' },
  { id: 'rollcall',   name: '人数统计', icon: 's-people' },
  { id: 'magnifier',  name: '放大镜',   icon: 's-magnifier' },
  { id: 'timer',      name: '计时',     icon: 's-timer' },
  { id: 'half',       name: '降半屏',   icon: 's-half' },
  { id: 'screenshot', name: '截屏',     icon: 's-screenshot' }
];
function seewoToolById(id) {
  for (let i = 0; i < SEEWO_TOOLS.length; i++) if (SEEWO_TOOLS[i].id === id) return SEEWO_TOOLS[i];
  return null;
}

// 预览模式下的示例图片图标（用于验证自定义图片渲染）
const DEMO_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAaElEQVR42mNgwAP0s///pwZmIAVQy1KyHENry/E6gl6WY3UEvS3HcMSgdAA6oLY83AG4XEcPB4AdMeqAgUqAow4Y/A4YzQWjDhjNBaMOGM0FdHPAgDfJRlvFg6JjMii6ZoOiczoQ3XMAbgljtx0qGzEAAAAASUVORK5CYII=';

const MIN_W = 300, MIN_H = 220;

let config = null;
let bounds = { x: 0, y: 0, width: 480, height: 420 };
let editMode = false;
let currentEdit = null; // { groupIndex, itemIndex } or { groupIndex } for new

/* 图标编辑状态：三种来源互斥，优先级 图片 > 自定义字符 > 预设 */
let iconState = { preset: 'app', char: '', path: '' };

/* 用户是否手动挑过图标。为 true 时，"选择 exe 后自动提取图标"不再覆盖，
 * 否则用户精心选的图会被一次路径选择冲掉。 */
let iconUserPicked = false;

/* ---------- 预览模式的调色板近似算法 ----------
 * 真机一律由主进程用 Monet（QuantizerCelebi + Score + SchemeTonalSpot）派生 tonal
 * 角色；浏览器预览模式没有主进程，也不值得为了"看一眼界面"去加载 232KB 的 Monet
 * 包。这里用 HSL 近似：源色取色相，按 MD3 的 tone 阶梯给每个角色指定饱和/明度。
 *
 * 目的很明确——手动选色之后界面必须真的跟着变色；观感与真机不会完全一致，
 * 所以返回的结果带 `preview: true`，界面上会写明是预览近似色，不冒充真机取色。 */
const PREVIEW_ROLE_TONE = {
  /*           色相偏移  饱和   明度 */
  primary:      [0, 0.52, 0.40], onPrimary: [0, 0.60, 1.00],
  primaryContainer: [0, 0.60, 0.90], onPrimaryContainer: [0, 0.66, 0.15],
  secondary:    [-8, 0.22, 0.40], onSecondary: [0, 0.30, 1.00],
  secondaryContainer: [-8, 0.26, 0.86], onSecondaryContainer: [-8, 0.32, 0.16],
  tertiary:     [60, 0.34, 0.40], onTertiary: [0, 0.30, 1.00],
  tertiaryContainer: [60, 0.46, 0.90], onTertiaryContainer: [60, 0.46, 0.16],
  surface:      [0, 0.32, 0.99], surfaceDim: [0, 0.10, 0.87],
  surfaceContainer: [0, 0.24, 0.95], surfaceContainerHigh: [0, 0.16, 0.90],
  onSurface:    [0, 0.12, 0.11], onSurfaceVariant: [0, 0.08, 0.30],
  outline:      [0, 0.05, 0.47], outlineVariant: [0, 0.07, 0.79],
  /* error 不跟源色走（null = 用固定红相 25） */
  error:        [null, 0.66, 0.40], onError: [0, 0.60, 1.00]
};
/* 黑暗模式的角色表（v2.4.0）：真机走 Monet 的 SchemeTonalSpot(isDark=true)，
 * 预览模式没有主进程，用这张表近似 —— 主色/容器色换成暗底可读的高亮度色调，
 * 表面压到近黑，on-* 反过来变亮。数值对着 Material 暗色方案的 tonal 取值。 */
const PREVIEW_ROLE_TONE_DARK = {
  primary:      [0, 0.45, 0.78], onPrimary: [0, 0.55, 0.20],
  primaryContainer: [0, 0.45, 0.30], onPrimaryContainer: [0, 0.55, 0.90],
  secondary:    [-8, 0.22, 0.78], onSecondary: [-8, 0.25, 0.20],
  secondaryContainer: [-8, 0.24, 0.30], onSecondaryContainer: [-8, 0.28, 0.88],
  tertiary:     [60, 0.30, 0.78], onTertiary: [0, 0.28, 0.20],
  tertiaryContainer: [60, 0.38, 0.30], onTertiaryContainer: [60, 0.40, 0.88],
  surface:      [0, 0.28, 0.06], surfaceDim: [0, 0.24, 0.04],
  surfaceContainer: [0, 0.22, 0.10], surfaceContainerHigh: [0, 0.20, 0.15],
  onSurface:    [0, 0.12, 0.92], onSurfaceVariant: [0, 0.10, 0.72],
  outline:      [0, 0.06, 0.55], outlineVariant: [0, 0.08, 0.28],
  error:        [null, 0.62, 0.80], onError: [0, 0.55, 0.20]
};
const PREVIEW_SOURCE = '#6750A4';

function hexToHsl(hex) {
  const t = hexToRgbTriplet(hex);
  if (!t) return null;
  const [r0, g0, b0] = t.split(' ').map((n) => Number(n) / 255);
  const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0), d = mx - mn;
  const l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (d) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r0) h = ((g0 - b0) / d + (g0 < b0 ? 6 : 0)) / 6;
    else if (mx === g0) h = ((b0 - r0) / d + 2) / 6;
    else h = ((r0 - g0) / d + 4) / 6;
  }
  return [h * 360, s, l];
}

function hslToHex(h, s, l) {
  const hh = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t0) => {
    const t = (t0 + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const to = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return '#' + to(f(hh + 1 / 3)) + to(f(hh)) + to(f(hh - 1 / 3));
}

function previewPalette(hex, dark) {
  const hsl = hexToHsl(hex);
  if (!hsl) return null;
  const h = hsl[0];
  const tone = dark ? PREVIEW_ROLE_TONE_DARK : PREVIEW_ROLE_TONE;
  const out = { dynamic: true, source: String(hex).toLowerCase(), preview: true, dark: !!dark };
  Object.keys(tone).forEach((role) => {
    const [shift, s, l] = tone[role];
    out[role] = hslToHex(shift === null ? 25 : h + shift, s, l);
  });
  return out;
}

/* ---------- 运行环境兼容层 ----------
 * 在 Electron 中走真实 IPC；在普通浏览器中走本地 mock，
 * 这样双击 index.html 也能预览界面与交互。 */
const PREVIEW_MODE = !window.widgetAPI;   // 双击 index.html 预览 / smoke-test 的 jsdom 环境
const API = window.widgetAPI || (function () {
  const KEY = 'desktop-widget-config';
  const def = {
    title: 'FClassPal', width: 480, height: 420, x: 100, y: 100, opacity: 0.92,
    alwaysOnTop: false, keepBottom: true, autoLaunch: false, locked: false,
    /* 与 main.js 的 DEFAULT_CONFIG 对齐；缺了这几项预览模式开场就是 undefined，
     * 设置面板会读出一堆空值（风格按钮、取色器） */
    theme: 'harmony', colorMode: 'auto', accentColor: PREVIEW_SOURCE, accentPicked: false,
    /* 明暗模式 + 自定义背景（v2.4.0），与 main.js 的 DEFAULT_CONFIG 对齐 */
    appearance: 'light',
    background: { enabled: false, path: '', blur: 0, mask: 0, scale: 100, offsetX: 50, offsetY: 50, fit: 'cover' },
    /* v2.6.8：模糊度 / 图标大小 / 字体，与 main.js 的 DEFAULT_CONFIG 对齐 */
    blur: 1, itemBlur: 1, itemSize: 84, lg2ItemBlur: true, seewoFinishClassBtn: false,
    /* v2.7.0-beta3：窗口模式（'float'=悬浮窗 / 'full'=全屏）与 CI 联动开关 */
    windowMode: 'float', ciLink: false,
    font: { family: 'HarmonyOS Sans SC', weight: 0, size: 100, spacing: 0 },
    /* 图标外观（v2.4.2 / v2.4.3 / v2.4.4），与 main.js 的 DEFAULT_CONFIG 对齐 */
    iconFit: 'cover', iconBorder: 'glass',
    iconShape: 'auto', iconRadius: 22, iconRingColor: '', iconMono: false,
    cornerRadius: null,
    /* 与 main.js 的首次启动种子一致：只有一个空的「希沃应用」分组 */
    groups: [
      { id: 'g1', name: '希沃应用', items: [] }
    ]
  };
  let cfg = null;
  return {
    async getConfig() { try { cfg = JSON.parse(localStorage.getItem(KEY)) || def; } catch { cfg = def; } return cfg; },
    async saveConfig(c) {
      cfg = c; localStorage.setItem(KEY, JSON.stringify(c));
      // 透明度只驱动"玻璃表面层"（.glass-veil 的 --glass-alpha），
      // 前景文字/图标始终不透明、可读。
      document.body.style.setProperty('--glass-alpha', c.opacity ?? 0.55);
      return true;
    },
    async openTarget(it) {
      if (it.type === 'web') {
        if (webOpenMode(it) === 'widget') { openInlineWebView(it.target); return { success: true }; }
        window.open(it.target, '_blank');
      } else alert('预览模式：将打开 ' + it.target);
      return { success: true };
    },
    selectFile: () => Promise.resolve('C:\\Demo\\示例文件.txt'),
    selectApp: () => Promise.resolve('C:\\Program Files\\Demo\\App.exe'),
    // 文件夹走独立通道（Windows 的 openFile 对话框选不到目录）
    selectFolder: () => Promise.resolve('C:\\Demo\\示例文件夹'),
    // 预览模式：返回示例图片，便于验证自定义图片图标的渲染
    selectImage: () => Promise.resolve({ path: 'demo', url: DEMO_ICON }),
    getEnv: () => Promise.resolve({ transparent: true, platform: 'browser', release: '0' }),
    // 关于界面：预览模式没有主进程，版本号给个占位；链接用新窗口模拟
    /* 预览模式的版本号：与 package.json 保持一致（_check.js 有同源断言，别让它漂） */
    getAppVersion: () => Promise.resolve('2.7.0-beta4'),
    openExternal: (url) => { window.open(url, '_blank'); return Promise.resolve(true); },
    /* v2.7.0-beta1：预览模式没有主进程，接管开关只回显不支持 */
    takeoverStatus: () => Promise.resolve({ supported: false, enabled: false, detail: '预览模式' }),
    setTakeoverSeewo: () => Promise.resolve({ success: false, error: '预览模式没有管理员提权能力' }),
    seewoFinishClass: () => Promise.resolve({ success: false, error: '预览模式不支持一键下课' }),
    importSeewoWidgets: () => Promise.resolve({ success: false, error: '预览模式不支持导入希沃配置' }),
    /* v2.7.0-beta3：窗口模式（预览模式没有真窗口，全屏当不可用） */
    setWindowMode: () => Promise.resolve({ success: false, mode: 'float' }),
    getWindowMode: () => Promise.resolve('float'),
    onWindowModeChanged: () => () => {},
    /* v2.7.0-beta3：CI 联动（预览模式没有本地控制接口） */
    ciStatus: () => Promise.resolve({ enabled: false, running: false, host: '127.0.0.1', port: 23114, token: '', url: 'http://127.0.0.1:23114/fcp' }),
    ciToken: () => Promise.resolve(''),
    ciSetEnabled: () => Promise.resolve({ enabled: false, running: false, host: '127.0.0.1', port: 23114, token: '', url: 'http://127.0.0.1:23114/fcp' }),
    onCiCommand: () => () => {},
    ciReply: () => {},
    onWebViewOpen: () => () => {},
    setWebViewOverlayActive: () => {},
    // 预览模式取不到真实壁纸：返回 null，让 #envLayer 用内置渐变基底，
    // MD3 则退回 CSS 里的 baseline 配色
    getWallpaper: () => Promise.resolve(null),
    onWallpaperChanged: () => () => {},
    // 预览取色：本地 HSL 近似派生（真机走主进程 Monet）。
    // 之前这里恒返回 null，导致"预览模式下手动选色完全没反应"——手动选色的
    // 反馈是这套控件存在的唯一理由，预览模式也必须能看见颜色变化。
    getPalette: (patch) => {
      const manual = patch && patch.colorMode === 'manual';
      const src = manual && patch.accentColor ? patch.accentColor : PREVIEW_SOURCE;
      // 'auto' 在预览模式下没有系统设置可读，按"跟随系统 = 当前为明亮"解析
      const dark = resolveDarkValue(patch && patch.appearance);
      return Promise.resolve(previewPalette(src, dark));
    },
    // 系统明暗（v2.4.5）：预览模式读不到系统设置，固定当作明亮色、且不会有变化事件
    getSystemAppearance: () => Promise.resolve({ isDark: false, forced: false }),
    onSystemAppearanceChanged: () => () => {},
    // 自定义背景：预览模式读不到本地文件（没有主进程），返回 null 让渲染层停在壁纸底材
    pickBackground: () => Promise.resolve(null),
    loadBackground: () => Promise.resolve(null),
    // 预览模式（file:// 双击打开）没有 Electron 主进程，无法采集桌面。
    // startRealtime 返回 null → 渲染层静默退回静态基底，不会报错也不会白屏。
    startRealtime: () => Promise.resolve(null),
    stopRealtime: () => Promise.resolve(true),
    getDisplayInfo: () => Promise.resolve(null),
    // 预览模式无法调用系统 API 提取 exe 图标，返回示例图便于验证渲染链路
    getFileIcon: () => Promise.resolve({ path: 'demo', url: DEMO_ICON }),
    // 预览模式造一个示例 U 盘，便于查看 U 盘区域的排版
    getUsbDrives: () => Promise.resolve([
      { letter: 'G', name: '教学资料', size: 32000000000, free: 12800000000 }
    ]),
    openDrive: (l) => { alert('预览模式：将打开 ' + l + ':\\'); return Promise.resolve({ success: true }); },
    ejectDrive: (l) => { alert('预览模式：将安全弹出 ' + l + ':'); return Promise.resolve({ success: true }); },
    closeDriveOccupants: () => Promise.resolve({ success: true, closed: 0 }),
    exportConfig: () => { alert('预览模式：导出配置包 .fcpc'); return Promise.resolve({ success: false }); },
    importConfig: () => { alert('预览模式：导入配置包 .fcpc'); return Promise.resolve({ success: false }); },
    exportTheme: () => { alert('预览模式：导出主题方案 .fcps'); return Promise.resolve({ success: false }); },
    importTheme: () => { alert('预览模式：导入主题方案 .fcps'); return Promise.resolve({ success: false }); },
    /* v2.7.0-beta2：方案库在预览模式不可用（没有磁盘 / 主进程） */
    packList: () => Promise.resolve({ success: true, supported: false, items: [] }),
    packSave: () => Promise.resolve({ success: false, error: '预览模式不支持保存方案文件' }),
    packApply: () => Promise.resolve({ success: false, error: '预览模式不支持应用方案文件' }),
    packRename: () => Promise.resolve({ success: false, error: '预览模式不支持重命名方案文件' }),
    packDelete: () => Promise.resolve({ success: false, error: '预览模式不支持删除方案文件' }),
    packImport: () => Promise.resolve({ success: false, error: '预览模式不支持导入方案文件' }),
    packExport: () => Promise.resolve({ success: false, error: '预览模式不支持导出方案文件' }),
    /* 主题包（v2.5.0）：预览模式没有主进程、也没有磁盘，只能给内置五套 + 空库存，
     * 让主题管理弹窗仍然能正常渲染（不能装/删，按钮会被禁掉）。 */
    themesList: () => Promise.resolve({ success: true, data: {
      spec: 1, current: 'glass', order: BUILTIN_THEMES.slice(),
      themes: BUILTIN_THEMES.map((id) => ({
        id: id, name: BUILTIN_LABEL[id], accent: BUILTIN_ACCENT[id],
        fixedPalette: BUILTIN_FIXED.indexOf(id) >= 0, builtin: true, installed: true
      })),
      broken: [], bundled: [], hasBundled: false, themesDir: '（预览模式没有磁盘）'
    } }),
    themesCss: () => Promise.resolve({ success: true, css: {} }),
    themesInstall: undefined,
    themesInstallBundled: undefined,
    themesRemove: undefined,
    themesReorder: (ids) => Promise.resolve({ success: true, order: ids }),
    themesOpenFolder: () => Promise.resolve({ success: false, error: '预览模式没有主题文件夹' }),
    checkUpdate: () => Promise.resolve({ success: false, error: '预览模式没有联网检测能力' }),
    ejectDriveElevated: (l) => { alert('预览模式：将以管理员身份弹出 ' + l + ':'); return Promise.resolve({ success: true }); },
    onUsbChange: () => () => {},
    onBoundsChanged: () => () => {},
    hideWindow: () => alert('预览模式：已隐藏到托盘'),
    close: () => { if (confirm('预览模式：关闭窗口？')) window.close(); },
    setKeepBottom: () => {},
    setAutoLaunch: () => Promise.resolve({ success: true }),
    setLocked: () => Promise.resolve({ success: true }),
    moveWindow: (x, y) => {
      widget.style.position = 'absolute';
      widget.style.left = x + 'px';
      widget.style.top = y + 'px';
    },
    setDragging: () => {},
    setBounds: (b) => {
      widget.style.position = 'absolute';
      widget.style.left = b.x + 'px';
      widget.style.top = b.y + 'px';
      widget.style.width = b.width + 'px';
      widget.style.height = b.height + 'px';
      document.body.style.setProperty('--glass-alpha', cfg ? cfg.opacity : 0.55);
      return Promise.resolve(true);
    }
  };
})();

// DOM
const $ = (id) => document.getElementById(id);
const widget = $('widget');
const groupsEl = $('groups');
const titleInput = $('titleInput');
const opacityBar = $('opacityBar');
const opacityRange = $('opacityRange');
const ctxMenu = $('ctxMenu');

/* ---------- 界面风格（v2.0 起共 6 套，彼此完全独立） ----------
 * 'glass'   = 液态玻璃（折射 + 边光 + 高光渐变），唯一非平面系
 * 'md3'     = Material Design 3 / Material You（tonal 平面 + state layer + ripple）
 * 'fluent'  = Microsoft Fluent / Win11（亚克力 + 噪点 + Reveal 高光 + 底部强调条）
 * 'miuix'   = 小米 MIUIX / HyperOS（超大圆角 + 彩色渐变表面 + 回弹动效）
 * 'harmony' = 华为 HarmonyOS（中性表面 + 胶囊按钮 + 主色焦点环）
 * 'kitty'   = Hello Kitty（粉白奶油 + 蝴蝶结/爱心 + 圆润弹跳）
 * 每套风格在 style.css 里是**完整的自足设计系统**（自己一套 token 与全部表面规则），
 * 不存在"共底"：改一套不会牵动另一套。共同点只有配色来源 —— 都由主进程把
 * 壁纸（Monet）或用户手选色派生成一套 tonal 角色变量（--md3-*），
 * 各主题从中挑不同角色当强调色（MD3/Fluent/Harmony 用 primary、
 * MIUI 用 primary→tertiary 渐变、Kitty 用 tertiary 的粉调），
 * 所以同一个源色在不同主题下观感并不相同。 */
/* ---------- 主题注册表（v2.5.0：本体与主题分离）----------
 * 编译在本体里的只有五套（BUILTIN_THEMES），角色主题一律是 .fcpt 主题包，
 * 由主进程扫描 <配置目录>/themes/<id>/ 后经 themesList() / themesCss() 交过来。
 * 因此下面这几个不再是常量表，而是**可变注册表**：启动时 loadThemeRegistry()
 * 填一次，装/删/排序之后再填一次；界面各处（下拉栏、推荐主色、固定配色判定、
 * 动效门控 FLAT_THEMES）都只读这一份，新增/删除主题不用回来改代码。
 * 安卓壳没有主进程 → 拿不到主题包，注册表就停在"内置五套"，界面照常可用。 */
const BUILTIN_THEMES = ['glass', 'liquidglass', 'md3', 'fluent', 'miuix', 'harmony',
  'seewoassistant', 'seewowidgets'];
const BUILTIN_LABEL = {
  /* v2.6.2 用户要求改名：鸿蒙 → 经典、MIUI → 渐色。
   * 只改**展示名**，id 保持 miuix / harmony —— id 是配置文件、主题包、探针断言
   * 共用的键，动它等于把所有老配置和主题包一起打翻。
   * v2.6.5：原来的「液态玻璃」拆成两套 —— 旧实现（liquid-glass-react 线性位移场 =
   * 整块背景等比收缩）改名「玻璃」，id 仍是 glass，老配置继续落在它上面；
   * 新实现（SDF 边框透镜 + 苹果液态玻璃表面语言）叫「liquid glass」，id = liquidglass。 */
  glass: '玻璃', liquidglass: 'liquid glass',
  md3: 'MD3', fluent: 'Fluent', miuix: '渐色', harmony: '经典',
  seewoassistant: '管家助手', seewowidgets: '希沃桌面助手'
};
/* 每套主题的推荐主色：从「莫奈取色」切到「手动指定」时用它当起点，
 * 这样每套风格一上手就是自己的味道（而不是一律基线紫）。 */
const BUILTIN_ACCENT = {
  glass: '#6750A4', liquidglass: '#0A84FF',
  md3: '#6750A4', fluent: '#0B57D0', miuix: '#3482FF', harmony: '#0A59F7',
  seewoassistant: '#3DA4FF', seewowidgets: '#1D70F2'
};
/* 固定配色（不跟壁纸取色）的内置主题。
 * v2.6.2：清空 —— 用户要求「渐色 / 经典 都要开放颜色的自由选择」。
 * 这两套仍然保留自己的**中性表面**（浅灰/米白）与形状规范，只是主色不再钉死为
 * 牌子蓝：选色面板照常出现，选完把 palette 的强调色族内联写到 body 上，
 * 覆盖 body.theme-xxx{} 里那份硬编码（见 applyBrandAccent）。
 * 角色主题包（.fcpt）依旧是固定配色，manifest 里 fixedPalette 缺省 true。
 * ※ 空数组是有意的：别再往里塞，固定配色会让「主色」面板对它隐身。 */
const BUILTIN_FIXED = [];
/* 品牌色主题（v2.6.2）：主色可换，但表面/形状/动效是它们自己的规范。
 * applyBrandAccent 会把用户选的强调色族内联写到 body（内联赢过 body.theme-xxx 规则）。 */
const BRAND_ACCENT_THEMES = ['miuix', 'harmony', 'seewoassistant', 'seewowidgets'];
/* v2.7.0-beta3-2：两套「仿希沃」外观 —— 默认主色钉死原版品牌蓝（见 applyBrandAccent），
 * 只有用户手动指定主色才跟着改。 */
const SEEWO_BRAND_THEMES = ['seewoassistant', 'seewowidgets'];
/* 默认初始主题（v2.6.2）：用户点名「以后默认初始主题就设置成"经典"」。
 * 经典 = 原「鸿蒙」那套（id 仍是 harmony）。 */
const DEFAULT_THEME = 'harmony';

/* 玻璃族（v2.6.5）：共用 .glass-warp 折射层 + body.theme-glass 那套基线皮肤。
 * 判定只认这一份清单 —— 换主题时要清哪些类、谁进「平面系」都由它推。 */
const GLASS_FAMILY = ['glass', 'liquidglass'];

let THEMES = BUILTIN_THEMES.slice();
/* 「平面系」= 没有折射/厚度语言的主题。玻璃族都不在里面。 */
let FLAT_THEMES = BUILTIN_THEMES.filter((t) => GLASS_FAMILY.indexOf(t) < 0);
let THEME_LABEL = Object.assign({}, BUILTIN_LABEL);
let THEME_ACCENT = Object.assign({}, BUILTIN_ACCENT);
let FIXED_PALETTE_THEMES = BUILTIN_FIXED.slice();
/* v2.6.9b：主题包是否适配了模糊度标准（manifest.blur === true）——
 * blurAdjustable() 按它给第三方包解锁模糊滑条 */
let THEME_BLUR = {};
let THEME_ACCENT_LIST = Object.keys(THEME_ACCENT).map((k) => THEME_ACCENT[k].toUpperCase());
/* 已安装主题包的 CSS（id → 文本）；注入时**一包一个** `<style data-theme-pack="<id>">`，
 * 见 injectThemePackCss 上方的说明（拼成一份会被单点语法错误连坐）。 */
let themePackCss = {};
/* 主题管理弹窗的最近一次清单（排序/装/删之后重画用） */
let themeInv = null;
let currentTheme = DEFAULT_THEME;
/* 用户是否亲手挑过主色。为 false 时，切风格/切手动模式会用该风格的推荐色；
 * 为 true 就一律尊重用户的选择，不再被主题默认值覆盖。 */
let accentPicked = false;

function applyTheme(theme) {
  const t = THEMES.indexOf(theme) >= 0 ? theme : DEFAULT_THEME;
  currentTheme = t;
  /* 要清的类 = 注册表里的全部 + body 上**已存在**的 theme-*。
   * 后一半是主题包被删掉时的保险：那个 id 已经不在注册表里了，
   * 只按注册表 toggle 的话它会永远挂在 body 上，皮肤继续生效。 */
  const all = new Set(FLAT_THEMES);
  document.body.className.split(/\s+/).forEach((c) => {
    /* v2.5.2：id 允许大写（NaiWa），正则放宽到字母 */
    if (/^theme-[a-zA-Z]/.test(c) && c !== 'theme-glass') all.add(c.slice(6));
  });
  all.forEach((n) => document.body.classList.toggle('theme-' + n, n === t));
  /* glass 也要一个标记类（v2.3.1）—— 它有自己的专属覆盖（苹果风滑块、
   * overLight 亮底自适应），写 `body.theme-glass ...` 比 `body:not(.theme-md3)
   * :not(.theme-fluent)...` 的九段长链清楚得多，新增主题也不用回来改。
   * 注意它和 theme-md3 那批不是一回事：那一批是"皮肤覆盖"，glass 是基线皮肤，
   * 所以下面这行只管标记，皮肤覆盖块仍然只由 FLAT_THEMES 提供。 */
  document.body.classList.toggle('theme-glass', GLASS_FAMILY.indexOf(t) >= 0);
  /* v2.6.5：liquid glass 与「玻璃」是**同一族** —— 共用 theme-glass 这个基线皮肤
   * 标记，于是滑块/面纱/overLight/拖拽降载那一大批 body.theme-glass 规则全部复用，
   * 不用复制一份。差异只用 lg2 这个附加标记去叠：透镜滤镜 #liquidGlass2、
   * 高光边框、投影与按钮语言。 */
  document.body.classList.toggle('lg2', t === 'liquidglass');
  /* v2.7.0-beta3：liquid glass 可选是否启用「快捷方式周围模糊」，
   * 关掉时 .item 不再吃 backdrop-filter，观感与基线「玻璃」一致。 */
  document.body.classList.toggle('lg2-no-item-blur',
    t === 'liquidglass' && config && config.lg2ItemBlur === false);
  /* 动态配色主题标记（v2.4.0）：取色跟着底材（壁纸/自定义背景）走的主题。
   * 黑暗模式下它们的 --md3-* 角色由主进程的 Monet 暗色方案整份给出，CSS 层
   * 必须"别插手"—— body.dark:not(.dyn) 才去压表面角色。 */
  document.body.classList.toggle('dyn', isDynamicTheme(t));
  /* v2.6.2：换到品牌色主题（渐色/经典）要把用户选的主色内联铺上去；
   * 换到别的皮肤必须撤掉，否则上一套的强调色会跟着串过来。 */
  if (BRAND_ACCENT_THEMES.indexOf(t) >= 0 || t === 'liquidglass') applyBrandAccent(lastPalette);
  else clearBrandAccent();
  /* 图标外观要跟着主题"重算几何"（v2.4.3）：形状选「跟随主题」时，「内部」的内缩量
   * 是从主题给的圆角半径实测出来的 —— 换了主题不重测，MD3 会沿用玻璃的 14.65%
   * （多留一圈白）、玻璃会沿用 MD3 的 10.98%（圆角处切掉一点点）。
   * 只重写几何量，颜色那边「跟随主题」本来就是 CSS 回退链，不需要钩子。 */
  refreshIconLook();
  /* v2.6.5：切到 liquid glass 时按当前尺寸现算一遍透镜位移场。
   * 放在 applyTheme 里而不是只在启动时做，是因为用户很可能直接在设置里换主题，
   * 那时窗口尺寸早就定好了；refreshLensMap 自带节流，重复调用无副作用。 */
  if (t === 'liquidglass') refreshLensMap();
  /* v2.6.8：「透明度」「模糊度」语义全主题统一（两根滑条各管各的），变量都写在
   * body 上、与主题无关，换主题不再需要重贴标签或重算模糊。这里只兜一次底：
   * 老配置没有 blur 字段时补默认档（写进 config 但不必急着 saveConfig）。 */
  if (typeof (config && config.blur) !== 'number') { if (config) config.blur = 1; applyBlur(1); }
  if (typeof (config && config.itemBlur) !== 'number') { if (config) config.itemBlur = 1; applyItemBlur(1); }
  /* v2.6.9：换主题要重贴主界面滑条的标签（玻璃族=部件模糊度 / 其余=透明度），
   * 并把不支持模糊的主题那两根滑条置灰。 */
  syncHomeBar();
  syncBlurControls();
  syncLg2ItemBlur();
  syncSeewoFinishClass();
  syncCapsControls();         /* v2.6.8f：不支持透明度/圆角的主题把对应滑条灰掉 */
  syncThemeSelect();          /* 老样式下拉：跟着当前主题显示名字与色点 */
}

/** 动态配色（跟底材取色）的主题：玻璃基线 + MD3 + Fluent
 * ※ v2.6.2：「渐色 / 经典」虽然现在**允许换主色**，但它们的表面仍是自己那套
 *   浅色规范 + 由 body.dark:not(.dyn) 压暗，所以 **不能**标成 dyn ——
 *   标了以后那段深色兜底会对它们失效，深色模式下会一片惨白。
 *   "能不能选色"与"是不是 dyn"从此是两件事，别再合并判断。 */
function isDynamicTheme(t) {
  if (BRAND_ACCENT_THEMES.indexOf(t) >= 0) return false;
  return FIXED_PALETTE_THEMES.indexOf(t) < 0;
}

/* ---------- MD3 动态配色：把主进程从壁纸提取的 tonal palette 写进 CSS ----------
 * 同时写两份：--md3-primary（直接用）和 --md3-primary-rgb（供 rgb(R G B / A) 用）。
 * 只写 -rgb 会导致纯色场景（background: var(--md3-primary)）拿不到值，
 * 两份都写才不会出现"某些地方变黑/透明"的怪现象。 */
const MD3_ROLES = [
  'primary', 'on-primary', 'primary-container', 'on-primary-container',
  'secondary', 'on-secondary', 'secondary-container', 'on-secondary-container',
  'tertiary', 'on-tertiary', 'tertiary-container', 'on-tertiary-container',
  'surface', 'surface-dim', 'surface-container', 'surface-container-high',
  'on-surface', 'on-surface-variant', 'outline', 'outline-variant',
  'error', 'on-error'
];

function hexToRgbTriplet(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(' ');
}

function applyPalette(palette) {
  if (!palette || !currentTheme) return;
  const root = document.documentElement;
  MD3_ROLES.forEach((role) => {
    // 调色板里的键是驼峰（primaryContainer），CSS 变量是短横（primary-container）
    const key = role.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const hex = palette[key];
    if (!hex) return;
    root.style.setProperty('--md3-' + role, hex);
    const triplet = hexToRgbTriplet(hex);
    if (triplet) root.style.setProperty('--md3-' + role + '-rgb', triplet);
  });
  applyBrandAccent(palette);
}

/* ---------- 品牌色主题的「主色自由选择」（v2.6.2） ----------
 * 「渐色」「经典」两套的中性表面与形状规范要保留，但主色不该钉死。
 * 难点在于它们在 style.css 里是 `body.theme-miuix { --md3-primary: #3482FF; … }`
 * —— body 上的声明赢过 :root 继承，所以 applyPalette 写什么都到不了头上。
 * 解法：把强调色族**内联写到 body**（内联样式优先级最高，能压过它自己的规则），
 * 只覆盖"颜色"那一族，表面/圆角/字重/动效一律不动。
 * 不同主题来回切时要把上一轮的内联值撤掉，否则会跟着串到别的皮肤上。 */
const BRAND_ACCENT_ROLES = [
  'primary', 'on-primary', 'primary-container', 'on-primary-container',
  'tertiary', 'on-tertiary', 'tertiary-container', 'on-tertiary-container'
];
let brandAccentProps = [];
/* 最近一次拿到的调色板（applyPalette 里存）。换主题时要用它重铺品牌色覆盖，
 * 而 applyTheme 可能在 wallInfo 初始化之前就被调用 —— 另存一份最稳。 */
let lastPalette = null;
function clearBrandAccent() {
  if (!brandAccentProps.length) return;
  const b = document.body;
  brandAccentProps.forEach((p) => b.style.removeProperty(p));
  brandAccentProps = [];
}
function applyBrandAccent(palette) {
  /* v2.7.0-beta3：liquid glass 的图标跟随主色（和 md3 一样可调主题图标颜色），
   * 所以这里一并铺强调色链；--md3-* 角色只在品牌色主题下写，避免串色。 */
  const useAccent = BRAND_ACCENT_THEMES.indexOf(currentTheme) >= 0 || currentTheme === 'liquidglass';
  if (!useAccent) { clearBrandAccent(); return; }
  /* v2.7.0-beta3-2：这两套是「仿希沃」外观 —— 没手动选色时必须就是原版那支蓝
   * （管家 #3da4ff / 桌面助手 #1d70f2），跟着壁纸取色一换壁纸就变成别的色，一眼假。
   * 用户显式切到「手动指定」主色时才让调色板覆盖。 */
  if (SEEWO_BRAND_THEMES.indexOf(currentTheme) >= 0 && !(config && config.colorMode === 'manual')) {
    clearBrandAccent();
    return;
  }
  if (!palette || !palette.primary) return;
  lastPalette = palette;
  const b = document.body;
  const set = (prop, val) => {
    if (val == null || val === '') return;
    b.style.setProperty(prop, val);
    if (brandAccentProps.indexOf(prop) < 0) brandAccentProps.push(prop);
  };
  if (BRAND_ACCENT_THEMES.indexOf(currentTheme) >= 0) BRAND_ACCENT_ROLES.forEach((role) => {
    const key = role.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const hex = palette[key];
    if (!hex) return;
    set('--md3-' + role, hex);
    const t = hexToRgbTriplet(hex);
    if (t) set('--md3-' + role + '-rgb', t);
  });
  /* 这两套内部还有一批写死品牌色的组件变量（按钮、焦点环、阴影），
   * 它们读的是 --t-accent 族。一并指到用户选的主色上，皮肤才不会一半新一半旧。
   * --t-accent-c 原本是"主色的 10% 淡底"，这里同样按比例现算，别塞个实色进去。 */
  const p = palette.primary, oc = palette.onPrimaryContainer;
  const tr = hexToRgbTriplet(p);
  set('--t-accent', p);
  set('--accent', p);
  set('--t-on-accent', palette.onPrimary || '#fff');
  if (tr) {
    set('--t-accent-rgb', tr);
    /* v2.6.8：玻璃主题按钮的主色 tint 层读的是 --accent-rgb（style.css 的
     * 兜底值只是默认品牌蓝）—— 不在这里同步，用户换主色时按钮会纹丝不动 */
    set('--accent-rgb', tr);
    set('--accent-soft', 'rgb(' + tr + ' / 0.12)');
    set('--accent-border', 'rgb(' + tr + ' / 0.35)');
    set('--t-accent-c', 'rgb(' + tr + ' / 0.12)');
    set('--t-shadow-hover', '0 10px 26px -10px rgb(' + tr + ' / 0.45)');
  }
  if (oc) set('--t-on-accent-c', oc);
}

/* ---------- MD3 动效（motion） ----------
 * MD3 的 motion 是"缓动曲线 + 时长档位"两套 token：
 *   easing  standard    = cubic-bezier(.2, 0, 0, 1)        元素进出、形变
 *           emphasize   = cubic-bezier(.2, 0, 0, 1) 的减速/加速变体
 *   duration short1~4 = 50/100/150/200ms、medium1~4 = 250/300/350/400ms、
 *            long1~4  = 450/500/550/600ms
 * CSS 里已把它们写成变量（--md3-dur-* / --md3-ease-*），这里只补 JS 驱动的三种：
 *   ① 列表入场：错峰 stagger（每个元素 18ms 递进，最多 10 个，再多就同步进）
 *   ② 面板/菜单：交给 CSS 动画，但要在 DOM 复用时手动重播（见 motionReplay）
 *   ③ 换风格 / 换主色时的 cross-fade，避免颜色硬跳
 * 另外全部动效都对 `prefers-reduced-motion: reduce` 让路（系统设置里关动画的人不晕）。 */
const MD3_EASE_STANDARD = 'cubic-bezier(0.2, 0, 0, 1)';
const REDUCE_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function motionCrossFade() {
  if (!FLAT_THEMES.includes(currentTheme) || REDUCE_MOTION) return;
  if (!widget.animate) return;
  try {
    widget.animate(
      [{ opacity: 0.6 }, { opacity: 1 }],
      { duration: 260, easing: MD3_EASE_STANDARD }
    );
  } catch (e) { /* 没有 WAAPI 就只是硬切，不影响功能 */ }
}

/** 给一组元素重播入场动画（换风格时才需要：元素本身没被重建） */
function motionReplay(selector) {
  if (!FLAT_THEMES.includes(currentTheme) || REDUCE_MOTION) return;
  const els = document.querySelectorAll(selector);
  if (!els.length) return;
  els.forEach((el) => el.classList.remove('t-enter'));
  void widget.offsetWidth;      // 强制回流，否则连续两次加同名 class 不会重播
  els.forEach((el) => el.classList.add('t-enter'));
}

function motionReflowItems() {
  motionReplay('.item, .usb-item');
}

/** 新建元素时打上错峰序号（stagger 入场靠 CSS 变量 --i 算 delay，
 *  每套主题的步长不同，由 CSS 里的 --t-stagger 决定） */
function staggerIndex(el, i) {
  if (el) el.style.setProperty('--i', String(Math.min(i, 10)));
}

/* ---------- MD3 ripple ----------
 * Material 的标志性交互：按下处扩散的墨点，用 currentColor 上色，
 * 所以 filled 按钮（白字）和 outlined 按钮（主色字）都对。
 * **只有 MD3 用 ripple**：其余风格各有自己的按压语言（MIUI/Kitty 是缩放回弹、
 * Fluent 是 Reveal 高光 + 背景变深、鸿蒙是主色淡底），不该都一样。 */
function spawnRipple(host, e) {
  /* ripple 是 MD3 的按压语言，只在 md3 风格下生成。
   * 其余各套平面风格各有自己的按压表达：MIUI/Kitty/美乐蒂是缩放回弹（:active 带
   * rotate/scale），Fluent 是 Reveal 光斑（--rv-x/--rv-y 跟随指针），
   * 鸿蒙是主色淡底 + 缩放，库洛米是邪气侧倾；玻璃风沿用液态高光。混用会互相打架。 */
  if (currentTheme !== 'md3') return;
  if (!host.classList.contains('ripple-host')) host.classList.add('ripple-host');
  const r = host.getBoundingClientRect();
  const size = Math.max(r.width, r.height) * 2.2;
  const el = document.createElement('span');
  el.className = 'ripple';
  el.style.width = el.style.height = size + 'px';
  el.style.left = (e.clientX - r.left - size / 2) + 'px';
  el.style.top = (e.clientY - r.top - size / 2) + 'px';
  host.appendChild(el);
  setTimeout(() => el.remove(), 480);
}

/* 只给"看起来像按钮"的元素挂 ripple，用事件委托一次搞定。
 * 注意 .item 不参与：它的删除按钮是绝对定位在卡片外的（top:-7px），
 * 一旦给 .item 加 overflow:hidden 就会把删除按钮裁掉。卡片本身已经有
 * state layer（::before）表达按压，不需要 ripple。 */
document.addEventListener('pointerdown', (e) => {
  if (currentTheme !== 'md3') return;
  const host = e.target.closest &&
    e.target.closest('.usb-btn, .primary-btn, .ghost-btn, .danger-btn, .pick-btn, .text-btn, .ctx-item, .seg-btn, .size-controls button, .panel-close');
  if (host) spawnRipple(host, e);
}, true);

/* ---------- 工具 ---------- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

/* 生成内联 SVG 线条图标：<svg class="ic"><use href="#i-xxx"/></svg>
 * 颜色跟随 currentColor，尺寸由外层 CSS 的 .ic 控制。 */
function svgIcon(id, cls) {
  return '<svg class="' + (cls || 'ic') + '" aria-hidden="true"><use href="#' + id + '"/></svg>';
}

let toastTimer;
/* v2.6.9-fix2：toast 必须挂 body 而不是 #widget。
 * .widget 有 isolation:isolate 会形成独立层叠上下文，挂在里面的 toast 即便
 * z-index:100 也出不来，会被同为 body 子级、z-index:50 的设置面板盖住。
 * 挂到 body 后与 .panel 同级，100 > 50 才能正确浮在设置面板之上。 */
function toast(msg) {
  let t = document.querySelector('body > .toast');
  if (!t) {
    t = document.createElement('div');
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ==================== 布局方案（v2.7.0-beta1 / beta2）====================
 * 老配置只有一份 groups + layout，本次迁移为「方案1」：
 *   config.schemes = [{ id, name, groups, layout, width, height }, ...]
 *   config.activeScheme = 'scheme-1'
 * 注（beta2）：方案严格只管布局 —— 分组、快捷方式、布局坐标、窗口尺寸，
 *   绝不保存任何功能配置（主题/透明度/自启/更新/调试等全在 config 顶层）。
 *   顶层 config.groups / config.layout 继续作为「当前活跃方案的镜像」，
 *   这样原有几十处读写无需改动；每次 persist 前把镜像写回活跃方案，
 *   切换方案时用另一套 groups / layout 覆盖镜像并重新渲染。
 */
function defaultLayoutScheme(name, id) {
  return {
    id: id || ('scheme-' + Date.now()),
    name: name || '方案1',
    groups: [{ id: 'group-1', name: '希沃应用', items: [] }],
    layout: { mode: 'grid', items: {}, gridSizes: {} },
    width: 480,
    height: 420
  };
}
function ensureSchemes() {
  if (!Array.isArray(config.schemes) || !config.schemes.length) {
    const first = defaultLayoutScheme('方案1', 'scheme-1');
    first.groups = config.groups || first.groups;
    first.layout = config.layout || first.layout;
    first.width = config.width;
    first.height = config.height;
    config.schemes = [first];
    config.activeScheme = 'scheme-1';
  }
  if (!config.schemes.some((s) => s.id === config.activeScheme)) {
    config.activeScheme = config.schemes[0].id;
  }
  return config.schemes;
}
function activeScheme() {
  ensureSchemes();
  return config.schemes.find((s) => s.id === config.activeScheme) || config.schemes[0];
}
function syncSchemeFromConfig() {
  const s = activeScheme();
  s.groups = config.groups;
  s.layout = config.layout;
  s.width = config.width;
  s.height = config.height;
}
function applySchemeToConfig(s) {
  config.activeScheme = s.id;
  config.groups = JSON.parse(JSON.stringify(s.groups || []));
  config.layout = JSON.parse(JSON.stringify(s.layout || { mode: 'grid', items: {}, gridSizes: {} }));
  if (s.width && s.height) {
    bounds.width = s.width;
    bounds.height = s.height;
    config.width = s.width;
    config.height = s.height;
    API.setBounds(bounds);
  }
  ensureLayoutConfig();
  ensureIds();
}

/* ---------- 持久化 ---------- */
let persistTimer;
function persist() {
  config.x = Math.round(bounds.x);
  config.y = Math.round(bounds.y);
  config.width = Math.round(bounds.width);
  config.height = Math.round(bounds.height);
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    syncSchemeFromConfig();
    API.saveConfig(config);
    pushWearState();   // v2.6.4：手表轮询 /fcp/state 拿到的就是这一份
  }, 150);
}

/* ---------- 图标解析：图片 > 自定义字符 > 预设(内联SVG) ---------- */
function resolveIcon(it) {
  if (it.iconPath) return { type: 'img', value: it.iconPath };
  if (it.iconChar) return { type: 'text', value: it.iconChar };
  return { type: 'svg', value: ICONS[it.icon] || 'i-star' };
}

/* ---------- 图标外观（v2.4.2 起，v2.4.3/2.4.4 扩充，全局设置） ----------
 *   iconFit     'cover'=裁剪（默认）| 'contain'=内部。
 *               contain 的语义是「图片**完整落在边框形状之内**」：只写 object-fit
 *               是不够的（那是内切于方框，方形图的四角照样顶在圆外被切掉），
 *               还要按内切解内缩 --ic-pad = 0.2929 × 圆角半径百分比。
 *   iconBorder  'glass'=玻璃白边（默认）| 'auto'=自动取色 | 'theme'=跟随主题 | 'none'=透明。
 *   iconShape   'auto'=跟随主题（默认）| 'circle' | 'rounded' | 'square'。
 *   iconRadius  形状选「圆角」时的圆角百分比。
 *   iconRingColor ''=按 iconBorder 取色 | '#rrggbb'=自定义描边色（优先，透明除外）。
 *   iconMono    true=统一图标风格（v2.4.4）：所有图标收敛到**同一个颜色**，
 *               像 Pixel 的主题图标那样"取一个色、统一整套图标"。
 *               图片做法：拿图自己的 alpha 裁出形状（--ic-mask），在上面压一层
 *               统一色并用 mix-blend-mode:color 混合 —— 色相/饱和度取统一色、
 *               明暗仍来自图标本身，所以细节还在、认得出是什么应用；
 *               预设线条图标与字符图标本来就是单色，直接换色。
 *               统一色 = iconRingColor（设了就用它）> 当前主题的强调色。
 *               **它是「内部」填充的附加项**：填充切到「裁剪」时自动让位
 *               （配置保留，切回「内部」就恢复）。
 *
 * 状态类与自定义属性都挂 body，**不挂 #widget**：图标网格在 #widget 里，而图标编辑
 * 弹窗 #itemModal 是 #widget 的**兄弟**节点 —— 只挂 #widget 的话弹窗预览不跟着变，
 * 用户得保存完才知道图裁成什么样。自定义属性只沿 DOM 往下继承，同理。
 *
 * 「自动取色」的颜色由主进程算（IPC get-icon-colors，一次批量拿全），缓存在 iconColors。
 * 为什么不每个图标一次往返：首帧就会先画一圈主题色再跳成图片色，那种"掉画质"式的闪
 * 正是这个项目一路在躲的毛病。
 *
 * 「跟随主题」刻意**不写任何颜色变量**：CSS 的 `var(--ic-ring-c, var(--t-accent,
 * var(--accent)))` 回退链自己会拿到当前主题强调色（外发光的 45%、底色的 20% 用
 * color-mix 现算），所以换风格 / 换壁纸时它自动跟着变，不需要在这里挂任何钩子 ——
 * 少一处"忘记在换主题时重新调用"的机会。 */
const iconColors = new Map();       // 图标路径 → '#rrggbb' | null
let iconColorsInFlight = null;      // 正在跑的取色批次（Promise），用来串行化而不是丢掉

/** 「统一图标风格」此刻是否真的生效。
 * 它是「内部」填充的附加项：裁剪模式下图标已经填满整块，再上单色没有意义，
 * 所以那里自动让位（但配置留着，切回「内部」立刻恢复 —— 不能因为换个填充
 * 就把用户另一个开关悄悄清掉）。 */
function iconMonoActive() {
  return !!config.iconMono && config.iconFit === 'contain';
}

function iconPathsInUse() {
  const out = [];
  (config.groups || []).forEach((g) => (g.items || []).forEach((it) => {
    if (it.iconPath && out.indexOf(it.iconPath) < 0) out.push(it.iconPath);
  }));
  return out;
}

/** 向主进程要若干图标的主色（已缓存过的跳过）。返回是否补到了新数据。
 *
 * 注意 这里**不能**用一个布尔标志"有批次在跑就直接 return"：那样并发的刷新会被
 * 静默丢掉 —— 比如切到自动取色的同时刚好保存了一个新图标，第二次调用什么都没做，
 * 图标就一直是主题色。正确做法是等前一批落地，再按差集算自己这批。 */
async function fetchIconColors(paths) {
  if (typeof API.getIconColors !== 'function') return false;
  if (iconColorsInFlight) { try { await iconColorsInFlight; } catch (e) { /* 忽略，下面按差集重算 */ } }
  const want = (paths || []).filter((p) => p && !iconColors.has(p));
  if (!want.length) return false;

  let got = {};
  iconColorsInFlight = (async () => {
    try { got = (await API.getIconColors(want)) || {}; } catch (e) { got = {}; }
  })();
  try { await iconColorsInFlight; } finally { iconColorsInFlight = null; }

  want.forEach((p) => {
    // 取不到色也要记成 null：否则每次 render 都要重问一遍主进程（那些图永远取不到色）
    iconColors.set(p, got[p] || null);
  });
  return true;
}

/** 补齐配置里所有图片图标的主色 */
function ensureIconColors() { return fetchIconColors(iconPathsInUse()); }

/** 归一化 6 位 hex；不合法返回 '' */
function normalizeHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  return m ? '#' + m[1].toLowerCase() : '';
}

/** 某个图标路径在当前设置下该用哪个描边色；返回 '' 表示"交给 CSS 回退到主题色"。
 *
 * 优先级（**一处决定**，避免"元素内联值 vs body 继承值"两套来源打架）：
 *   自定义颜色 > 自动取色（该图主色）> 跟随主题 / 玻璃（都不写，走 CSS 回退）
 *
 * ※ 统一图标风格时一律返回 ''（连自定义色也不逐图标写）：那时"所有图标同一个色"
 *   是这套外观的全部意义，逐图标写内联色会让统一失效 —— 统一色改由 body 上的
 *   --ic-ring-c 一处下发（见 applyIconLook）。 */
function iconRingColorFor(path) {
  if (iconMonoActive()) return '';
  const custom = normalizeHex(config.iconRingColor);
  if (custom && config.iconBorder !== 'none') return custom;
  if (config.iconBorder === 'auto') {
    const own = normalizeHex(iconColors.get(path));
    if (own) return own;
  }
  return '';
}

/** 把描边色写到某个图标元素上。没有颜色就**一个变量都不写**，让 CSS 的回退链
 *  （--ic-ring-c → --t-accent → :root 的 --accent）接手，退回当前主题的强调色。
 *  v2.4.3 起只写一个 --ic-ring-c：外发光与底色由 CSS 的 color-mix 从它派生，
 *  省掉 JS 里再算两份 rgba（也就不会再出现"三份值不同步"这种状态）。 */
function applyIconColorVars(el, path) {
  if (!el) return;
  const hex = iconRingColorFor(path);
  if (!hex) { el.style.removeProperty('--ic-ring-c'); return; }
  el.style.setProperty('--ic-ring-c', hex);
}

/** 把图标的图源写成 CSS 蒙版变量（--ic-mask），统一图标风格要用它裁出形状。
 *
 * 用 `img.src` 而不是 `getAttribute('src')`：前者是 DOM 解析后的**绝对且已编码**的
 * URL（中文路径、空格都处理好了），直接塞进 `url()` 才不会因为引号/空格断掉。
 * 统一风格关掉时必须真清掉变量 —— 留着的话下一张图会继续沿用上一个蒙版形状。
 * 蒙版来源直接从元素自己的 `<img>` 取，不另传参数：传进来的路径一旦和实际渲染的
 * 图源不一致（比如预览用的是"未保存的选择"），蒙版就会错位成另一个形状。 */
function applyIconMaskVar(el) {
  if (!el) return;
  const img = el.querySelector('img');
  if (!img || !iconMonoActive()) { el.style.removeProperty('--ic-mask'); return; }
  const url = String(img.currentSrc || img.src || '').replace(/["\\]/g, '\\$&');
  if (!url) { el.style.removeProperty('--ic-mask'); return; }
  el.style.setProperty('--ic-mask', 'url("' + url + '")');
}

/** 量出某个图标元素当前的圆角占边长的百分比（「内部」内缩量要用）。
 *
 * 为什么要实测量：「形状=跟随主题」时圆角由主题决定 —— MD3 用 --t-r-card(18px)、
 * Fluent/MIUIX 用 --t-r-ctl、其余是 50%。写死一个常量的话，要么圆形主题里图片
 * 仍被切角，要么圆角主题里图片莫名缩小一圈。
 * border-radius 的 computed 值会**保留百分比原样**（Chrome 里 50% 就是 "50%"），
 * px 值则要除以边长换算，所以两种写法都要认。 */
function measureIconRadiusPct(el) {
  if (!el) return null;
  const cs = getComputedStyle(el);
  const raw = cs.borderTopLeftRadius || '0px';
  const num = parseFloat(raw);
  if (!isFinite(num)) return null;
  if (/%/.test(raw)) return Math.max(0, Math.min(50, num));
  const w = el.getBoundingClientRect().width || parseFloat(cs.width) || 0;
  if (!w) return null;
  return Math.max(0, Math.min(50, (num / w) * 100));
}

/** 把形状 / 填充 / 边框状态写到 DOM 上（只写状态与几何量，颜色由 refreshIconLook 补） */
function applyIconLook() {
  const body = document.body;
  const fit = config.iconFit === 'contain' ? 'contain' : 'cover';
  body.style.setProperty('--ic-fit', fit);

  /* 形状：'auto' 时**一个变量都不写**，让十套主题各自的形状语言活着
   * （MD3 的 --t-r-card、Fluent/MIUIX 的 --t-r-ctl、其余 50%）。 */
  const shape = ['circle', 'rounded', 'square'].indexOf(config.iconShape) >= 0
    ? config.iconShape : 'auto';
  const radius = Math.max(4, Math.min(50, Number(config.iconRadius) || 22));
  let radiusPct;
  if (shape === 'circle') radiusPct = 50;
  else if (shape === 'square') radiusPct = 0;
  else if (shape === 'rounded') radiusPct = radius;
  else radiusPct = null;             // 跟随主题 → 下面实测量
  body.classList.toggle('ic-shape', shape !== 'auto');
  if (shape === 'auto') body.style.removeProperty('--ic-rad');
  else body.style.setProperty('--ic-rad', radiusPct + '%');

  /* 「内部」的内缩量：内切于圆角矩形的解析解（见 style.css 里的推导）。
   *   pad = 0.2929 × 圆角半径百分比
   * 跟随主题时半径只能实测 —— 网格里没图标（空分组）时量不到，退回 14.65%
   * （圆形的值）：宁可多留白，也不能因为量不到就把图切了。 */
  if (radiusPct === null) {
    const probe = document.querySelector('.item-icon');
    const measured = measureIconRadiusPct(probe);
    radiusPct = measured === null ? 50 : measured;
  }
  body.style.setProperty('--ic-pad', (0.2929 * radiusPct).toFixed(2) + '%');

  /* 边框：一套解析链管三种取色策略，所以只需要一个"有色描边生效"的类。
   * 颜色来源由 iconRingColorFor() 一处决定：
   *   auto  → 每图标写 --ic-ring-c（图自己的主色）
   *   theme → 什么都不写 → CSS 回退到主题强调色（换主题自动跟着变）
   *   custom→ 每图标写 --ic-ring-c（自定义值，压过 auto）
   *   glass → 什么都不写，也不挂 ic-ring（保持主题原本的描边） */
  const bd = config.iconBorder === 'auto' ? 'auto'
    : config.iconBorder === 'theme' ? 'theme'
      : config.iconBorder === 'none' ? 'none' : 'glass';
  const custom = !!normalizeHex(config.iconRingColor);
  const ring = bd !== 'glass' && bd !== 'none';
  body.classList.toggle('ic-ring', ring || (custom && bd !== 'none'));
  body.classList.toggle('ic-none', bd === 'none');
  body.classList.toggle('ic-contain', fit === 'contain');

  /* 统一图标风格（v2.4.4）：挂状态的**同时**把统一色下发到 body。
   * 为什么统一色要写 body 而不是逐图标：@see iconRingColorFor —— 逐图标写内联值
   * 会把"所有图标一个色"这件事拆成 N 份，改一次颜色要刷 N 个元素，且中间态会花。
   * 元素内联的 --ic-ring-c 优先级高于继承，所以这里必须**真清掉**（非统一模式也一样），
   * 否则从「自动取色」切走时上一位的图色会顶住主题色。 */
  body.classList.toggle('ic-mono', iconMonoActive());
  if (iconMonoActive() && normalizeHex(config.iconRingColor)) {
    body.style.setProperty('--ic-ring-c', normalizeHex(config.iconRingColor));
  } else {
    body.style.removeProperty('--ic-ring-c');
  }
}

/** 只刷新图标外观，**不重建 DOM**。
 * render() 会给每个格子加 t-enter 入场动画，切个开关就整套重放一遍会很跳；
 * 所以这里走"就地改变量"这条路。 */
function refreshIconLook() {
  applyIconLook();
  /* 一次遍历管全部图标，不做"图片写、非图片清"的分支：
   * 自定义边框色对**所有类型**的图标都生效，而预设 SVG / 字符图标没有取色源，
   * 早期版本用"没有 img 就 removeProperty"清变量，结果把自定义色也一起清掉了 ——
   * 表现是设了颜色只有图片图标变色、预设和字符还是主题色（真机探针抓出来的）。
   * 正确做法：统一交给 iconRingColorFor() 决定 —— 它认识「自定义色 > 图自己的色
   * > 空（交给 CSS 回退主题色）」三种情况，path 传空串就是"没有取色源"。
   * 清变量这件事也不能省：从「自动取色」切到「跟随主题」时元素上会残留上一张图的
   * 内联色，而元素自身声明优先级高于继承，主题色永远顶不上来。 */
  document.querySelectorAll('.item-icon, .icon-preview').forEach((el) => {
    const img = el.querySelector('img');
    applyIconColorVars(el, img ? img.getAttribute('src') : '');
    /* 统一图标风格要靠 --ic-mask 裁出图的形状，同一遍里一起写掉：
     * 再开一轮遍历的话，两次遍历之间就有一次"有的图标换了色、有的还没换蒙版"的中间态。 */
    applyIconMaskVar(el);
  });
}

function setIconFit(v) {
  const next = v === 'contain' ? 'contain' : 'cover';
  if (config.iconFit === next) return;
  config.iconFit = next;
  syncSettingsControls();
  refreshIconLook();
  persist();
  /* 切到「裁剪」时统一风格会暂时让位（@see iconMonoActive），但配置留着 ——
   * 用户以为"我的开关被吃了"，所以这里必须说一句。 */
  if (next === 'cover' && config.iconMono) {
    toast('图标改为裁剪填满（统一图标风格在「裁剪」下不生效，设置保留）');
    return;
  }
  toast(next === 'contain' ? '图标改为完整显示在边框内（内部）' : '图标改为裁剪填满');
}

function setIconBorder(v) {
  const next = v === 'auto' ? 'auto' : v === 'theme' ? 'theme'
    : v === 'none' ? 'none' : 'glass';
  if (config.iconBorder === next) return;
  config.iconBorder = next;
  syncSettingsControls();
  refreshIconLook();
  persist();
  if (next === 'auto' && !normalizeHex(config.iconRingColor)) {
    // 主色是异步算的：算完再刷一次，首屏先按主题强调色顶上
    ensureIconColors().then((added) => { if (added) refreshIconLook(); });
  }
  toast(next === 'auto' ? '图标边框跟随各自图标的主色'
    : next === 'theme' ? '图标边框跟随当前主题的强调色（换风格会跟着变）'
      : next === 'none' ? '图标边框已透明' : '图标边框改回玻璃白边');
}

function setIconShape(v) {
  const next = ['circle', 'rounded', 'square'].indexOf(v) >= 0 ? v : 'auto';
  if (config.iconShape === next) return;
  config.iconShape = next;
  syncSettingsControls();
  refreshIconLook();
  persist();
  toast(next === 'auto' ? '图标形状跟随主题'
    : next === 'circle' ? '图标改为圆形'
      : next === 'rounded' ? '图标改为圆角矩形' : '图标改为方形');
}

function setIconRadius(v) {
  const next = Math.max(4, Math.min(50, Math.round(Number(v) || 22)));
  if (config.iconRadius === next) return;
  config.iconRadius = next;
  syncSettingsControls();
  refreshIconLook();
  persist();
}

/** 自定义描边色。传 '' 表示交还给「图标边框」的取色策略。 */
function setIconRingColor(hex) {
  const next = normalizeHex(hex);
  if (normalizeHex(config.iconRingColor) === next) return;
  config.iconRingColor = next;
  syncSettingsControls();
  refreshIconLook();
  persist();
  toast(next ? '图标边框使用自定义颜色 ' + next.toUpperCase() : '图标边框颜色交还给上面的取色策略');
}

/** 统一图标风格（v2.4.4）。只在「内部」填充下有意义，所以顺带把开关那一行
 *  的可见性也交给 syncSettingsControls 统一处理（@see 那里）。 */
function setIconMono(on) {
  const next = !!on;
  if (!!config.iconMono === next) return;
  config.iconMono = next;
  syncSettingsControls();
  refreshIconLook();
  persist();
  if (!next) { toast('图标恢复各自原本的配色'); return; }
  if (!iconMonoActive()) { toast('统一图标风格已记住，切到「内部」填充时生效'); return; }
  toast('所有图标统一成' + (normalizeHex(config.iconRingColor) ? '自定义色 ' + normalizeHex(config.iconRingColor).toUpperCase() : '当前主题的强调色'));
}

/* ---------- 渲染 ---------- */
function render() {
  titleInput.value = config.title || 'FClassPal';
  const freeMode = layoutMode() === 'free';
  $('content').classList.toggle('free-layout', freeMode);
  if (freeMode) ensureFreeLayouts();   // 没坐标的新图标先补一份默认位置
  groupsEl.innerHTML = '';
  config.groups.forEach((g, gi) => {
    if (g.hidden) return;   // v2.7.0-beta1：隐藏分组不渲染，数据保留在管理分组里
    const groupEl = document.createElement('div');
    groupEl.className = 'group';
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = g.name;
    groupEl.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'item-grid';

    g.items.forEach((it, ii) => {
      const itemEl = document.createElement('div');
      itemEl.className = 'item';
      itemEl.dataset.gi = gi;    // 拖拽/二级菜单都靠这两个锚点回查数据
      itemEl.dataset.ii = ii;
      const del = document.createElement('button');
      del.className = 'del-btn';
      del.title = '删除';
      del.innerHTML = svgIcon('i-x');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        g.items.splice(ii, 1);
        persist();
        render();
      });
      const icon = document.createElement('div');
      icon.className = 'item-icon';
      if (isFolder(it)) {
        // 聚合文件夹：内置文件夹图标 + 子项数角标
        icon.innerHTML = svgIcon('i-folder');
        const badge = document.createElement('span');
        badge.className = 'folder-badge';
        badge.textContent = String(it.children.length);
        icon.appendChild(badge);
      } else {
      const ic = resolveIcon(it);
      if (ic.type === 'img') {
        const img = document.createElement('img');
        img.src = ic.value;
        img.alt = it.name || '';
        icon.appendChild(img);
        // 自动取色：颜色已经在缓存里就同步写上（首帧就带色，不会先白边后变色）
        if (config.iconBorder === 'auto') applyIconColorVars(icon, ic.value);
      } else if (ic.type === 'svg') {
        icon.innerHTML = svgIcon(ic.value);
      } else {
        icon.textContent = ic.value;
      }
      }
      const name = document.createElement('div');
      name.className = 'item-name';
      name.textContent = it.name;
      itemEl.append(del, icon, name);
      staggerIndex(itemEl, ii);   // 错峰入场（glass 风格下 CSS 不认这个 class）
      itemEl.classList.add('t-enter');
      if (freeMode) {
        applyFreeLayout(itemEl, it);
        const grip = document.createElement('div');
        grip.className = 'item-grip';
        grip.title = '拖动调整大小';
        itemEl.appendChild(grip);
      } else if (editMode) {
        /* v2.6.8：网格模式编辑态也挂手柄 —— 拖它调这个格子的跨度/高度；
         * 已存的跨度在这里应用（grid-column: span N + 内联 min-height） */
        const gs = gridSizeOf(layoutKey(it));
        if (gs && gs.c > 1) itemEl.style.gridColumn = 'span ' + gs.c;
        if (gs && gs.mh) itemEl.style.minHeight = gs.mh + 'px';
        const grip = document.createElement('div');
        grip.className = 'item-grip';
        grip.title = '拖动调整大小';
        itemEl.appendChild(grip);
      }
      itemEl.addEventListener('click', () => {
        if (itemDragSuppressed) return;          // 刚拖完，这次 click 是拖拽的收尾
        if (isFolder(it)) { showFolderMenu(gi, ii); return; }  // 文件夹：二级菜单
        if (editMode) { openItemModal(gi, ii); return; }  // 编辑模式：点按即编辑
        openItem(it);
      });
      grid.appendChild(itemEl);
    });

    if (editMode) {
      const add = document.createElement('div');
      add.className = 'item add-card';
      add.innerHTML = '<div class="item-icon">' + svgIcon('i-plus') + '</div><div class="item-name">添加</div>';
      add.addEventListener('click', () => openItemModal(gi, null));
      grid.appendChild(add);
    }

    groupEl.appendChild(grid);
    groupsEl.appendChild(groupEl);
  });
}

/* ==================== 图标自由布局（v2.6.0）====================
 * config.layout = { mode: 'grid'|'free', items: { [id]: {x,y,w,h} } }
 * 网格模式维持原来的流式排布；自由模式下分组标题隐藏、组/网格容器
 * display:contents，所有卡片成为 #content 的直接绝对定位子元素，
 * 坐标按条目 id 存进 config.layout.items。
 * 编辑模式交互：按住卡片拖位置；右下角 .item-grip 拉伸大小；
 * 设置面板提供一键整理 / 还原尺寸 / 恢复默认。 */
const FREE_ITEM_DEFAULT = 84;   // 与 --item-size 一致
const FREE_PAD = 14;            // 对齐 .content 的 padding-top
const FREE_GAP = 10;            // 对齐 .item-grid 的 gap

function layoutMode() {
  return (config && config.layout && config.layout.mode === 'free') ? 'free' : 'grid';
}
function layoutKey(it) {
  return (it && it.id) ? it.id : ((it && it.name || '') + '|' + (it && it.target || ''));
}
function freeLayoutOf(it) {
  return (config.layout && config.layout.items) ? config.layout.items[layoutKey(it)] || null : null;
}
function ensureLayoutConfig() {
  if (!config.layout || typeof config.layout !== 'object') config.layout = { mode: 'grid', items: {} };
  if (!config.layout.items || typeof config.layout.items !== 'object') config.layout.items = {};
  /* v2.6.8：网格模式的单格跨度/高度（编辑模式拖拽写入） */
  if (!config.layout.gridSizes || typeof config.layout.gridSizes !== 'object') config.layout.gridSizes = {};
}

/** 给没有坐标的图标按顺序补默认格位（已摆过的位置原样保留，不挪动）。 */
function ensureFreeLayouts() {
  ensureLayoutConfig();
  const content = $('content');
  const innerW = Math.max(240, content.clientWidth);
  const cols = Math.max(1, Math.floor((innerW - FREE_PAD * 2 + FREE_GAP) / (FREE_ITEM_DEFAULT + FREE_GAP)));
  const slotAt = (s) => ({
    x: FREE_PAD + (s % cols) * (FREE_ITEM_DEFAULT + FREE_GAP),
    y: FREE_PAD + Math.floor(s / cols) * (FREE_ITEM_DEFAULT + FREE_GAP)
  });
  const allItems = [];
  config.groups.forEach((g) => (g.items || []).forEach((it) => allItems.push(it)));
  const taken = new Set();
  allItems.forEach((it) => {
    const l = freeLayoutOf(it);
    if (l && Number.isFinite(l.x) && Number.isFinite(l.y)) {
      taken.add(Math.round((l.y - FREE_PAD) / (FREE_ITEM_DEFAULT + FREE_GAP)) * cols +
        Math.round((l.x - FREE_PAD) / (FREE_ITEM_DEFAULT + FREE_GAP)));
    }
  });
  let changed = false;
  allItems.forEach((it) => {
    const l = freeLayoutOf(it);
    if (l && Number.isFinite(l.x) && Number.isFinite(l.y)) return;
    let s = 0;
    while (taken.has(s)) s++;
    taken.add(s);
    const p = slotAt(s);
    config.layout.items[layoutKey(it)] = Object.assign({ w: FREE_ITEM_DEFAULT, h: FREE_ITEM_DEFAULT }, l || {}, p);
    changed = true;
  });
  if (changed) persist();
}

/** 把布局写进卡片内联样式（render 里自由模式逐个调用） */
function applyFreeLayout(el, it) {
  const l = freeLayoutOf(it);
  if (!l) return;
  if (Number.isFinite(l.x)) el.style.left = Math.round(l.x) + 'px';
  if (Number.isFinite(l.y)) el.style.top = Math.round(l.y) + 'px';
  if (Number.isFinite(l.w) && l.w >= 48) el.style.width = Math.round(l.w) + 'px';
  if (Number.isFinite(l.h) && l.h >= 48) el.style.height = Math.round(l.h) + 'px';
  applyFreeItemLook(el, l);
}

/* ---------- 每图标的显示选项（v2.6.2） ----------
 * 用户要「自由模式可以调节每个图标在框内的显示大小、是否要边框、是否显示字」。
 * 三项都存在 config.layout.items[key] 上（跟坐标同一张表，备份/迁移天然带着走）：
 *   iconScale  0.5~2   → 写进 --fg-icon-scale，由 CSS 缩 .item-icon
 *   showRing   false   → 卡片加 .hide-ring，边框与那圈玻璃白边一起收掉
 *   showLabel  false   → 卡片加 .hide-label，名字不显示（点按仍可打开）
 * 缺省（undefined）= 全显示，老配置不用迁移。 */
function applyFreeItemLook(el, l) {
  const scale = Math.max(0.5, Math.min(2, Number(l.iconScale) || 1));
  el.style.setProperty('--fg-icon-scale', String(scale));
  el.classList.toggle('hide-ring', l.showRing === false);
  el.classList.toggle('hide-label', l.showLabel === false);
}

/* ---------- 自由布局：拖动移动 / 手柄缩放（仅编辑模式） ----------
 * v2.6.2 重做 —— 用户报「自由排列的时候触摸根本无法拖动调整大小」，三个原因：
 *   ① 事件只挂在 groupsEl 上、且要等位移满 5px 才 setPointerCapture。触摸时
 *      pointerdown 之后 Chromium 会先按"可能的滚动手势"处理，一判定就发
 *      pointercancel；捕获又还没建立，后续 pointermove 直接派给手指底下的元素
 *      （卡片本身在动 → 目标每帧都在换），groupsEl 收不到 → 手感是"纹丝不动"。
 *      → **pointerdown 当场就把捕获建立在自己身上**，并把 move/up/cancel 同时挂到
 *      document 捕获段（与标题栏拖动同款兜底，不依赖捕获是否还活着）。
 *   ② 缩放手柄只有 20×20 且命中区等于可视区，手指（尤其红外框）按不准。
 *      → 命中区放大到 34×34（可视箭头仍是小的），触摸阈值降到 2px。
 *   ③ 手柄和卡片移动抢同一个 pointerdown，靠 closest 猜。现在先判手柄、再判卡片，
 *      顺序固定，不猜。 */
let freeDrag = null;   // { mode:'move'|'resize', el, key, pointerId, startX, startY, started, orig }
const FREE_TOUCH_THRESHOLD = { move: 5, resize: 2 };

groupsEl.addEventListener('pointerdown', (e) => {
  if (layoutMode() !== 'free' || !editMode || freeDrag || itemDrag) return;
  if (e.button !== undefined && e.button !== 0) return;
  const t = e.target;
  if (!t || !t.closest) return;
  const card = t.closest('.item');
  if (!card || card.classList.contains('add-card')) return;
  const grip = t.closest('.item-grip');
  if (!grip && t.closest('.del-btn')) return;            // 删除按钮照常点
  const gi = +card.dataset.gi, ii = +card.dataset.ii;
  const it = config.groups[gi] && config.groups[gi].items[ii];
  if (!it) return;
  const mode = grip ? 'resize' : 'move';
  freeDrag = {
    mode: mode,
    el: card, key: layoutKey(it),
    pointerId: e.pointerId,
    startX: e.clientX, startY: e.clientY, started: false,
    orig: Object.assign(
      { x: card.offsetLeft, y: card.offsetTop, w: card.offsetWidth, h: card.offsetHeight },
      freeLayoutOf(it) || {}
    )
  };
  /* ① 立刻抓在手里：手柄抓手柄、移动抓卡片。触摸下这一步是关键 ——
   *    等 5px 再抓的话，捕获建立之前就可能已经 pointercancel 了。 */
  try { (grip || card).setPointerCapture(e.pointerId); } catch (err) { /* 老内核没有就算了 */ }
});

const onFreeMove = (e) => {
  if (!freeDrag || e.pointerId !== freeDrag.pointerId) return;
  const d = freeDrag;
  const thr = FREE_TOUCH_THRESHOLD[d.mode] || 5;
  if (!d.started) {
    const dx0 = Math.abs(e.clientX - d.startX), dy0 = Math.abs(e.clientY - d.startY);
    if (dx0 < thr && dy0 < thr) return;
    d.started = true;
    d.el.classList.add(d.mode === 'move' ? 'free-moving' : 'free-resizing');
  }
  const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
  if (d.mode === 'move') {
    const content = $('content');
    const nx = Math.max(0, Math.min(d.orig.x + dx, Math.max(0, content.clientWidth - d.el.offsetWidth - 2)));
    d.el.style.left = Math.round(nx) + 'px';
    d.el.style.top = Math.round(Math.max(0, d.orig.y + dy)) + 'px';
  } else {
    d.el.style.width = Math.round(Math.max(56, Math.min(400, d.orig.w + dx))) + 'px';
    d.el.style.height = Math.round(Math.max(56, Math.min(400, d.orig.h + dy))) + 'px';
  }
};
document.addEventListener('pointermove', onFreeMove, true);

function endFreeDrag(e, cancelled) {
  if (!freeDrag || (e.pointerId !== undefined && e.pointerId !== freeDrag.pointerId)) return;
  const d = freeDrag;
  freeDrag = null;
  try { if (d.el.hasPointerCapture && d.el.hasPointerCapture(d.pointerId)) d.el.releasePointerCapture(d.pointerId); } catch (err) {}
  if (!d.started) return;
  d.el.classList.remove('free-moving', 'free-resizing');
  itemDragSuppressed = true;   // 拖完吞掉紧跟的 click，别误开编辑弹窗/目标
  setTimeout(() => { itemDragSuppressed = false; }, 120);
  if (cancelled) return;
  ensureLayoutConfig();
  const l = Object.assign({}, d.orig);
  if (d.mode === 'move') {
    l.x = d.el.offsetLeft;
    l.y = d.el.offsetTop;
  } else {
    l.w = d.el.offsetWidth;
    l.h = d.el.offsetHeight;
  }
  config.layout.items[d.key] = l;
  persist();
}
groupsEl.addEventListener('pointerup', (e) => endFreeDrag(e, false));
groupsEl.addEventListener('pointercancel', (e) => endFreeDrag(e, true));
/* ① 捕获丢了/事件派到别处也一样收得住（触摸序列里 pointercancel 很常见） */
document.addEventListener('pointerup', (e) => endFreeDrag(e, false), true);
document.addEventListener('pointercancel', (e) => endFreeDrag(e, true), true);

/* ---------- 网格布局：编辑模式拖拽调格子大小（v2.6.8） ----------
 * 网格模式的"调大小"是改跨度：横向拖 = 占几列（1~3 列），纵向拖 = 最小高度。
 * 数据存 config.layout.gridSizes[key] = { c, mh }；渲染时写成
 * grid-column: span N 与内联 min-height，dense 自动流动补空档。
 * 手柄命中/捕获的套路与 freeDrag 完全同款（触摸先抓指针，别等 pointercancel）。 */
let gridDrag = null;
function gridSizeOf(key) {
  return (config.layout && config.layout.gridSizes) ? config.layout.gridSizes[key] || null : null;
}
groupsEl.addEventListener('pointerdown', (e) => {
  if (layoutMode() !== 'grid' || !editMode || gridDrag || freeDrag || itemDrag) return;
  if (e.button !== undefined && e.button !== 0) return;
  const grip = e.target.closest ? e.target.closest('.item-grip') : null;
  if (!grip) return;
  const card = grip.closest('.item');
  if (!card || card.classList.contains('add-card')) return;
  const gi = +card.dataset.gi, ii = +card.dataset.ii;
  const it = config.groups[gi] && config.groups[gi].items[ii];
  if (!it) return;
  const key = layoutKey(it);
  gridDrag = {
    el: card, key: key, pointerId: e.pointerId,
    startX: e.clientX, startY: e.clientY, started: false,
    grid: card.closest('.item-grid'),
    origW: card.offsetWidth, origH: card.offsetHeight,
    orig: Object.assign({ c: 1, mh: 0 }, gridSizeOf(key) || {})
  };
  try { grip.setPointerCapture(e.pointerId); } catch (err) { /* 老内核没有就算了 */ }
});
const onGridResizeMove = (e) => {
  if (!gridDrag || e.pointerId !== gridDrag.pointerId) return;
  const d = gridDrag;
  if (!d.started) {
    if (Math.abs(e.clientX - d.startX) < 4 && Math.abs(e.clientY - d.startY) < 4) return;
    d.started = true;
    d.el.classList.add('free-resizing');
  }
  const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
  const cols = getComputedStyle(d.grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
  const cellW = (d.grid.clientWidth - 10 * (cols - 1)) / cols;
  const span = Math.min(3, Math.max(1, Math.round((d.origW + dx + 10) / (cellW + 10))));
  d.span = span;
  d.el.style.gridColumn = span > 1 ? 'span ' + span : '';
  const mh = Math.round(Math.max(d.orig.mh || d.origH, d.origH) + dy);
  d.mh = Math.min(360, Math.max(0, mh));
  d.el.style.minHeight = (d.mh > d.origH) ? d.mh + 'px' : '';
};
document.addEventListener('pointermove', onGridResizeMove, true);
function endGridResize(e, cancelled) {
  if (!gridDrag || (e.pointerId !== undefined && e.pointerId !== gridDrag.pointerId)) return;
  const d = gridDrag;
  gridDrag = null;
  try { if (d.el.hasPointerCapture && d.el.hasPointerCapture(d.pointerId)) d.el.releasePointerCapture(d.pointerId); } catch (err) {}
  if (!d.started) return;
  d.el.classList.remove('free-resizing');
  d.el.style.gridColumn = '';
  d.el.style.minHeight = '';
  itemDragSuppressed = true;   // 拖完吞掉紧跟的 click，别误开编辑弹窗
  setTimeout(() => { itemDragSuppressed = false; }, 120);
  if (cancelled) return;
  ensureLayoutConfig();
  const cur = Object.assign({}, d.orig);
  cur.c = (d.span && d.span > 1) ? d.span : 1;
  cur.mh = (d.mh && d.mh > d.origH) ? d.mh : 0;
  if (cur.c === 1 && !cur.mh) delete config.layout.gridSizes[d.key];
  else config.layout.gridSizes[d.key] = cur;
  persist();
  render();   // 落盘后按新跨度重排（行内样式在 render 里重新应用）
}
groupsEl.addEventListener('pointerup', (e) => endGridResize(e, false));
groupsEl.addEventListener('pointercancel', (e) => endGridResize(e, true));
document.addEventListener('pointerup', (e) => endGridResize(e, false), true);
document.addEventListener('pointercancel', (e) => endGridResize(e, true), true);

/* ---------- 布局设置（设置面板） ---------- */
function syncLayoutSeg() {
  document.querySelectorAll('#layoutSeg .seg-btn').forEach((b) => {
    b.setAttribute('aria-pressed', b.dataset.layout === layoutMode() ? 'true' : 'false');
  });
}
document.querySelectorAll('#layoutSeg .seg-btn').forEach((b) => {
  b.addEventListener('click', () => {
    const m = b.dataset.layout;
    if (!config || m === layoutMode()) return;
    ensureLayoutConfig();
    config.layout.mode = m;
    persist();
    render();
    syncLayoutSeg();
    toast(m === 'free' ? '自由布局：编辑模式下按住图标拖位置、右下角手柄缩放' : '已切回网格布局');
  });
});
$('btnLayoutTidy').addEventListener('click', () => {
  ensureLayoutConfig();
  config.layout.items = {};          // 全部重新排
  config.layout.mode = 'free';
  persist();
  render();
  syncLayoutSeg();
  toast('已按当前窗口重新整理布局');
});
$('btnLayoutResetSize').addEventListener('click', () => {
  if (!config.layout) return;
  Object.keys(config.layout.items).forEach((k) => {
    delete config.layout.items[k].w;
    delete config.layout.items[k].h;
  });
  persist();
  render();
  toast('已恢复默认尺寸（位置不动）');
});
$('btnLayoutReset').addEventListener('click', () => {
  ensureLayoutConfig();
  config.layout.mode = 'grid';
  config.layout.items = {};
  config.layout.gridSizes = {};
  persist();
  render();
  syncLayoutSeg();
  toast('已恢复默认网格布局');
});

/* ---------- 打开目标 ---------- */
async function openItem(it) {
  bumpUsage(it);
  toast('正在打开：' + it.name);
  const res = await API.openTarget(it);
  if (!res.success) toast('打开失败：' + res.error);
}

/* ---------- 使用统计（v2.5.0）----------
 * 每次 openItem 就 +1（文件夹本身不记，点开的每个子项各记各的）。
 * 键用条目稳定 id；老数据没有 id 就用 name|target 兜底（改名会重新计数，可接受）。
 * 存 config.usage，设置面板最下面出纯文字榜，不做图表。 */
function usageKey(it) {
  return (it && it.id) ? it.id : ((it && it.name || '') + '|' + (it && it.target || ''));
}
function bumpUsage(it) {
  if (!it || isFolder(it)) return;
  if (!config.usage || typeof config.usage !== 'object') config.usage = {};
  const k = usageKey(it);
  config.usage[k] = (config.usage[k] || 0) + 1;
  API.saveConfig(config);
  renderUsage();
}
function renderUsage() {
  const box = $('usageList');
  if (!box || !config) return;   // config 是异步加载的，早于此的调用直接略过
  const nameOf = {};
  const walk = (items) => (items || []).forEach((it) => {
    if (isFolder(it)) { walk(it.children); return; }
    nameOf[usageKey(it)] = it.name || '(未命名)';
  });
  (config.groups || []).forEach((g) => walk(g.items));
  const rows = Object.keys(config.usage || {})
    .map((k) => [k, config.usage[k] || 0])
    .filter(([k, n]) => n > 0 && nameOf[k])
    .sort((a, b) => b[1] - a[1]);
  if (!rows.length) {
    box.textContent = '还没有记录——点开的每个快捷方式都会在这里计数。';
    return;
  }
  box.innerHTML = '';
  rows.forEach(([k, n], i) => {
    const div = document.createElement('div');
    div.className = 'usage-line';
    div.textContent = (i + 1) + '. ' + nameOf[k] + ' · ' + n + ' 次';
    box.appendChild(div);
  });
}
renderUsage();

/* ---------- 聚合文件夹（v2.4.6）----------
 * 数据形态：{ name, kind 不用, children: [item...] } —— 用 **children 数组**判定，
 * 不能用 type:'folder'（它已经是"打开目录的快捷方式"）。openItem 前 isFolder 先拦。 */
function isFolder(it) { return !!(it && Array.isArray(it.children)); }

/* ---------- 编辑模式：图标拖拽（排序 / 跨组移动 / 拖到一起聚合成文件夹） ----------
 * 交互设计：
 *   · 仅编辑模式生效；按住移动 >6px 才算拖（否则仍是"点按编辑"）；
 *   · 拖动中：本体半透明，跟随指针的是克隆幽灵（pointer-events:none，
 *     elementFromPoint 才能穿过去命中底下的卡片）；
 *   · 松手落点：压在另一张卡片**中心区**（距中心 < 42% 边长）→ 聚合成文件夹
 *     （目标已是文件夹则并入）；压在卡片边缘 → 排到它前/后；跨组也支持；
 *   · 触摸与鼠标同一套 Pointer Events；touch-action:none 交给 CSS。
 */
let itemDragSuppressed = false;   // 拖拽结束后吞掉紧跟的 click（否则误开编辑弹窗）
let itemDrag = null;              // { gi, ii, pointerId, ghost, fromX, fromY, started }

groupsEl.addEventListener('pointerdown', (e) => {
  if (!editMode || itemDrag) return;
  if (layoutMode() === 'free') return;   // 自由布局的拖动交给 freeDrag 那一套
  if (e.button !== undefined && e.button !== 0) return;
  const card = e.target.closest ? e.target.closest('.item') : null;
  if (!card || card.classList.contains('add-card')) return;
  if (e.target.closest('.del-btn')) return;              // 删除按钮照常点
  if (e.target.closest('.item-grip')) return;            // v2.6.8：缩放手柄走 gridResize 那套
  itemDrag = {
    gi: +card.dataset.gi, ii: +card.dataset.ii,
    pointerId: e.pointerId,
    startX: e.clientX, startY: e.clientY,
    started: false, ghost: null, home: card
  };
});

groupsEl.addEventListener('pointermove', (e) => {
  if (!itemDrag || e.pointerId !== itemDrag.pointerId) return;
  if (!itemDrag.started) {
    if (Math.abs(e.clientX - itemDrag.startX) < 6 && Math.abs(e.clientY - itemDrag.startY) < 6) return;
    startItemDrag(e);
  }
  moveItemDrag(e);
});

function endItemDrag(e, cancelled) {
  if (!itemDrag || (e.pointerId !== undefined && e.pointerId !== itemDrag.pointerId)) return;
  const d = itemDrag;
  itemDrag = null;
  if (!d.started) return;
  document.removeEventListener('pointermove', onGhostMove, true);
  if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
  if (d.home) d.home.classList.remove('drag-src');
  document.body.classList.remove('item-dragging');
  hideDropHint();
  if (cancelled) { itemDragSuppressed = false; return; }

  const hit = dropTargetAt(e.clientX, e.clientY, d);
  if (hit && hit.mode !== 'none') {
    applyItemDrop(d, hit);
    itemDragSuppressed = true;
    setTimeout(() => { itemDragSuppressed = false; }, 120);
    persist();
    render();
  } else {
    itemDragSuppressed = true;   // 没落 anywhere 有效位置也吞 click，别弹编辑
    setTimeout(() => { itemDragSuppressed = false; }, 120);
  }
}
groupsEl.addEventListener('pointerup', (e) => endItemDrag(e, false));
groupsEl.addEventListener('pointercancel', (e) => endItemDrag(e, true));

function startItemDrag(e) {
  const d = itemDrag;
  d.started = true;
  try { groupsEl.setPointerCapture(d.pointerId); } catch (err) { /* 老内核没有就算了 */ }
  const rect = d.home.getBoundingClientRect();
  const ghost = d.home.cloneNode(true);
  ghost.className = d.home.className + ' drag-ghost';
  ghost.style.width = rect.width + 'px';
  ghost.style.height = rect.height + 'px';
  ghost.style.left = (e.clientX - rect.width / 2) + 'px';
  ghost.style.top = (e.clientY - rect.height / 2) + 'px';
  document.body.appendChild(ghost);
  d.ghost = ghost;
  d.home.classList.add('drag-src');
  document.body.classList.add('item-dragging');   // 网格里其它卡片让出过渡动画
  // 捕获到 groupsEl 后 pointermove 只发给它；幽灵跟随用 document 级兜底
  document.addEventListener('pointermove', onGhostMove, true);
}

function onGhostMove(e) {
  if (itemDrag && itemDrag.ghost) {
    itemDrag.ghost.style.left = (e.clientX - itemDrag.ghost.offsetWidth / 2) + 'px';
    itemDrag.ghost.style.top = (e.clientY - itemDrag.ghost.offsetHeight / 2) + 'px';
    highlightDrop(e.clientX, e.clientY, itemDrag);
  }
}

/** 落点判定：返回 { gi, ii, mode: before|after|merge|grid-end } 或 null */
function dropTargetAt(x, y, d) {
  const under = document.elementFromPoint(x, y);
  if (!under) return null;
  const card = under.closest ? under.closest('.item') : null;
  if (card && !card.classList.contains('drag-ghost') && !card.classList.contains('add-card')) {
    const gi = +card.dataset.gi, ii = +card.dataset.ii;
    if (gi === d.gi && ii === d.ii) return null;   // 压回自己 = 取消
    const r = card.getBoundingClientRect();
    const dx = (x - r.left) / r.width - 0.5;
    const dy = (y - r.top) / r.height - 0.5;
    const fromCenter = Math.max(Math.abs(dx), Math.abs(dy));
    if (fromCenter < 0.42) return { gi, ii, mode: 'merge' };
    const before = (dx + dy) < 0;                  // 左上=前面，右下=后面
    return { gi, ii, mode: before ? 'before' : 'after' };
  }
  const grid = under.closest ? under.closest('.item-grid') : null;
  if (grid) {
    const groupEl = grid.closest('.group');
    const idx = Array.prototype.indexOf.call(groupsEl.children, groupEl);
    if (idx >= 0) return { gi: idx, mode: 'grid-end' };
  }
  return null;
}

function highlightDrop(x, y, d) {
  const hit = dropTargetAt(x, y, d);
  document.querySelectorAll('.drop-before, .drop-after, .drop-merge')
    .forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-merge'));
  if (!hit || hit.mode === 'none') { hideDropHint(); return; }
  if (hit.mode === 'grid-end') return;
  const card = groupsEl.querySelector('.item[data-gi="' + hit.gi + '"][data-ii="' + hit.ii + '"]');
  if (card) card.classList.add('drop-' + hit.mode);
}
function hideDropHint() {
  document.querySelectorAll('.drop-before, .drop-after, .drop-merge')
    .forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-merge'));
}

function applyItemDrop(d, hit) {
  const srcGroup = config.groups[d.gi];
  const moved = srcGroup.items[d.ii];
  if (!moved) return;
  if (hit.mode === 'merge') {
    const dstGroup = config.groups[hit.gi];
    const dst = dstGroup.items[hit.ii];
    if (!dst || dst === moved) return;
    if (isFolder(dst)) {
      dst.children.push(moved);            // 并入现成文件夹
      srcGroup.items.splice(d.ii, 1);      // 源卡片必须摘掉，否则会"复制"一份
      toast('已放进「' + dst.name + '」');
    } else if (isFolder(moved)) {
      // 拖文件夹压到普通卡片：整夹并入，文件夹用目标卡片的名字
      const merged = { name: dst.name, type: 'folder', target: '', children: moved.children.concat([dst]) };
      dstGroup.items.splice(hit.ii, 1, merged);
      srcGroup.items.splice(d.ii, 1);
      toast('已合并进「' + dst.name + '」');
    } else {
      // 新建文件夹：名字取两张卡片名字的共同前缀或"A+B"，取更短的语义化方案：
      const fname = moved.name + ' + ' + dst.name;
      const folder = { name: fname, type: 'folder', target: '', children: [moved, dst] };
      dstGroup.items.splice(hit.ii, 1, folder);   // dst 原位变成文件夹
      srcGroup.items.splice(d.ii, 1);
      toast('已聚合成文件夹「' + fname + '」');
    }
    // 同组内删除时索引已位移，上面 splice 顺序保证了安全：先替换 dst 再删 src。
    return;
  }
  // before / after / grid-end：先把 src 摘出来，再按目标索引插入
  srcGroup.items.splice(d.ii, 1);
  let gi = hit.gi, insertAt;
  if (hit.mode === 'grid-end') {
    insertAt = config.groups[gi].items.length;
  } else {
    let ii = hit.ii;
    // 摘出原项后，同组里目标索引要回退一格
    if (gi === d.gi && ii > d.ii) ii -= 1;
    insertAt = hit.mode === 'before' ? ii : ii + 1;
  }
  config.groups[gi].items.splice(insertAt, 0, moved);
}

/* ---------- 文件夹二级菜单 ----------
 * 复用 .ctx-menu 的玻璃观感，内容动态搭：
 *   · 标题行：文件夹名（编辑模式可直接改，回车/失焦生效）；
 *   · 每个子项一行，点按=打开（编辑模式=打开该项的编辑弹窗）；
 *   · 编辑模式另有：每行删除、解散文件夹。 */
let folderMenuEl = null;
function showFolderMenu(gi, ii) {
  closeFolderMenu();
  const g = config.groups[gi];
  const folder = g && g.items[ii];
  if (!isFolder(folder)) return;
  const menu = document.createElement('div');
  menu.className = 'ctx-menu folder-menu';
  const head = document.createElement('div');
  head.className = 'folder-head';
  const nameInput = document.createElement('input');
  nameInput.className = 'folder-name';
  nameInput.value = folder.name;
  nameInput.maxLength = 24;
  if (!editMode) nameInput.readOnly = true;
  const commitName = () => {
    const v = nameInput.value.trim();
    if (v && v !== folder.name) { folder.name = v; persist(); render(); toast('文件夹已重命名'); }
  };
  nameInput.addEventListener('change', commitName);
  nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') nameInput.blur(); });
  head.appendChild(nameInput);
  menu.appendChild(head);

  folder.children.forEach((child, ci) => {
    const row = document.createElement('button');
    row.className = 'ctx-item folder-row';
    const ric = resolveIcon(child);
    const icEl = document.createElement('span');
    icEl.className = 'ic folder-row-ic';
    if (ric.type === 'img') {
      const im = document.createElement('img');
      im.src = ric.value; im.alt = '';
      icEl.appendChild(im);
    } else if (ric.type === 'svg') {
      icEl.innerHTML = svgIcon(ric.value);
    } else {
      icEl.textContent = ric.value;
    }
    const label = document.createElement('span');
    label.className = 'ctx-label';
    label.textContent = child.name;
    row.append(icEl, label);
    if (editMode) {
      const rm = document.createElement('span');
      rm.className = 'folder-row-del';
      rm.innerHTML = svgIcon('i-x');
      rm.title = '从文件夹删除';
      rm.addEventListener('click', (ev) => {
        ev.stopPropagation();
        folder.children.splice(ci, 1);
        if (!folder.children.length) g.items.splice(ii, 1);   // 空了就连壳一起删
        persist(); render(); closeFolderMenu();
      });
      row.appendChild(rm);
    }
    row.addEventListener('click', () => {
      closeFolderMenu();
      if (editMode) {
        // 编辑模式：把子项临时借调出来编辑（folder 内索引编码成 gi/ii 不行，
        // openItemModal 只认组内索引——这里直接弹一个"查看"级编辑即可）
        openChildModal(gi, ii, ci);
        return;
      }
      openItem(child);
    });
    menu.appendChild(row);
  });

  if (editMode) {
    const sep = document.createElement('div');
    sep.className = 'ctx-sep';
    menu.appendChild(sep);
    const dissolve = document.createElement('button');
    dissolve.className = 'ctx-item';
    dissolve.innerHTML = svgIcon('i-folder') + '<span class="ctx-label">解散文件夹</span>';
    dissolve.addEventListener('click', () => {
      const restored = folder.children.slice();
      g.items.splice(ii, 1, ...restored);
      persist(); render(); closeFolderMenu();
      toast('已解散「' + folder.name + '」');
    });
    menu.appendChild(dissolve);
  }

  document.body.appendChild(menu);
  // 摆到卡片附近，防出屏
  const card = groupsEl.querySelector('.item[data-gi="' + gi + '"][data-ii="' + ii + '"]');
  const r = card ? card.getBoundingClientRect() : { left: 40, bottom: 40, width: 0 };
  menu.style.left = r.left + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - 60) + 'px';
  requestAnimationFrame(() => {
    const mr = menu.getBoundingClientRect();
    if (mr.right > window.innerWidth) menu.style.left = Math.max(4, window.innerWidth - mr.width - 6) + 'px';
  });
  folderMenuEl = menu;
  setTimeout(() => {
    const mr = menu.getBoundingClientRect();
    if (mr.right > window.innerWidth) menu.style.left = Math.max(4, window.innerWidth - mr.width - 6) + 'px';
    if (mr.bottom > window.innerHeight) menu.style.top = Math.max(4, window.innerHeight - mr.height - 6) + 'px';
  }, 0);
}
function closeFolderMenu() {
  if (folderMenuEl && folderMenuEl.parentNode) folderMenuEl.parentNode.removeChild(folderMenuEl);
  folderMenuEl = null;
}
document.addEventListener('pointerdown', (e) => {
  if (folderMenuEl && !e.target.closest('.folder-menu')) closeFolderMenu();
}, true);

/* 子项编辑：openItemModal 只认组内索引，这里给文件夹里的孩子开个通道——
 * 复用同一个弹窗，保存/删除时走 folder 分支（见 btnItemSave 的 saveItemFromModal）。 */
let childEdit = null;   // { gi, ii, ci }
function openChildModal(gi, ii, ci) {
  openItemModal(gi, null);           // 先摆好弹窗骨架（新建态）
  childEdit = { gi, ii, ci };
  const folder = config.groups[gi].items[ii];
  const it = folder.children[ci];
  $('itemModalTitle').textContent = '编辑（文件夹内）';
  $('itemName').value = it.name;
  $('itemType').value = it.type || 'app';
  $('itemTarget').value = it.target || '';
  setIconState(it.icon, it.iconChar, it.iconPath);
  iconUserPicked = !!it.iconPath;
  $('itemWebOpen').value = webOpenMode(it);
  syncTargetUI();
  $('btnItemDelete').classList.remove('hidden');
}

/* ---------- 名称排序（编辑模式菜单项） ---------- */
function sortGroupsByName(desc) {
  const coll = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true });
  config.groups.forEach((g) => {
    g.items.sort((a, b) => (desc ? -coll(a, b) : coll(a, b)));
  });
  persist();
  render();
  toast(desc ? '已按名称倒序' : '已按名称正序');
}

/* ---------- 窗口移动（鼠标 / 触摸 / 手写笔 统一支持） ----------
 * 触摸屏上不工作的根因：旧方案用 CSS -webkit-app-region: drag 把拖拽
 * 交给系统窗口管理器，但 Windows 触摸输入经常不被 app-region 命中测试
 * 捕获，手指按下后窗口纹丝不动（鼠标正常）。
 * 现在改用 Pointer Events 手动拖拽，三种输入走同一条路：
 *   1. pointerdown 记录起点并 setPointerCapture（手指滑出标题栏也不丢事件）
 *   2. pointermove 只更新坐标，rAF 合并成一帧一次 move-window
 *   3. move-window 是 fire-and-forget（send 而非 invoke），主进程直接
 *      setPosition，不等回复——避免旧版"每次 invoke 排队应答"造成的闪烁
 *   4. 拖动期间 is-moving 关掉折射滤镜（保留模糊）， resize 才全关
 *
 * ※ v1.8 修"拖动会闪"的三个真凶：
 *   ① **用 clientX 算位移会自激振荡** —— clientX 是"相对窗口左上角"的坐标，
 *      窗口一移动它本身就变了。窗口追上指针后 clientX 又回到起点值，算出的
 *      目标位置被拉回原点，下一帧再追…… 表现就是拖动时抖/闪/拖不动。
 *      → 改用 **screenX/screenY**（绝对屏幕坐标，与窗口位置无关）。
 *   ② **主进程 'move' 事件回推 bounds** —— 每次移动都会 debounce 后把
 *      getBounds() 推回来，渲染层再据此刷新壁纸偏移。拖拽中这一记回推会把
 *      正在用的位置改掉。→ 拖拽期间用 setDragging(true) 叫停回推。
 *   ③ **拖拽会拿到焦点 → 置底逻辑立刻 moveBottom()** —— 拖动过程中改 Z 序
 *      会让窗口瞬间沉到其他窗口后面。→ 同样放进 setDragging 期间暂停。
 *
 * ※ v2.2.3 修"触摸拖动会闪、鼠标拖动没事"。鼠标与触摸的差别只有五点，
 *   逐条治掉（下面注释里 ①②③④⑤ 与实现一一对应）：
 *   ① **第二根手指/掌根会把拖拽基准重置**：旧代码 pointerdown 完全不看
 *      pointerId，触屏上多一个接触点就把 dragOrigin/dragStart 重设成当前值，
 *      窗口于是在两个参照系之间来回跳 —— 这是"闪"的第一大来源。
 *      → dragPointerId 锁定主指针：已有手指按着时，新的 pointerdown 直接忽略。
 *   ② **pointercancel 让折射滤镜反复摘戴**：Windows 触摸在"窗口被程序移动"
 *      时会重做命中测试，Chromium 随之可能发 pointercancel。旧代码立刻
 *      endDrag() → is-moving 被摘掉（折射滤镜消失），下一帧又恢复；手指一动
 *      一停就来一轮 = 肉眼看到的闪。→ 改成**软结束**：取消/丢失捕获只排一个
 *      260ms 宽限定时器，期间只要还有位移就无缝续上（重新对齐基准，无跳变），
 *      到点才真正收尾。鼠标路径不变（pointerup 仍然是硬结束，不引入延迟）。
 *   ③ **亚像素抖动**：触摸采样点自带 ±1px 噪声，而主进程 setPosition 会
 *      Math.round；两边差半个像素 → 底材（壁纸快照/实时底图）每帧重采样一次，
 *      表现为细密闪烁。→ 位置按整数落位，同一整数位置不再触发重绘。
 *   ④ **偶发离群采样**：单帧突然给一个很远的坐标会让窗口瞬移再弹回。
 *      → 每帧最多前进 DRAG_MAX_STEP 像素（限制速度而不是丢弃采样，
 *      否则遇到连续大位移会卡死）。
 *   ⑤ **长按菜单插入拖动过程**：触摸"按住 550ms 再拖"很常见，旧代码在拖动
 *      期间照样会把右键/长按菜单弹出来，整屏重绘一次。→ 拖动（含宽限期）内
 *      不武装长按、不响应 contextmenu。 */
let dragging = false, dragRaf = 0;
let dragPointerId = null;      // ① 拖拽主指针（其它 pointerId 一律忽略）
let dragPointerDown = false;   // 主指针是否还按着（软结束判定用）
let dragEndTimer = 0;          // ② 软结束宽限定时器
/* v2.7.0-beta4：软结束后的"暂停态"——只停位移不结束会话，见下面 pauseDrag */
let dragPausedId = null;       // 处于暂停态的指针（null = 没在暂停）
let dragPausedUntil = 0;       // 暂停态最后可续拖的时刻（ms）
let dragResumeTimer = 0;       // 暂停态到期后真正收尾的定时器
const DRAG_RESUME_WINDOW = 900; // 暂停后仍可无缝续拖的时间窗（ms）：触屏拖一半喘气不会断
let dragSmX = null, dragSmY = null;   // ⑧ 触摸 EMA 平滑值（鼠标路径不用）
let dragStartX = 0, dragStartY = 0, dragOriginX = 0, dragOriginY = 0, lastX = 0, lastY = 0;
let dragLastAt = 0;            // 上一次有效位移的时间戳（卡死自救用）
const DRAG_CANCEL_GRACE = 260; // 取消后仍可无缝续拖的时间窗（ms）
const DRAG_MAX_STEP = 240;     // 单帧最大可信位移（px）
const DRAG_SETTLE = 200;       // ⑥ 手势收尾延迟（ms），见下面 beginMoveSession
/* ⑨ 触摸坐标滤波参数（v2.6.2 重做"跟手度"）
 * v2.6.0 用固定 EMA α=0.45 压噪声，噪声是压住了，但**滞后**也上来了：
 * 匀速拖动时平滑值落后真实手指 (1-α)/α ≈ 1.2 个事件位移，而红外框事件率远高于
 * 帧率，实测就是用户说的"拖的时候慢、不太跟手"。
 * 现在改成**自适应**滤波：小位移（< DRAG_DEADBAND）当噪声直接吃掉不输出；
 * 位移越大系数越接近 1，超过 DRAG_FULL_AT 就 1:1 直通 —— 快拖零滞后、
 * 慢放不抖，两头都占住。鼠标路径完全不走这里。 */
const DRAG_DEADBAND = 1.2;     // 死区（px）：小于它视为采样噪声
const DRAG_FULL_AT = 14;       // 单次事件位移达到它 → 系数给满（1:1 跟手）
const titlebar = $('titlebar');

/* ---------- 拖拽会话（v2.5.4）：一次手势只开关一次"降载" ----------
 * 触摸序列里常夹 pointercancel / lostpointercapture —— 窗口每帧被程序移动，
 * Chromium 会重新做命中测试，于是同一个手势中途被判成"结束"。本机
 * ~/.desktop-widget/drag-diag.log 每一行都是 toggles=4（正常一次拖动是 2），
 * 说明每次触摸拖动至少假结束过一次。每一次假结束都带来三件事：
 *   ① 折射滤镜摘了又戴（body.is-moving 被摘）→ 肉眼看到的就是"闪"；
 *   ② 主进程立刻 moveBottom() 改一次 Z 序 → 窗口瞬间沉到别的窗口后面再回来；
 *   ③ 300ms 后回推一次 bounds → 位置被旧值拉一把。
 * → 引用计数 + 延迟收尾：手势中间的抖动不再产生任何开关，真正松手后
 *   DRAG_SETTLE 毫秒才落地。鼠标那条路本来就不抖，加了延迟也感觉不出来。 */
let dragSession = 0;           // 活跃手势数（拖动 + 缩放都算）
let dragSettleTimer = 0;
function beginMoveSession(cls) {
  if (dragSettleTimer) { clearTimeout(dragSettleTimer); dragSettleTimer = 0; }  // 收尾被撤销
  dragSession++;
  document.body.classList.add('is-moving');
  if (cls) document.body.classList.add(cls);
  if (dragSession === 1 && typeof API.setDragging === 'function') API.setDragging(true);
}
function endMoveSession(done) {
  if (dragSession > 0) dragSession--;
  if (dragSession > 0) return;        // 另一只手还在拖/缩放
  if (dragSettleTimer) clearTimeout(dragSettleTimer);
  dragSettleTimer = setTimeout(() => {
    dragSettleTimer = 0;
    document.body.classList.remove('is-moving', 'is-resizing');
    if (typeof API.setDragging === 'function') API.setDragging(false);
    if (typeof done === 'function') done();
  }, DRAG_SETTLE);
}

/* ---------- 触摸坐标一阶滤波（v2.6.2） ----------
 * 输入 raw = 本次事件的屏幕坐标，prev = 上一次滤波后的值；返回新的滤波值。
 * 规则（三段）：
 *   |d| < 死区        → 原样返回 prev（这一下是采样噪声，窗口不动 = 不抖）
 *   死区 ≤ |d| < 满速 → 系数从 0.6 线性升到 1（越动越快，越像手指）
 *   |d| ≥ 满速        → 系数 1，直接落在 raw 上（快拖零滞后）
 * 这样"慢放"仍然是平滑的（红外框噪声全在死区里），"快拖"则完全不掉队。
 * 拖动与缩放共用同一个函数，两处手感才一致。 */
function touchFollow(raw, prev) {
  if (prev == null || !Number.isFinite(prev)) return raw;
  const d = raw - prev;
  const ad = Math.abs(d);
  if (ad < DRAG_DEADBAND) return prev;
  const a = ad >= DRAG_FULL_AT ? 1 : 0.6 + (ad / DRAG_FULL_AT) * 0.4;
  return prev + d * a;
}

function applyMove() {
  dragRaf = 0;
  if (!dragging) return;
  // ③ 整数落位：与主进程 setPosition 的 round 对齐，避免底材每帧重采样
  const tx = Math.round(dragOriginX + (lastX - dragStartX));
  const ty = Math.round(dragOriginY + (lastY - dragStartY));
  let nx = tx, ny = ty;
  // ④ 限速：坏采样最多让窗口每帧走 DRAG_MAX_STEP，且不会卡死（下一帧继续逼近）
  const dx = tx - bounds.x, dy = ty - bounds.y;
  if (Math.abs(dx) > DRAG_MAX_STEP) nx = bounds.x + Math.sign(dx) * DRAG_MAX_STEP;
  if (Math.abs(dy) > DRAG_MAX_STEP) ny = bounds.y + Math.sign(dy) * DRAG_MAX_STEP;
  if (nx === bounds.x && ny === bounds.y) return;   // 抖动不到 1px：这一帧不必动
  bounds.x = nx;
  bounds.y = ny;
  if (typeof API.moveWindow === 'function') {
    API.moveWindow(nx, ny);
  } else {
    API.setBounds(bounds);   // 浏览器预览模式
  }
  // 底材跟着窗口走：壁纸快照的位置按屏幕坐标重算，否则拖动期间会"拖着画面跑"，
  // 松手校正的那一刻还会再闪一下。这一步只是改一个 background-position，很便宜。
  repositionWallpaper();
}

titlebar.addEventListener('pointerdown', (e) => {
  if (e.target.closest('input, button, select')) return;
  if (titleInput.classList.contains('editable')) return;
  if (config && config.locked) return;
  // ① 已经有一根手指在拖 → 忽略新的接触点（掌根/第二指不再重置基准）
  if (dragPointerDown) {
    // 卡死自救：万一旧指针的 pointerup 被系统吞掉（触摸序列异常），
    // 静止 1.5s 后又来新的按下 → 认定上一轮已是脏状态，直接重启拖拽。
    if (Date.now() - dragLastAt < 1500) return;
    endDrag();
  }
  /* v2.7.0-beta4：上一轮还在"暂停态"（软结束只是停了位移）→ 这边直接接管，
   * 会话不重开，setDragging 也就不会多开合一次。 */
  if (dragPausedId) {
    if (dragResumeTimer) { clearTimeout(dragResumeTimer); dragResumeTimer = 0; }
    dragPausedId = null;
  }
  if (dragEndTimer) { clearTimeout(dragEndTimer); dragEndTimer = 0; }
  dragging = true;
  dragPointerId = e.pointerId;
  dragPointerDown = true;
  dragSmX = dragSmY = null;      // ⑧ 平滑基准重新播种（首帧直接取采样，无跳变）
  dragLastAt = Date.now();
  // 屏幕坐标：不随窗口自身位移而变，拖拽才能真正"指哪走哪"
  dragStartX = lastX = e.screenX;
  dragStartY = lastY = e.screenY;
  // 基准取"窗口当前实际位置"：无论是新开始还是取消后续上，都不会产生跳变
  dragOriginX = bounds.x;
  dragOriginY = bounds.y;
  cancelLp();                    // ⑤ 拖动期间不弹长按菜单
  if (dragSession <= 0) beginMoveSession(null);   // ⑥ 会话式降载：不再每按一次就摘/戴滤镜（暂停态接管不重复计数）
  try { titlebar.setPointerCapture(e.pointerId); } catch (_) {}
});
/* ⑧+⑦ 拖拽移动（v2.6.0 触摸热修；v2.6.2 重做滤波解决"不跟手"）：
 *   ⑧ 触摸/触控笔坐标走**自适应滤波**（touchFollow）——教室大屏的红外触摸框
 *      ±1~3px 噪声原样喂给 setPosition，窗口就跟着手指高频抖；但 v2.6.0 的
 *      固定 α=0.45 又把快速拖动拖出 1~2 个事件位移的滞后，用户反馈"慢、不跟手"。
 *      现在小位移进死区、大位移系数给满，滤波与跟手不再互斥（鼠标不做处理）。
 *   ⑦ 事件同时挂 document 捕获段。drag-diag.log 证明这台机器上触摸拖动必夹
 *      pointercancel/lostpointercapture（toggles=4）——捕获一丢，后续 pointermove
 *      就派给"手指底下当时命中的元素"（窗口每帧都在动，命中的元素每帧都在换），
 *      只挂 titlebar 就收不到，表现是"拖一下断一下"的抖。捕获段 + pointerId
 *      过滤让软结束的宽限期真正能续上；与 titlebar 上的旧监听靠 dragging/pointerId
 *      判重，不会重复处理。 */
const endDrag = () => {
  if (!dragging && !dragPausedId) return;
  dragging = false;
  dragPointerId = null;
  dragPointerDown = false;
  dragPausedId = null;
  if (dragEndTimer) { clearTimeout(dragEndTimer); dragEndTimer = 0; }
  if (dragResumeTimer) { clearTimeout(dragResumeTimer); dragResumeTimer = 0; }
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  endMoveSession(() => persist());   // ⑥ 延迟收尾：假结束不再引发滤镜/ Z 序抖动
};
/* ② 软结束：cancel / 丢失捕获可能只是系统重做命中测试造成的一过性事件，
 *    先按住不动，宽限期内有新的位移就继续拖，到点才真收尾（避免滤镜反复摘戴）。
 * 【v2.7.0-beta4】到点后改成 pauseDrag（只暂停位移、不结束会话）：
 *   手指其实还在屏上，旧版这里直接 endDrag → is-moving 被摘、setDragging(false) 发出去，
 *   下一帧手指一动又得重新 pointerdown 起一轮；一次手势就是两轮开合
 *   （drag-diag.log 里 toggles=4 的来源），滤镜摘了又戴 = 用户说的"触摸拖动会闪"。 */
const softEndDrag = () => {
  if (!dragging) return;
  dragPointerDown = false;
  if (dragEndTimer) clearTimeout(dragEndTimer);
  dragEndTimer = setTimeout(() => { dragEndTimer = 0; pauseDrag(); }, DRAG_CANCEL_GRACE);
};
const pauseDrag = () => {
  if (!dragging) return;
  dragging = false;
  dragPausedId = dragPointerId;
  dragPausedUntil = Date.now() + DRAG_RESUME_WINDOW;
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  if (dragResumeTimer) clearTimeout(dragResumeTimer);
  dragResumeTimer = setTimeout(() => { dragResumeTimer = 0; endDrag(); }, DRAG_RESUME_WINDOW);
};
const resumeDrag = (e) => {
  if (dragResumeTimer) { clearTimeout(dragResumeTimer); dragResumeTimer = 0; }
  if (dragEndTimer) { clearTimeout(dragEndTimer); dragEndTimer = 0; }
  dragPausedId = null;
  dragging = true;
  dragPointerId = e.pointerId;
  dragPointerDown = true;
  dragSmX = dragSmY = null;
  dragLastAt = Date.now();
  /* 基准重新对齐到"此刻的窗口位置 + 此刻的手指位置"：续上的第一帧位移为 0，不跳 */
  dragStartX = lastX = e.screenX;
  dragStartY = lastY = e.screenY;
  dragOriginX = bounds.x;
  dragOriginY = bounds.y;
  try { titlebar.setPointerCapture(e.pointerId); } catch (_) {}
};
const onDragMove = (e) => {
  if (!dragging) {
    /* 暂停态续拖：同一根手指、还在续拖窗内又来指针 → 就地续上，不再要求抬手重按 */
    if (!dragPausedId || e.pointerId !== dragPausedId) return;
    /* 悬停（鼠标/笔没按下，buttons=0）不算，别把暂停的拖拽误续上 */
    if (!e.buttons) return;
    if (Date.now() > dragPausedUntil) return;
    resumeDrag(e);
    return;
  }
  if (e.pointerId !== dragPointerId) return;
  // 鼠标的悬停移动（未按左键）不算拖拽，别把已结束的拖拽续上
  if (e.pointerType === 'mouse' && e.buttons === 0) return;
  if (dragEndTimer) {            // ② 宽限期内又来了位移 → 无缝续上，不摘滤镜
    clearTimeout(dragEndTimer); dragEndTimer = 0; dragPointerDown = true;
  }
  if (e.pointerType === 'mouse') {
    lastX = e.screenX; lastY = e.screenY;
  } else {
    /* ⑨ 自适应滤波（v2.6.2）：慢放滤噪、快拖 1:1。
     * v2.6.0 的固定 α=0.45 是"跟手度不够"的元凶（滞后约 1.2 个事件位移）。 */
    dragSmX = touchFollow(e.screenX, dragSmX);
    dragSmY = touchFollow(e.screenY, dragSmY);
    lastX = dragSmX; lastY = dragSmY;
  }
  dragLastAt = Date.now();
  if (!dragRaf) dragRaf = requestAnimationFrame(applyMove);  // 一帧最多一次
};
const onDragUp = (e) => {
  /* 暂停态也算这个手势还在：真松手的 pointerup 一样要把会话收干净 */
  const pid = dragging ? dragPointerId : dragPausedId;
  if (!pid || e.pointerId !== pid) return;
  endDrag();
};
const onDragCancel = (e) => {
  const pid = dragging ? dragPointerId : dragPausedId;
  if (!pid || e.pointerId !== pid) return;
  if (dragging) softEndDrag();
};
titlebar.addEventListener('pointermove', onDragMove);
document.addEventListener('pointermove', onDragMove, true);
// ②-① 事件只认主指针：别的 pointerId 的 up/cancel 不能打断正在进行的拖拽
titlebar.addEventListener('pointerup', onDragUp);
titlebar.addEventListener('pointercancel', onDragCancel);
titlebar.addEventListener('lostpointercapture', (e) => {
  const pid = dragging ? dragPointerId : dragPausedId;
  if (e.pointerId !== undefined && e.pointerId !== pid) return;
  softEndDrag();
});
/* 捕获丢失后 up/cancel 也会派到别的元素上：document 捕获段兜底，
 * 真正松手的那一刻必须立刻 endDrag，不能干等 260ms 宽限期。 */
document.addEventListener('pointerup', onDragUp, true);
document.addEventListener('pointercancel', onDragCancel, true);

/* ---------- 缩放 ----------
 * 同理用 rAF 合并：pointermove 每秒可达上百次，逐次 IPC 会让尺寸在
 * 排队消息间抖动。合并成每帧一次后拖动边缘就是连续的。 */
let resizing = false, rsRaf = 0;
let rsPointerId = null, rsPointerDown = false, rsEndTimer = 0;
let rsSmX = null, rsSmY = null;   // ⑧ 与拖动同款的触摸平滑
let rsStartX = 0, rsStartY = 0, rsW = 0, rsH = 0, rsLastX = 0, rsLastY = 0;
const resizeHandle = $('resizeHandle');

const applyResize = () => {
  rsRaf = 0;
  if (!resizing) return;
  // 整数落位：尺寸同样不要小数，避免每帧重排 + 重新光栅化
  const w = Math.max(MIN_W, Math.round(rsW + (rsLastX - rsStartX)));
  const h = Math.max(MIN_H, Math.round(rsH + (rsLastY - rsStartY)));
  if (w === bounds.width && h === bounds.height) return;
  bounds.width = w;
  bounds.height = h;
  API.setBounds(bounds);
};

resizeHandle.addEventListener('pointerdown', (e) => {
  if (config && config.locked) return;
  e.stopPropagation();
  if (rsPointerDown) return;          // 同一根手指之外的第二触点忽略（同拖动①）
  if (rsEndTimer) { clearTimeout(rsEndTimer); rsEndTimer = 0; }
  resizing = true;
  rsPointerId = e.pointerId;
  rsPointerDown = true;
  rsSmX = rsSmY = null;               // ⑧ 平滑基准重新播种
  // 同理用屏幕坐标：与主窗口几何无关，不会形成反馈回路
  rsStartX = rsLastX = e.screenX;
  rsStartY = rsLastY = e.screenY;
  rsW = bounds.width;
  rsH = bounds.height;
  cancelLp();                          // 缩放期间不弹长按菜单
  /* is-resizing 会把毛玻璃整个摘掉（缩放会重算图层，代价远高于平移），
   * is-moving 只摘折射滤镜。两个 class 分开，观感才不会"一按就掉画质"。 */
  beginMoveSession('is-resizing');     // ⑥ 与拖动共用同一个会话
  try { resizeHandle.setPointerCapture(e.pointerId); } catch (_) {}
});
/* ⑦+⑧ 与拖动同款：document 捕获段兜底 + 触摸坐标 EMA 平滑（缩放手势同样
 * 会被 pointercancel 打断、红外框同样会抖） */
const onRsMove = (e) => {
  if (!resizing || e.pointerId !== rsPointerId) return;
  if (e.pointerType === 'mouse' && e.buttons === 0) return;
  if (rsEndTimer) { clearTimeout(rsEndTimer); rsEndTimer = 0; rsPointerDown = true; }
  if (e.pointerType === 'mouse') {
    rsLastX = e.screenX; rsLastY = e.screenY;
  } else {
    rsSmX = touchFollow(e.screenX, rsSmX);
    rsSmY = touchFollow(e.screenY, rsSmY);
    rsLastX = rsSmX; rsLastY = rsSmY;
  }
  if (!rsRaf) rsRaf = requestAnimationFrame(applyResize);
};
resizeHandle.addEventListener('pointermove', onRsMove);
document.addEventListener('pointermove', onRsMove, true);
const endResize = () => {
  if (!resizing) return;
  resizing = false;
  rsPointerId = null;
  rsPointerDown = false;
  if (rsEndTimer) { clearTimeout(rsEndTimer); rsEndTimer = 0; }
  if (rsRaf) { cancelAnimationFrame(rsRaf); rsRaf = 0; }
  /* ⑥ 延迟收尾：refreshWallpaper/refreshRealtimeBounds 也一起延后，
   *   免得手势中途那次"假结束"先按新几何重画一遍底材。 */
  endMoveSession(() => {
    refreshWallpaper();        // 尺寸变了：壁纸相对偏移要重算
    refreshRealtimeBounds();   // canvas 后备分辨率跟着窗口尺寸变，必须重画
  });
  persist();
};
/* 与拖动同样的软结束：缩放中的一过性 cancel 不该让毛玻璃闪一下又回来 */
const softEndResize = () => {
  if (!resizing) return;
  rsPointerDown = false;
  if (rsEndTimer) clearTimeout(rsEndTimer);
  rsEndTimer = setTimeout(() => { rsEndTimer = 0; endResize(); }, DRAG_CANCEL_GRACE);
};
resizeHandle.addEventListener('pointerup', (e) => {
  if (e.pointerId !== rsPointerId) return;
  endResize();
});
resizeHandle.addEventListener('pointercancel', (e) => {
  if (e.pointerId !== rsPointerId) return;
  softEndResize();
});
resizeHandle.addEventListener('lostpointercapture', (e) => {
  if (e.pointerId !== undefined && e.pointerId !== rsPointerId) return;
  softEndResize();
});
document.addEventListener('pointerup', (e) => {
  if (!resizing || e.pointerId !== rsPointerId) return;
  endResize();
}, true);
document.addEventListener('pointercancel', (e) => {
  if (!resizing || e.pointerId !== rsPointerId) return;
  softEndResize();
}, true);

/* ---------- 同步主进程回推的真实窗口位置 ----------
 * 原生拖拽由系统完成，渲染层拿不到新坐标。若不同步，下次保存配置时
 * 渲染层会用过期 bounds 把窗口"拽回"旧位置。 */
if (typeof API.onBoundsChanged === 'function') {
  API.onBoundsChanged((b) => {
    if (!b || !config) return;
    bounds.x = b.x; bounds.y = b.y;
    bounds.width = b.width; bounds.height = b.height;
    config.x = b.x; config.y = b.y;
    config.width = b.width; config.height = b.height;
    refreshWallpaper();   // 窗口挪了：壁纸相对偏移要跟着重算，否则会"跟着窗口飘"
    refreshRealtimeBounds();   // 实时底材：立刻补一帧，并按需刷新显示器几何
  });
}

/* ---------- 鼠标光感：sheen 光斑跟随 ----------
 * 光斑只跟"鼠标"（pointerType=mouse），触摸不产生——触摸拖动窗口时
 * 屏幕上不该出现光点，也避免触摸设备资源浪费。
 * 位置写入 transform（合成器移动），rAF 一帧最多更新一次。 */
const sheen = $('sheen');
if (sheen) {
  let sheenRaf = 0;
  const SHEEN_R = 170;   // 与 CSS .sheen 的 340px/2 一致
  widget.addEventListener('pointermove', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const x = e.clientX, y = e.clientY;
    const hit = e.target && e.target.closest ? e.target.closest('.item') : null;
    if (!sheenRaf) {
      sheenRaf = requestAnimationFrame(() => {
        sheenRaf = 0;
        const r = widget.getBoundingClientRect();
        sheen.style.transform =
          'translate3d(' + Math.round(x - r.left - SHEEN_R) + 'px,' +
          Math.round(y - r.top - SHEEN_R) + 'px,0)';
        // 液态玻璃边光环：角度与亮度跟随鼠标（角度在 JS 算好再写，
        // CSS 的 calc(135deg + -0.5 * 28deg) 符号解析不合法，不能写进样式表）
        const nx = Math.max(-1, Math.min(1, ((x - r.left) / Math.max(1, r.width)) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, ((y - r.top) / Math.max(1, r.height)) * 2 - 1));
        widget.style.setProperty('--lg-angle', (135 + nx * 30).toFixed(1) + 'deg');
        widget.style.setProperty('--lg-glow', Math.min(1, Math.hypot(nx, ny)).toFixed(3));
        // Reveal/光感高光：光点跟着鼠标在卡片里的相对位置走。
        // fluent（Reveal 光斑）、miuix（指针柔光）、harmony（沉浸光感光带）都读它。
        if (hit) {
          const rr = hit.getBoundingClientRect();
          hit.style.setProperty('--rv-x', (((x - rr.left) / Math.max(1, rr.width)) * 100).toFixed(1) + '%');
          hit.style.setProperty('--rv-y', (((y - rr.top) / Math.max(1, rr.height)) * 100).toFixed(1) + '%');
        }
      });
    }
    document.body.classList.add('glow');
  });
  const dimSheen = () => document.body.classList.remove('glow');
  widget.addEventListener('pointerleave', dimSheen);
  window.addEventListener('blur', dimSheen);   // 窗口失焦时熄灭，避免光斑悬停残留
}

/* ---------- 液态玻璃折射（liquid-glass-react standard 模式） ----------
 * 方向场来自预烘焙的置换贴图（renderer/lg-displacement-map.js，256×256 JPEG），
 * 由 SVG 滤镜里的 feImage 载入 —— 与参考实现 src/index.tsx 的 GlassFilter 一致。
 *
 * 之前这里写的注释"Chromium 不渲染 feImage，贴图那条路是死的"是**错的**，
 * 已用 A/B 截图证伪：开/关滤镜两张图在玻璃中心区均值差 0.00 / 0% 像素变化，
 * 上边带 102 / 72%，左边带 168 / 95%，玻璃外 0.03 / 0%。若 feImage 真的是空操作，
 * feDisplacementMap 会退化成整块平移 35px，中心不可能纹丝不动。
 *
 * 真正让折射一直看不见的是另一件事：url() 写进了 backdrop-filter。Chromium 不认
 * backdrop-filter 里的 url()，一个不合法的函数会让**整条声明作废**，于是 blur 和
 * 折射一起没了（剩下的模糊来自别处，看起来像"只有模糊没有折射"）。
 * 正确写法见 style.css：backdrop-filter 只管 blur/saturate，filter 单独写
 * url(#liquidGlass)，两个属性挂同一个空的 .glass-warp 层。
 *
 * 所以这里的探测也必须跟着改成 filter，不能再探 backdrop-filter。 */
/* ---------- 位移贴图按窗口比例重建：做过 A/B，结论是**不需要** ----------
 * 曾经的假设：预烘焙贴图固定 256x256，feImage 用 slice（等比铺满 + 裁切）在宽扁
 * 窗口上会把上下边缘的位移场裁掉，"只有左右在折射"。
 * 2026-10 A/B 实测（_rt/_refrac/probe_aspect_*.html，宽扁 592x192）：这张贴图的位移场
 * 本身就延伸到中心 —— 中心 60x60 区有 12.9% 像素在动，上下边缘带 57.0~57.6%，
 * 与把铺满方式换成 none（拉伸，58.5~58.9%）几乎一致。也就是说裁掉的那条中央带里
 * 本来就有垂直位移，"宽扁丢上下折射"根本不存在。
 * 运行时按尺寸生成位移贴图（复刻上游 shader 模式的 SDF 场）也试过：它中心严格为 0，
 * 那是另一套审美，会明显改变现有观感，属于"为修不存在的 bug 换掉滤镜风格"，已弃。
 * 结论：位移贴图保持预烘焙那张 + slice，别动。 */
function enableLiquidGlass() {
  try {
    if (!document.getElementById('liquidGlass')) return;
    // 把贴图 dataURL 填进 feImage 的 href。HTML 里留空是刻意的：
    // 内联 6KB base64 会让 index.html 难以 diff，且 JS 侧还能顺手判空兜底。
    const map = document.getElementById('lgMap');
    if (!map) return;
    const url = window.LG_DISPLACEMENT_MAP;
    if (!url) return;                       // 贴图没加载 → 保持普通毛玻璃
    map.setAttribute('href', url);
    // 同时写 xlink:href：老一点的 SVG 解析路径只认这个
    map.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url);
    // 滑块珠的克隆滤镜（#liquidThumb）用自己的圆形珠贴图（见 makeBeadMap）。
    // ※ 不要在这里兜底填主贴图：主贴图的 alpha 是它自己的圆角矩形，罩在 26px
    //   珠子上还是方形（v2.3.1 二分定案）。珠贴图没生成就让 href 留空。 */
    if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return;
    if (!CSS.supports('filter', 'url(#liquidGlass)')) return;
    document.body.classList.add('lg-ready');
  } catch (e) { /* 探测失败就维持普通玻璃观感 */ }
}

/* ---------- liquid glass 主题：按元素尺寸现算透镜位移场（v2.6.5） ----------
 * 为什么必须"现算"：这张场是**边框环带**场，环带宽度是恒定像素值（lg2-lens 的
 * BAND=22px），中心严格零位移。如果像旧贴图那样预烘焙一张 256×256 然后靠
 * preserveAspectRatio 拉伸，22px 的环带在 900px 宽的窗口上会被拉成 77px，
 * 在 60px 高的窄条上会被压成 1.5px —— 同一个滤镜在两种尺寸下判若两人。
 * 所以按当前窗口的实际 CSS 像素生成一张长宽比一致的贴图，滤镜里用
 * preserveAspectRatio="none" 铺满，环带处处都是 22px。
 *
 * 代价是一次 480×N 的 SDF 计算 + 一次 canvas PNG 编码，几十毫秒级；只在
 * "切到该主题 / 窗口尺寸变了 / 圆角变了"时跑，且 120ms 节流，拖动缩放不会卡。
 * 与旧主题的关系：旧 #liquidGlass 那条链一个字节都不动，glass 主题照旧。 */
let lensTimer = 0;
let lensKey = '';

function paintLensMap() {
  lensTimer = 0;
  if (currentTheme !== 'liquidglass') return;
  const warp = document.getElementById('glassWarp');
  const img = document.getElementById('lg2Map');
  const lens = window.LG2_LENS;
  if (!warp || !img || !lens) return;
  const w = Math.round(warp.clientWidth);
  const h = Math.round(warp.clientHeight);
  if (w < 8 || h < 8) return;
  /* 圆角跟着主题走（config.cornerRadius 为 null 时由 CSS --radius 决定），
   * 所以要读真实计算值，不能写死。 */
  let radius = 0;
  try {
    radius = parseFloat(getComputedStyle(warp).borderTopLeftRadius) || 0;
  } catch (e) { radius = 0; }
  const key = w + 'x' + h + '@' + radius;
  if (key === lensKey) return;            /* 尺寸圆角都没变，不必重画 */
  let url = '';
  try {
    url = lens.toDataURL(lens.field(w, h, radius));
  } catch (e) { url = ''; }
  if (!url) { document.body.classList.remove('lg2-ready'); return; }
  img.setAttribute('href', url);
  img.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url);
  lensKey = key;
  /* 与旧主题同一个约定：滤镜确认可用才挂（filter:url() 指向不存在/为空的滤镜
   * 会让整个元素不渲染，宁可退回普通磨砂玻璃）。 */
  document.body.classList.add('lg2-ready');
}

/** 节流版：切主题、改尺寸、改圆角都调它。 */
function refreshLensMap() {
  if (lensTimer) clearTimeout(lensTimer);
  lensTimer = setTimeout(paintLensMap, 120);
}

/* 尺寸变化（拖右下角改大小、远程从手表改、快捷键）都要重算：
 * resize 事件在窗口 bounds 变化后触发，这里只排队不重活。 */
window.addEventListener('resize', () => {
  if (currentTheme === 'liquidglass') {
    lensKey = '';                 /* 尺寸必然变了，让 key 失效 */
    refreshLensMap();
  }
});

/* ---------- 折射基底：把桌面壁纸按屏幕坐标画进 #envLayer ----------
 * 为什么需要：mica 是 DWM 在窗口外画的位图层，Chromium 的 backdrop-filter
 * 看不到它；而 .glass-warp 的 backdrop 又被 isolation 限制在 widget 内部。
 * 结果就是"滤镜挂上了、参数也对，但对着空白合成，什么都看不见"。
 *
 * 所以把壁纸按屏幕坐标在 widget 内再画一遍当基底：位置对齐后，玻璃里折射的
 * 内容与真实桌面完全一致。另外它必须有"结构"（边界/细节）——实测同一套滤镜
 * 作用在缓变渐变上像素差为 0，作用在有结构的图案上是 5.1，因为位移 ±70px
 * 对缓变场的采样值几乎不变。壁纸天生带结构，正是最好的基底。
 *
 * 取不到壁纸（纯色桌面 / 非 Windows / 读注册表失败）时静默保留内置渐变。 */
let wallInfo = null;

function applyWallpaper(info) {
  const env = document.getElementById('envLayer');
  if (!env || !info || !info.url) return false;
  wallInfo = info;
  applyPalette(info.palette);   // MD3：配色跟着这张壁纸走
  describePalette(info.palette);
  // v2.4.0：主进程顺手把"自定义背景图"也带回来了（url/luminance），同步过来，
  // 这样启动、换壁纸、改配置三条路径都只有这一个数据源。
  if (info.bg && info.bg.url) {
    if (!bgInfo || bgInfo.url !== info.bg.url) {
      bgInfo = info.bg;
      applyCustomBackground();
      refreshBgInfo();
    }
  } else if (config.background && !config.background.enabled) {
    bgInfo = null;
  }
  // 底材是自定义图时：壁纸只用来兜底配色，**不画**（画了也会被它整个盖住）
  if (bgIsOn()) {
    applyCustomBackground();
    return true;
  }
  // 亮底自适应：主进程采样壁纸时顺手算的亮度。实时底材模式下会被帧亮度覆盖
  applyOverLight(info.luminance);
  env.style.backgroundImage = 'url("' + info.url + '")';
  env.style.backgroundSize = info.w + 'px ' + info.h + 'px';
  env.style.backgroundRepeat = info.tile ? 'repeat' : 'no-repeat';
  env.classList.add('has-wallpaper');
  // 优先用 ax/ay + 当前 widget 坐标换算偏移 —— info.x/y 是 IPC 那一刻的窗口位置算的，
  // 网络/异步回来时窗口可能已经挪了。仅在 mock（预览模式）下没有 ax/ay 时回退到 x/y。
  if (typeof info.ax === 'number') {
    repositionWallpaper();
  } else {
    env.style.backgroundPosition = info.x + 'px ' + info.y + 'px';
  }
  return true;
}

/* 把"壁纸相对窗口的偏移"按当前窗口位置重新写入。仅改一帧 CSS，不走 IPC、
 * 不读注册表，拖动时一帧多次也吃得消。
 *
 * 坐标空间务必用 bounds（屏幕坐标）而不是 getBoundingClientRect()：后者返回的是
 * 页面坐标（原点在窗口左上角），跟 ax/ay 的屏幕坐标差了一个窗口原点。之前用
 * getBoundingClientRect 算，窗口在屏幕 (1469,690) 时算出来是 "0 -100"，而主进程
 * 给的正确值是 "-1469 -790" —— 偏移整整差了一个窗口位置，玻璃里显示的是壁纸的
 * 另一块区域（好在壁纸处处有结构，折射仍然可见，所以肉眼没立刻发现）。 */
function repositionWallpaper() {
  const env = document.getElementById('envLayer');
  if (!env || !wallInfo || typeof wallInfo.ax !== 'number') return;
  const dx = Math.round(wallInfo.ax - bounds.x);
  const dy = Math.round(wallInfo.ay - bounds.y);
  /* v2.7.0-beta4：重定位从"逐帧写 background-position"改成"逐帧挪合成层"。
   * background-position 是绘制属性 —— 每帧都要把整张整屏尺寸的壁纸重新光栅一遍，
   * 触摸拖动时（红外框事件率远高于帧率）主线程被这条重绘顶满，窗口位移于是
   * 每一帧都落后于指针，看上去就是"拖起来发飘 + 一闪一闪"。
   * translate3d 只改合成器的图层变换，不重绘、不重排；坐标取整数，避免半像素
   * 让 GPU 再重采样一次（和 setPosition 取整同一个道理）。
   * 实时底材（body.realtime）例外：那块画布自己按屏幕坐标裁帧、而且就住在
   * env-layer 里，整层挪走会把画布一起带偏 → 那条路仍写 background-position。 */
  if (document.body.classList.contains('realtime')) {
    env.style.transform = 'none';
    env.style.backgroundPosition = dx + 'px ' + dy + 'px';
  } else {
    env.style.backgroundPosition = '0px 0px';
    env.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)';
  }
}

/* 窗口移动/缩放时把"壁纸偏移"跟着重算。
 *
 * 关键决定：用 setTimeout(0) 而不是 requestAnimationFrame 做合并节流 —— 因为
 * BrowserWindow 在 show:false 或渲染管线尚未合成时 rAF 不触发（_lgwall 这种
 * 自动化探针在主进程里跑时就被坑过一次），而我们要"无论窗口可不可见都得能跑"。
 *
 * 如果 wallInfo 已经加载（ax/ay 已存在），就跳过 IPC 直接走本地换算；只有真正
 * 缺数据时才打到主进程去读注册表 + 截屏。 */
let wallTimer = 0;
/** @param {boolean} force true = 强制回主进程重取（换壁纸时用），
 *                         false = 已有数据就本地换算偏移，不打扰主进程 */
function refreshWallpaper(force) {
  if (typeof API.getWallpaper !== 'function') return;
  if (!force && wallInfo && typeof wallInfo.ax === 'number') { repositionWallpaper(); return; }
  if (wallTimer) return;
  wallTimer = setTimeout(() => {
    wallTimer = 0;
    Promise.resolve(API.getWallpaper())
      .then((info) => { if (info) applyWallpaper(info); })
      .catch(() => { /* 取不到就保持当前基底 */ });
  }, 16);
}

/* 换壁纸同步：主进程轮询注册表 + 文件 mtime，变了就推一份新的壁纸信息过来。
 * 静态基底最怕的就是"开窗那一刻冻结"，这里补上更新通道。 */
if (typeof API.onWallpaperChanged === 'function') {
  API.onWallpaperChanged((info) => {
    if (!info) return;
    applyWallpaper(info);
  });
}

/* ---------- 实时玻璃底材：把真实桌面按屏幕坐标画进 #deskCanvas ----------
 * 静态壁纸基底解决的是"折射有东西可弯"，但解决不了"模糊不是实时的" ——
 * 壁纸快照在窗口打开那一刻就定死了，底下开着视频、拖着窗口，玻璃里都不会变。
 *
 * 真正的实时底材只能来自屏幕采集。链路：
 *   主进程 realtime-start  → 注册 getDisplayMedia 放行 + 把本窗口从采集中排除
 *                            + 回传窗口所在显示器的几何与缩放
 *   渲染进程 getDisplayMedia → <video> → 每帧 drawImage 裁出窗口矩形 → canvas
 * canvas 铺在 .env-layer 里，于是 .glass-warp 的 backdrop-filter 采样的就是
 * 真桌面像素 —— 桌面在动，玻璃里就跟着动。
 *
 * 采集拿不到（权限 / 无 device / 预览模式 / 老 Electron）时静默退回静态壁纸基底，
 * 界面与之前完全一致，不会出现"半截玻璃"。 */
const RT_FPS = 15;
const rt = { on: false, stream: null, video: null, ctx: null, info: null, raf: 0, last: 0, infoAt: 0 };

/* Chromium 的 getDisplayMedia 在部分版本/策略下要求"瞬时用户激活"。
 * 我们在启动时（没有任何手势）就调它，可能被直接拒绝 —— 那时不该就此后退。
 * 策略：失败一次就挂个一次性监听，用户第一次碰窗口再试一次；而且每次只挂一个，
 * 不会变成重试风暴。 */
let rtRetryArmed = false;
function armRealtimeRetry() {
  if (rtRetryArmed) return;
  rtRetryArmed = true;
  const once = () => {
    window.removeEventListener('pointerdown', once, true);
    window.removeEventListener('keydown', once, true);
    if (!rt.on && config && config.realtime !== false) {
      startRealtimeBackdrop().catch(() => { /* 再失败就彻底留在静态基底 */ });
    }
  };
  window.addEventListener('pointerdown', once, true);
  window.addEventListener('keydown', once, true);
}

function stopRealtimeBackdrop() {
  rt.on = false;
  if (rt.raf) { cancelAnimationFrame(rt.raf); rt.raf = 0; }
  teardownExternalRt();
  if (rt.video) { try { rt.video.pause(); } catch (e) { /* 忽略 */ } rt.video.srcObject = null; rt.video = null; }
  if (rt.stream) {
    try { rt.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 忽略 */ }
    rt.stream = null;
  }
  rt.ctx = null;
  document.body.classList.remove('realtime');
  repositionWallpaper();   // v2.7.0-beta4：退回静态壁纸时把平移量补回去（transform 归位）
  if (typeof API.stopRealtime === 'function') {
    Promise.resolve(API.stopRealtime()).catch(() => {});
  }
  updateRealtimeInfo('已关闭（静态壁纸）', 'no');
}

/* 外部帧模式（安卓 MediaProjection）的收尾：退订帧事件、丢掉解码器。
 * 原生侧的采集/前台服务由 API.stopRealtime() 负责（stopRealtimeBackdrop 统一调）。 */
function teardownExternalRt() {
  rt.external = false;
  if (rt.unsubFrame) { try { rt.unsubFrame(); } catch (e) { /* 忽略 */ } rt.unsubFrame = null; }
  if (rt.unsubEnd) { try { rt.unsubEnd(); } catch (e) { /* 忽略 */ } rt.unsubEnd = null; }
  if (rt.extImg) { rt.extImg.onload = null; rt.extImg.onerror = null; rt.extImg = null; }
}

/* 外部帧模式启动：原生（安卓 MediaProjection）推"裁好的底材帧"过来，渲染层只管
 * 解码画进 #deskCanvas —— 没有 getDisplayMedia，也没有 rAF 循环，帧到了才画。
 * 返回 {ok:false, reason:'consent'} 表示系统授权对话框还挂着：通道先接好，
 * 帧到了自动点亮，用户拒绝时原生会推 realtimeEnded，这里退回静态壁纸。 */
async function startExternalRealtime(canvas) {
  let res = null;
  try {
    res = await API.startRealtime();
  } catch (e) {
    res = null;
  }
  if (!res || (!res.ok && res.reason !== 'consent')) {
    const reason = res && res.reason;
    updateRealtimeInfo(reason === 'fullscreen' ? '全屏模式（壁纸底材）' : '不可用（静态壁纸）', 'no');
    return false;
  }
  rt.external = true;
  rt.on = true;
  rt.ctx = canvas.getContext('2d');
  const img = new Image();
  rt.extImg = img;
  img.onload = () => {
    if (!rt.on || !rt.ctx) return;
    const c = rt.ctx.canvas;
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    rt.ctx.drawImage(img, 0, 0);
    sampleRealtimeLuminance();   // 底材明暗分档跟桌面同一条链路
  };
  img.onerror = () => { /* 一帧解不了就等下一帧 */ };
  let lit = false;
  rt.unsubFrame = API.onRealtimeFrame((f) => {
    if (!rt.on || !f || !f.dataUrl) return;
    if (!lit) {
      lit = true;
      document.body.classList.add('realtime');
    repositionWallpaper();   // v2.7.0-beta4：底材换画布后壁纸层不再需要平移，这里归位
      updateRealtimeInfo('实时屏幕', 'ok');
    }
    img.src = f.dataUrl;         // 连续赋值会取消上一次解码，天然只留最新帧
  });
  if (typeof API.onRealtimeEnded === 'function') {
    rt.unsubEnd = API.onRealtimeEnded(() => stopRealtimeBackdrop());
  }
  if (!res.ok) updateRealtimeInfo('等待录屏授权…', 'no');
  return true;
}

async function startRealtimeBackdrop() {
  const canvas = document.getElementById('deskCanvas');
  if (!canvas) return false;
  if (typeof API.startRealtime !== 'function') return false;
  // ⓪ 外部帧模式（安卓 MediaProjection）：原生推裁好的帧，不走 getDisplayMedia
  if (typeof API.onRealtimeFrame === 'function') return startExternalRealtime(canvas);
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') return false;
  try {
    // ① 主进程放行采集 + 自拍排除 + 回传显示器几何
    const info = await API.startRealtime();
    if (!info) { updateRealtimeInfo('不可用（静态壁纸）', 'no'); return false; }
    rt.info = info;
    rt.infoAt = Date.now();

    // ② 拿屏幕流。frameRate 压到 15：桌面底材不需要 60fps，省电也省 GPU
    rt.stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: RT_FPS, max: 24 } },
      audio: false
    });
    const track = rt.stream.getVideoTracks()[0];
    if (!track) { stopRealtimeBackdrop(); return false; }

    rt.video = document.createElement('video');
    rt.video.muted = true;
    rt.video.playsInline = true;
    rt.video.srcObject = rt.stream;
    await rt.video.play();

    rt.ctx = canvas.getContext('2d');
    rt.on = true;
    // 采集被系统掐断（显示器拔了 / 权限回收 / 会话切换）→ 干净地退回静态底材
    track.addEventListener('ended', () => stopRealtimeBackdrop());
    document.body.classList.add('realtime');
    repositionWallpaper();   // v2.7.0-beta4：底材换画布后壁纸层不再需要平移，这里归位
    updateRealtimeInfo('实时桌面', 'ok');
    rt.raf = requestAnimationFrame(rtLoop);
    return true;
  } catch (e) {
    // 用户/系统拒绝了采集：退回静态基底，不打扰用户。
    // 顺手挂个一次性重试 —— 若是"缺用户手势"导致的拒绝，用户碰一下窗口就能起来。
    stopRealtimeBackdropQuiet();
    updateRealtimeInfo('不可用（静态壁纸）', 'no');
    armRealtimeRetry();
    return false;
  }
}

/* 采集失败时收尾但**不**再调 IPC 的 stop（没成功过，没必要解除内容保护） */
function stopRealtimeBackdropQuiet() {
  rt.on = false;
  if (rt.raf) { cancelAnimationFrame(rt.raf); rt.raf = 0; }
  teardownExternalRt();
  if (rt.video) { try { rt.video.pause(); } catch (e) { /* 忽略 */ } rt.video.srcObject = null; rt.video = null; }
  if (rt.stream) {
    try { rt.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 忽略 */ }
    rt.stream = null;
  }
  rt.ctx = null;
  document.body.classList.remove('realtime');
  repositionWallpaper();   // v2.7.0-beta4：退回静态壁纸时把平移量补回去（transform 归位）
}

/* 把视频帧里"窗口矩形"那一块裁出来铺满 canvas。
 * 坐标系：info.x/y 是显示器左上角（DIP），bounds 也是 DIP，
 * 乘 scaleFactor 换算到物理像素；canvas 后备分辨率同样取物理像素 → 1:1 不糊。 */
function drawRealtimeFrame() {
  if (!rt.on || !rt.ctx || !rt.video || !rt.info) return;
  // 自定义背景图当底材时实时采集整个让位：环境层已被 CSS 隐藏，继续逐帧解码
  // 只是白烧 GPU（15fps 的 drawImage + 亮度采样）
  if (bgIsOn()) return;
  if (rt.video.readyState < 2) return;
  const vw = rt.video.videoWidth, vh = rt.video.videoHeight;
  if (!vw || !vh) return;

  const s = rt.info.scaleFactor || 1;
  const bw = Math.max(1, Math.round(bounds.width * s));
  const bh = Math.max(1, Math.round(bounds.height * s));
  const canvas = document.getElementById('deskCanvas');
  if (!canvas) return;
  if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }

  // 浏览器可能给的是降采样后的流（4K 屏只给 1080p），用实测分辨率再校一次比例
  const kx = vw / Math.max(1, rt.info.w * s);
  const ky = vh / Math.max(1, rt.info.h * s);
  const sx = Math.max(0, Math.min(vw - 1, (bounds.x - rt.info.x) * s * kx));
  const sy = Math.max(0, Math.min(vh - 1, (bounds.y - rt.info.y) * s * ky));
  const sw = Math.max(1, Math.min(vw - sx, bounds.width * s * kx));
  const sh = Math.max(1, Math.min(vh - sy, bounds.height * s * ky));
  rt.ctx.drawImage(rt.video, sx, sy, sw, sh, 0, 0, bw, bh);
  sampleRealtimeLuminance();   // 顺手分档底材明暗（600ms 节流，见 overLight 一节）
}

function rtLoop(ts) {
  if (!rt.on) return;
  rt.raf = requestAnimationFrame(rtLoop);
  if (document.hidden) return;                 // 窗口藏在托盘：rAF 本来也不跑，双保险
  if (ts - rt.last < 1000 / RT_FPS) return;    // 15fps 足够，60fps 纯属浪费
  rt.last = ts;
  drawRealtimeFrame();
}

/* 窗口挪动/缩放后立刻补一帧，否则要等下一个节流窗口才对齐（拖动时会有"滞后感"）。
 * 顺便每 800ms 重新拉一次显示器几何 —— 跨屏拖动 / 改了缩放比例时要用新值。 */
let rtInfoTimer = 0;
function refreshRealtimeBounds() {
  if (!rt.on) return;
  drawRealtimeFrame();
  if (rtInfoTimer) return;
  rtInfoTimer = setTimeout(() => {
    rtInfoTimer = 0;
    if (!rt.on || typeof API.getDisplayInfo !== 'function') return;
    Promise.resolve(API.getDisplayInfo())
      .then((info) => { if (info) { rt.info = info; drawRealtimeFrame(); } })
      .catch(() => { /* 拉不到就继续用旧值 */ });
  }, 800);
}

function updateRealtimeInfo(text, cls) {
  const el = document.getElementById('realtimeInfo');
  if (!el) return;
  el.textContent = text;
  el.className = 'val blur-info ' + (cls || '');
}

/* ---------- overLight：底材偏亮时换一套玻璃参数（上游同款特性） ----------
 * 上游 liquid-glass-react 有个 overLight 分支：底材亮时折射减半、模糊加到 14px、
 * 压一层薄墨、投影加重。原因很实在 —— 浅色底上玻璃会糊成一片白，折射算得再准
 * 也被冲掉；而亮底上的柔和投影本来就看不见。
 *
 * 亮度有两个来源，按可用性取：
 *   · 静态：主进程 Monet 采样壁纸时顺手算的平均亮度（wallInfo.luminance）
 *   · 实时：每帧画进 #deskCanvas 的桌面截图，缩到 8x8 采样（比壁纸快照准：
 *           底下换了窗口、开了白底网页都会跟着变）
 * 实时模式拿得到就以它为准，拿不到就退回静态值。
 *
 * 阈值 0.62（sRGB 加权平均，不是 WCAG 对比度用的线性亮度 —— 这里只做分档）：
 * 常见深色/中间调壁纸都在 0.5 以下，只有明显亮底（浅色壁纸、白底大窗口）才触发。 */
const OVER_LIGHT_LUM = 0.62;
const DISP_BASE_SCALE = [-70, -77, -84];   // 与 index.html 三个 feDisplacementMap 一致
let overLight = false;

/* 折射强度只能改 SVG 属性，CSS 管不了 —— 亮底乘 0.5（上游 overLight 分支同款） */
function setDisplacementScale(ratio) {
  const nodes = document.querySelectorAll('#liquidGlass feDisplacementMap');
  DISP_BASE_SCALE.forEach((base, i) => {
    if (nodes[i]) nodes[i].setAttribute('scale', (base * ratio).toFixed(2));
  });
}

function applyOverLight(lum) {
  if (typeof lum !== 'number' || !isFinite(lum)) return;   // 拿不到亮度就维持现状
  const on = lum > OVER_LIGHT_LUM;
  if (on === overLight) return;
  overLight = on;
  document.body.classList.toggle('over-light', on);
  setDisplacementScale(on ? 0.5 : 1);
}

/* 实时底材亮度：600ms 一次就够（分档不需要高频），8x8 缩略的回读成本可忽略 */
const RT_LUM_INTERVAL = 600;
let rtLumAt = 0;
let lumThumb = null;
function sampleRealtimeLuminance() {
  const now = (window.performance && performance.now) ? performance.now() : Date.now();
  if (now - rtLumAt < RT_LUM_INTERVAL) return;
  rtLumAt = now;
  const src = document.getElementById('deskCanvas');
  if (!src || !src.width || !src.height) return;
  if (!lumThumb) {
    lumThumb = document.createElement('canvas');
    lumThumb.width = 8;
    lumThumb.height = 8;
  }
  const c = lumThumb.getContext('2d', { willReadFrequently: true });
  if (!c) return;
  try {
    c.drawImage(src, 0, 0, 8, 8);
    const d = c.getImageData(0, 0, 8, 8).data;
    if (!d.length) return;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    }
    applyOverLight(sum / (d.length / 4));
  } catch (e) { /* 画布被回收/跨源：保持当前分档，不打扰用户 */ }
}

/* ---------- 苹果风滑块：已填充轨道 ----------
 * Chromium 的 range 只有"轨道"和"拇指"两个伪元素，没有"已填充段" ——
 * 苹果那条"强调色一直铺到拇指"的轨道只能用背景渐变模拟：轨道背景画两段，
 * 分界点就是 --sl-fill（JS 按当前值算成百分比）。
 *
 * 用事件委托 + 一次初始化覆盖全部滑块（透明度条 / 设置面板的透明度 / 尺寸 /
 * 圆角…），所以新增控件不用回来改这里；但**代码直接写 .value 不会派发 input**，
 * 那条路径必须自己补一句 syncRangeFill()。 */
function syncRangeFill(el) {
  if (!el || el.type !== 'range') return;
  const lo = parseFloat(el.min);
  const hi = parseFloat(el.max);
  const v = parseFloat(el.value);
  const a = isFinite(lo) ? lo : 0;
  const b = isFinite(hi) ? hi : 100;
  const ratio = b > a ? (Math.min(b, Math.max(a, v)) - a) / (b - a) : 0;
  // 变量必须写在 .sl-wrap（input 的父级）上：.sl-bead 是 input 的兄弟，
  // 自定义属性沿 DOM 树继承，写在 input 上珠子拿不到。
  const host = el.closest('.sl-wrap') || el;
  host.style.setProperty('--sl-fill', (ratio * 100).toFixed(2) + '%');
  host.style.setProperty('--sl-ratio', ratio.toFixed(4));
  // ※ 元素自身的声明永远压过"从父级继承"的值（内联 > 样式表 > 继承）。
  // 初始化早于珠子注入时，syncRangeFill 会先把变量写在 input 自己的内联样式上，
  // 之后包了 .sl-wrap 再写父级就再也生效不了 —— 表现为"拖动时进度条不跟着走"。
  // 所以写父级的同时必须把元素自身的这两条清掉，让继承链生效。
  if (host !== el) {
    el.style.removeProperty('--sl-fill');
    el.style.removeProperty('--sl-ratio');
  }
}
function syncAllRangeFills() {
  document.querySelectorAll('input[type="range"]').forEach(syncRangeFill);
}
document.addEventListener('input', (e) => syncRangeFill(e.target), true);

/* ---------- 明暗模式（v2.4.0，v2.4.5 增加「跟随系统」） ----------
 * 三档：明亮 / 黑暗 / 跟随系统（系统"应用模式"一改就跟着改，含日落到日出）。
 * 对**所有**主题生效，两条腿：
 *   1) 动态配色主题（glass/md3/fluent，colorMode=auto）：让主进程用 Monet 的暗色
 *      方案重算整套角色色（SchemeTonalSpot 的 isDark=true —— 主色自动换成暗底可读
 *      的高亮度色调，这是 Material 的标准做法，不是"把浅色反相"）。
 *   2) 固定配色主题（含角色主题）：CSS 末尾的 body.dark 层压暗表面/文字/描边，
 *      强调色一律不动 —— 每套主题的个性全押在强调色上，压暗它就不是那套主题了。
 * 所以 setAppearance 只在 ① 的情况下重算配色，避免无意义的主进程往返。 */
function applyAppearance(a) {
  document.body.classList.toggle('dark', a === 'dark');
}

/** 系统当前是否暗色（'auto' 档的唯一依据，主进程 nativeTheme 给的；
 *  预览模式下恒为 false —— 没有系统设置可读） */
let systemDark = false;

/** 把一档明暗取值解析成"是否暗色"（v2.4.5）。
 *  传空 = 看当前配置，这样预览模式的取色 mock 与界面走同一套判断。 */
function resolveDarkValue(v) {
  const want = v || (config ? config.appearance : 'light');
  if (want === 'auto') return !!systemDark;
  return want === 'dark';
}

/** 当前生效的一档（'auto' 解析后的结果） */
function effectiveDark() {
  return resolveDarkValue(config && config.appearance);
}

/** 所有"该换明暗了"的路径都走这里 —— 不然总有一处会忘了先解析 'auto' */
function refreshAppearance() {
  applyAppearance(effectiveDark() ? 'dark' : 'light');
}

/** 当前生效的背景图信息 { url, path, luminance }（主进程给的 file:// URL） */
let bgInfo = null;

function setAppearance(a) {
  const next = a === 'dark' || a === 'auto' ? a : 'light';
  if (config.appearance === next) return;
  config.appearance = next;
  refreshAppearance();
  syncSettingsControls();
  persist();
  if (isDynamicTheme(currentTheme)) {
    applyPaletteChange({ appearance: next });
  }
  toast(next === 'auto'
    ? '已跟随系统（系统当前是' + (systemDark ? '黑暗' : '明亮') + '模式）'
    : next === 'dark' ? '已切换到黑暗模式' : '已切换到明亮模式');
}

/* ---------- 自定义背景图（v2.4.0） ----------
 * 用户选的图顶在壁纸之上、玻璃之下，成为 backdrop-filter 的采样源 —— 玻璃里
 * 显示（并被折射/模糊）的就是它。只存路径不复制文件（见 main.js 注释）。
 *
 * 四项调节：
 *   blur   图片模糊 0-40px（`filter: blur`）
 *   mask   白色蒙版 0-100%：同一元素上的第二层 background-image（纯白线性渐变），
 *          压亮图片当磨砂底 —— 不是盖在玻璃上，所以玻璃的折射照旧
 *   scale  缩放 100-300% ┐这两个合起来就是"裁剪"：放大后挪位置选定要显示的区域
 *   offsetX/Y 图片位置 %  ┘
 *   fit    cover/contain/tile
 * 模糊会把边缘糊成透明，所以缩放额外乘一点补偿（blur/160），肉眼看不出来。 */
function bgConfig() {
  const def = { enabled: false, path: '', blur: 0, mask: 0, scale: 100, offsetX: 50, offsetY: 50, fit: 'cover' };
  return Object.assign(def, config.background || {});
}

function bgIsOn() {
  return !!(config.background && config.background.enabled && bgInfo && bgInfo.url);
}

function applyCustomBackground() {
  const el = $('bgCustom');
  const on = bgIsOn();
  document.body.classList.toggle('bg-custom', on);
  if (!el) return on;
  if (!on) {
    el.style.backgroundImage = '';
    el.style.filter = '';
    el.style.transform = '';
    return false;
  }
  const bg = bgConfig();
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  const mask = clamp(bg.mask, 0, 100) / 100;
  const layers = [];
  if (mask > 0) {
    layers.push('linear-gradient(rgba(255, 255, 255, ' + mask.toFixed(3) + '), ' +
      'rgba(255, 255, 255, ' + mask.toFixed(3) + '))');
  }
  layers.push('url("' + bgInfo.url + '")');
  el.style.backgroundImage = layers.join(', ');
  el.style.backgroundSize = bg.fit === 'contain' ? 'contain' : (bg.fit === 'tile' ? 'auto' : 'cover');
  el.style.backgroundRepeat = bg.fit === 'tile' ? 'repeat' : 'no-repeat';
  el.style.backgroundPosition = clamp(bg.offsetX, 0, 100) + '% ' + clamp(bg.offsetY, 0, 100) + '%';
  const blur = clamp(bg.blur, 0, 40);
  el.style.filter = blur > 0 ? 'blur(' + blur + 'px)' : '';
  const zoom = clamp(bg.scale, 100, 300) / 100 * (1 + blur / 160);
  el.style.transform = zoom > 1.001 ? 'scale(' + zoom.toFixed(3) + ')' : '';
  // overLight 亮底自适应按"当前真正显示的底材"算亮度
  applyOverLight(typeof bgInfo.luminance === 'number' ? bgInfo.luminance : (wallInfo && wallInfo.luminance));
  return true;
}

/** 启动时按配置回读图片（主进程读文件 → file:// URL，与大头贴图标同一机制） */
function loadCustomBackground() {
  const bg = bgConfig();
  if (!bg.enabled || !bg.path || typeof API.loadBackground !== 'function') {
    bgInfo = null;
    applyCustomBackground();
    return Promise.resolve(false);
  }
  return Promise.resolve(API.loadBackground()).then((res) => {
    if (res && res.url) {
      bgInfo = res;
    } else {
      bgInfo = null;   // 图被移走/删了：静默回退壁纸，别弹错打断用户
    }
    applyCustomBackground();
    refreshBgInfo();
    return !!bgInfo;
  }).catch(() => { bgInfo = null; applyCustomBackground(); return false; });
}

function refreshBgInfo() {
  const info = $('bgFileInfo');
  if (!info) return;
  const bg = bgConfig();
  if (!bg.path) { info.textContent = '未选择'; return; }
  if (bgInfo && bgInfo.path) {
    const name = String(bgInfo.path).split(/[\\/]/).pop();
    info.textContent = name.length > 18 ? name.slice(0, 16) + '…' : name;
  } else {
    info.textContent = '文件不存在';
  }
}

/** 图片路径或开关变了才需要重算配色（拖动模糊/蒙版滑块不重算，省一次主进程往返） */
function refreshPaletteForBackground() {
  applyPaletteChange({ background: bgConfig() });
}

/** 把背景控件刷成当前配置（打开设置面板时调） */
function syncBgControls() {
  const bg = bgConfig();
  const on = $('setBgOn');
  if (on) on.checked = bg.enabled === true;
  const put = (id, val, labelId, text) => {
    const el = $(id);
    if (el) { el.value = val; syncRangeFill(el); }
    const lb = $(labelId);
    if (lb) lb.textContent = text;
  };
  put('setBgImgBlur', bg.blur, 'bgBlurVal', (Number(bg.blur) || 0) + 'px');
  const bgDetail = $('bgDetail');
  if (bgDetail) bgDetail.classList.toggle('is-open', !!bg.enabled);
  put('setBgMask', bg.mask, 'bgMaskVal', (Number(bg.mask) || 0) + '%');
  put('setBgScale', bg.scale, 'bgScaleVal', (Number(bg.scale) || 100) + '%');
  put('setBgX', bg.offsetX, 'bgXVal', (Number(bg.offsetX) || 0) + '%');
  put('setBgY', bg.offsetY, 'bgYVal', (Number(bg.offsetY) || 0) + '%');
  const fit = $('bgFitSelect');
  if (fit) fit.value = bg.fit || 'cover';
  refreshBgInfo();
}

/** 改背景配置的统一入口：写配置 + 重画底材 + 存盘（recompute=路径/开关变了要重算配色） */
function bgSet(patch, recompute) {
  config.background = Object.assign(bgConfig(), patch);
  applyCustomBackground();
  refreshBgInfo();
  /* v2.7.0-beta3：自定义背景关着的时候，底下那串「图片模糊 / 蒙版 / 缩放 / 位置 /
   * 填充方式」整块收起来（二级页面），别让一堆用不上的滑块占版面。 */
  const bgDetail = $('bgDetail');
  if (bgDetail) bgDetail.classList.toggle('is-open', bgConfig().enabled === true);
  persist();
  if (recompute) refreshPaletteForBackground();
}

/** 「选择图片…」：主进程弹系统对话框（Win 原生对话框只支持单选文件，见 main.js） */
function pickBgImage() {
  if (typeof API.pickBackground !== 'function') {
    toast('预览模式下无法读取本地图片');
    return Promise.resolve(null);
  }
  return Promise.resolve(API.pickBackground()).then((res) => {
    if (!res) return null;                       // 用户取消
    if (res.error) { toast(res.error); return null; }
    bgInfo = res;
    bgSet({ enabled: true, path: res.path }, true);
    toast('已应用自定义背景');
    return res;
  }).catch(() => { toast('读取图片失败'); return null; });
}

/* ---------- 液态玻璃滑块珠 ----------
 * 用户要的滑块不是系统白盘，是"液态玻璃的一坨"：左右椭圆、中间透明、按下膨胀、
 * 背后内容被真折射。但原生 ::-webkit-slider-thumb 是伪元素 —— 不是真实盒子，
 * backdrop-filter 和 filter:url() 这类要采样背后像素的效果在伪元素上拿不到
 * （没有可采的 backdrop）。_rt/_refrac/probe_bead.html 用条纹底做过对照实验：
 * 真实 div 上两样都有效。
 *
 * 所以玻璃主题下的做法是：
 *   1. 原生 thumb 隐掉（opacity:0 —— hit area 不变，键盘/拖动事件照旧走 input）
 *   2. 给每个 range 包一层 .sl-wrap，里面放一颗真实的 .sl-bead 盖在 thumb 位置
 *      （pointer-events:none，不挡操作；尺寸/形状/边缘白雾壳全在 style.css）
 *   3. 珠子 = 边缘白雾壳 + filter:url(#liquidThumb) 真折射 + 按下膨胀
 * #liquidThumb 由主滤镜 #liquidGlass 克隆而来：链条一字不改，只把三个 feDisplacementMap
 * 的 scale 从整窗量级（-70/-77/-84）等比缩到这一坨的量级（-14/-15.4/-16.8）——
 * 主滤镜的 -70 在 34x22 的元素上位移 ±35px，会直接糊成一团。
 * ※ filter 必须写字面量 url(#liquidThumb)，不能走 var(--x) 中转 —— 探针
 *   （probe_tune.html）实测 var() 中转的 filter 不生效，珠子静默退化成纯磨砂。
 * 非玻璃主题 .sl-bead 是 display:none、原生 thumb 原样，零影响。 */

/* 珠子专用的位移贴图：圆形"凸透镜"场，运行时用 canvas 生成（64x64，PNG dataURL）。
 *
 * 为什么不直接复用主贴图：主贴图的场一直延伸到中心（见 enableLiquidGlass 上方
 * 的 A/B 结论），整窗玻璃上那是"整体收缩"的手感；但几十像素的一坨上，中心位移会把
 * backdrop 里的暗部全聚到中心 —— 探针（probe_ui.html 填主贴图版）里珠子中心糊出一
 * 团脏球。玻璃珠要的是"中心透亮、只有边缘一圈弯折"。
 *
 * ※※※ alpha 通道就是形状遮罩（v2.3.1 二分定案，比"方形伪影"的旧结论更根本）※※※
 * 滤镜链里 EDGE_MASK 由贴图 alpha 离散而来（feColorMatrix 的 alpha 行 = A_in，
 * 再 feFuncA discrete 三档化），最终输出 = 位移结果 in EDGE_MASK。也就是说：
 * 滤镜输出只在贴图 alpha 非零处可见，**贴图 alpha 是什么形状，玻璃就是什么形状**。
 * 旧珠贴图 alpha 全不透明 → EDGE_MASK 全 1 → 滤镜输出铺满整个（方形的）滤镜区域，
 * Chromium 不会把它再裁回元素圆角 → 珠子渲染成方。当时误判成"元素带 background
 * 就会方"，换结构（壳/兄弟层/mask）都治标 —— 直到按贴图做 A/B（probe_ui_v3：
 * prod/bg/sib/shell 四种结构 × 新旧贴图）才定案：旧贴图全方、新贴图全圆，与结构
 * 无关。主玻璃从不发方，正是因为上游预焙贴图的 alpha 本来就是它自己的圆角矩形。
 *
 * 场的形状（v2.3.3 起是**药丸/stadium**，不再是数学椭圆）：用户反馈椭圆两端发尖
 * —— 数学椭圆在左右端点曲率最大，看上去就是两个尖角。药丸 = 中段矩形 + 两端半圆，
 * 左右端帽是标准圆弧，"左右要圆"。d = 像素到**核心线段**（(R,R)→(W-R,R)，R = 半高）
 * 的距离，r = d / R（r=1 恰好是元素药丸边界）。
 *   R = 0.5 + 0.5*band*dirx    B = 0.5 + 0.5*band*diry    （方向 = 从最近核心点指出）
 *   G = band                   A = 药丸遮罩（r>1.03 全透明，r<0.97 全不透明）
 * ※ 画布纵横比必须等于珠子实际比例（BEAD_W:BEAD_H）：feImage 用
 *   preserveAspectRatio="none"（见 ensureThumbFilter）把贴图拉伸铺满滤镜区域
 *   （= 元素盒 ×1.7，纵横比相同）—— 同比例拉伸时方向向量在屏幕上不变形，
 *   且珠缘恒在 r=1 处，与 CSS 里写的具体尺寸解耦。
 * ※ G 通道在这里是**遮罩亮度**，不是废通道：滤镜的 EDGE_MASK 是 0.3*(R+G+B) 灰度化，
 *   带符号的 R/B 在"负方向"边缘会变暗（左边缘 R→0），只靠 R+B 的话那一侧会被
 *   遮罩裁掉不折射；G=band 把四个方向的边缘都垫亮，折射才能整圈出现。
 *   这与主贴图"G≈0"的约定不同 —— 主贴图是上游的现成图，珠贴图是我们自己的场，
 *   两者的 G 语义不同，别互相套。
 * ※ 输出必须 PNG（feImage 不渲染 JPEG，v2.3.0 踩过）。失败返回 null，调用方保持
 *   feImage href 为空（珠子退化为白雾壳，形状仍对，见 ensureThumbFilter）。 */
const BEAD_W = 34;   // 珠子尺寸，与 style.css .sl-bead 的 --sl-bead-w/-h 默认值保持一致
const BEAD_H = 22;

function makeBeadMap() {
  try {
    // 画布 4 倍于珠子尺寸（136x88），纵横比与元素一致（见上方 ※ 注释）
    const W = BEAD_W * 4;
    const H = BEAD_H * 4;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    if (!ctx || typeof ctx.createImageData !== 'function') return null;
    const img = ctx.createImageData(W, H);
    const px = img.data;
    const ss = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const R = H / 2;             // 药丸端帽半径 = 半高
    const ax = R, bx = W - R;    // 核心线段两端点（y 恒为 R）
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        // 到核心线段的最近点（x 被夹在 [ax,bx]，y 就是 R）—— 药丸距离场
        const nx = Math.min(bx, Math.max(ax, x + 0.5));
        const dxp = (x + 0.5) - nx;
        const dyp = (y + 0.5) - R;
        const d = Math.hypot(dxp, dyp);
        const r = d / R;                                  // 0 = 核心，1 = 珠缘
        const band = ss(0.42, 1, Math.min(1, r));
        const inv = d > 1e-4 ? 1 / d : 0;
        const dirx = dxp * inv, diry = dyp * inv;
        const q = (y * W + x) * 4;
        px[q] = Math.round((0.5 + 0.5 * band * dirx) * 255);      // R: x 位移（带符号）
        px[q + 1] = Math.round(band * 255);                        // G: 遮罩亮度
        px[q + 2] = Math.round((0.5 + 0.5 * band * diry) * 255);   // B: y 位移（带符号）
        // A: 药丸形状遮罩 —— 滤镜输出只在药丸内可见（见上方 ※※※ 注释）。
        // 0.97~1.03 之间线性过渡是丸边的抗锯齿。
        px[q + 3] = Math.round(ss(1.03, 0.97, r) * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    return cv.toDataURL('image/png');
  } catch (e) {
    return null;
  }
}

function ensureThumbFilter() {
  const base = document.getElementById('liquidGlass');
  if (!base || document.getElementById('liquidThumb')) return;
  let clone = null;
  try { clone = base.cloneNode(true); } catch (e) { return; }
  clone.setAttribute('id', 'liquidThumb');
  // 贴图用珠子自己的圆形场（alpha = 形状遮罩，见 makeBeadMap ※※※ 注释）。
  // ※ preserveAspectRatio 必须改成 none（主滤镜是 xMidYMid slice）：珠子是 34x22 的
  //   **椭圆**，滤镜区域（170%）同样非方形；slice 等比铺满再裁切，左右铺得满、上下被裁
  //   —— 64x64 的圆形 alpha 落到非方形区域上会变成"平顶"的怪形状。none = 贴图拉伸铺满
  //   整块区域，于是"归一化空间里的圆"正好落成屏幕上的椭圆（x/y 各自按区域宽高归一化，
  //   珠缘恒在 1/1.7 处），与珠子具体尺寸解耦 —— 改 CSS 尺寸不用动贴图。
  // ※ 绝不能回退到主贴图：主贴图的 alpha 是它自己的圆角矩形，罩在珠子上还是方形
  //   （v2.3.1 二分定案）。canvas 不可用就保持 href 为空 —— 珠子退化为白雾壳
  //   （形状由 CSS border-radius + 渐变保证，能看，probe_ui_nomap 实测），也不借主贴图。
  const dstMap = clone.querySelector('feImage');
  if (dstMap) {
    dstMap.setAttribute('preserveAspectRatio', 'none');
    const href = makeBeadMap();
    if (href) {
      dstMap.setAttribute('href', href);
      dstMap.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', href);
    }
  }
  clone.querySelectorAll('feDisplacementMap').forEach((n, i) => {
    const s = [-70, -77, -84][i] || -70;
    // 14/70：位移 ±7px。参数扫掠（probe_tune.html，6 档）对照过 bg/scale/band 组合：
    // 14 在"面板浅底"和"壁纸有结构"两种场景都立得住，18 起中心聚光过重。
    // 椭圆上 x 的像素位移比 y 大（同一 band 下 34px 宽 vs 22px 高），横向拉得更开 ——
    // 正是"左右椭圆一坨"该有的宽镜头感。三通道保持主滤镜 -1/-1.1/-1.2 的色散比例。
    n.setAttribute('scale', (s * (14 / 70)).toFixed(2));
  });
  // ※ 不要在链尾追加 feComposite in DISPLACEMENT_MAP 的"形状硬裁"：EDGE_MASK 本身
  //   就来自贴图 alpha，位移结果在链中早已被裁成椭圆（makeBeadMap ※※※ 注释）。
  //   追加的 in 会把 CENTER_CLEAN 也裁一遍，把珠子边缘的白雾裁没（矩阵探针实测）。
  base.parentNode.appendChild(clone);
}

function wrapRange(el) {
  if (!el || el.closest('.sl-wrap')) return;
  const wrap = document.createElement('span');
  wrap.className = 'sl-wrap';
  el.parentNode.insertBefore(wrap, el);
  wrap.appendChild(el);
  const bead = document.createElement('span');
  bead.className = 'sl-bead';
  bead.setAttribute('aria-hidden', 'true');
  wrap.appendChild(bead);
  syncRangeFill(el);
  bindLg2Spring(el, wrap, bead);
}

/* ---------- liquid glass：滑块的 Q 弹（v2.6.6） ----------
 * 用户：「把滑块做成苹果那样滑动的时候有点 q 弹那种」。
 * CSS 那侧管"弹簧怎么弹"（@property 注册变量 + linear() 弹簧曲线），
 * 这里只算"弹多少"：拖动时按**速度**把玻璃珠沿 X 拉长、Y 压扁，手指一停就回正，
 * 松手整体交给弹簧过冲收住。
 *
 * 为什么量速度而不是量位移：苹果那个手感是"动得越快拉得越长"，慢慢挪几乎不形变；
 * 只看位移量的话慢慢拖也会一直拉长，像被粘住。
 *
 * 只为 lg2 服务：其它主题的珠子在 CSS 里 display:none，写变量也看不见，
 * 但还是先判一下 body 类，省掉无意义的样式重算。 */
const LG2_PRESS_X = 1.14;      /* 按住时横向（与 .lg2-drag 里的注释同源） */
const LG2_PRESS_Y = 1.10;
const LG2_STRETCH_MAX = 0.20;  /* 再大就成橡皮了 */

function rangeRatioOf(el) {
  const lo = parseFloat(el.min);
  const hi = parseFloat(el.max);
  const v = parseFloat(el.value);
  const a = isFinite(lo) ? lo : 0;
  const b = isFinite(hi) ? hi : 100;
  return b > a ? (Math.min(b, Math.max(a, v)) - a) / (b - a) : 0;
}

function bindLg2Spring(el, wrap, bead) {
  if (!el || !bead || el.__lg2Spring) return;
  el.__lg2Spring = true;
  let dragging = false;
  let lastR = 0;
  let lastT = 0;
  let relaxTimer = 0;

  const paint = (sx, sy) => {
    bead.style.setProperty('--sl-sx', sx.toFixed(3));
    bead.style.setProperty('--sl-sy', sy.toFixed(3));
  };
  const relax = () => {
    if (dragging) paint(LG2_PRESS_X, LG2_PRESS_Y);
  };

  el.addEventListener('pointerdown', () => {
    if (!document.body.classList.contains('lg2')) return;
    dragging = true;
    lastR = rangeRatioOf(el);
    lastT = performance.now();
    // 顺序不能反：先把 .lg2-drag 挂上（过渡时长压到 110ms），再写值。
    // 反了的话"按下变大"要走 520ms 弹簧，手感发黏。
    wrap.classList.add('lg2-drag');
    paint(LG2_PRESS_X, LG2_PRESS_Y);
  });

  el.addEventListener('input', () => {
    if (!dragging) return;
    const now = performance.now();
    const r = rangeRatioOf(el);
    const d = r - lastR;
    const dt = Math.max(8, now - lastT);
    lastR = r;
    lastT = now;
    // 速度 = 比例/毫秒；90 是手感系数（扫过整条轨道约 100ms 时拉满）
    const st = Math.min(LG2_STRETCH_MAX, (Math.abs(d) / dt) * 90);
    paint(LG2_PRESS_X + (d >= 0 ? st : -st), LG2_PRESS_Y - st * 0.6);
    clearTimeout(relaxTimer);
    relaxTimer = setTimeout(relax, 90);   // 手指停下就自己回正
  });

  const release = () => {
    if (!dragging) return;
    dragging = false;
    clearTimeout(relaxTimer);
    // 先摘类：摘了之后过渡时长才是 520ms 的弹簧，随后的归位才会过冲
    wrap.classList.remove('lg2-drag');
    paint(1, 1);
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('blur', release);
  window.addEventListener('pointerup', release);
}

function initGlassBeads() {
  ensureThumbFilter();
  document.querySelectorAll('input[type="range"]').forEach(wrapRange);
  // 注入完成后再整体同步一次：syncRangeFill 会把变量写在 .sl-wrap 上，并清掉元素自身
  // 可能残留的 --sl-fill/--sl-ratio 内联声明（否则进度条会卡在初始值不跟着走）。
  syncAllRangeFills();
}
initGlassBeads();

/* ---------- 透明度 ---------- */
let hideTimer;
function showOpacityBar() {
  if (editMode) return;
  /* v2.6.8f：主题既不支持模糊也不支持透明度时，这根条拖了没意义，干脆不出现 */
  if (!blurAdjustable() && !themeSupports('opacity')) return;
  opacityBar.classList.add('show');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    /* v2.6.2：手指还按在条上（正在拖珠子）就别收走 —— 以前触摸根本看不到这根条，
     * 现在能看到就绝不能在拖到一半时消失 */
    if (holdingBar) { showOpacityBar(); return; }
    opacityBar.classList.remove('show');
  }, 2800);
}
/* v2.6.2：触摸设备没有 hover，原来只有 mouseenter/mousemove 会让这根条出现，
 * 于是"液态玻璃的透明度调节条在触屏上根本出不来"（用户报的坨坨点不到）。
 * 现在触摸按下主界面任意空白处就把它请出来，按住条本身期间不收。 */
let holdingBar = false;
widget.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') return;                 // 鼠标仍走 hover 那套
  const t = e.target;
  if (t && t.closest && t.closest('.opacity-bar')) return;   // 已经按在条上，不用再请
  if (t && t.closest && t.closest('#titlebar, #resizeHandle')) return;
  showOpacityBar();
}, true);
opacityBar.addEventListener('pointerdown', (e) => {
  holdingBar = true;
  clearTimeout(hideTimer);
  opacityBar.classList.add('show');
  /* v2.6.8：不能再 stopPropagation —— 捕获段拦截会把事件挡在 input 自己的
   * 监听之前，Q 弹的 pointerdown（挂在 input 上）在主界面这条上永远收不到，
   * 表现就是"设置面板的滑块是弹的、主界面这条是死的"。
   * 会误响应的处理器（widget 背景请出滑条那套）已经用 closest('.opacity-bar')
   * 自行排除，去掉拦截是安全的。 */
}, true);
const releaseBar = () => {
  if (!holdingBar) return;
  holdingBar = false;
  showOpacityBar();
};
document.addEventListener('pointerup', releaseBar, true);
document.addEventListener('pointercancel', releaseBar, true);
widget.addEventListener('mouseenter', showOpacityBar);
widget.addEventListener('mousemove', showOpacityBar);
widget.addEventListener('mouseleave', () => opacityBar.classList.remove('show'));

function applyOpacity(v) {
  v = Math.min(1, Math.max(0, v));
  config.opacity = v;
  /* v2.6.8：--glass-alpha 搬到 body 上 —— 旧实现挂在 #widget 行内，设置面板/
   * 右键菜单这些 widget 的兄弟节点读不到（v2.6.6 的 lg2 只能因此固定白雾 0.55）。
   * body 级变量全树继承，透明度滑条在任何主题都是同一个意思。 */
  document.body.style.setProperty('--glass-alpha', v);
  API.saveConfig(config);
  $('setOpacity').value = v;
  syncRangeFill($('setOpacity')); // 写 .value 不派发 input，填充段得自己刷
  $('opacityVal').textContent = Math.round(v * 100) + '%';
  /* v2.6.9：非玻璃主题下主界面那根就是透明度，改透明度要回刷它 */
  if (typeof homeBarMode === 'function' && homeBarMode() === 'opacity') {
    opacityRange.value = v;
    syncRangeFill(opacityRange);
  }
}
/* ---------- 主界面悬停条（v2.6.9b）----------
 * 支持调模糊的主题：管「主界面背景模糊度」（用户点名主界面这根调背景）
 * 其他主题（没适配模糊度的第三方包）：这根条退回「透明度」，
 * 设置里三根模糊滑条置灰。用户原话：「主界面上调的是主界面背景模糊度」。 */
function blurAdjustable() {
  if (GLASS_FAMILY.indexOf(currentTheme) >= 0) return true;
  /* v2.6.9b：非玻璃内置主题的 --t-blur 已乘 --blur-bg-mul，同样支持调 */
  if (currentTheme === 'md3' || currentTheme === 'fluent' ||
      currentTheme === 'miuix' || currentTheme === 'harmony' ||
      currentTheme === 'seewoassistant' || currentTheme === 'seewowidgets') return true;
  /* 主题包：manifest.blur === true 才解锁（包自己声明适配了模糊度标准） */
  return THEME_BLUR[currentTheme] === true;
}
function homeBarMode() { return blurAdjustable() ? 'bgBlur' : 'opacity'; }
function syncHomeBar() {
  const bg = homeBarMode() === 'bgBlur';
  const lab = $('opacityLabel');
  if (lab) lab.textContent = bg ? '主界面背景模糊度' : '透明度';
  opacityRange.min = '0';
  opacityRange.max = bg ? '2' : '1';
  opacityRange.step = '0.01';
  opacityRange.value = bg
    ? (typeof config.bgBlur === 'number' ? config.bgBlur : 1)
    : (typeof config.opacity === 'number' ? config.opacity : 0.55);
  syncRangeFill(opacityRange);
}
opacityRange.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  if (homeBarMode() === 'bgBlur') applyBgBlur(v);
  else applyOpacity(v);
});
/* 不支持模糊的主题：三根滑条 disabled + 整行降透明度（CSS .row.is-disabled），
 * 提示文案也换掉 —— 别让用户拖一根没有任何反应的滑条。 */
function syncBlurControls() {
  const on = blurAdjustable();
  ['rowBlurTotal', 'rowBlurItem', 'rowBlurBg'].forEach((id) => {
    const row = $(id);
    if (!row) return;
    row.classList.toggle('is-disabled', !on);
    row.querySelectorAll('input').forEach((i) => { i.disabled = !on; });
  });
  const hint = $('blurHint');
  if (hint) {
    hint.textContent = on
      ? '组件模糊度管面板/菜单/弹窗；快捷方式周围管图标卡片；主界面背景模糊度管主界面这块大玻璃（100% = 原档）'
      : '当前主题没有适配模糊度，换内置主题或装 v2 的主题包才能调';
  }
}

/* ---------- 主题能力表（v2.6.8f）：不支持的调节项直接置灰 ----------
 * 某些调节项只有主题自己消费了对应变量才有意义（透明度要看包 CSS 有没有
 * 消费 var(--glass-alpha)，圆角要看有没有消费 var(--radius)/var(--t-r-win)）。
 * 内置主题的 CSS 都在 style.css 里、全部支持；主题包按包内 CSS 文本探测。
 * 探测不到（清单还没拉回来 / 预览模式）按支持处理 —— 宁可多给一根活的滑条，
 * 也不要错把好主题灰掉。 */
let THEME_CAPS = {};
function computeThemeCaps() {
  THEME_CAPS = {};
  Object.keys(themePackCss || {}).forEach((id) => {
    const css = themePackCss[id] || '';
    THEME_CAPS[id] = {
      opacity: css.indexOf('var(--glass-alpha') >= 0,
      radius: css.indexOf('var(--t-r-win') >= 0 || css.indexOf('var(--radius') >= 0,
    };
  });
}
function themeSupports(kind) {
  if (GLASS_FAMILY.indexOf(currentTheme) >= 0 ||
      currentTheme === 'md3' || currentTheme === 'fluent' ||
      currentTheme === 'miuix' || currentTheme === 'harmony' ||
      currentTheme === 'seewoassistant' || currentTheme === 'seewowidgets') return true;
  const c = THEME_CAPS[currentTheme];
  if (!c) return true;
  return c[kind] === true;
}
const CAP_HINT = {
  opacity: '当前主题没有接透明度变量（var(--glass-alpha)），调了不会有反应',
  radius: '当前主题没有接圆角变量（var(--radius)），调了不会有反应',
};
function syncCapsControls() {
  [['opacity', 'setOpacity'], ['radius', 'setRadius']].forEach(([kind, inputId]) => {
    const input = $(inputId);
    if (!input) return;
    const row = input.closest('.row');
    if (!row) return;
    const on = themeSupports(kind);
    row.classList.toggle('is-disabled', !on);
    input.disabled = !on;
    /* 圆角行的「跟随主题」值标签顺带提示 */
    if (kind === 'radius') {
      const val = $('radiusVal');
      if (val && !on) val.textContent = '不支持';
      if (val && on && config.cornerRadius == null) val.textContent = '跟随主题';
    }
    let hint = row.parentNode.querySelector('.caps-hint[data-caps="' + kind + '"]');
    if (!on) {
      if (!hint) {
        hint = document.createElement('p');
        hint.className = 'row-hint caps-hint';
        hint.dataset.caps = kind;
        row.parentNode.insertBefore(hint, row.nextSibling);
      }
      hint.textContent = CAP_HINT[kind];
    } else if (hint) {
      hint.remove();
    }
  });
}

/* ---------- 模糊度：三根轴（v2.6.9b） ----------
 * ① 组件模糊度 config.blur（0~2，默认 1）→ body 的 --blur-mul：
 *    管设置面板 / 右键菜单 / 弹窗 / 提示条 / 滑条这些"组件与外壳"。
 * ② 快捷方式周围 config.itemBlur（0~2，默认 1）→ body 的 --blur-item-mul：
 *    只管 .item 图标卡片的 backdrop（玻璃族与 Fluent 有真实模糊）。
 * ③ 主界面背景模糊度 config.bgBlur（0~2，默认 1）→ body 的 --blur-bg-mul：
 *    只管主界面这块大玻璃（.glass-warp 的 --lg-blur / 各主题的 --t-blur）。
 * 主界面悬停条调的就是第③根（用户点名）。 */
function applyBlur(v) {
  v = Math.min(2, Math.max(0, isFinite(v) ? v : 1));
  config.blur = v;
  document.body.style.setProperty('--blur-mul', String(v));
  API.saveConfig(config);
  const bi = $('setBlur');
  if (bi) { bi.value = v; syncRangeFill(bi); }
  const bv = $('blurVal');
  if (bv) bv.textContent = Math.round(v * 100) + '%';
}
function applyItemBlur(v) {
  v = Math.min(2, Math.max(0, isFinite(v) ? v : 1));
  config.itemBlur = v;
  document.body.style.setProperty('--blur-item-mul', String(v));
  API.saveConfig(config);
  const bi = $('setItemBlur');
  if (bi) { bi.value = v; syncRangeFill(bi); }
  const bv = $('setItemBlurVal');
  if (bv) bv.textContent = Math.round(v * 100) + '%';
}
/* ③ 主界面背景模糊度：--blur-bg-mul，只喂 .glass-warp（--lg-blur / --t-blur） */
function applyBgBlur(v) {
  v = Math.min(2, Math.max(0, isFinite(v) ? v : 1));
  config.bgBlur = v;
  document.body.style.setProperty('--blur-bg-mul', String(v));
  API.saveConfig(config);
  const bi = $('setBgBlur');
  if (bi) { bi.value = v; syncRangeFill(bi); }
  const bv = $('setBgBlurVal');
  if (bv) bv.textContent = Math.round(v * 100) + '%';
  /* 主界面那根调的就是这一档，跟着一起走 */
  if (homeBarMode() === 'bgBlur') {
    opacityRange.value = v;
    syncRangeFill(opacityRange);
  }
}
if ($('setBlur')) $('setBlur').addEventListener('input', (e) => applyBlur(parseFloat(e.target.value)));
if ($('setItemBlur')) $('setItemBlur').addEventListener('input', (e) => applyItemBlur(parseFloat(e.target.value)));
if ($('setBgBlur')) $('setBgBlur').addEventListener('input', (e) => applyBgBlur(parseFloat(e.target.value)));
if ($('setLg2ItemBlur')) $('setLg2ItemBlur').addEventListener('change', (e) => {
  config.lg2ItemBlur = !!e.target.checked;
  document.body.classList.toggle('lg2-no-item-blur', currentTheme === 'liquidglass' && !config.lg2ItemBlur);
  API.saveConfig(config);
});
function syncLg2ItemBlur() {
  const row = $('rowLg2ItemBlur');
  if (!row) return;
  row.classList.toggle('hidden', currentTheme !== 'liquidglass');
  const cb = $('setLg2ItemBlur');
  if (cb) cb.checked = config.lg2ItemBlur !== false;
}
function syncSeewoFinishClass() {
  const row = $('rowSeewoFinishClass');
  if (row) row.classList.toggle('hidden', currentTheme !== 'seewowidgets');
  const cb = $('setSeewoFinishClass');
  if (cb) cb.checked = !!config.seewoFinishClassBtn;
  const btn = $('btnFinishClass');
  if (btn) btn.classList.toggle('hidden',
    currentTheme !== 'seewowidgets' || !config.seewoFinishClassBtn);
}
if ($('setSeewoFinishClass')) $('setSeewoFinishClass').addEventListener('change', (e) => {
  config.seewoFinishClassBtn = !!e.target.checked;
  syncSeewoFinishClass();
  API.saveConfig(config);
});
if ($('btnFinishClass')) $('btnFinishClass').addEventListener('click', async () => {
  try {
    const r = await API.seewoFinishClass();
    if (r && r.success) toast('已一键下课，关闭了课堂应用');
    else toast('一键下课：' + ((r && r.error) || '执行失败'));
  } catch (e) { toast('一键下课失败：' + e.message); }
});

/* ---------- 窗口模式（v2.7.0-beta3）：全屏 / 悬浮窗 ----------
 * 唯一入口：设置 → 功能 → 窗口与界面布局 → 窗口模式。
 * 真正改窗口矩形的是主进程（悬浮窗/全屏互相切时自己记 floatBounds 还原），
 * 这里只维护分段按钮与配置，切完顺手刷一次布局（全屏后可用格子更多）。 */
function syncWindowMode() {
  const seg = $('windowModeSeg');
  if (!seg || !config) return;
  const mode = config.windowMode === 'full' ? 'full' : 'float';
  seg.querySelectorAll('.seg-btn').forEach((b) => {
    b.setAttribute('aria-pressed', (b.dataset.wmode || '') === mode ? 'true' : 'false');
  });
}
if ($('windowModeSeg')) $('windowModeSeg').addEventListener('click', async (e) => {
  const btn = e.target.closest ? e.target.closest('.seg-btn') : null;
  if (!btn || !config) return;
  const want = btn.dataset.wmode === 'full' ? 'full' : 'float';
  if ((config.windowMode === 'full' ? 'full' : 'float') === want) return;
  config.windowMode = want;
  syncWindowMode();
  let r = null;
  try { r = await API.setWindowMode(want); } catch (err) { r = null; }
  if (!r || !r.success) {
    config.windowMode = want === 'full' ? 'float' : 'full';
    syncWindowMode();
    toast('窗口模式切换失败' + (r && r.error ? '：' + r.error : ''));
    return;
  }
  persist();
  toast(want === 'full' ? '已切到全屏' : '已切回悬浮窗');
});
if (API.onWindowModeChanged) {
  API.onWindowModeChanged((mode) => {
    if (!config) return;
    config.windowMode = mode === 'full' ? 'full' : 'float';
    syncWindowMode();
  });
}

/* ---------- CI 联动开关（v2.7.0-beta3）----------
 * 打开后主进程在 127.0.0.1 上起控制接口，把地址显示在下面这行小字里，
 * 插件（ClassIsland）里只填这个地址就能调（本机免令牌）。关掉立刻停服务。 */
let lastCiStatus = null;
function syncCiLinkHint() {
  const hint = $('ciLinkHint');
  if (!hint) return;
  const on = !!(config && config.ciLink);
  if (!on || !lastCiStatus || !lastCiStatus.enabled) {
    hint.textContent = '开启后提供本地控制接口，供 ClassIsland 插件联动切换方案、主题与窗口状态';
    return;
  }
  /* 免令牌：只监听本机回环，插件里只填地址就行 */
  hint.textContent = '接口 ' + lastCiStatus.url + '　免令牌（只监听本机）' +
    (lastCiStatus.running ? '' : '（接口未启动，可能端口被占用）');
}
function syncCiLink() {
  const cb = $('setCiLink');
  if (cb) cb.checked = !!(config && config.ciLink);
  syncCiLinkHint();
}
async function refreshCiStatus() {
  try { lastCiStatus = typeof API.ciStatus === 'function' ? await API.ciStatus() : null; }
  catch (e) { lastCiStatus = null; }
  if (lastCiStatus && config) config.ciLink = !!lastCiStatus.enabled;
  syncCiLink();
}
if ($('setCiLink')) $('setCiLink').addEventListener('change', async (e) => {
  const want = !!e.target.checked;
  let st = null;
  try { st = typeof API.ciSetEnabled === 'function' ? await API.ciSetEnabled(want) : null; }
  catch (err) { toast('CI 联动设置失败：' + (err && err.message || err)); st = null; }
  lastCiStatus = st || null;
  config.ciLink = !!(st && st.enabled);
  const cb = $('setCiLink');
  if (cb) cb.checked = !!config.ciLink;
  syncCiLinkHint();
  API.saveConfig(config);
  if (want && config.ciLink) toast('CI 联动已开启，接口地址见下方小字');
  else if (want) toast('CI 联动开启失败：本地接口没起来（端口被占用？）');
  else toast('CI 联动已关闭');
});

/* ---------- CI 联动执行端（v2.7.0-beta3）----------
 * 主进程把插件来的指令转发过来（API.onCiCommand），这里按动作名执行并回执。
 * 支持的动作与参数见 main.js 的 CI_ACTIONS（GET /fcp/actions 也能取到）。 */
/** 按点号路径写配置：'background.enabled' → config.background.enabled（中间层不存在就建） */
function ciSetDeep(obj, keyPath, value) {
  const parts = String(keyPath).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}
function ciFindBy(list, p) {
  const arr = list || [];
  const id = p && p.id ? String(p.id) : '';
  const name = p && p.name ? String(p.name) : '';
  return arr.filter((x) => x && ((id && String(x.id) === id) ||
    (name && (String(x.name) === name || String(x.id) === name))))[0] || null;
}
async function runCiAction(action, params) {
  const p = params || {};
  switch (action) {
    case 'state.get': {
      ensureSchemes();
      const s = activeScheme();
      return {
        theme: currentTheme,
        themeName: BUILTIN_LABEL[currentTheme] || currentTheme,
        layoutScheme: s ? { id: s.id, name: s.name } : null,
        layoutSchemes: (config.schemes || []).map((x) => ({ id: x.id, name: x.name })),
        fcpc: config.activeConfigPack || '',
        fcps: config.activeThemePack || '',
        opacity: config.opacity, blur: config.blur,
        itemBlur: config.itemBlur == null ? 1 : config.itemBlur,
        bgBlur: config.bgBlur == null ? 1 : config.bgBlur,
        appearance: config.appearance,
        windowMode: config.windowMode === 'full' ? 'full' : 'float',
        font: config.font && config.font.family
      };
    }
    case 'layout.use': {
      ensureSchemes();
      const t = ciFindBy(config.schemes, p);
      if (!t) return { ok: false, error: '找不到布局方案：' + (p.id || p.name || '') };
      if (t.id === config.activeScheme) return { ok: true, result: { id: t.id, name: t.name, unchanged: true } };
      switchScheme(t.id);
      return { ok: true, result: { id: t.id, name: t.name } };
    }
    case 'fcpc.use':
    case 'fcps.use': {
      const kind = action === 'fcpc.use' ? 'fcpc' : 'fcps';
      if (typeof API.packList !== 'function') return { ok: false, error: '当前环境不支持方案库' };
      const r = await API.packList(kind);
      if (!r || !r.success) return { ok: false, error: (r && r.error) || '读取方案库失败' };
      const t = ciFindBy(r.items, p);
      if (!t) return { ok: false, error: '找不到' + (kind === 'fcpc' ? '功能配置(.fcpc)' : '主题方案(.fcps)') + '：' + (p.id || p.name || '') };
      const a = await API.packApply(kind, t.id);
      if (!a || !a.success) return { ok: false, error: (a && a.error) || '应用失败' };
      try { await saveActivePackMark(kind, t.id); } catch (e) { /* 标记失败不影响已应用的配置 */ }
      /* 应用后其余界面要按新配置重载：先回执再刷新，免得指令超时 */
      setTimeout(() => location.reload(), 900);
      return { ok: true, result: { kind, id: t.id, name: t.name } };
    }
    case 'theme.set':
    case 'fcpt.use': {
      const list = ((themeInv && themeInv.themes) || []).concat(
        BUILTIN_THEMES.map((id) => ({ id, name: BUILTIN_LABEL[id] })));
      const t = ciFindBy(list, p) ||
        (p && p.id && (BUILTIN_THEMES.indexOf(p.id) >= 0 || themeInv) ? { id: p.id, name: p.id } : null);
      if (!t) return { ok: false, error: '找不到主题：' + (p.id || p.name || '') };
      if (t.id === currentTheme) return { ok: true, result: { id: t.id, name: t.name, unchanged: true } };
      switchTheme(t.id);
      return { ok: true, result: { id: t.id, name: t.name } };
    }
    case 'opacity.set': {
      const v = parseFloat(p.value);
      if (!isFinite(v)) return { ok: false, error: 'opacity.set 需要 value（0~1）' };
      applyOpacity(v);
      return { ok: true, result: { opacity: config.opacity } };
    }
    case 'blur.set': {
      const v = parseFloat(p.value);
      if (!isFinite(v)) return { ok: false, error: 'blur.set 需要 value（0~2）' };
      const target = p.target || p.kind || 'all';
      if (target === 'item') { applyItemBlur(v); return { ok: true, result: { itemBlur: config.itemBlur } }; }
      if (target === 'bg') { applyBgBlur(v); return { ok: true, result: { bgBlur: config.bgBlur } }; }
      applyBlur(v);
      return { ok: true, result: { blur: config.blur } };
    }
    case 'config.get': {
      const k = p.key ? String(p.key) : '';
      if (!k) return { ok: true, result: JSON.parse(JSON.stringify(config)) };
      return { ok: true, result: config[k] === undefined ? null : config[k] };
    }
    case 'config.set':
    case 'config.patch': {
      const patch = action === 'config.set'
        ? (p.key ? { [String(p.key)]: p.value } : null) : p;
      if (!patch || typeof patch !== 'object') return { ok: false, error: 'config.set 需要 key 与 value' };
      Object.keys(patch).forEach((k) => {
        if (k === 'action' || k === 'token') return;
        /* 支持点号路径（background.enabled / font.family），与设置面板里的层级对应 */
        ciSetDeep(config, k, patch[k]);
      });
      if (patch.font) ensureFontConfig();
      if (typeof patch.opacity === 'number') applyOpacity(patch.opacity);
      if (typeof patch.blur === 'number') applyBlur(patch.blur);
      if (typeof patch.itemBlur === 'number') applyItemBlur(patch.itemBlur);
      if (typeof patch.bgBlur === 'number') applyBgBlur(patch.bgBlur);
      if (patch.theme && patch.theme !== currentTheme) switchTheme(patch.theme);
      if (patch.appearance) refreshAppearance();
      applyFont(); applyIconLook(); render(); syncSettingsControls(); persist();
      return { ok: true, result: { applied: Object.keys(patch) } };
    }
    case 'action.run': {
      const name = String(p.name || '');
      if (name === 'finishClass') {
        const r = await API.seewoFinishClass();
        return r && r.success ? { ok: true, result: r } : { ok: false, error: (r && r.error) || '执行失败' };
      }
      if (name === 'settings') { openSettings(); return { ok: true, result: { panel: 'settings' } }; }
      if (name === 'tidy') { $('btnLayoutTidy').click(); return { ok: true, result: { action: 'tidy' } }; }
      if (name === 'resetSize') { $('btnLayoutResetSize').click(); return { ok: true, result: { action: 'resetSize' } }; }
      if (name === 'themeModal') { openThemeModal(); return { ok: true, result: { panel: 'themes' } }; }
      if (name === 'cfgModal') { openPackModal('fcpc'); return { ok: true, result: { panel: 'fcpc' } }; }
      return { ok: false, error: '未知动作：' + name };
    }
    default:
      return { ok: false, error: '未知的 CI 动作：' + action };
  }
}
if (API.onCiCommand) {
  API.onCiCommand(async (msg) => {
    if (!msg || !msg.id) return;
    let res = null;
    try { res = await runCiAction(String(msg.action || ''), msg.params || {}); }
    catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    if (!res) res = { ok: false, error: '没有返回结果' };
    API.ciReply(msg.id, !!res.ok, res.ok ? { result: res.result === undefined ? null : res.result }
      : { error: res.error || '执行失败' });
  });
}

/* ---------- 全局字体（v2.6.8） ----------
 * config.font = { family, weight, size, spacing }：
 *   family  系统字体名（'' = 跟随系统），写 body 的 --app-font
 *   weight  0 = 各处原值；非 0 时全文统一成该字重（--app-fw）
 *   size    百分比，html 基准字号乘数（--font-scale），全文 rem 跟着缩放
 *   spacing px 增量，挂 body 行内 letter-spacing 随继承走 */
/* v2.6.9f：字体列表改为前端 canvas 探测为主。原来只靠 Windows 主进程 reg 枚举
 * （API.fontsList），安卓端没有该方法 → 两端下拉都只剩"跟随系统"。这里内置候选表
 * 逐个和基准字体比文本宽度，宽度不同即系统装有该字体；探测失败也整表兜底，
 * 保证下拉永远有字体可选（浏览器对不存在的字体自动回退，无害）。 */
const FONT_CANDIDATES = [
  'HarmonyOS Sans SC',
  'Microsoft YaHei', '微软雅黑', 'SimSun', '宋体', 'SimHei', '黑体',
  'Microsoft JhengHei', 'DengXian', '等线', 'KaiTi', '楷体', 'FangSong', '仿宋',
  'NSimSun', 'PMingLiU', 'PingFang SC', 'Heiti SC', 'STHeiti', 'Songti SC',
  'Hiragino Sans GB', 'Noto Sans CJK SC', 'Noto Sans SC', 'Source Han Sans SC',
  '思源黑体', 'WenQuanYi Micro Hei', 'Droid Sans Fallback',
  'Arial', 'Arial Black', 'Times New Roman', 'Calibri', 'Cambria', 'Consolas',
  'Segoe UI', 'Verdana', 'Tahoma', 'Courier New', 'Georgia', 'Comic Sans MS',
  'Impact', 'Trebuchet MS', 'Lucida Console', 'Helvetica', 'Roboto', 'Menlo',
  'Monaco', 'DejaVu Sans', 'Liberation Sans', 'Ubuntu'
];
function probeSystemFonts() {
  try {
    const cv = document.createElement('canvas');
    const ctx = cv.getContext && cv.getContext('2d');
    if (!ctx || typeof ctx.measureText !== 'function') return FONT_CANDIDATES.slice();
    const sample = 'mmmmmmmmmmlliWWW@#0123';
    const bases = ['monospace', 'sans-serif', 'serif'];
    const baseW = {};
    bases.forEach((b) => { ctx.font = '72px ' + b; baseW[b] = ctx.measureText(sample).width; });
    const found = [];
    FONT_CANDIDATES.forEach((name) => {
      const clean = String(name).replace(/"/g, '');
      const detected = bases.some((b) => {
        ctx.font = '72px "' + clean + '", ' + b;
        return Math.abs(ctx.measureText(sample).width - baseW[b]) > 0.5;
      });
      if (detected) found.push(name);
    });
    return found.length ? found : FONT_CANDIDATES.slice();
  } catch (e) { return FONT_CANDIDATES.slice(); }
}
function ensureFontConfig() {
  if (!config.font || typeof config.font !== 'object') {
    config.font = { family: 'HarmonyOS Sans SC', weight: 0, size: 100, spacing: 0, _migrated: true };
  } else if (config.font.family === '' && config.font.followSystem !== true && config.font._migrated !== true) {
    /* v2.7.0-beta3：老配置迁到内置默认字体；显式选「跟随系统」的不再覆盖 */
    config.font.family = 'HarmonyOS Sans SC';
    config.font._migrated = true;
  }
}
function applyFont() {
  ensureFontConfig();
  const f = config.font;
  const root = document.documentElement;
  const size = Math.min(160, Math.max(70, Number(f.size) || 100));
  root.style.setProperty('--font-scale', String(size / 100));
  const body = document.body;
  const fam = String(f.family || '').trim();
  if (fam) body.style.setProperty('--app-font', '"' + fam.replace(/"/g, '') + '"');
  else body.style.removeProperty('--app-font');
  const w = Number(f.weight) || 0;
  if (w) body.style.setProperty('--app-fw', String(w));
  else body.style.removeProperty('--app-fw');
  body.style.letterSpacing = (Number(f.spacing) || 0) ? (Number(f.spacing) + 'px') : '';
}
function bindFontControls() {
  const sel = $('setFont');
  if (!sel || sel.__fcpFont) return;
  sel.__fcpFont = true;
  sel.addEventListener('change', (e) => {
    ensureFontConfig();
    config.font.family = e.target.value;
    config.font.followSystem = !e.target.value;
    config.font._migrated = true;
    applyFont(); API.saveConfig(config);
  });
  const w = $('setFontWeight');
  if (w) w.addEventListener('change', (e) => {
    ensureFontConfig();
    config.font.weight = Number(e.target.value) || 0;
    applyFont(); API.saveConfig(config);
  });
  const size = $('setFontSize');
  if (size) size.addEventListener('input', (e) => {
    ensureFontConfig();
    config.font.size = Number(e.target.value) || 100;
    applyFont(); API.saveConfig(config);
    const v = $('fontSizeVal');
    if (v) v.textContent = config.font.size + '%';
  });
  const sp = $('setFontSpacing');
  if (sp) sp.addEventListener('input', (e) => {
    ensureFontConfig();
    config.font.spacing = Number(e.target.value) || 0;
    applyFont(); API.saveConfig(config);
    const v = $('fontSpacingVal');
    if (v) v.textContent = config.font.spacing + 'px';
  });
}
bindFontControls();
function syncFontControls() {
  const f = (config && config.font) || {};
  const sel = $('setFont');
  if (!sel) return;
  if (!sel.options.length) {
    const sys = document.createElement('option');
    sys.value = ''; sys.textContent = '跟随系统';
    sel.appendChild(sys);
    /* v2.6.9f：前端探测立即铺一份，两端都不再依赖主进程 reg 枚举 */
    const addOpts = (list) => {
      const have = new Set(Array.from(sel.options).map((o) => o.value));
      (list || []).forEach((name) => {
        if (!name || have.has(name)) return;
        have.add(name);
        const o = document.createElement('option');
        o.value = name; o.textContent = name;
        sel.appendChild(o);
      });
    };
    addOpts(probeSystemFonts());
    /* Windows 主进程 reg 枚举更全，异步补齐；安卓端没有该方法也无妨，探测已铺好 */
    if (typeof API.fontsList === 'function') {
      API.fontsList().then((list) => {
        const cur = sel.value;
        addOpts(list);
        sel.value = cur;
      }).catch(() => { /* 枚举失败也不影响，前端探测已可用 */ });
    }
  }
  sel.value = f.family || '';
  const w = $('setFontWeight');
  if (w) w.value = String(f.weight || 0);
  const size = $('setFontSize');
  if (size) size.value = f.size || 100;
  const sizeVal = $('fontSizeVal');
  if (sizeVal) sizeVal.textContent = (f.size || 100) + '%';
  const sp = $('setFontSpacing');
  if (sp) sp.value = f.spacing || 0;
  const spVal = $('fontSpacingVal');
  if (spVal) spVal.textContent = (f.spacing || 0) + 'px';
}

/* ---------- 图标大小（v2.6.8，网格布局的全局格子尺寸） ----------
 * 驱动 :root 的 --item-size（网格列宽下限 + 卡片 min-height 都读它）；
 * 编辑模式下单个格子的跨度/高度另存 config.layout.gridSizes。 */
const setItemSize = $('setItemSize');
if (setItemSize) {
  setItemSize.addEventListener('input', (e) => {
    const n = Math.round(Math.min(140, Math.max(56, Number(e.target.value) || 84)));
    config.itemSize = n;
    document.documentElement.style.setProperty('--item-size', n + 'px');
    /* v2.6.8f：无单位乘数，网格模式的图标/字号/内边距按它缩放（style.css .item 区） */
    document.documentElement.style.setProperty('--item-scale', String(n / 84));
    const v = $('itemSizeVal');
    if (v) v.textContent = n + 'px';
    API.saveConfig(config);
  });
}

/* ---------- 圆角弧度（v2.2.2）----------
 * 只调"主界面外轮廓"：--radius（.widget 本体）与 --t-r-win（面板/U盘区等
 * 窗级圆角随动）。卡片/控件半径仍由各主题自己的 token 决定。
 * config.cornerRadius = null 表示"跟随主题"（不写内联变量）。 */
function applyRadius(px, persist) {
  const v = (typeof px === 'number' && !isNaN(px)) ? Math.round(px) : null;
  config.cornerRadius = (v && v >= 8 && v <= 40) ? v : null;
  if (config.cornerRadius == null) {
    widget.style.removeProperty('--radius');
    widget.style.removeProperty('--t-r-win');
    $('radiusVal').textContent = '跟随主题';
  } else {
    widget.style.setProperty('--radius', config.cornerRadius + 'px');
    widget.style.setProperty('--t-r-win', config.cornerRadius + 'px');
    $('radiusVal').textContent = config.cornerRadius + 'px';
  }
  if (persist !== false) API.saveConfig(config);
}
/* 拖动中只改观感不写盘（每 tick 一次同步 IPC 会卡滑块），松手（change）才落盘 */
$('setRadius').addEventListener('input', (e) => {
  applyRadius(parseInt(e.target.value, 10), false);
  syncRangeFill(e.target);
});
$('setRadius').addEventListener('change', () => API.saveConfig(config));

/* ---------- 编辑模式 ---------- */
function toggleEditMode() {
  editMode = !editMode;
  document.body.classList.toggle('edit-mode', editMode);
  if (editMode) {
    titleInput.classList.add('editable');
    titleInput.readOnly = false;
    titleInput.focus();
    titleInput.select();
  } else {
    titleInput.classList.remove('editable');
    titleInput.readOnly = true;
    config.title = titleInput.value.trim() || 'FClassPal';
    persist();
  }
  render();
}
titleInput.addEventListener('blur', () => {
  if (editMode) {
    config.title = titleInput.value.trim() || 'FClassPal';
    persist();
  }
});

/* ---------- 锁定位置 ----------
 * 锁定后：标题栏不可拖（鼠标/触摸都拦）、缩放手柄隐藏、
 * 大小按钮与重置位置禁用；主进程侧还有 setMovable/setResizable 双保险。 */
function applyLocked() {
  const locked = !!(config && config.locked);
  document.body.classList.toggle('locked', locked);
  $('lockBadge').classList.toggle('hidden', !locked);
  const lockItem = ctxMenu.querySelector('[data-act="lock"]');
  if (lockItem) {
    const use = lockItem.querySelector('use');
    if (use) use.setAttribute('href', locked ? '#i-unlock' : '#i-lock');
    const lab = lockItem.querySelector('.ctx-label');
    if (lab) lab.textContent = locked ? '解锁位置' : '锁定位置';
  }
}

function toggleLocked() {
  config.locked = !config.locked;
  if (typeof API.setLocked === 'function') API.setLocked(config.locked);
  applyLocked();
  persist();
  toast(config.locked ? '已锁定：窗口位置和大小不可再改动' : '已解锁，可自由拖动/缩放');
}

/* ---------- 设置面板 ---------- */
function openSettings() {
  $('setTitle').value = config.title || 'FClassPal';
  $('setOpacity').value = config.opacity;
  syncRangeFill($('setOpacity'));   // 直接写 .value 不派发 input，珠子/填充段要手动刷
  $('opacityVal').textContent = Math.round(config.opacity * 100) + '%';
  /* v2.6.9：两根模糊度滑条 + 主界面那条的标签/量程跟着配置和主题走 */
  syncBlurControls();
  syncChannelSeg();
  syncHomeBar();
  /* 圆角滑块：跟随主题时把滑块摆到当前主题的实际值上（读计算样式） */
  const curRadius = config.cornerRadius ||
    parseInt(getComputedStyle(widget).getPropertyValue('--radius'), 10) || 28;
  $('setRadius').value = curRadius;
  syncRangeFill($('setRadius'));
  $('radiusVal').textContent = config.cornerRadius ? config.cornerRadius + 'px' : '跟随主题';
  $('setBottom').checked = config.keepBottom !== false;
  $('setAutoLaunch').checked = !!config.autoLaunch;
  $('setLock').checked = !!config.locked;
  $('setRealtime').checked = config.realtime === true;   // 默认"只模糊壁纸"
  syncBgControls();
  $('sizeVal').textContent = `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`;
  syncSettingsControls();
  syncLayoutSeg();   // v2.6.0：布局模式分段按钮跟着配置走
  syncDebugControls();   // v2.6.2：每日随机主题 / 调试区（含平台效果、更新服务器）
  syncWearControls();    // v2.6.4：WearOS 局域网开关 / 配对码 / 设备名册
  describePalette(wallInfo && wallInfo.palette);
  $('settingsPanel').classList.remove('hidden');
}

/* 取色控件：**各套风格都能用**（包括液态玻璃）。
 * 之前只在非 glass 主题下显示，结果默认主题是玻璃 → 用户根本找不到选色入口。 */
function syncSettingsControls() {
  syncLg2ItemBlur();
  syncSeewoFinishClass();
  syncWindowMode();
  syncCiLink();
  const box = $('md3ColorBox');
  /* 取色面板在三套动态配色主题下显示（包括默认的液态玻璃——
   * 旧版只在非 glass 时显示，结果默认主题下用户根本找不到选色入口）。
   * kitty/dog/miuix/harmony 是固定配色主题，取色对它们无效 → 隐藏面板、显示说明，
   * 否则用户会在这里选了色却"没反应"，又变成一次"手动选色用不了"。 */
  const fixed = FIXED_PALETTE_THEMES.indexOf(currentTheme) >= 0;
  if (box) box.classList.toggle('hidden', fixed);
  const hint = $('fixedPaletteHint');
  if (hint) {
    hint.classList.toggle('hidden', !fixed);
    if (fixed) {
      /* v2.6.2：「渐色」「经典」已开放主色自定义，固定配色的只剩下角色主题包 */
      hint.textContent = '「' + (THEME_LABEL[currentTheme] || currentTheme) +
        '」是主题包自带的固定配色，不跟壁纸取色。想自定义配色请切到液态玻璃 / MD3 / Fluent / 经典 / 渐色。';
    }
  }
  const mode = config.colorMode === 'manual' ? 'manual' : 'auto';
  const seg = $('colorModeSeg');
  if (seg) {
    seg.querySelectorAll('.seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false');
    });
  }
  // 明暗模式分段按钮（v2.4.0，v2.4.5 起三档）：三组 seg 各自独立，靠 data-* 区分
  const aSeg = $('appearanceSeg');
  if (aSeg) {
    // 'auto' 要原样点亮"跟随系统"那枚，不能折成 light/dark —— 折了就看不出来在跟系统了
    const ap = config.appearance === 'dark' || config.appearance === 'auto' ? config.appearance : 'light';
    aSeg.querySelectorAll('.seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.appearance === ap ? 'true' : 'false');
    });
  }
  // 图标填充 / 形状 / 边框 / 边框颜色（v2.4.2 起）：各管各的控件，靠 data-* 区分
  const fSeg = $('iconFitSeg');
  if (fSeg) {
    const fit = config.iconFit === 'contain' ? 'contain' : 'cover';
    fSeg.querySelectorAll('.seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.fit === fit ? 'true' : 'false');
    });
  }
  const shSeg = $('iconShapeSeg');
  const shape = ['circle', 'rounded', 'square'].indexOf(config.iconShape) >= 0
    ? config.iconShape : 'auto';
  if (shSeg) {
    shSeg.querySelectorAll('.seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.shape === shape ? 'true' : 'false');
    });
  }
  // 圆角大小只在「圆角」形状下有意义，别的形状下藏起来，免得调了没反应
  const rRow = $('iconRadiusRow');
  if (rRow) rRow.classList.toggle('hidden', shape !== 'rounded');
  // 统一图标风格（v2.4.4）同理：它是「内部」填充的附加项，裁剪模式下藏着 ——
  // 但那只是"藏"，配置值一直留着，切回「内部」立刻生效（不能顺手把用户的设置清掉）
  const mnRow = $('iconMonoRow');
  const fitNow = config.iconFit === 'contain' ? 'contain' : 'cover';
  if (mnRow) mnRow.classList.toggle('hidden', fitNow !== 'contain');
  const mnIn = $('iconMono');
  if (mnIn) mnIn.checked = !!config.iconMono;
  const rIn = $('iconRadius');
  const radius = Math.max(4, Math.min(50, Number(config.iconRadius) || 22));
  if (rIn) {
    rIn.value = String(radius);
    if (typeof syncRangeFill === 'function') syncRangeFill(rIn);
  }
  const rVal = $('iconRadiusVal');
  if (rVal) rVal.textContent = radius + '%';
  const bSeg = $('iconBorderSeg');
  if (bSeg) {
    const bd = config.iconBorder === 'auto' ? 'auto'
      : config.iconBorder === 'theme' ? 'theme'
        : config.iconBorder === 'none' ? 'none' : 'glass';
    bSeg.querySelectorAll('.seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.border === bd ? 'true' : 'false');
    });
  }
  const rc = $('iconRingColor');
  const rcHex = normalizeHex(config.iconRingColor);
  if (rc) rc.value = rcHex || '#3a63f2';
  const rcSpan = $('iconRingHex');
  if (rcSpan) rcSpan.textContent = rcHex ? rcHex.toUpperCase() : '按上面取色';
  const rcClear = $('btnIconRingClear');
  if (rcClear) rcClear.classList.toggle('hidden', !rcHex);
  const manual = mode === 'manual';
  const row = $('manualRow');
  const sw = $('swatches');
  if (row) row.classList.toggle('hidden', !manual);
  if (sw) sw.classList.toggle('hidden', !manual);
  const color = config.accentColor || '#6750A4';
  const input = $('accentColor');
  if (input) input.value = color;
  const hex = $('accentHex');
  if (hex) hex.textContent = color.toUpperCase();
  const want = String(color).toUpperCase();
  if (sw) {
    sw.querySelectorAll('.swatch').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.color || '').toUpperCase() === want ? 'true' : 'false');
    });
  }
  // v2.7.0-beta1：布局方案下拉与当前活跃方案同步
  if (typeof syncSchemeSelect === 'function') syncSchemeSelect();
}
$('btnSettingsClose').addEventListener('click', () => $('settingsPanel').classList.add('hidden'));

/* ==================================================================
 * v2.6.2 新增：设置左侧栏 / 按压白光 / 每日随机主题 / 更新弹窗 / 调试模式
 * ================================================================== */

/* ---------- 设置面板左侧 3 个 Tab + 右侧折叠分组（v2.7.0-beta3）----------
 * 左侧 Tab 切换显示的 section（二级页面），右侧每个折叠组独立展开/收起；
 * 默认只展开每个 Tab 的第一组。业务逻辑一律不动，只是显示/隐藏容器。 */
(function bindPanelRail() {
  const rail = $('panelRail');
  const body = $('panelBody');
  if (!rail || !body) return;
  const btns = Array.prototype.slice.call(rail.querySelectorAll('.rail-btn'));
  const secs = btns.map((b) => $(b.dataset.sec)).filter(Boolean);

  /* v2.7.0-beta4：给每个折叠组的 body 套一层 .set-group-inner。
   * 展开动画走 grid-template-rows 0fr→1fr，多个子元素会各自占一行、整体压不成
   * 0 高，所以必须先收成单一子项。只在这一处包；业务代码一律按 id 找控件
   * （#setXxx / #rowXxx），选择器不受影响。 */
  Array.prototype.forEach.call(body.querySelectorAll('.set-group > .set-group-body'), (b) => {
    if (b.querySelector(':scope > .set-group-inner')) return;
    const inner = document.createElement('div');
    inner.className = 'set-group-inner';
    while (b.firstChild) inner.appendChild(b.firstChild);
    b.appendChild(inner);
  });

  let curSec = null;
  const showTab = (id, animate) => {
    if (!id) return;
    if (id === curSec) { body.scrollTop = 0; return; }
    const from = btns.findIndex((b) => b.dataset.sec === curSec);
    const to = btns.findIndex((b) => b.dataset.sec === id);
    btns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.sec === id ? 'true' : 'false'));
    secs.forEach((s) => {
      const on = s.id === id;
      s.classList.toggle('hidden', !on);
      s.classList.remove('psec-enter-down', 'psec-enter-up');
      if (on && animate) {
        void s.offsetWidth;          // 强制一次回流，切换动画才会重播（不是只播第一次）
        s.classList.add(to >= from ? 'psec-enter-down' : 'psec-enter-up');
      }
    });
    curSec = id;
    body.scrollTop = 0;
  };
  btns.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.sec, true)));
  showTab(btns[0] && btns[0].dataset.sec, false);

  /* 折叠组：点标题栏切换 .is-open，同步 aria-expanded */
  body.addEventListener('click', (e) => {
    const head = e.target && e.target.closest && e.target.closest('.set-group-head');
    if (!head) return;
    const g = head.closest('.set-group');
    if (!g) return;
    const open = !g.classList.contains('is-open');
    g.classList.toggle('is-open', open);
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
})();

/* ---------- 滑块按压放大（v2.6.2 保留项；v2.6.2-fix 收窄） ----------
 * v2.6.2 做过两层全局白光光斑（主界面一层、按钮里一层），用户实测：
 * 「所有按键点击时候都会很奇怪的放大缩小，完全不可用」「窗口又闪了」——
 * 光斑的 scale 动画在触屏上就是一团乱缩放的白影，两套已整体移除，不做替代。
 * 只保留用户点名要的液态玻璃滑块：按住/拖动时珠子放大、松开回缩。
 * 原生 range 的珠子是 ::-webkit-slider-thumb，JS 抓不到那个伪元素，
 * 只能靠类名把放大态挂在 input 上（CSS 里写 .slider-hot，**只在
 * body.theme-glass 下生效**；玻璃主题的真身是 .sl-bead，用 ~ 兄弟选择器
 * 联动，与它自己的 :active 态同一套视觉）。
 * 触摸也要能按住 —— 所以监听 pointerdown/up/cancel，而不是只看 :active
 * （触摸滚动/失焦时 :active 会莫名其妙一直亮着）。 */
(function bindSliderHot() {
  const hotOn = (el) => { if (el && el.type === 'range') el.classList.add('slider-hot'); };
  const hotOff = (el) => { if (el && el.type === 'range') el.classList.remove('slider-hot'); };
  document.addEventListener('pointerdown', (e) => {
    const el = e.target;
    if (el && el.type === 'range') hotOn(el);
  }, true);
  document.addEventListener('pointerup', (e) => hotOff(e.target), true);
  document.addEventListener('pointercancel', (e) => hotOff(e.target), true);
  /* 拖到滑条外面松手：pointerup 的目标可能已经不是 input 了，兜底清一遍 */
  const clearAllHot = () => {
    document.querySelectorAll('input[type="range"].slider-hot').forEach(hotOff);
  };
  document.addEventListener('pointerup', clearAllHot, true);
  document.addEventListener('pointercancel', clearAllHot, true);
  window.addEventListener('blur', clearAllHot);
})();

/* ---------- 每日随机主题（v2.6.2） ----------
 * 按日期挑一套已装主题；同一天只自动挑一次（记 dailyThemeDate），
 * 否则用户手动换的主题会被反复拽回去。 */
function dailyThemeId() {
  if (!THEMES.length) return null;
  const d = new Date();
  /* 日期 → 序号：年*372 + 月*31 + 日，足够打散且同一天恒定 */
  const seed = d.getFullYear() * 372 + (d.getMonth() + 1) * 31 + d.getDate();
  return THEMES[seed % THEMES.length];
}
function applyDailyTheme() {
  if (!config || !config.dailyTheme) return false;
  const today = new Date().toISOString().slice(0, 10);
  if (config.dailyThemeDate === today) return false;
  const pick = dailyThemeId();
  if (!pick) return false;
  config.dailyThemeDate = today;
  config.theme = pick;
  persist();
  applyTheme(pick);
  return true;
}
const setDailyTheme = $('setDailyTheme');
if (setDailyTheme) {
  setDailyTheme.addEventListener('change', () => {
    config.dailyTheme = !!setDailyTheme.checked;
    if (config.dailyTheme) {
      config.dailyThemeDate = '';        // 立刻生效一次
      const ok = applyDailyTheme();
      toast(ok ? '每日随机主题已开启：今天是「' + (THEME_LABEL[config.theme] || config.theme) + '」'
        : '每日随机主题已开启');
    } else {
      persist();
      toast('已关闭每日随机主题');
    }
    syncThemeSelect();
  });
}

/* ---------- 更新弹窗（v2.6.2）：把更新日志摆出来，忽略 / 去更新 ---------- */
let updateInfo = null;
let updateBusy = false;
let updateProgressToken = '';
function updateStatus(text, isError) {
  const el = $('updateStatus');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}
function syncUpdateButtons() {
  const go = $('btnUpdateGo'), ignore = $('btnUpdateIgnore'), close = $('btnUpdateClose');
  if (go) {
    go.disabled = updateBusy;
    /* v2.7.0-beta3：忙碌时不换文案（用户明确不要「处理中…」这种按钮字），
     * 只挂 is-busy —— 按钮变灰 + 鼠标变等待态，文字始终是「下载并安装」。 */
    go.classList.toggle('is-busy', updateBusy);
    go.textContent = '下载并安装';
  }
  if (ignore) ignore.disabled = updateBusy;
  if (close) close.disabled = updateBusy;
}
function showUpdateDialog(r) {
  updateInfo = r;
  updateBusy = false;
  updateProgressToken = '';
  $('updateVer').textContent = 'v' + r.latest;
  $('updateCur').textContent = '当前 v' + r.current;
  const notes = $('updateNotes');
  const body = (r.body || '').trim();
  notes.textContent = body || '这个版本没有写更新日志，可以直接去发布页看。';
  const fallback = $('btnUpdateFallback');
  if (fallback) fallback.classList.add('hidden');
  updateStatus(r.asset ? '点击“下载并安装”，完成后会校验文件并自动重启。' : '此版本没有 Windows 安装包，将打开发布页。');
  syncUpdateButtons();
  $('updateModal').classList.remove('hidden');
}
function closeUpdateDialog() {
  if (updateBusy) return;
  $('updateModal').classList.add('hidden');
}
if ($('btnUpdateClose')) $('btnUpdateClose').addEventListener('click', closeUpdateDialog);
if ($('btnUpdateIgnore')) {
  $('btnUpdateIgnore').addEventListener('click', () => {
    if (updateInfo && updateInfo.latest) {
      config.ignoredUpdate = updateInfo.latest;
      persist();
      toast('已忽略 v' + updateInfo.latest + '，下次不再提醒这个版本');
    }
    closeUpdateDialog();
  });
}
if ($('btnUpdateGo')) {
  $('btnUpdateGo').addEventListener('click', async () => {
    if (updateBusy || !updateInfo) return;
    if (!updateInfo.asset || typeof API.downloadUpdate !== 'function') {
      API.openExternal((updateInfo && updateInfo.url) || (GITHUB_URL + '/releases'));
      closeUpdateDialog();
      return;
    }
    updateBusy = true;
    updateProgressToken = Math.random().toString(36).slice(2);
    const token = updateProgressToken;
    syncUpdateButtons();
    updateStatus('正在下载更新…');
    try {
      const opts = { channel: updateChannel() };
      if (config.updateApi) opts.apiBase = config.updateApi;
      /* v2.7.0-beta2：直接下载弹窗里展示的那个 release 资产，避免二次拉列表选错包 */
      if (updateInfo.asset && updateInfo.asset.browser_download_url) {
        opts.assetUrl = updateInfo.asset.browser_download_url;
        opts.digest = updateInfo.asset.digest || '';
      }
      const r = await API.downloadUpdate(opts);
      if (token !== updateProgressToken) return;
      if (!r || !r.success) throw new Error((r && r.error) || '下载失败');
      updateStatus('下载完成，正在校验并准备安装…');
      const installed = await API.installUpdate();
      if (!installed || !installed.success) throw new Error((installed && installed.error) || '安装失败');
      updateStatus('更新已就绪，应用即将退出并重启…');
      updateBusy = false;
      syncUpdateButtons();
    } catch (e) {
      if (token !== updateProgressToken) return;
      updateBusy = false;
      syncUpdateButtons();
      updateStatus('更新失败：' + (e && e.message || e) + '。可打开下载目录手动安装。', true);
      const fallback = $('btnUpdateFallback');
      if (fallback) fallback.classList.remove('hidden');
    }
  });
}
if ($('btnUpdateFallback')) {
  $('btnUpdateFallback').addEventListener('click', () => {
    if (typeof API.openUpdateDownload === 'function') API.openUpdateDownload();
  });
}
/* v2.7.0-beta2：更新弹窗保留「去 GitHub」出口，随时可跳发布页手动下载 */
if ($('btnUpdateGithub')) {
  $('btnUpdateGithub').addEventListener('click', () => {
    const url = (updateInfo && (updateInfo.url || (updateInfo.latestTag
      ? GITHUB_URL + '/releases/tag/' + updateInfo.latestTag : ''))) || (GITHUB_URL + '/releases');
    API.openExternal(url);
  });
}
if (typeof API.onUpdateProgress === 'function') {
  API.onUpdateProgress((p) => {
    if (!updateBusy || !p || !updateProgressToken) return;
    const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
    updateStatus(p.total
      ? '正在下载：' + p.percent + '%（' + mb(p.received) + ' / ' + mb(p.total) + '）'
      : '正在下载：' + mb(p.received));
  });
}

/* ---------- 调试模式（v2.6.2）：长按版本号 1.2 秒 ----------
 * 进调试模式后「关于」分区下面多出：平台效果预览 / 调试台 / 自定义更新服务器。
 * 长按与「连点 20 次重置」共存：长按期间不计连点，松手后 600ms 内也不计，
 * 免得一手长按把重置流程点出来。 */
let pressTimer = 0, pressFired = false, suppressTapsUntil = 0;
const versionEl = $('aboutVersion');
if (versionEl) {
  versionEl.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    pressFired = false;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressFired = true;
      suppressTapsUntil = Date.now() + 600;
      setDebugMode(true);
    }, 1200);
  });
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = 0; };
  versionEl.addEventListener('pointerup', cancelPress);
  versionEl.addEventListener('pointerleave', cancelPress);
  versionEl.addEventListener('pointercancel', cancelPress);
}

/* v2.6.9b：F12 开 DevTools —— 只在调试模式（长按版本号 1.2s 解锁）里生效，
 * 主进程还会核一遍 config.debugMode，两条都开才放行。 */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F12' || !config.debugMode) return;
  e.preventDefault();
  if (typeof API.toggleDevTools === 'function') API.toggleDevTools();
});

function setDebugMode(on) {
  config.debugMode = !!on;
  persist();
  syncDebugControls();
  toast(on ? '调试模式已开启（关于分区下面多了几项）' : '已退出调试模式');
  if (on) {
    /* 滚到「关于」分区，否则用户看不见刚解锁的那几项 */
    const body = $('panelBody'), sec = $('secAbout');
    if (body && sec) {
      const top = body.scrollTop + sec.getBoundingClientRect().top - body.getBoundingClientRect().top;
      try { body.scrollTo({ top: Math.max(0, top - 4), behavior: 'smooth' }); } catch (e) { body.scrollTop = top; }
    }
  }
}

/* 平台效果预览：把渲染层的"平台认知"临时换掉，用来核对各平台的界面差异。
 * 只影响界面判定，不改任何真实行为（主题风格下拉的显示条件就是它的主要用途）。 */
function applySimPlatform(p, skipPersist) {
  const v = ['android', 'win', 'linux', 'darwin'].indexOf(p) >= 0 ? p : 'auto';
  config.simPlatform = v;
  document.body.classList.remove('sim-android', 'sim-win', 'sim-linux', 'sim-darwin');
  if (v !== 'auto') document.body.classList.add('sim-' + v);
  /* 安卓效果会露出「主题风格」下拉；win 效果强制桌面 UI（移动端真机上
   * 点「win 端」就能预览桌面版设置面板：主题管理行回来、快速导入藏掉）。
   * 判"本机"用 REAL_ANDROID（真机事实），别用 IS_ANDROID —— 那个是模拟后的结果，
   * 拿它做判断会在"移动端 → 本机"之间来回切时自锁成永远安卓。 */
  applyThemePickVisibility(
    v === 'android' ? true :
    v === 'win' ? false :
    v === 'auto' && REAL_ANDROID);
  if (!skipPersist) persist();
}

function syncDebugControls() {
  const box = $('debugBox');
  if (!box) return;
  const on = !!config.debugMode;
  box.classList.toggle('hidden', !on);
  const seg = $('simSeg');
  const sim = ['android', 'win', 'linux', 'darwin'].indexOf(config.simPlatform) >= 0 ? config.simPlatform : 'auto';
  if (seg) {
    seg.querySelectorAll('.seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.sim === sim ? 'true' : 'false');
    });
  }
  const api = $('setUpdateApi');
  if (api && document.activeElement !== api) api.value = config.updateApi || '';
  const dir = $('setUpdateDir');
  if (dir && document.activeElement !== dir) dir.value = config.updateDir || '';
  const daily = $('setDailyTheme');
  if (daily) daily.checked = !!config.dailyTheme;
}

if ($('simSeg')) {
  $('simSeg').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      applySimPlatform(b.dataset.sim);
      syncDebugControls();
      const t = b.dataset.sim;
      toast(t === 'auto' ? '界面效果：跟随本机' : '界面效果已切换为 ' + (b.textContent || t) + ' 样式');
    });
  });
}
if ($('btnSaveUpdateApi')) {
  $('btnSaveUpdateApi').addEventListener('click', () => {
    const v = ($('setUpdateApi').value || '').trim().replace(/\/+$/, '');
    if (v && !/^https?:\/\/[^\s]+$/i.test(v)) { toast('服务器地址要以 http:// 或 https:// 开头'); return; }
    config.updateApi = v;
    persist();
    toast(v ? '更新服务器改为 ' + v : '更新服务器已恢复默认（GitHub）');
  });
}
/* v2.7.0-beta2：调试模式可改更新包下载位置 */
if ($('btnPickUpdateDir')) {
  $('btnPickUpdateDir').addEventListener('click', async () => {
    const d = await API.selectFolder();
    if (d) { $('setUpdateDir').value = d; toast('已选下载位置：' + d + '（点「保存位置」生效）'); }
  });
}
if ($('btnSaveUpdateDir')) {
  $('btnSaveUpdateDir').addEventListener('click', () => {
    const v = ($('setUpdateDir').value || '').trim();
    config.updateDir = v;
    persist();
    toast(v ? '更新包下载位置改为 ' + v : '已恢复默认下载位置（当前 exe 所在目录）');
  });
}
if ($('btnDebugExit')) {
  $('btnDebugExit').addEventListener('click', () => setDebugMode(false));
}
if ($('btnDebugConsole')) {
  $('btnDebugConsole').addEventListener('click', async () => {
    const grid = $('debugGrid');
    grid.innerHTML = '<div class="debug-k">正在收集…</div>';
    $('debugModal').classList.remove('hidden');
    let env = {};
    try { env = (await API.getEnv()) || {}; } catch (e) { env = { error: String(e && e.message || e) }; }
    let ver = '';
    try { ver = await API.getAppVersion(); } catch (e) {}
    const rows = [
      ['版本', ver || '—'],
      ['平台', (env.platform || '—') + (env.release ? ' / ' + env.release : '')],
      ['当前主题', currentTheme + '（' + (THEME_LABEL[currentTheme] || '?') + '）'],
      ['主题总数', String(THEMES.length)],
      /* v2.6.8f：主题包清单诊断 —— 安卓上"主题消失"就靠这几行定位 */
      ['主题包', '已装 ' + (((themeInv && themeInv.themes) || []).filter((t) => t && !t.builtin).length) +
        ' / 损坏 ' + (((themeInv && themeInv.broken) || []).length) +
        ' / 随包 ' + (((themeInv && themeInv.bundled) || []).length)],
      ['清单错误', themeInvError || '无'],
      ['补装失败', themeInstallFails.length ? themeInstallFails.join('；') : '无'],
      ['明暗', config.appearance || 'light'] ,
      ['主色来源', (config.colorMode === 'manual' ? '手动 ' + (config.accentColor || '') : '壁纸取色')],
      ['窗口', Math.round(bounds.x) + ',' + Math.round(bounds.y) + '  ' +
        Math.round(bounds.width) + '×' + Math.round(bounds.height)],
      ['布局', layoutMode() + (layoutMode() === 'free' ? '（' + (Object.keys((config.layout && config.layout.items) || {}).length) + ' 项有坐标）' : '')],
      ['毛玻璃', wallInfo ? '壁纸基底' : '内置渐变'],
      ['实时底材', config.realtime ? '开启' : '关闭'],
      ['调试', 'debugMode=' + !!config.debugMode + ' sim=' + (config.simPlatform || 'auto')],
      ['更新源', config.updateApi || 'GitHub 默认'],
      ['下载位置', config.updateDir || '当前 exe 所在目录']
    ];
    grid.innerHTML = rows.map((r) =>
      '<div class="debug-k">' + r[0] + '</div><div class="debug-v">' + String(r[1]) + '</div>').join('');
  });
}
if ($('btnDebugClose')) $('btnDebugClose').addEventListener('click', () => $('debugModal').classList.add('hidden'));
if ($('btnDebugCopy')) {
  $('btnDebugCopy').addEventListener('click', async () => {
    const text = JSON.stringify({ version: 1, config: config, bounds: bounds }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      toast('配置已复制到剪贴板');
    } catch (e) {
      toast('复制失败：' + (e && e.message || e));
    }
  });
}
if ($('btnDebugReload')) {
  $('btnDebugReload').addEventListener('click', () => location.reload());
}
if ($('btnDebugOpenDir')) {
  $('btnDebugOpenDir').addEventListener('click', () => {
    if (typeof API.openConfigDir === 'function') API.openConfigDir();
    else toast('这个平台没有提供打开配置目录的接口');
  });
}


$('setTitle').addEventListener('input', (e) => {
  config.title = e.target.value || 'FClassPal';
  titleInput.value = config.title;
  persist();
});
$('setOpacity').addEventListener('input', (e) => applyOpacity(parseFloat(e.target.value)));
$('setBottom').addEventListener('change', (e) => {
  config.keepBottom = e.target.checked;
  config.alwaysOnTop = false;   // 置顶已弃用
  API.setKeepBottom(config.keepBottom);
  persist();
  toast(config.keepBottom ? '已置底：窗口始终在其他窗口之下' : '已取消置底');
});
$('setAutoLaunch').addEventListener('change', async (e) => {
  const want = e.target.checked;
  let res = { success: true };
  if (typeof API.setAutoLaunch === 'function') {
    try { res = await API.setAutoLaunch(want); } catch (err) { res = { success: false, error: err.message }; }
  }
  config.autoLaunch = want;
  persist();
  if (res && res.success === false) {
    toast('设置自启动失败：' + (res.error || '未知错误'));
    e.target.checked = !want;
    config.autoLaunch = !want;
  } else if (want && res && res.enabled === false) {
    toast('已注册，但系统报告未生效，请检查安全软件拦截');
  } else {
    toast(want ? '已开启开机自启动' : '已关闭开机自启动');
  }
});
$('setLock').addEventListener('change', (e) => {
  config.locked = e.target.checked;
  if (typeof API.setLocked === 'function') API.setLocked(config.locked);
  applyLocked();
  persist();
});
/* 风格切换（v2.2.2 起为下拉栏）。切换瞬间做一次 cross-fade：直接换变量虽然也能看，
 * 但颜色/形状是硬跳的；用 Web Animations 给 widget 一个很短的透明度回补，
 * 观感上是"融"过去的。 */
function switchTheme(t) {
  /* v2.6.8-fix3：内置主题的样式是按需 fetch 的 —— 切过去之前必须先把它取回来，
   * 否则会白一帧（这类包里没有纯色兜底，缺表就是全空）。取包失败就直接切，
   * 至少内置变量还在，界面不会挂。 */
  const card = ((themeInv && themeInv.themes) || []).filter((x) => x && x.id === t)[0];
  if (card && card.webPack && themePackCss[t] == null) {
    ensureWebPackCss(t).then(() => switchThemeNow(t), () => switchThemeNow(t));
    return;
  }
  switchThemeNow(t);
}
function switchThemeNow(t) {
  const prev = currentTheme;
  currentTheme = t;
  config.theme = currentTheme;
  applyTheme(currentTheme);
  // 手动模式下，如果用户没亲手挑过色，就把主色换成新风格的推荐色，
  // 这样"换风格"是整套气质的切换，而不是同一套紫到处套壳。
  // ※ 固定配色主题 CSS 里已经写死了整套 --md3-*，换主色没意义。
  if (config.colorMode === 'manual' && !accentPicked &&
      FIXED_PALETTE_THEMES.indexOf(currentTheme) < 0) {
    const next = THEME_ACCENT[currentTheme];
    if (next && String(config.accentColor).toUpperCase() !== next.toUpperCase()) {
      config.accentColor = next;
      syncSettingsControls();
      applyPaletteChange({ colorMode: 'manual', accentColor: next });
    }
  }
  syncSettingsControls();
  persist();
  // 配色是共用的，底材已经取过就直接用那一份，不必再算 —— 但有个前提：
  // 动态配色主题 + 手上这份配色的明暗方案得对得上。从固定配色主题（黑暗模式下
  // 不重算配色）切过来时，手上那份可能还是亮色方案，必须让主进程按暗色重算。
  // 跟随系统档下，"该用亮色还是暗色方案"由 effectiveDark() 决定（v2.4.5）
  const wantDark = effectiveDark();
  const have = wallInfo && wallInfo.palette;
  if (isDynamicTheme(currentTheme) && (!have || !!have.dark !== wantDark)) {
    applyPaletteChange({ appearance: config.appearance });
  } else if (have) {
    applyPalette(wallInfo.palette);
  }
  motionCrossFade();
  toast(currentTheme === 'glass'
    ? '已切换到液态玻璃风格'
    : '已切换到 ' + (THEME_LABEL[currentTheme] || currentTheme) + ' 风格');
  if (prev !== currentTheme) motionReflowItems();
}

/* ==================== 主题包（.fcpt）管理（v2.5.0）====================
 * 本体只带五套内置皮肤（BUILTIN_THEMES），其余主题以 .fcpt 独立分发。
 * 这一段负责两件事：
 *   ① 启动时把注册表（THEMES / LABEL / ACCENT / 固定配色）和主题包 CSS 拉下来；
 *   ② 主题管理弹窗：切换 / 排序（箭头 + 拖动）/ 删除 / 导入 / 一键装离线包。
 * 三条硬规矩：
 *   · 主题包的 CSS 按包分别注入 `<style data-theme-pack="<id>">`（一包一表，
 *     免得一个包的语法错误把后面的全带走），包里选择器都带
 *     body.theme-<id>，靠树序赢，**不改 builtin 的样式文件**；
 *   · 主题名/作者来自 manifest.json（别人写的），进 innerHTML 一律先转义；
 *   · 顺序只在主进程落盘（config.themeOrder），渲染层不留第二份真相。
 */
const THEME_REPO_URL = 'https://github.com/fangyugit/FClassPal-theme';

/* ---------- 主题风格选择（老样式自绘下拉，v2.5.4 换回来）----------
 * 为什么换回来：v2.5.3 把切换收进「主题管理」弹窗之后，安卓真机上反馈是
 * "主题切不动"——多一层弹窗多一层变数（安卓 WebView 里卡片列表的可点区域、
 * 滚动容器都不如桌面稳），而快速切换本来也不该躲在管理弹窗里。
 * 于是设置面板恢复一条直接的下拉：按钮显示当前主题（色点 + 名字），弹出层是
 * 44px 行高的选项列表，选中项打勾；数据源仍是 THEMES/THEME_LABEL/THEME_ACCENT
 * 注册表，装/删/排序后 applyThemeRegistry → renderThemeOptions 重画。
 * 管理（安装/导入/排序/删除）依旧在主题管理弹窗，两边各管一件事。 */
function renderThemeOptions() {
  const pop = $('themeSelectPop');
  if (!pop) return;
  const cur = THEMES.indexOf(currentTheme) >= 0 ? currentTheme : 'glass';
  pop.innerHTML = THEMES.map((t) =>
    '<button type="button" class="tselect-item" role="option" data-value="' + escapeHtml(t) + '"' +
    ' aria-selected="' + (t === cur ? 'true' : 'false') + '">' +
    '<span class="tselect-dot" style="--c:' + escapeHtml(THEME_ACCENT[t] || '#6750A4') + '"></span>' +
    '<span class="tselect-label">' + escapeHtml(THEME_LABEL[t] || t) + '</span>' +
    (t === cur ? '<svg class="ic tselect-check" aria-hidden="true"><use href="#i-check"/></svg>' : '') +
    '</button>').join('');
  syncThemeSelect();
}

/** 把当前主题同步到下拉按钮（applyTheme / 启动同步都会调） */
function syncThemeSelect() {
  const label = $('themeSelectLabel');
  const dot = $('themeSelectDot');
  if (!label || !dot) return;
  const cur = THEMES.indexOf(currentTheme) >= 0 ? currentTheme : 'glass';
  label.textContent = THEME_LABEL[cur] || cur;
  dot.style.setProperty('--c', THEME_ACCENT[cur] || '#6750A4');
}

function themeSelectOpen(open) {
  const pop = $('themeSelectPop');
  const btn = $('themeSelectBtn');
  if (!pop || !btn) return;
  if (open) {
    /* v2.6.0 根修：下拉打开时挪到 body 上改 fixed 定位。
     * 之前它是 absolute 钉在设置面板里，而 .panel 是 overflow:hidden 的
     * 滚动容器 —— 主题一多（13+ 套 × 44px），弹出层下沿直接被面板剪掉，
     * 后面的选项永远看不到，这就是"切换显示有 bug"的根因。
     * （.panel 带 backdrop-filter，position:fixed 也会被它捕获成包含块，
     *  所以必须真的把节点搬到 body 才能逃出裁剪。） */
    if (pop.parentNode !== document.body) document.body.appendChild(pop);
    pop.style.minWidth = Math.max(btn.getBoundingClientRect().width, 150) + 'px';
    pop.style.right = 'auto';   // 原样式有 right:0，portal 后会和 inline left 打架把层拉宽
    pop.classList.remove('hidden');
    const r = btn.getBoundingClientRect();
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let x = Math.min(Math.max(8, r.right - pw), window.innerWidth - pw - 8);
    let y = r.bottom + 6;
    if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);   // 下方放不下就朝上弹
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
  } else {
    pop.classList.add('hidden');
  }
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

(function bindThemeSelect() {
  const wrap = $('themeSelect');
  const btn = $('themeSelectBtn');
  const pop = $('themeSelectPop');
  if (!wrap || !btn || !pop) return;
  /* 触摸优先：pointerdown/click 都接一次。安卓 WebView 里某些场景 click 会迟到
   * 甚至不来（父容器滚动/machinery），但 pointerup 一定来；两条路都去重后合并。 */
  const pick = (e) => {
    const item = e.target.closest && e.target.closest('.tselect-item');
    if (!item || !item.dataset.value) return;
    themeSelectOpen(false);
    if (item.dataset.value !== currentTheme) switchTheme(item.dataset.value);
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    themeSelectOpen(pop.classList.contains('hidden'));
  });
  pop.addEventListener('click', pick);
  /* 安卓 WebView 里个别场景（父容器滚动判定的那一小会儿）click 会迟到甚至不来，
   * pointerup 一定来。多这一条路不会切两次：切完 currentTheme 已经等于选中值。 */
  pop.addEventListener('pointerup', pick);
  document.addEventListener('click', (e) => {
    /* 下拉可能已被搬到 body（portal），点击判定要同时认 #themeSelectPop */
    if (!(e.target.closest && e.target.closest('#themeSelect, #themeSelectPop'))) themeSelectOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.classList.contains('hidden')) themeSelectOpen(false);
  });
})();

/* ---------- 主题风格下拉只在安卓端显示（v2.6.0，用户明确） ----------
 * 桌面端撤掉这条快速切换（管理都走「主题管理」弹窗）；安卓触屏才留着。
 * 先按 UA 兜底判一次（settings 面板随时可能被打开），env 回来后再校正。 */
let IS_ANDROID = /Android/i.test(navigator.userAgent || '');
/* 本机**真实**是不是安卓：与 IS_ANDROID 分开存，因为调试模式的「平台效果」
 * 会把 IS_ANDROID 改成模拟值，再拿它反推真实平台就会自锁死（切回"本机"还是安卓）。 */
let REAL_ANDROID = IS_ANDROID;
function applyThemePickVisibility(android) {
  IS_ANDROID = !!android;
  const row = $('rowThemePick');
  if (row) row.classList.toggle('hidden', !IS_ANDROID);
  document.body.classList.toggle('is-android', IS_ANDROID);
}
applyThemePickVisibility(IS_ANDROID);

/** 主进程给的卡片列表 → 注册表（顺序就是用户排的顺序；内置五套缺了就补在末尾） */
function applyThemeRegistry(cards) {
  const list = [], label = {}, accent = {}, fixed = [];
  (cards || []).forEach((c) => {
    if (!c || !c.id || list.indexOf(c.id) >= 0) return;
    list.push(c.id);
    label[c.id] = c.name || BUILTIN_LABEL[c.id] || c.id;
    accent[c.id] = c.accent || BUILTIN_ACCENT[c.id] || '#6750A4';
    if (c.fixedPalette !== false) fixed.push(c.id);
  });
  BUILTIN_THEMES.forEach((id) => { if (list.indexOf(id) < 0) list.push(id); });
  THEMES = list;
  FLAT_THEMES = list.filter((t) => GLASS_FAMILY.indexOf(t) < 0);
  THEME_LABEL = label;
  THEME_ACCENT = accent;
  /* v2.6.9b：包的模糊适配标记（内置皮肤不在这里，blurAdjustable 直接认 id） */
  THEME_BLUR = {};
  (cards || []).forEach((c) => { if (c && c.id) THEME_BLUR[c.id] = c.blur === true; });
  FIXED_PALETTE_THEMES = fixed;
  THEME_ACCENT_LIST = Object.keys(THEME_ACCENT).map((k) => THEME_ACCENT[k].toUpperCase());
  renderThemeOptions();   // 注册表一变就重画：装/删/排序之后下拉跟着变
}

/* 一个主题包一个 <style>，绝不拼成一份。
 *
 * 起因（2026-10 真事故）：以前是 THEMES.map(id => themePackCss[id]).join('\n')
 * 塞进同一个 <style id="themePackCss">。CSS 的语法错误在 Blink 里不是"只作废
 * 出错的那条规则"，而是**从出错点往后整份样式表全部丢弃**。于是 ling 的
 * `--t-veil: linear-gradient(...` 少了一个右括号，直接把排在它后面的
 * melody / miku / milk / pochacco / purin / sanrio / teto / tianyi / whale
 * 八套主题的样式一起带走了 —— 用户看到的就是"有些主题点了没反应、贴图全没了"，
 * 而坏掉的那一份自己反倒看起来最正常（它前面的规则都还在）。
 *
 * 一包一表之后，坏包只坏自己，排查范围立刻缩小到一套主题。
 * 元素用 data-theme-pack="<id>" 标记，探针按这个属性找。 */
function injectThemePackCss() {
  const head = document.head;
  const want = THEMES.filter((id) => themePackCss[id]);
  /* 包被删掉 / 被卸载：把它那份表摘掉，别留着旧样式继续生效 */
  Array.from(head.querySelectorAll('style[data-theme-pack]')).forEach((el) => {
    if (want.indexOf(el.getAttribute('data-theme-pack')) < 0) el.remove();
  });
  want.forEach((id) => {
    const key = 'style[data-theme-pack="' + id + '"]';
    let el = head.querySelector(key);
    if (!el) {
      el = document.createElement('style');
      el.setAttribute('data-theme-pack', id);
      head.appendChild(el);           // 追加到 head 尾部 → 排在 style.css 之后，同权重时包赢
    }
    /* 内容没变就别重写：重写会整份重新解析，切主题时白掉一帧 */
    if (el.textContent !== themePackCss[id]) el.textContent = themePackCss[id];
  });
}

/** 没有主进程（安卓壳 / 预览模式）时的兜底清单：只有内置五套，库存为空 */
function localThemeInventory() {
  return {
    spec: 1, current: currentTheme, order: BUILTIN_THEMES.slice(),
    themes: BUILTIN_THEMES.map((id) => ({
      id: id, name: BUILTIN_LABEL[id], accent: BUILTIN_ACCENT[id],
      fixedPalette: BUILTIN_FIXED.indexOf(id) >= 0, builtin: true, installed: true
    })),
    broken: [], bundled: [], hasBundled: false, themesDir: ''
  };
}

/** 拉一次主题清单 + 主题包 CSS。返回 data 或 null（宿主不支持时）
 * v2.6.8f：失败原因要留住 —— 安卓原生 themesList 一失手，退回「只有内置主题」
 * 的表现就是"三丽鸥那些主题全消失了"，而这条路上原来一声不吭，无从排查。 */
let themeInvError = '';
/* v2.6.8-fix3：清单改成"两条腿"——
 *   ① 原生清单（桌面主进程 / 安卓桥接：用户导入的包都在这里）；
 *   ② 同源内置清单（APK 里 www/themepacks/index.json，装配期从随包 .fcpt 解出来）。
 * 用户原话是「直接完全自带内置而不是要补装」，② 就是这句话的实现：
 * 它不经过任何"安装"动作，只要 APK 里有文件就在，原生那条腿真瘸了也不影响。 */
async function loadThemeRegistry() {
  const data = await loadThemeRegistryNative();
  try { await loadBuiltinWebPacks(); } catch (e) { console.warn('[themes] 内置主题清单失败', e); }
  return data;
}
async function loadThemeRegistryNative() {
  if (typeof API.themesList !== 'function') {
    themeInv = themeInv || localThemeInventory();
    return null;
  }
  try {
    const r = await API.themesList();
    if (!r || !r.success || !r.data) {
      themeInvError = (r && r.error) || '宿主没给出主题清单';
      themeInv = themeInv || localThemeInventory();
      return null;
    }
    themeInvError = '';
    themeInv = r.data;
    applyThemeRegistry(r.data.themes);
    if (typeof syncThemeRepairRow === 'function') syncThemeRepairRow();
    if (typeof API.themesCss === 'function') {
      const c = await API.themesCss();
      themePackCss = (c && c.css) || {};
      injectThemePackCss();
      computeThemeCaps();       /* v2.6.8f：包 CSS 到手后重测能力表 */
      syncCapsControls();
    }
    return r.data;
  } catch (e) {
    themeInvError = String((e && e.message) || e);
    console.warn('[themes] 主题清单读取失败', e);
    themeInv = themeInv || localThemeInventory();
    return null;
  }
}

/* ---------- 同源内置主题（v2.6.8-fix3）----------
 * 装配期（mobile/tools/assemble-web.js 的 ②.6 步）把每个随包 .fcpt 解成
 * www/themepacks/<id>/{theme.css, assets/*, preview.png}，并写一份 index.json。
 * 渲染层做的事只有两件：fetch 一次 index.json 拼进注册表；切到某套主题时再
 * fetch 它那一份 theme.css。整套流程没有任何"安装"环节 —— 文件在包里就在。
 * 桌面版 / 浏览器预览模式下没有这份 index.json，fetch 404 就静默跳过。 */
let builtinWebPacks = [];
async function loadBuiltinWebPacks() {
  if (typeof fetch !== 'function') return 0;
  let idx = null;
  try {
    const r = await fetch('themepacks/index.json', { cache: 'force-cache' });
    if (!r.ok) return 0;
    idx = await r.json();
  } catch (e) {
    return 0;      // 没有内置清单：桌面版 / 预览模式的正常情况
  }
  const packs = (idx && idx.packs) || [];
  if (!packs.length) return 0;
  builtinWebPacks = packs;
  if (!themeInv) themeInv = localThemeInventory();
  const have = {};
  (themeInv.themes || []).forEach((t) => { if (t && t.id) have[t.id] = true; });
  let added = 0;
  packs.forEach((p) => {
    if (!p || !p.id || have[p.id]) return;
    /* removable:false —— 内置的东西删不掉（也没有删除按钮），免得用户误删后
     * 发现"补不回来"（原来的补装入口正是这条死路的补丁，现在不需要了）。 */
    themeInv.themes.push({
      id: p.id, name: p.name, version: p.version, author: p.author, desc: p.desc,
      accent: p.accent || '', fixedPalette: p.fixedPalette !== false, blur: p.blur === true,
      builtin: false, installed: true, removable: false, webPack: true,
      cssUrl: p.css, previewUrl: p.preview || ''
    });
    have[p.id] = true;
    added += 1;
  });
  /* 顺序规则与原生清单一致：用户排过的按 themeOrder，没排过的接在后面 */
  const order = (config && config.themeOrder) || [];
  if (order.length) {
    const byId = {};
    themeInv.themes.forEach((t) => { byId[t.id] = t; });
    const sorted = [];
    order.forEach((id) => { if (byId[id]) { sorted.push(byId[id]); delete byId[id]; } });
    Object.keys(byId).forEach((id) => sorted.push(byId[id]));
    themeInv.themes = sorted;
  }
  applyThemeRegistry(themeInv.themes);
  if (typeof syncThemeRepairRow === 'function') syncThemeRepairRow();
  /* 当前用的正好是内置包：先把它的样式取回来，首帧才不会是个空壳 */
  await ensureWebPackCss(currentTheme);
  return added;
}

/** 内置包的样式按需取 —— 只取当前这一套。
 * 不一次全取的理由：十八套包全是贴图，一次性塞进 WebView 就是十几 MB 的
 * 常驻 CSS + 图片解码缓存，手机上换来的是切主题时的一卡。 */
const webPackCssPending = {};
function ensureWebPackCss(id) {
  const card = ((themeInv && themeInv.themes) || []).filter((t) => t && t.id === id)[0];
  if (!card || !card.webPack) return Promise.resolve(false);
  if (themePackCss[id] != null) return Promise.resolve(true);
  if (webPackCssPending[id]) return webPackCssPending[id];
  webPackCssPending[id] = (async () => {
    try {
      const r = await fetch(card.cssUrl || ('themepacks/' + id + '/theme.css'));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      themePackCss[id] = await r.text();
      injectThemePackCss();
      computeThemeCaps();
      syncCapsControls();
      return true;
    } catch (e) {
      console.warn('[themes] 内置主题样式读取失败', id, e);
      delete webPackCssPending[id];      // 允许下次再试
      return false;
    }
  })();
  return webPackCssPending[id];
}

/* ---------- 弹窗渲染（v2.5.2 重做：预览图 / 描述 / 版本 / 作者直接上卡片） ---------- */
function themeThumbHTML(t) {
  const acc = escapeHtml(t.accent || THEME_ACCENT[t.id] || '#6750A4');
  if (t.previewUrl) {
    return '<span class="theme-thumb"><img class="theme-thumb-img" src="' +
      escapeHtml(t.previewUrl) + '" alt="" loading="lazy" draggable="false" /></span>';
  }
  /* 内置五套 / 没带预览图的包：主色渐变占位块，不空着 */
  return '<span class="theme-thumb theme-thumb-ph" style="--c:' + acc + '"></span>';
}

function themeCardHTML(t, idx, total) {
  const cur = t.id === currentTheme;
  const upd = themeUpdates.some((u) => u.id === t.id);   // v2.6.8f：自动检测到有新版
  const btns = [];
  btns.push('<button class="theme-mini" type="button" data-act="up" title="上移"' +
    (idx === 0 ? ' disabled' : '') + '>' + svgIcon('i-up') + '</button>');
  btns.push('<button class="theme-mini" type="button" data-act="down" title="下移"' +
    (idx === total - 1 ? ' disabled' : '') + '>' + svgIcon('i-down') + '</button>');
  if (!t.builtin) {
    btns.push('<button class="theme-mini danger" type="button" data-act="del" title="删除这个主题包">' +
      svgIcon('i-trash') + '</button>');
    /* v2.6.9b：主题包都给「检查更新」——旧包 manifest 没带 repo 时，
     * 主进程兜底到官方主题仓库（fangyugit/FClassPal-theme）。 */
    btns.push('<button class="theme-mini" type="button" data-act="upd" title="检查更新（GitHub）">' +
      svgIcon('i-refresh') + '</button>');
  }
  const meta = [];
  meta.push(t.builtin ? '内置' : 'v' + (t.version || '1.0.0'));
  if (t.author) meta.push('作者 ' + t.author);
  return '<div class="theme-card' + (cur ? ' is-current' : '') + '" data-id="' + escapeHtml(t.id) + '"' +
    ' role="button" tabindex="0" title="' + escapeHtml(t.desc || t.name || t.id) + '">' +
    themeThumbHTML(t) +
    '<span class="theme-info">' +
      '<span class="theme-line1"><span class="theme-name">' + escapeHtml(t.name || t.id) + '</span>' +
      (upd ? '<span class="theme-tag upd">可更新</span>' : '') +
      (cur ? '<span class="theme-tag current">使用中</span>' : '') + '</span>' +
      (t.desc ? '<span class="theme-desc">' + escapeHtml(t.desc) + '</span>' : '') +
      '<span class="theme-meta">' + escapeHtml(meta.join(' · ')) + '</span>' +
    '</span>' +
    '<span class="theme-card-btns">' + btns.join('') + '</span>' +
    '</div>';
}

function bundledCardHTML(b) {
  return '<div class="theme-card" data-bundled="' + escapeHtml(b.file) + '" role="button" tabindex="0"' +
    ' title="' + escapeHtml(b.desc || b.name) + '">' +
    (b.accent
      ? '<span class="theme-thumb theme-thumb-ph" style="--c:' + escapeHtml(b.accent) + '"></span>'
      : '<span class="theme-thumb theme-thumb-ph"></span>') +
    '<span class="theme-info">' +
      '<span class="theme-line1"><span class="theme-name">' + escapeHtml(b.name) + '</span></span>' +
      (b.desc ? '<span class="theme-desc">' + escapeHtml(b.desc) + '</span>' : '') +
      '<span class="theme-meta">' + escapeHtml(b.id || '离线包') + '</span>' +
    '</span>' +
    '<span class="theme-card-btns"><button class="theme-mini" type="button" data-act="install"' +
    ' title="装进来">' + svgIcon('i-download') + '</button></span>' +
    '</div>';
}

function renderThemeModal() {
  const list = $('themeList');
  if (!list) return;
  if (!themeInv) themeInv = localThemeInventory();
  const themes = themeInv.themes || [];
  list.innerHTML = themes.map((t, i) => themeCardHTML(t, i, themes.length)).join('');

  const bund = (themeInv.bundled || []).filter((b) => !b.installed);
  const box = $('themeBundledBox');
  if (box) {
    box.classList.toggle('hidden', bund.length === 0);
    const bl = $('themeBundledList');
    if (bl) bl.innerHTML = bund.map(bundledCardHTML).join('');
  }
  const broken = themeInv.broken || [];
  const bx = $('themeBrokenBox');
  if (bx) {
    bx.classList.toggle('hidden', broken.length === 0);
    const xl = $('themeBrokenList');
    if (xl) {
      xl.innerHTML = broken.map((b) =>
        '<div class="theme-card broken"><span class="theme-name">' + escapeHtml(b.id) + '</span>' +
        '<span class="theme-tag" title="' + escapeHtml(b.error) + '">读不出来</span></div>').join('');
    }
  }
  // 宿主没有主进程（安卓壳）时，导入/文件夹按钮直接禁掉，别让用户点了没反应
  const canInstall = typeof API.themesInstall === 'function' ||
    typeof API.themesInstallFiles === 'function';
  ['btnThemeInstall', 'btnThemeFolder'].forEach((id) => {
    const b = $(id);
    if (b) b.disabled = !canInstall;
  });
}

function openThemeModal() {
  const m = $('themeModal');
  if (!m) return;
  m.classList.remove('hidden');
  renderThemeModal();
  loadThemeRegistry().then(() => renderThemeModal());
}
function closeThemeModal() {
  const m = $('themeModal');
  if (m) m.classList.add('hidden');
}

/* ---------- 变更：导入 / 装离线包 / 删除 / 排序 ---------- */
async function afterThemeMutation(r, okMsg) {
  if (!r || !r.success) { toast((r && r.error) || '操作失败'); return; }
  /* v2.5.3-fix 加固：宿主返回短了（安卓原生删包不带 data）也不许把弹窗打崩 ——
   * 清单拿不到就沿用现状，主题功能至少保持可用。 */
  if (r.data && r.data.themes) themeInv = r.data;
  else themeInv = themeInv || localThemeInventory();
  applyThemeRegistry(themeInv.themes || []);
  if (typeof API.themesCss === 'function') {
    const c = await API.themesCss();
    themePackCss = (c && c.css) || {};
    injectThemePackCss();
    computeThemeCaps();       /* v2.6.8f：装/删包之后能力表要重测 */
    syncCapsControls();
  }
  // 删掉的正好是当前在用的 → 主进程已经把它落回基线，这里跟着切
  if (r.theme && r.theme !== currentTheme) switchTheme(r.theme);
  renderThemeModal();
  if (okMsg) toast(okMsg);
}

async function installThemeFromFile() {
  /* v2.6.8-fix3：安卓端导入优先走 WebView 自己的文件选择器（<input type=file>）。
   * 原来只有 SAF（原生 pickPack）一条路，真机上报"点了没反应"就是它：有的 ROM
   * 选完回来不给 URI / 只放进 clipData、隐私选择器连文件名都不给。input 这条路
   * 由 Chromium 自己的 chooser 撑，选中的 File 在页面里直接读成 base64 交给
   * 原生 themeInstall 落盘 —— 同一条落盘逻辑，少一层系统交互的变数。
   * 拿不到 input 能力（老宿主）就退回原来的 SAF 路径。 */
  let r = null;
  if (typeof API.themesInstallFiles === 'function') {
    try { r = await API.themesInstallFiles(); }
    catch (e) { r = { success: false, error: String((e && e.message) || e) }; }
    if (r && r.unsupported) r = null;      // 这个宿主没有 input 能力 → 走 SAF
  }
  if (!r) {
    if (typeof API.themesInstall !== 'function') return;
    r = await API.themesInstall();
  }
  if (!r || r.canceled) return;
  /* v2.6.6：安卓支持一次选多个包，于是结果变成了"一个批次"。
   * 成功几套、失败几套（带原生给的原因）、有没有因为太多被跳过，都要说清楚 ——
   * 旧版只报第一条，"装了 5 套只成功 1 套"时用户根本不知道剩下的去哪了。
   * 桌面端仍然是一次一个，r.count 缺省时走老文案。 */
  let msg;
  if (r.success) {
    const cnt = r.count || 1;
    msg = '已装上' + (cnt > 1 ? ' ' + cnt + ' 套' : (r.installed ? '「' + r.installed.name + '」' : ''));
    if (r.failed && r.failed.length) {
      msg += '；' + r.failed.length + ' 套没装上：' +
        ((r.failed[0] && r.failed[0].error) || '原因未知');
    }
    if (r.skipped) msg += '；另有 ' + r.skipped + ' 个文件太多没处理，下次再选';
  } else {
    msg = '没装上：' + (r.error || '未知错误');
  }
  await afterThemeMutation(r, msg);
}

/* v2.6.8f：随包主题补装行 —— 只有"带了包却没装上"时才露出来（安卓上的救命入口） */
function syncThemeRepairRow() {
  const row = $('rowThemeRepair');
  if (!row) return;
  const pend = ((themeInv && themeInv.bundled) || []).filter((b) => b && !b.installed && b.file);
  row.classList.toggle('hidden', pend.length === 0);
  const btn = $('btnThemeRepair');
  if (btn && pend.length) btn.textContent = '补装随包主题（' + pend.length + ' 套）';
}
if ($('btnThemeRepair')) {
  $('btnThemeRepair').addEventListener('click', async () => {
    const btn = $('btnThemeRepair');
    if (btn) btn.disabled = true;
    const n = await autoInstallBundledPacks();
    if (btn) btn.disabled = false;
    if (!n) toast(themeInstallFails.length ? '补装失败：' + themeInstallFails[0] : '没有需要补装的主题');
    syncThemeRepairRow();
  });
}

async function installBundledTheme(file) {
  if (typeof API.themesInstallBundled !== 'function') return;
  const r = await API.themesInstallBundled(file);
  const n = r && r.success && r.installed ? '「' + r.installed.name + '」' : '';
  await afterThemeMutation(r, r && r.success ? '已装上 ' + n : '');
}

/* ---------- 随包主题自动补装（v2.5.4）----------
 * 安卓真机上反馈"附带的主题用不了"：得用户自己在弹窗里逐项点一下才装得进来，
 * 而那层随包列表在某些机型上点不响（SAF/隐私选择器的同一批兼容问题）。
 * → 启动后静默把还没装的随包主题补上。装完它们自然移出"随包"清单，
 *   下次启动一件挂也没有（幂等，不留额外开销）。 */
/* v2.6.8f：补装失败记录（调试台展示） */
let themeInstallFails = [];

async function autoInstallBundledPacks() {
  if (typeof API.themesInstallBundled !== 'function') return 0;
  const pend = ((themeInv && themeInv.bundled) || []).filter((b) => b && !b.installed && b.file);
  if (!pend.length) return 0;
  let n = 0;
  const fails = [];
  for (const b of pend) {
    try {
      const r = await API.themesInstallBundled(b.file);
      if (r && r.success) n++;
      else fails.push((b.name || b.file) + '（' + ((r && (r.error || r.broken)) || '未知原因') + '）');
    } catch (e) {
      fails.push((b.name || b.file) + '（' + ((e && e.message) || e) + '）');
      console.warn('[themes] 随包主题补装失败', b.file, e);
    }
  }
  if (n) {
    await loadThemeRegistry();   // 重新拉清单 + 包 CSS，新主题立刻出现在下拉里
    toast('已自动装上 ' + n + ' 套随包主题');
  }
  /* v2.6.8f：装不上不许静默 —— 安卓上「主题管理」界面是藏起来的，
   * 补装失败原来完全不可见，用户只能看到"主题全没了"。 */
  if (fails.length) {
    themeInstallFails = fails;
    toast('有 ' + fails.length + ' 套随包主题没装上：' + fails[0] +
      (fails.length > 1 ? ' 等（详情见调试台）' : ''));
  }
  return n;
}

/** 启动期的主题清单加载 + 随包补装（带重试）
 * 安卓原生 themesList 偶发失败时，原来直接退回「只有内置主题」，看起来就是
 * 用户装的/预装的主题包全消失了。这里失败后隔 1.5s 再试一次，两次都拿不到
 * 就把原因说出来（toast + 调试台），别让人对着一个空列表猜。
 * alreadyLoaded=true 表示调用方刚刚 loadThemeRegistry() 过，不用再拉一遍。 */
async function bootThemes(alreadyLoaded) {
  if (!alreadyLoaded) await loadThemeRegistry();
  await autoInstallBundledPacks();
  const packsOf = () => ((themeInv && themeInv.themes) || []).filter((t) => t && !t.builtin).length;
  if (packsOf() === 0) {
    await new Promise((r) => setTimeout(r, 1500));
    await loadThemeRegistry();
    await autoInstallBundledPacks();
    if (packsOf() === 0 && themeInvError) {
      toast('主题清单读取失败：' + themeInvError + '（重启应用可再试）');
    }
  }
}

/* v2.6.9b：主题包应用内检查更新 —— 主进程按包里的 manifest.repo 拉
 * GitHub 最新 release 的 <id>.fcpt，包内版本比已装的新才装（防假更新） */
let themeUpdBusy = {};
async function checkThemePackUpdate(id) {
  if (typeof API.themesCheckUpdate !== 'function') { toast('当前环境不支持检查更新'); return; }
  if (themeUpdBusy[id]) return;
  themeUpdBusy[id] = true;
  toast('正在检查「' + (THEME_LABEL[id] || id) + '」的更新…');
  let r = null;
  try { r = await API.themesCheckUpdate(id); }
  catch (e) { r = { success: false, error: String(e && e.message || e) }; }
  themeUpdBusy[id] = false;
  if (!r || !r.success) { toast((r && r.error) || '检查更新失败'); return; }
  if (!r.updated) {
    themeUpdates = themeUpdates.filter((u) => u.id !== id);   // 手动查过确认没更新，摘掉提醒标
    syncThemeUpdateBadge();
    toast('已是最新（v' + (r.version || '1.0.0') + '）'); return;
  }
  themeUpdates = themeUpdates.filter((u) => u.id !== id);
  await afterThemeMutation(r, '「' + (THEME_LABEL[id] || id) + '」已更新到 v' + (r.version || ''));
}

/* ---------- 主题包自动检查更新 + 提醒（v2.6.8f） ----------
 * 启动 8 秒后静默跑一次（轻量：主进程只比 release 资产时间戳，不下载包）。
 * 有新版：toast 提醒 + 「主题管理」按钮带数量标 + 弹窗卡片挂「可更新」标签；
 * 真正的更新仍走卡片上的「检查更新」按钮（下载 + 包内版本比对 + 安装）。 */
let themeUpdates = [];
function syncThemeUpdateBadge() {
  const btn = $('btnThemeManage');
  if (!btn) return;
  const n = themeUpdates.length;
  btn.textContent = n ? '安装 / 排序 / 导入（' + n + ' 套可更新）' : '安装 / 排序 / 导入';
  btn.classList.toggle('has-update', n > 0);
}
async function autoCheckThemeUpdates() {
  if (typeof API.themesCheckUpdates !== 'function') return;   // 预览模式 / 旧宿主
  let r = null;
  try { r = await API.themesCheckUpdates(); } catch (e) { return; }
  if (!r || !r.success || !Array.isArray(r.updates)) return;
  themeUpdates = r.updates;
  syncThemeUpdateBadge();
  if (themeUpdates.length) {
    const names = themeUpdates.slice(0, 3).map((u) => u.name || u.id).join('、');
    toast('检测到 ' + themeUpdates.length + ' 套主题有更新：' + names +
      (themeUpdates.length > 3 ? ' 等' : '') + '，去「主题管理」更新');
    if (!$('themeModal').classList.contains('hidden')) renderThemeModal();
  }
}
setTimeout(autoCheckThemeUpdates, 8000);


async function removeThemePack(id) {
  if (typeof API.themesRemove !== 'function') return;
  const t = (themeInv.themes || []).filter((x) => x.id === id)[0];
  const name = (t && t.name) || id;
  if (!confirm('删除主题包「' + name + '」？\n\n只从本机删掉这套皮肤，重新导入就能装回来。')) return;
  const r = await API.themesRemove(id);
  await afterThemeMutation(r, r && r.success ? '已删除「' + name + '」' : '');
}

async function commitThemeOrder(ids) {
  if (typeof API.themesReorder !== 'function') return;
  const r = await API.themesReorder(ids);
  if (!r || !r.success) { toast((r && r.error) || '排序失败'); return; }
  const byId = {};
  (themeInv.themes || []).forEach((t) => { byId[t.id] = t; });
  themeInv.order = r.order;
  themeInv.themes = r.order.map((x) => byId[x]).filter(Boolean);
  applyThemeRegistry(themeInv.themes);
  renderThemeModal();
}

async function moveTheme(id, dir) {
  const ids = (themeInv.themes || []).map((t) => t.id);
  const i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  const tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;
  await commitThemeOrder(ids);
}

/* ---------- 弹窗交互 ---------- */
let themeDrag = null;
let themeClickSuppress = false;

(function bindThemeModal() {
  const list = $('themeList');
  if (!list) return;

  // 拖动排序：卡片整块可拖，但按在按钮上不算拖动（否则点删除会顺手把顺序搅乱）
  list.addEventListener('pointerdown', (e) => {
    const card = e.target.closest && e.target.closest('.theme-card');
    if (!card || !card.dataset.id || (e.target.closest && e.target.closest('button'))) return;
    themeDrag = { card: card, y0: e.clientY, active: false };
    if (card.setPointerCapture) { try { card.setPointerCapture(e.pointerId); } catch (err) { /* 捕获失败也能拖 */ } }
  });
  list.addEventListener('pointermove', (e) => {
    if (!themeDrag) return;
    if (!themeDrag.active) {
      // 5px 死区：手指/鼠标轻微抖动不该被当成排序，否则"点一下换风格"会经常失手
      if (Math.abs(e.clientY - themeDrag.y0) < 5) return;
      themeDrag.active = true;
      themeDrag.card.classList.add('is-dragging');
    }
    e.preventDefault();
    const cards = Array.prototype.slice.call(list.querySelectorAll('.theme-card'));
    const after = cards.filter((c) => c !== themeDrag.card).find((c) => {
      const r = c.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (after) list.insertBefore(themeDrag.card, after);
    else list.appendChild(themeDrag.card);
  });
  const endDrag = () => {
    if (!themeDrag) return;
    const d = themeDrag;
    themeDrag = null;
    d.card.classList.remove('is-dragging');
    if (!d.active) return;
    // 拖完紧跟的 click 要吞掉，不然松手瞬间还会切一次主题
    themeClickSuppress = true;
    setTimeout(() => { themeClickSuppress = false; }, 0);
    const ids = Array.prototype.slice.call(list.querySelectorAll('.theme-card'))
      .map((c) => c.dataset.id).filter(Boolean);
    commitThemeOrder(ids);
  };
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);

  list.addEventListener('click', (e) => {
    const card = e.target.closest && e.target.closest('.theme-card');
    if (!card) return;
    const btn = e.target.closest && e.target.closest('button');
    if (btn) {
      const act = btn.dataset.act;
      if (act === 'del') removeThemePack(card.dataset.id);
      else if (act === 'upd') checkThemePackUpdate(card.dataset.id);
      else if (act === 'up' || act === 'down') moveTheme(card.dataset.id, act === 'up' ? -1 : 1);
      return;
    }
    if (themeClickSuppress) return;
    if (card.dataset.id && card.dataset.id !== currentTheme) switchTheme(card.dataset.id);
    renderThemeModal();
  });
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest && e.target.closest('.theme-card');
    if (!card || !card.dataset.id) return;
    e.preventDefault();
    if (card.dataset.id !== currentTheme) switchTheme(card.dataset.id);
    renderThemeModal();
  });

  const bl = $('themeBundledList');
  if (bl) {
    bl.addEventListener('click', (e) => {
      const card = e.target.closest && e.target.closest('.theme-card');
      if (!card || !card.dataset.bundled) return;
      installBundledTheme(card.dataset.bundled);
    });
  }
})();

if ($('btnThemeManage')) $('btnThemeManage').addEventListener('click', openThemeModal);
/* v2.6.9b：安卓端下拉旁边的「导入」（主题管理行在安卓上藏掉了） */
if ($('btnThemeQuickImport')) $('btnThemeQuickImport').addEventListener('click', installThemeFromFile);

/* v2.6.9b：界面版本（安卓）—— WearOS 版是纯 Java 原生界面，点一下直接开。
 * 回来就靠 wear 界面的返回键（触屏版 Activity 还在底下）。 */
(function bindUiModeSeg() {
  const seg = $('uiModeSeg');
  if (!seg) return;
  seg.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.seg-btn');
    if (!b) return;
    if (b.dataset.ui !== 'wear') { toast('当前就是触屏版界面'); return; }
    if (!REAL_ANDROID) { toast('WearOS 界面只在安卓版里提供'); return; }
    if (typeof API.openWearUi !== 'function') { toast('当前环境不支持 WearOS 界面'); return; }
    API.openWearUi().then((r) => {
      if (!(r && r.opened)) toast('没能打开 WearOS 界面：' + ((r && r.error) || '未知原因'));
    }).catch(() => toast('没能打开 WearOS 界面'));
  });
})();
if ($('btnThemeModalClose')) $('btnThemeModalClose').addEventListener('click', closeThemeModal);
if ($('btnThemeInstall')) $('btnThemeInstall').addEventListener('click', installThemeFromFile);
if ($('btnThemeFolder')) {
  $('btnThemeFolder').addEventListener('click', async () => {
    if (typeof API.themesOpenFolder !== 'function') return;
    const r = await API.themesOpenFolder();
    if (r && !r.success) toast('打不开主题文件夹：' + (r.error || '未知错误'));
  });
}
['btnThemeRepoLink'].forEach((id) => {
  const b = $(id);
  if (b) b.addEventListener('click', () => API.openExternal(THEME_REPO_URL));
});

/* ---------- 主色来源：莫奈取色 / 手动指定 ----------
 * 两种模式走同一条派生链路（主进程 SchemeTonalSpot），差别只在于 source color
 * 来自壁纸聚类打分还是用户手选。选完立即向主进程要一份新的 palette 写进 CSS 变量。
 * 三套动态配色主题（液态玻璃/MD3/Fluent）共用这套控件；固定配色主题不显示。 */
async function requestPalette(patch) {
  if (typeof API.getPalette !== 'function') return null;
  try {
    return await API.getPalette(patch);
  } catch (e) {
    console.warn('[palette]', e);
    return null;
  }
}

function describePalette(p) {
  const el = $('paletteInfo');
  if (!el) return;
  /* 手动模式下直接把用户挑的那个色写出来——这是"选色生效了"最直接的反馈，
   * 不必等 palette 回来（palette 是异步的，写它会让数字闪一下才稳定）。 */
  if (config.colorMode === 'manual') {
    el.textContent = '手动 · ' + String(config.accentColor || '').toUpperCase();
    return;
  }
  if (!p) {
    // 浏览器预览没有主进程也没有壁纸，别报"取色失败"吓人
    el.textContent = PREVIEW_MODE ? '预览模式 · 基线色' : '取色失败';
    return;
  }
  if (p.preview) { el.textContent = '预览近似色 · ' + String(p.source || '').toUpperCase(); return; }
  el.textContent = p.dynamic ? ('壁纸 · ' + String(p.source || '').toUpperCase()) : '灰白壁纸 · 基线色';
}

async function applyPaletteChange(patch) {
  const p = await requestPalette(patch || { colorMode: config.colorMode, accentColor: config.accentColor });
  if (!p) { describePalette(null); return; }
  if (wallInfo) wallInfo.palette = p;   // 之后切风格直接用这一份，不必再算
  applyPalette(p);
  describePalette(p);
  motionCrossFade();
}

/* 原生取色器拖动时是连续 input 事件：每次都发 IPC 太浪费，
 * 但只在 change 时才生效又会让用户觉得"拖了半天没反应"（旧版就是这样，
 * 还写了没人读的 --md3-swatch）。折中：input 里 120ms 防抖去求一次 palette，
 * 手动派生不走聚类（只是 HCT 换算），一次 <1ms，拖起来就是实时的。 */
let accentInputTimer = 0;
function accentLivePreview(hex) {
  config.accentColor = hex;
  config.colorMode = 'manual';
  $('accentHex').textContent = String(hex).toUpperCase();
  clearTimeout(accentInputTimer);
  accentInputTimer = setTimeout(() => {
    applyPaletteChange({ colorMode: 'manual', accentColor: config.accentColor });
  }, 120);
}

$('colorModeSeg').addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || !btn.dataset.mode) return;
  const wasAuto = config.colorMode !== 'manual';
  config.colorMode = btn.dataset.mode;
  // 从"莫奈取色"切到"手动指定"时，起点用当前风格的推荐主色：
  // 用户还没挑过色（仍是别的风格的默认值）才替换，挑过就尊重用户。
  if (config.colorMode === 'manual' && wasAuto) {
    const cur = String(config.accentColor || '').toUpperCase();
    if (!accentPicked && (cur === '' || THEME_ACCENT_LIST.indexOf(cur) >= 0)) {
      config.accentColor = THEME_ACCENT[currentTheme] || config.accentColor;
    }
  }
  syncSettingsControls();
  persist();
  applyPaletteChange({ colorMode: config.colorMode, accentColor: config.accentColor });
  toast(config.colorMode === 'manual' ? '已切换为手动指定主色' : '已切换为壁纸莫奈取色');
});

$('accentColor').addEventListener('input', (e) => {
  accentLivePreview(e.target.value);
});
$('accentColor').addEventListener('change', (e) => {
  accentPicked = true; config.accentPicked = true;
  clearTimeout(accentInputTimer);
  config.accentColor = e.target.value;
  config.colorMode = 'manual';
  syncSettingsControls();
  persist();
  applyPaletteChange({ colorMode: 'manual', accentColor: config.accentColor });
});

$('swatches').addEventListener('click', (e) => {
  const btn = e.target.closest('.swatch');
  if (!btn || !btn.dataset.color) return;
  accentPicked = true; config.accentPicked = true;
  config.accentColor = btn.dataset.color;
  config.colorMode = 'manual';
  syncSettingsControls();
  persist();
  applyPaletteChange({ colorMode: 'manual', accentColor: config.accentColor });
});

$('setRealtime').addEventListener('change', async (e) => {
  const want = e.target.checked;
  config.realtime = want;
  persist();
  if (want) {
    const ok = await startRealtimeBackdrop();
    toast(ok ? '已开启实时桌面模糊' : '开启失败，已退回静态壁纸底材');
    if (!ok) { config.realtime = false; e.target.checked = false; persist(); }
  } else {
    stopRealtimeBackdrop();
    toast('已关闭实时模糊，改用静态壁纸底材');
  }
});

/* ---------- 明暗模式 + 自定义背景的事件绑定（v2.4.0） ---------- */
const appearanceSeg = $('appearanceSeg');
if (appearanceSeg) {
  appearanceSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !btn.dataset.appearance) return;
    setAppearance(btn.dataset.appearance);
  });
}

/* 系统明暗变化（v2.4.5）：只有「跟随系统」档要理会 —— 明写 light/dark 的配置，
 * 系统怎么切都与本应用无关（用户明确选了那一档，别去"帮忙"改）。
 * 主进程另有 wallpaper-changed 推一份按新明暗重算好的底材/配色给动态主题，
 * 所以这里只管把界面这一层切过去（静态主题靠的正是这一层）。 */
if (API.onSystemAppearanceChanged) {
  API.onSystemAppearanceChanged((info) => {
    systemDark = !!(info && info.isDark);
    if (!config || config.appearance !== 'auto') return;
    refreshAppearance();
  });
}

/* ---------- 图标外观的事件绑定（v2.4.2 起） ---------- */
const iconFitSeg = $('iconFitSeg');
if (iconFitSeg) {
  iconFitSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !btn.dataset.fit) return;
    setIconFit(btn.dataset.fit);
  });
}
const iconBorderSeg = $('iconBorderSeg');
if (iconBorderSeg) {
  iconBorderSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !btn.dataset.border) return;
    setIconBorder(btn.dataset.border);
  });
}
const iconShapeSeg = $('iconShapeSeg');
if (iconShapeSeg) {
  iconShapeSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !btn.dataset.shape) return;
    setIconShape(btn.dataset.shape);
  });
}
/* 圆角滑块：input 事件里就生效（拖动即时预览）—— setIconRadius 内部有同值短路，
 * 所以每次 input 不会重复落盘，真正的持久化只在值真的变了那一次发生。 */
const iconRadiusEl = $('iconRadius');
if (iconRadiusEl) {
  iconRadiusEl.addEventListener('input', (e) => setIconRadius(e.target.value));
}
const iconRingColorEl = $('iconRingColor');
if (iconRingColorEl) {
  iconRingColorEl.addEventListener('input', (e) => {
    // 拖动取色器即时预览，但不落盘 —— 与主色取色器同一套手感
    const hex = normalizeHex(e.target.value);
    if (!hex) return;
    config.iconRingColor = hex;
    refreshIconLook();
    const span = $('iconRingHex');
    if (span) span.textContent = hex.toUpperCase();
  });
  iconRingColorEl.addEventListener('change', (e) => setIconRingColor(e.target.value));
}
if ($('btnIconRingClear')) {
  $('btnIconRingClear').addEventListener('click', () => setIconRingColor(''));
}
if ($('iconMono')) {
  $('iconMono').addEventListener('change', (e) => setIconMono(e.target.checked));
}

if ($('setBgOn')) {
  $('setBgOn').addEventListener('change', async (e) => {
    const want = e.target.checked;
    if (want && !bgConfig().path) {
      // 先选图再打开：没图可用的开关是个死状态
      const picked = await pickBgImage();
      if (!picked) { e.target.checked = false; return; }
      return;
    }
    bgSet({ enabled: want }, true);
    toast(want ? '已启用自定义背景' : '已切回壁纸底材');
  });
}
if ($('btnBgPick')) $('btnBgPick').addEventListener('click', () => { pickBgImage(); });
if ($('btnBgClear')) {
  $('btnBgClear').addEventListener('click', () => {
    bgInfo = null;
    bgSet({ enabled: false, path: '' }, true);
    refreshWallpaper(true);   // 底材回到壁纸：强制重取一次（之前被自定义图挡着没画）
    toast('已清除自定义背景');
  });
}
/* 五个参数滑块：拖动是高频操作，只重画底材 + 存盘（防抖），不重算配色 */
[['setBgImgBlur', 'blur', 'bgBlurVal', 'px'],
 ['setBgMask', 'mask', 'bgMaskVal', '%'],
 ['setBgScale', 'scale', 'bgScaleVal', '%'],
 ['setBgX', 'offsetX', 'bgXVal', '%'],
 ['setBgY', 'offsetY', 'bgYVal', '%']].forEach(([id, key, labelId, unit]) => {
  const el = $(id);
  if (!el) return;
  el.addEventListener('input', (e) => {
    const v = Number(e.target.value) || 0;
    config.background = Object.assign(bgConfig(), { [key]: v });
    const lb = $(labelId);
    if (lb) lb.textContent = v + unit;
    applyCustomBackground();
    persist();
  });
});
if ($('bgFitSelect')) {
  $('bgFitSelect').addEventListener('change', (e) => {
    bgSet({ fit: e.target.value || 'cover' }, false);
  });
}

$('btnSizeUp').addEventListener('click', () => changeSize(40));
$('btnSizeDown').addEventListener('click', () => changeSize(-40));
function changeSize(delta) {
  if (config && config.locked) { toast('位置已锁定，请先解锁'); return; }
  bounds.width = Math.max(MIN_W, bounds.width + delta);
  bounds.height = Math.max(MIN_H, bounds.height + delta * 0.9);
  API.setBounds(bounds);
  // 这里以前要重画置换贴图。现在方向场由 SVG 滤镜按轮廓现算，与像素尺寸无关，
  // 改尺寸不需要任何重算，删掉即可。
  $('sizeVal').textContent = `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`;
  persist();
}
$('btnResetPos').addEventListener('click', () => {
  if (config && config.locked) { toast('位置已锁定，请先解锁'); return; }
  bounds.x = 100; bounds.y = 100;
  API.setBounds(bounds);
  persist();
  toast('窗口位置已重置');
});

/* ---------- 关于（设置面板底部）：版本号连点重置 / 检测更新 / GitHub ---------- */
const GITHUB_URL = 'https://github.com/fangyugit/FClassPal';
if (typeof API.getAppVersion === 'function') {
  API.getAppVersion().then((v) => {
    const el = document.getElementById('aboutVersion');
    if (el && v) el.textContent = 'v' + v;
  }).catch(() => {});
}
$('aboutGithub').addEventListener('click', () => { API.openExternal(GITHUB_URL); });

/* --- 检测更新（v2.5.0 起比对 GitHub 正式 release；v2.6.2 起有更新就弹窗看日志）---
 * 主进程那边有两级链路（直连 → DoH over IP 直连），本机 hosts 把 github
 * 域名钉到 127.0.0.1 也能通，所以这里不再提示"网络不可用"那类含糊文案。
 * v2.6.2：以前发现新版只 toast 一句就把人扔到浏览器，更新日志完全看不到。
 * 现在把该 release 的正文摆进弹窗，给「忽略此版本」「去更新」两个出口。 */
async function runCheckUpdate(silent) {
  const b = $('btnCheckUpdate');
  const old = b ? b.textContent : '';
  if (b) { b.disabled = true; b.textContent = '检测中…'; }
  try {
    /* v2.6.9：带上通道 —— stable 只比正式 release，pre 连 beta 一起比 */
    const ch = updateChannel();
    const opts = { channel: ch };
    if (config.updateApi) opts.apiBase = config.updateApi;
    const r = await API.checkUpdate(opts);
    if (!r || !r.success) {
      if (!silent) toast('检测失败：' + ((r && r.error) || '网络不可达，稍后再试'));
    } else if (r.update) {
      /* 用户明确忽略过的版本：手动检测仍然提示（他自己点的），
       * 自动检测则安静跳过 —— 不然每次开机都弹一遍会很烦。 */
      const ignored = config.ignoredUpdate && String(config.ignoredUpdate) === String(r.latest);
      if (!(silent && ignored)) showUpdateDialog(r);
    } else if (!silent) {
      toast('已是最新版本（v' + r.current + '，' +
        (ch === 'pre' ? '预发布通道' : '稳定通道') + '）');
    }
  } catch (e) {
    if (!silent) toast('检测失败：' + (e && e.message || e));
  }
  if (b) { b.disabled = false; b.textContent = old; }
}
$('btnCheckUpdate').addEventListener('click', () => { runCheckUpdate(false); });

/* --- 更新通道（v2.6.9）：稳定版 / 预发布 ---
 * 稳定版只跟正式 release 比；预发布把 -beta 这类也算候选。
 * 主进程 check-update 按 channel 过滤，并做带预发布号的版本比较
 * （同号时 release > prerelease，2.6.9-beta > 2.6.8）。 */
function updateChannel() { return config.updateChannel === 'pre' ? 'pre' : 'stable'; }
function syncChannelSeg() {
  const seg = $('channelSeg');
  if (!seg) return;
  const ch = updateChannel();
  seg.querySelectorAll('.seg-btn').forEach((b) => {
    b.setAttribute('aria-pressed', b.dataset.ch === ch ? 'true' : 'false');
  });
}
if ($('channelSeg')) {
  $('channelSeg').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      const ch = b.dataset.ch === 'pre' ? 'pre' : 'stable';
      if (updateChannel() === ch) return;
      config.updateChannel = ch;
      config.updateChannelSet = true;
      persist();
      syncChannelSeg();
      toast(ch === 'pre'
        ? '更新通道：预发布（能看到 beta 版）'
        : '更新通道：稳定版（只推正式版）');
    });
  });
}

/* --- 连点版本号 20 次 → 恢复出厂（v2.5.0）---
 * 流程：连点 20 次（2.5 秒内不续点就清零）→ 第一道风险弹窗 → 确认后
 * 第二道弹窗的确认按钮**锁 15 秒**（倒计时展示，防止无脑连点确认）
 * → 两次都同意才真的清配置重启。 */
let resetTaps = 0, resetTapTimer = null, resetCountdown = null;
$('aboutVersion').addEventListener('click', () => {
  /* v2.6.2：长按进调试模式占据了同一个按钮，所以长按触发后要吞掉这一串 click
   * （否则长按 1.2 秒 = 连点若干次，会把重置流程点出来） */
  if (pressFired) { pressFired = false; return; }
  if (Date.now() < suppressTapsUntil) return;
  resetTaps++;
  clearTimeout(resetTapTimer);
  resetTapTimer = setTimeout(() => { resetTaps = 0; }, 2500);
  if (resetTaps >= 5 && resetTaps < 20) toast('再点 ' + (20 - resetTaps) + ' 次进入重置流程');
  if (resetTaps < 20) return;
  resetTaps = 0;
  openResetDialog(1);
});

function openResetDialog(step) {
  const modal = $('resetModal');
  $('btnResetConfirm').textContent = '确认重置';
  if (step === 1) {
    $('resetTitle').textContent = '重置应用（1/2）';
    $('resetText').textContent = '即将把 FClassPal 恢复到初始状态：全部快捷方式、分组、图标、' +
      '主题与设置都会被清空，且无法恢复。确定要继续吗？';
  } else {
    $('resetTitle').textContent = '重置应用（2/2）· 最后确认';
    $('resetText').textContent = '再次确认：重置不可撤销，所有数据立即删除。' +
      '如果只是想调整某个设置，请点「取消」。';
  }
  modal.classList.remove('hidden');
  const btn = $('btnResetConfirm');
  btn.disabled = false;
  if (step === 2) {
    /* 15 秒冷静期：按钮置灰 + 倒计时，期间点不了 */
    let left = 15;
    btn.disabled = true;
    btn.textContent = '请再读一遍（' + left + 's）';
    clearInterval(resetCountdown);
    resetCountdown = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(resetCountdown); btn.disabled = false; btn.textContent = '确认重置'; return; }
      btn.textContent = '请再读一遍（' + left + 's）';
    }, 1000);
  }
}
function closeResetDialog() {
  clearInterval(resetCountdown);
  $('resetModal').classList.add('hidden');
}
$('btnResetCancel').addEventListener('click', closeResetDialog);
$('btnResetClose').addEventListener('click', closeResetDialog);
$('btnResetConfirm').addEventListener('click', async () => {
  if ($('btnResetConfirm').disabled) return;
  if ($('resetTitle').textContent.indexOf('1/2') >= 0) {
    closeResetDialog();
    openResetDialog(2);          // 第一道过了 → 进 15 秒冷静期的第二道
    return;
  }
  closeResetDialog();
  toast('正在重置…');
  try { await API.factoryReset(); } catch (e) { toast('重置失败：' + (e && e.message || e)); }
});

/* ---------- 配置包 .fcpc / 主题方案 .fcpt（v2.4.6，设置面板最下面） ---------- */
function bindPackButton(btnId, fn) {
  const b = $(btnId);
  if (!b) return;
  b.addEventListener('click', async () => {
    if (b.disabled) return;
    b.disabled = true;
    /* v2.7.0-beta3：不再把按钮文字换成「处理中…」——用户点名不要这种文案。
     * 改成只挂 .is-busy（按钮自己变灰 + 一条转动的细线），文字保持不变。 */
    b.classList.add('is-busy');
    try {
      const r = await fn();
      if (r && r.canceled) { /* 用户点了取消，安静返回 */ }
      else if (r && r.success) return r;          // 由各分支自己 toast + reload
      else toast((r && r.error) || '操作失败');
    } catch (e) {
      toast('操作失败：' + (e && e.message || e));
    } finally {
      b.disabled = false;
      b.classList.remove('is-busy');
    }
    return null;
  });
}

bindPackButton('btnCfgExport', async () => {
  const r = await API.exportConfig();
  if (r && r.success) toast('已导出 ' + r.items + ' 个快捷方式（' + r.path.split(/[\\/]/).pop() + '）');
  return r;
});
bindPackButton('btnCfgImport', async () => {
  const r = await API.importConfig();
  if (r && r.success) {
    toast('配置已导入（' + r.items + ' 个快捷方式），正在应用…');
    if (r.misses && r.misses.length) toast('有资产缺失：' + r.misses.join('、'));
    setTimeout(() => location.reload(), 900);
  }
  return r;
});
bindPackButton('btnThemeExport', async () => {
  const r = await API.exportTheme();
  if (r && r.success) toast('主题方案已导出（' + r.path.split(/[\\/]/).pop() + '）');
  return r;
});
bindPackButton('btnThemeImport', async () => {
  const r = await API.importTheme();
  if (r && r.success) {
    toast('主题方案已导入，正在应用…');
    setTimeout(() => location.reload(), 900);
  }
  return r;
});

/* ---------- 添加/编辑快捷方式 ---------- */
const itemModal = $('itemModal');
function openItemModalFromMenu() {
  if (config.groups.length === 0) {
    config.groups.push({ id: 'g-' + Date.now(), name: '我的快捷方式', items: [] });
  }
  openItemModal(0, null);
}

function fillGroupSelect(sel) {
  sel.innerHTML = '';
  config.groups.forEach((g, idx) => {
    const o = document.createElement('option');
    o.value = idx;
    o.textContent = g.name;
    sel.appendChild(o);
  });
}

/* ---------- 图标编辑器 ---------- */
function updateIconPreview() {
  const prev = $('iconPreview');
  prev.innerHTML = '';
  if (iconState.path) {
    const img = document.createElement('img');
    img.src = iconState.path;
    img.alt = '';
    prev.appendChild(img);
    let tail = iconState.path;
    try { tail = decodeURIComponent(tail.split('/').pop() || tail); } catch (e) { /* 忽略解码失败 */ }
    $('iconPathName').textContent = '已选图片：' + tail;
    $('iconPathRow').classList.remove('hidden');
  } else {
    $('iconPathRow').classList.add('hidden');
    if (iconState.char) prev.textContent = iconState.char;      // 自定义字符
    else prev.innerHTML = svgIcon(ICONS[iconState.preset] || 'i-star');  // 预设 SVG
  }
  // 需要按图片取色时才去问主进程（自定义色/跟随主题/玻璃都不需要这张图的主色）
  if (config.iconBorder === 'auto' && !normalizeHex(config.iconRingColor)) syncPreviewIconColor();
  else applyIconColorVars($('iconPreview'), iconState.path);
}

/** 图标编辑弹窗里那张预览的自动取色。
 * 注意 预览用的图**还没保存**，不在配置里 —— 所以不能走 ensureIconColors
 * （它只认已存在的快捷方式），得直接把这一张的路径发过去。 */
function syncPreviewIconColor() {
  const prev = $('iconPreview');
  if (!prev) return;
  const clear = () => { prev.style.removeProperty('--ic-ring-c'); };
  const path = iconState.path;
  if (!path) { clear(); return; }
  if (iconColors.has(path)) { applyIconColorVars(prev, path); return; }
  clear();   // 先按主题强调色顶上
  fetchIconColors([path]).then(() => {
    const p = $('iconPreview');
    if (p && iconState.path === path) applyIconColorVars(p, path);
  });
}

function setIconState(preset, char, path) {
  iconState.preset = preset || 'app';
  iconState.char = char || '';
  iconState.path = path || '';
  $('itemIcon').value = ICONS[iconState.preset] ? iconState.preset : 'app';
  $('itemIconChar').value = iconState.char;
  updateIconPreview();
}

$('itemIcon').addEventListener('change', (e) => {
  iconState.preset = e.target.value;
  iconState.char = '';
  iconState.path = '';
  iconUserPicked = true;
  $('itemIconChar').value = '';
  updateIconPreview();
});

$('itemIconChar').addEventListener('input', (e) => {
  iconState.char = e.target.value;
  iconState.path = '';   // 自定义字符优先于预设，同时清掉图片
  iconUserPicked = true;
  updateIconPreview();
});

$('btnPickIcon').addEventListener('click', async () => {
  const res = await API.selectImage();
  if (res && res.url) {
    iconState.path = res.url;
    iconState.char = '';
    iconUserPicked = true;
    $('itemIconChar').value = '';
    updateIconPreview();
  } else if (res && res.error) {
    toast('选择图片失败：' + res.error);
  }
});

$('btnClearIcon').addEventListener('click', () => {
  iconState.path = '';
  iconUserPicked = false;   // 清空后允许再次自动提取
  updateIconPreview();
});

/* ---------- 从 exe / 文件提取系统图标 ---------- */
async function extractIconFromTarget(target, silent) {
  const type = $('itemType').value;
  if (type === 'web' || type === 'seewo') {
    if (!silent) toast('该类型没有本地图标可提取');
    return false;
  }
  if (type === 'folder') {
    if (!silent) toast('文件夹请用内置图标，或手动选一张图片');
    return false;
  }
  if (!target) {
    if (!silent) toast('请先选择目标文件');
    return false;
  }
  if (typeof API.getFileIcon !== 'function') return false;

  try {
    const res = await API.getFileIcon(target);
    if (res && res.url) {
      iconState.path = res.url;
      iconState.char = '';
      $('itemIconChar').value = '';
      updateIconPreview();
      if (!silent) toast('已提取该文件图标');
      return true;
    }
    if (!silent) toast('提取图标失败：' + ((res && res.error) || '未知错误'));
  } catch (e) {
    if (!silent) toast('提取图标失败：' + e.message);
  }
  return false;
}

// 手动"取图标"按钮：用户主动触发，因此标记为已手动选择
$('btnExtractIcon').addEventListener('click', async () => {
  const ok = await extractIconFromTarget($('itemTarget').value.trim(), false);
  if (ok) iconUserPicked = true;
});

function openItemModal(groupIndex, itemIndex) {
  currentEdit = { groupIndex, itemIndex };
  fillGroupSelect($('itemGroup'));
  buildSeewoToolGrid();
  seewoNameAuto = false;
  if (itemIndex !== null) {
    const it = config.groups[groupIndex].items[itemIndex];
    $('itemModalTitle').textContent = '编辑快捷方式';
    $('itemName').value = it.name;
    $('itemType').value = it.type;
    $('itemTarget').value = it.target;
    setIconState(it.icon, it.iconChar, it.iconPath);
    // 已有自定义图片图标（含已提取的 exe 图标）→ 视为用户选定，别被自动提取冲掉
    iconUserPicked = !!it.iconPath;
    $('itemGroup').value = groupIndex;
    $('itemWebOpen').value = webOpenMode(it);
    $('btnItemDelete').classList.remove('hidden');
  } else {
    $('itemModalTitle').textContent = '添加快捷方式';
    $('itemName').value = '';
    $('itemType').value = 'app';
    $('itemTarget').value = '';
    setIconState('app', '', '');
    iconUserPicked = false;   // 新建项允许自动提取
    $('itemGroup').value = groupIndex;
    $('itemWebOpen').value = 'system';
    $('btnItemDelete').classList.add('hidden');
  }
  syncItemLayoutField(itemIndex !== null ? config.groups[groupIndex].items[itemIndex] : null);
  syncTargetUI();
  itemModal.classList.remove('hidden');
  $('itemName').focus();
}

/* ---------- 自由布局参数（v2.6.0 / v2.6.2 扩展）：编辑弹窗里的宽高等控件 ----------
 * 仅自由布局模式 + 编辑已有条目时出现；改动写入 config.layout.items[key]。
 * v2.6.2 增加三项显示选项：图标大小 / 显示边框 / 显示文字。 */
function syncItemLayoutField(it) {
  const free = layoutMode() === 'free' && it && !isFolder(it);
  const box = $('itemLayoutField');
  box.classList.toggle('hidden', !free);
  if (!free) return;
  const l = freeLayoutOf(it) || {};
  $('itemLayoutW').value = l.w || FREE_ITEM_DEFAULT;
  $('itemLayoutH').value = l.h || FREE_ITEM_DEFAULT;
  $('itemLayoutWVal').textContent = String($('itemLayoutW').value);
  $('itemLayoutHVal').textContent = String($('itemLayoutH').value);
  const scalePct = Math.round((Number(l.iconScale) || 1) * 100);
  $('itemIconScale').value = String(Math.max(50, Math.min(200, scalePct)));
  $('itemIconScaleVal').textContent = $('itemIconScale').value + '%';
  $('itemShowRing').checked = l.showRing !== false;
  $('itemShowLabel').checked = l.showLabel !== false;
}
$('itemLayoutW').addEventListener('input', () => { $('itemLayoutWVal').textContent = $('itemLayoutW').value; });
$('itemLayoutH').addEventListener('input', () => { $('itemLayoutHVal').textContent = $('itemLayoutH').value; });
$('itemIconScale').addEventListener('input', () => {
  $('itemIconScaleVal').textContent = $('itemIconScale').value + '%';
});

$('btnItemClose').addEventListener('click', () => { itemModal.classList.add('hidden'); childEdit = null; });
$('btnItemCancel').addEventListener('click', () => { itemModal.classList.add('hidden'); childEdit = null; });

$('itemType').addEventListener('change', () => syncTargetUI());

/* 类型变了：占位符、提示语、两个按钮一起跟着变 */
function syncTargetUI() {
  const t = $('itemType').value;
  const isSeewo = t === 'seewo';
  $('itemTarget').placeholder = isSeewo ? 'seewo:批注（选下方工具自动填写，也可改成 exe 路径）'
    : (t === 'web' ? 'https://...' : (t === 'folder' ? '例如：D:\\教学资料' : '路径'));
  const tip = $('targetTip');
  if (tip) {
    tip.textContent = isSeewo ? '目标由所选工具自动填写；希沃管家没装的机器上可手动改成工具 exe 路径'
      : (t === 'folder'
        ? '点"选择"打开目录对话框（支持新建文件夹）'
        : (t === 'web' ? '填完整网址；打开方式可选系统浏览器 / 独立窗口 / 组件窗口内' : '选择 exe 后会自动提取它的图标'));
  }
  $('seewoField').classList.toggle('hidden', !isSeewo);
  $('webOpenField').classList.toggle('hidden', t !== 'web');
  syncTargetButtons();
  if (isSeewo) syncSeewoSelection();
}

/* 网页类型没有本地文件可提取图标；文件夹类型用内置"文件夹"图标更贴切，
 * 希沃桌面工具的图标由工具选择器自动套用——这三类都隐藏"选择/取图标"。 */
function syncTargetButtons() {
  const t = $('itemType').value;
  const local = t !== 'web' && t !== 'seewo';
  $('btnPick').style.display = local ? 'inline-block' : 'none';
  $('btnExtractIcon').style.display = (local && t !== 'folder') ? 'inline-block' : 'none';
}

/* ---------- 希沃桌面工具选择器（v2.6.0） ---------- */
function buildSeewoToolGrid() {
  const grid = $('seewoToolGrid');
  grid.innerHTML = '';
  SEEWO_TOOLS.forEach((tool) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'seewo-tool';
    b.dataset.tool = tool.id;
    b.setAttribute('role', 'option');
    b.innerHTML = svgIcon(ICONS[tool.icon] || 'i-gear') +
      '<span class="st-label">' + escapeHtml(tool.name) + '</span>';
    const pick = () => {
      $('itemTarget').value = 'seewo:' + tool.id;
      if (!$('itemName').value.trim() || seewoNameAuto) {
        $('itemName').value = tool.name;
        seewoNameAuto = true;
      }
      setIconState(tool.icon, '', '');
      iconUserPicked = false;   // 套用工具图标不算"用户选过图"，不拦自动提取（希沃类型也没有提取）
      syncSeewoSelection();
    };
    b.addEventListener('click', pick);
    grid.appendChild(b);
  });
}
function syncSeewoSelection() {
  const t = $('itemTarget').value.trim();
  const m = /^seewo:(.+)$/i.exec(t);
  const tool = m ? seewoToolById(m[1].trim()) : null;
  document.querySelectorAll('#seewoToolGrid .seewo-tool').forEach((b) => {
    b.classList.toggle('sel', !!(tool && b.dataset.tool === tool.id));
  });
}
let seewoNameAuto = false;   // 名称是工具自动填的 → 选别的工具时跟着换；用户手打过就不再动
$('itemName').addEventListener('input', () => { seewoNameAuto = false; });
$('itemTarget').addEventListener('input', () => {
  if ($('itemType').value === 'seewo') syncSeewoSelection();
});

$('btnPick').addEventListener('click', async () => {
  const type = $('itemType').value;
  let p = null;
  if (type === 'app') p = await API.selectApp();
  else if (type === 'file') p = await API.selectFile();
  else if (type === 'folder') p = await API.selectFolder();
  if (!p) return;
  $('itemTarget').value = p;

  // 名称还空着就用文件名兜底，省得再手打一遍
  if (!$('itemName').value.trim()) {
    const base = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
    $('itemName').value = base.replace(/\.[^.]+$/, '');
  }
  if (type === 'folder') {
    // 文件夹没有可提取的专属图标，直接套内置文件夹图标（用户手动选过就不动）
    if (!iconUserPicked && iconState.preset !== 'folder') setIconState('folder', '', '');
    return;
  }
  // 自动套用 exe 自带图标（静默失败：拿不到图标就维持现状）
  if (!iconUserPicked) await extractIconFromTarget(p, true);
});

$('btnItemSave').addEventListener('click', () => {
  const name = $('itemName').value.trim();
  const type = $('itemType').value;
  const target = $('itemTarget').value.trim();
  const gi = parseInt($('itemGroup').value, 10);
  if (!name) { toast('请填写名称'); return; }
  if (!target) { toast('请填写目标路径或网址'); return; }
  if (type === 'seewo' && !/^seewo:.+/i.test(target) && !/\.(exe|lnk)$/i.test(target)) {
    toast('请先在下方选择一个希沃桌面工具'); return;
  }

  /* 编辑已有条目时沿用旧 id：布局（v2.6.0）与使用统计都按 id 记账，
   * 换新 id 等于把人家摆好的位置和计数一巴掌清零。 */
  let oldItem = null;
  if (!childEdit && currentEdit.itemIndex !== null) {
    oldItem = config.groups[currentEdit.groupIndex].items[currentEdit.itemIndex] || null;
  }
  const item = { id: (oldItem && oldItem.id) || ('it-' + Date.now()), name, type, target, icon: iconState.preset };
  if (iconState.char) item.iconChar = iconState.char;
  if (iconState.path) item.iconPath = iconState.path;
  /* v2.7.0-beta2：网页三选项；inApp 布尔保留一份给 beta1 兼容 */
  if (type === 'web') {
    item.webOpen = $('itemWebOpen').value;
    item.inApp = item.webOpen === 'window';
  }

  /* 自由布局模式下编辑过宽/高/显示选项 → 写回布局表（新建/网格模式不写） */
  if (!childEdit && layoutMode() === 'free' && oldItem && !isFolder(oldItem)) {
    const l = freeLayoutOf(oldItem) || {};
    l.w = parseInt($('itemLayoutW').value, 10) || l.w || FREE_ITEM_DEFAULT;
    l.h = parseInt($('itemLayoutH').value, 10) || l.h || FREE_ITEM_DEFAULT;
    l.iconScale = Math.max(0.5, Math.min(2, (parseInt($('itemIconScale').value, 10) || 100) / 100));
    l.showRing = $('itemShowRing').checked !== false;
    l.showLabel = $('itemShowLabel').checked !== false;
    config.layout.items[layoutKey(item)] = l;
  }

  if (childEdit) {
    // 文件夹内子项：不参与换组（分组选择框在子项模式下无意义）
    const folder = config.groups[childEdit.gi].items[childEdit.ii];
    if (isFolder(folder) && folder.children[childEdit.ci]) {
      folder.children[childEdit.ci] = item;
      persist();
      itemModal.classList.add('hidden');
      childEdit = null;
      render();
      toast('已保存');
      if (config.iconBorder === 'auto') {
        ensureIconColors().then((added) => { if (added) refreshIconLook(); });
      }
    }
    return;
  }

  if (currentEdit.itemIndex !== null) {
    const oldGroup = config.groups[currentEdit.groupIndex];
    const newGroup = config.groups[gi];
    if (oldGroup === newGroup) {
      oldGroup.items[currentEdit.itemIndex] = item;
    } else {
      // 编辑时切换了分组：从原组移除，加入新组
      oldGroup.items.splice(currentEdit.itemIndex, 1);
      newGroup.items.push(item);
    }
  } else {
    config.groups[gi].items.push(item);
  }
  persist();
  itemModal.classList.add('hidden');
  render();
  toast('已保存');
  // 刚保存的图标如果带图，主色可能还没算过：算完补刷一次（只在自动取色模式下有意义）
  if (config.iconBorder === 'auto') {
    ensureIconColors().then((added) => { if (added) refreshIconLook(); });
  }
});

$('btnItemDelete').addEventListener('click', () => {
  if (childEdit) {
    const folder = config.groups[childEdit.gi].items[childEdit.ii];
    if (isFolder(folder)) {
      folder.children.splice(childEdit.ci, 1);
      if (!folder.children.length) config.groups[childEdit.gi].items.splice(childEdit.ii, 1);
    }
    childEdit = null;
    persist();
    itemModal.classList.add('hidden');
    render();
    toast('已删除');
    return;
  }
  if (currentEdit.itemIndex !== null) {
    config.groups[currentEdit.groupIndex].items.splice(currentEdit.itemIndex, 1);
    persist();
    itemModal.classList.add('hidden');
    render();
    toast('已删除');
  }
});

/* ---------- 分组管理 ---------- */
const groupModal = $('groupModal');
$('btnManageGroups').addEventListener('click', () => {
  renderGroupList();
  groupModal.classList.remove('hidden');
});
$('btnGroupClose').addEventListener('click', () => groupModal.classList.add('hidden'));

/* ---------- 分组管理（v2.6.4：排序 + 重命名） ----------
 * 排序用 ↑ ↓ 两个按钮而不是拖拽：分组弹窗在触屏上是要用手指点的，
 * 拖拽排序和"弹窗本身可滚动"会互相抢手势；两个箭头既准确又不会有歧义。
 * 重命名就地改（点「改名」变输入框，回车/失焦保存，Esc 取消），
 * 改完立刻 persist + render，主界面标题同步。 */
function renderGroupList() {
  const list = $('groupList');
  list.innerHTML = '';
  config.groups.forEach((g, idx) => {
    const li = document.createElement('li');
    li.className = 'group-row' + (g.hidden ? ' is-hidden' : '');

    const main = document.createElement('div');
    main.className = 'group-row-main';
    const nameEl = document.createElement('span');
    nameEl.className = 'group-row-name';
    nameEl.textContent = g.name;
    const cnt = document.createElement('small');
    cnt.className = 'group-row-count';
    cnt.textContent = '(' + (g.items || []).length + ')';
    main.appendChild(nameEl);
    main.appendChild(cnt);

    const ops = document.createElement('div');
    ops.className = 'group-row-ops';

    const mkBtn = (cls, label, icon, handler, disabled) => {
      const b = document.createElement('button');
      b.className = cls;
      if (icon) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'ic');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', icon);
        svg.appendChild(use);
        b.appendChild(svg);
      }
      if (label) b.appendChild(document.createTextNode(label));
      if (disabled) b.disabled = true;
      b.addEventListener('click', handler);
      return b;
    };

    /* ↑ ↓ 只换位置，不动内容；到顶/到底自动禁用，避免点了没反应 */
    ops.appendChild(mkBtn('mini-btn', '', '#i-up', () => moveGroup(idx, -1), idx === 0));
    ops.appendChild(mkBtn('mini-btn', '', '#i-down', () => moveGroup(idx, 1),
      idx === config.groups.length - 1));
    ops.appendChild(mkBtn('mini-btn mini-text', '改名', null, () => startGroupRename(li, main, g, nameEl)));
    /* v2.7.0-beta1：隐藏分组 —— 数据不删，主界面不显示，管理分组里可随时恢复 */
    ops.appendChild(mkBtn('mini-btn mini-text', g.hidden ? '显示' : '隐藏', null, () => {
      g.hidden = !g.hidden;
      persist();
      renderGroupList();
      render();
    }));
    ops.appendChild(mkBtn('del-group', '', '#i-trash', () => {
      if (confirm(`确定删除分组「${g.name}」及其下所有快捷方式？`)) {
        config.groups.splice(idx, 1);
        persist();
        renderGroupList();
        render();
      }
    }, config.groups.length <= 1));   // 最后一个分组不许删（否则没有落点了）

    li.appendChild(main);
    li.appendChild(ops);
    list.appendChild(li);
  });
}

function moveGroup(idx, delta) {
  const to = idx + delta;
  if (to < 0 || to >= config.groups.length) return;
  const [g] = config.groups.splice(idx, 1);
  config.groups.splice(to, 0, g);
  persist();
  renderGroupList();
  render();
}

/* 就地改名：把名字那一格换成 input，回车/失焦保存、Esc 取消 */
function startGroupRename(li, main, g, nameEl) {
  if (li.querySelector('.group-rename-input')) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'group-rename-input';
  input.value = g.name;
  main.replaceChild(input, nameEl);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== g.name) {
      g.name = v;
      persist();
      render();
    }
    renderGroupList();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    e.stopPropagation();   // 别让面板的快捷键（Esc 关面板）跟着响应
  });
  input.addEventListener('blur', () => finish(true));
}

$('btnAddGroup').addEventListener('click', () => {
  const name = $('newGroupName').value.trim();
  if (!name) return;
  config.groups.push({ id: 'g-' + Date.now(), name, items: [] });
  $('newGroupName').value = '';
  persist();
  renderGroupList();
  render();
});

/* ==================== 布局方案管理（v2.7.0-beta1） ====================
 * 下拉直接切换；管理弹窗做新增 / 改名 / 复制 / 删除。
 * 新增以当前方案为模板复制一份，避免空方案让人不知道干嘛。 */
const schemeModal = $('schemeModal');
function syncSchemeSelect() {
  const sel = $('schemeSelect');
  if (!sel || !config) return;
  ensureSchemes();
  sel.innerHTML = '';
  config.schemes.forEach((s) => {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.name;
    sel.appendChild(o);
  });
  sel.value = config.activeScheme;
}
function switchScheme(id) {
  const s = config.schemes.find((x) => x.id === id);
  if (!s || s.id === config.activeScheme) return;
  syncSchemeFromConfig();
  applySchemeToConfig(s);
  persist();
  syncSettingsControls();
  render();
  toast('已切换到「' + s.name + '」');
}
$('schemeSelect').addEventListener('change', () => switchScheme($('schemeSelect').value));
$('btnSchemeManage').addEventListener('click', () => {
  renderSchemeList();
  schemeModal.classList.remove('hidden');
});
$('btnSchemeClose').addEventListener('click', () => schemeModal.classList.add('hidden'));

function renderSchemeList() {
  const list = $('schemeList');
  list.innerHTML = '';
  ensureSchemes();
  config.schemes.forEach((s, idx) => {
    const li = document.createElement('li');
    li.className = 'group-row scheme-row' + (s.id === config.activeScheme ? ' is-active' : '');
    const main = document.createElement('div');
    main.className = 'group-row-main';
    const nameEl = document.createElement('span');
    nameEl.className = 'group-row-name';
    nameEl.textContent = s.name + '（' + (s.groups || []).length + ' 组）';
    main.appendChild(nameEl);

    const ops = document.createElement('div');
    ops.className = 'group-row-ops';
    const mk = (cls, label, icon, fn, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      if (icon) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'ic');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', icon);
        svg.appendChild(use);
        b.appendChild(svg);
      }
      if (label) b.appendChild(document.createTextNode(label));
      if (disabled) b.disabled = true;
      b.addEventListener('click', fn);
      return b;
    };
    ops.appendChild(mk('mini-btn mini-text', s.id === config.activeScheme ? '当前' : '切换',
      null, () => { switchScheme(s.id); renderSchemeList(); }, s.id === config.activeScheme));
    ops.appendChild(mk('mini-btn mini-text', '改名', null, () => startSchemeRename(li, main, s, nameEl)));
    ops.appendChild(mk('mini-btn mini-text', '复制', null, () => duplicateScheme(s)));
    ops.appendChild(mk('del-group', '', '#i-trash', () => {
      if (config.schemes.length <= 1) { toast('至少保留一个方案'); return; }
      if (!confirm('确定删除方案「' + s.name + '」及其全部快捷方式？')) return;
      config.schemes.splice(idx, 1);
      if (config.activeScheme === s.id) applySchemeToConfig(config.schemes[0]);
      persist();
      syncSettingsControls();
      renderSchemeList();
      render();
      toast('已删除方案');
    }, config.schemes.length <= 1));
    li.appendChild(main);
    li.appendChild(ops);
    list.appendChild(li);
  });
}
function startSchemeRename(li, main, s, nameEl) {
  if (li.querySelector('.group-rename-input')) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'group-rename-input';
  input.value = s.name;
  main.replaceChild(input, nameEl);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== s.name) {
      s.name = v;
      persist();
      syncSchemeSelect();
      toast('已重命名为「' + v + '」');
    }
    renderSchemeList();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
}
function nextSchemeName(base) {
  const names = config.schemes.map((s) => s.name);
  const n = base || ('方案' + (config.schemes.length + 1));
  if (names.indexOf(n) < 0) return n;
  let i = 2;
  while (names.indexOf(n + ' ' + i) >= 0) i++;
  return n + ' ' + i;
}
function duplicateScheme(s) {
  syncSchemeFromConfig();
  const copy = {
    id: 'scheme-' + Date.now(),
    name: nextSchemeName(s.name + ' 副本'),
    groups: JSON.parse(JSON.stringify(s.groups || [])),
    layout: JSON.parse(JSON.stringify(s.layout || { mode: 'grid', items: {}, gridSizes: {} })),
    width: s.width,
    height: s.height
  };
  config.schemes.push(copy);
  applySchemeToConfig(copy);
  persist();
  syncSettingsControls();
  renderSchemeList();
  render();
  toast('已复制为「' + copy.name + '」');
}
$('btnAddScheme').addEventListener('click', () => {
  syncSchemeFromConfig();
  const name = $('newSchemeName').value.trim() || ('方案' + (config.schemes.length + 1));
  /* v2.7.0-beta2：新建方案一律用默认布局（一个空的「希沃应用」分组 + 默认网格 + 480×420），
   * 不再复制当前方案，也不带任何功能配置。 */
  const s = defaultLayoutScheme(nextSchemeName(name));
  config.schemes.push(s);
  applySchemeToConfig(s);
  $('newSchemeName').value = '';
  persist();
  syncSettingsControls();
  renderSchemeList();
  render();
  toast('已新增默认布局「' + s.name + '」');
});

/* ==================== 接管希沃管家助手（v2.7.0-beta1） ==================== */
const takeoverRow = $('rowTakeoverSeewo');
const takeoverInput = $('setTakeoverSeewo');
const takeoverHint = $('takeoverHint');
async function syncTakeoverStatus() {
  if (typeof API.takeoverStatus !== 'function') {
    takeoverRow.classList.add('hidden');
    return;
  }
  try {
    const st = await API.takeoverStatus();
    if (!st || !st.supported) {
      takeoverRow.classList.add('hidden');
      takeoverHint.classList.add('hidden');
      return;
    }
    takeoverRow.classList.remove('hidden');
    takeoverInput.checked = !!st.enabled;
    takeoverHint.classList.remove('hidden');
    takeoverHint.textContent = st.enabled
      ? '已由 FClassPal 接管，希沃管家原生桌面助手已隐藏；关闭时会再弹一次 UAC 恢复'
      : '开启后隐藏希沃管家原生桌面助手，由 FClassPal 替代；点击时弹一次 UAC 授权';
  } catch (e) { takeoverRow.classList.add('hidden'); }
}
let takeoverBusy = false;
takeoverInput.addEventListener('change', async () => {
  if (takeoverBusy) { takeoverInput.checked = !takeoverInput.checked; return; }
  takeoverBusy = true;
  const want = takeoverInput.checked;
  try {
    const r = await API.setTakeoverSeewo(want);
    if (!r || !r.success) {
      takeoverInput.checked = !want;
      toast((r && r.error) || '接管失败');
      return;
    }
    await syncTakeoverStatus();
    toast(want ? '已接管，希沃管家原生桌面助手已隐藏' : '已恢复希沃管家桌面助手');
  } catch (e) {
    takeoverInput.checked = !want;
    toast('接管失败：' + e.message);
  } finally {
    takeoverBusy = false;
  }
});
/* ==================== 配置方案 .fcpc / 主题方案 .fcps 库（v2.7.0-beta2） ====================
 * 与布局方案同构的管理界面：保存当前为 / 应用 / 改名 / 复制 / 删除 / 导入 / 导出。
 * .fcpc 保存完整配置；.fcps 只保存 THEME_KEYS 那组观感参数，不动快捷方式。 */
let packKind = 'fcpc';
const packModal = $('packModal');
function activePackId(kind) {
  return kind === 'fcpc' ? (config.activeConfigPack || '') : (config.activeThemePack || '');
}
function setActivePackId(kind, id) {
  if (kind === 'fcpc') config.activeConfigPack = id || '';
  else config.activeThemePack = id || '';
}
function saveConfigNow() {
  clearTimeout(persistTimer);
  config.x = Math.round(bounds.x);
  config.y = Math.round(bounds.y);
  config.width = Math.round(bounds.width);
  config.height = Math.round(bounds.height);
  syncSchemeFromConfig();
  return API.saveConfig(config);
}
/* 应用 .fcpc/.fcps 后主进程已写入新配置，这里必须基于磁盘最新值补写
 * active 标记，绝不能拿渲染层旧 config 覆盖回去。 */
async function saveActivePackMark(kind, id) {
  clearTimeout(persistTimer);
  let fresh = config;
  try { fresh = (await API.getConfig()) || config; } catch (e) { /* 沿用内存 */ }
  fresh[kind === 'fcpc' ? 'activeConfigPack' : 'activeThemePack'] = id;
  return API.saveConfig(fresh);
}
function openPackModal(kind) {
  if (typeof API.packList !== 'function') { toast('当前环境不支持方案库'); return; }
  packKind = kind === 'fcps' ? 'fcps' : 'fcpc';
  $('packModalTitle').textContent = packKind === 'fcpc' ? '配置方案（.fcpc）' : '主题方案（.fcps）';
  $('packModalTip').textContent = packKind === 'fcpc'
    ? '保存当前完整配置（含全部布局方案、快捷方式与功能设置）；应用后整体恢复。'
    : '只保存界面观感参数（主题、透明度、图标外观等）；应用后不动快捷方式和布局。';
  $('newPackName').value = '';
  $('newPackName').placeholder = packKind === 'fcpc' ? '配置方案名称' : '主题方案名称';
  packModal.classList.remove('hidden');
  renderPackList();
}
function renderPackList() {
  const list = $('packList');
  if (!list) return;
  list.innerHTML = '<li class="group-row">加载中…</li>';
  Promise.resolve(API.packList(packKind)).then((r) => {
    list.innerHTML = '';
    if (!r || !r.success) {
      toast((r && r.error) || '读取方案库失败');
      return;
    }
    const items = r.items || [];
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'group-row';
      empty.innerHTML = '<span class="group-row-name">还没有保存的方案，可在下方「保存当前为」新建一个</span>';
      list.appendChild(empty);
      return;
    }
    const active = activePackId(packKind);
    items.forEach((p) => {
      const li = document.createElement('li');
      li.className = 'group-row' + (p.id === active ? ' scheme-row is-active' : '');
      const main = document.createElement('div');
      main.className = 'group-row-main';
      const nameEl = document.createElement('span');
      nameEl.className = 'group-row-name';
      nameEl.textContent = p.name;
      main.appendChild(nameEl);
      const ops = document.createElement('div');
      ops.className = 'group-row-ops pack-row-ops';
      const mk = (label, fn, disabled) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = label === '删除' ? 'del-group' : 'mini-btn mini-text';
        if (label === '删除') {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('class', 'ic');
          const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
          use.setAttribute('href', '#i-trash');
          svg.appendChild(use);
          b.appendChild(svg);
          b.title = '删除';
        } else b.textContent = label;
        if (disabled) b.disabled = true;
        b.addEventListener('click', fn);
        return b;
      };
      ops.appendChild(mk(p.id === active ? '当前' : '应用', async () => {
        if (p.id === active) return;
        const a = await API.packApply(packKind, p.id);
        if (!a || !a.success) { toast((a && a.error) || '应用失败'); return; }
        setActivePackId(packKind, p.id);
        await saveActivePackMark(packKind, p.id);
        toast('已应用「' + p.name + '」，正在刷新…');
        setTimeout(() => location.reload(), 500);
      }, p.id === active));
      ops.appendChild(mk('改名', () => startPackRename(li, main, p, nameEl)));
      ops.appendChild(mk('复制', async () => {
        const s = await API.packSave(packKind, p.name + ' 副本');
        if (!s || !s.success) { toast((s && s.error) || '复制失败'); return; }
        renderPackList();
        toast('已复制为「' + s.name + '」');
      }));
      ops.appendChild(mk('导出', async () => {
        const e = await API.packExport(packKind, p.id);
        if (e && e.canceled) return;
        if (!e || !e.success) { toast((e && e.error) || '导出失败'); return; }
        toast('已导出到 ' + String(e.path).split(/[\\/]/).pop());
      }));
      ops.appendChild(mk('删除', () => {
        if (!confirm('确定删除方案「' + p.name + '」？文件会从磁盘移除。')) return;
        Promise.resolve(API.packDelete(packKind, p.id)).then(async (d) => {
          if (!d || !d.success) { toast((d && d.error) || '删除失败'); return; }
          if (active === p.id) { setActivePackId(packKind, ''); await saveActivePackMark(packKind, ''); }
          renderPackList();
          toast('已删除「' + p.name + '」');
        });
      }));
      li.appendChild(main);
      li.appendChild(ops);
      list.appendChild(li);
    });
  }).catch((e) => toast('读取方案库失败：' + (e && e.message || e)));
}
function startPackRename(li, main, p, nameEl) {
  if (li.querySelector('.group-rename-input')) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'group-rename-input';
  input.value = p.name;
  main.replaceChild(input, nameEl);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== p.name) {
      const r = await API.packRename(packKind, p.id, v);
      if (!r || !r.success) { toast((r && r.error) || '改名失败'); renderPackList(); return; }
      if (activePackId(packKind) === p.id) { setActivePackId(packKind, r.id); saveConfigNow(); }
      toast('已重命名为「' + r.name + '」');
    }
    renderPackList();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
}
if ($('btnCfgManage')) $('btnCfgManage').addEventListener('click', () => openPackModal('fcpc'));
if ($('btnThemePackManage')) $('btnThemePackManage').addEventListener('click', () => openPackModal('fcps'));
if ($('btnPackClose')) $('btnPackClose').addEventListener('click', () => packModal.classList.add('hidden'));
if ($('btnAddPack')) {
  $('btnAddPack').addEventListener('click', async () => {
    const name = $('newPackName').value.trim();
    await saveConfigNow();   // 先落盘，保证存的是当前内存里的设置
    const r = await API.packSave(packKind, name);
    if (!r || !r.success) { toast((r && r.error) || '保存失败'); return; }
    setActivePackId(packKind, r.id);
    saveConfigNow();
    $('newPackName').value = '';
    renderPackList();
    toast('已保存为「' + r.name + '」');
  });
}
if ($('btnPackImport')) {
  $('btnPackImport').addEventListener('click', async () => {
    const r = await API.packImport(packKind);
    if (r && r.canceled) return;
    if (!r || !r.success) { toast((r && r.error) || '导入失败'); return; }
    renderPackList();
    toast('已导入「' + r.id + '」');
  });
}

/* ==================== 网页在组件窗口内打开（v2.7.0-beta2） ====================
 * 标题栏带「返回」按钮，点返回回到快捷方式主界面；只在 http/https 放行。 */
function webOpenMode(it) {
  if (!it) return 'system';
  if (it.webOpen === 'system' || it.webOpen === 'window' || it.webOpen === 'widget') return it.webOpen;
  return it.inApp === true ? 'window' : 'system';  // 兼容 beta1 的 inApp 布尔字段
}
function openInlineWebView(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); } catch (e) { toast('网址格式不对'); return; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') { toast('组件窗口内只支持 http / https 网址'); return; }
  const overlay = $('webViewOverlay'), host = $('webViewHost');
  if (!overlay || !host) return;
  host.innerHTML = '';
  $('webViewTitle').textContent = u.hostname;
  overlay.classList.remove('hidden');
  if (typeof API.setWebViewOverlayActive === 'function') API.setWebViewOverlayActive(true);
  let el;
  try { el = document.createElement('webview'); } catch (e) { el = null; }
  /* 只有主进程开了 webviewTag 时它才是真 <webview>（带 getURL 等方法），
   * 否则是 HTMLUnknownElement，退回 iframe 兜底。 */
  if (el && typeof el.getURL === 'function') {
    /* Electron <webview> 访客页尺寸按元素像素属性初始化；只给 CSS 100%
     * 时首次加载可能按默认宽高算，表现为「网页只显示半个窗口」。 */
    const syncGuestSize = () => {
      const w = Math.max(1, Math.round(host.clientWidth || window.innerWidth));
      const h = Math.max(1, Math.round(host.clientHeight || (window.innerHeight - 38)));
      el.setAttribute('width', String(w));
      el.setAttribute('height', String(h));
      el.style.width = w + 'px';
      el.style.height = h + 'px';
    };
    syncGuestSize();
    overlay._syncGuestSize = syncGuestSize;
    if (typeof ResizeObserver === 'function') {
      try { overlay._webRO = new ResizeObserver(syncGuestSize); overlay._webRO.observe(host); } catch (e) {}
    }
    el.setAttribute('src', u.href);
    el.setAttribute('allowpopups', '');
    el.addEventListener('did-navigate', () => {
      $('webViewTitle').textContent = el.getURL ? el.getURL() : u.hostname;
    });
    el.addEventListener('page-title-updated', (e) => {
      if (e && e.title) $('webViewTitle').textContent = e.title;
    });
    el.addEventListener('new-window', (e) => {
      const next = e && e.url;
      if (next && /^https?:\/\//i.test(next)) el.setAttribute('src', next);
    });
    host.appendChild(el);
  } else {
    /* 浏览器预览模式没有 <webview>，用 iframe 兜底（部分站点会拒绝嵌套，属正常） */
    const iframe = document.createElement('iframe');
    iframe.src = u.href;
    iframe.title = '网页预览';
    host.appendChild(iframe);
  }
  overlay._webEl = el || host.querySelector('iframe');
  overlay._webUrl = u.href;
}
function closeInlineWebView() {
  const overlay = $('webViewOverlay'), host = $('webViewHost');
  if (!overlay) return;
  const el = overlay._webEl;
  if (el && el.setAttribute) { try { el.setAttribute('src', 'about:blank'); } catch (e) {} }
  if (overlay._webRO) { try { overlay._webRO.disconnect(); } catch (e) {} overlay._webRO = null; }
  overlay._syncGuestSize = null;
  if (host) host.innerHTML = '';
  overlay._webEl = null;
  overlay._webUrl = '';
  overlay.classList.add('hidden');
  if (typeof API.setWebViewOverlayActive === 'function') API.setWebViewOverlayActive(false);
}
if ($('btnWebViewBack')) $('btnWebViewBack').addEventListener('click', closeInlineWebView);
if ($('btnWebViewReload')) {
  $('btnWebViewReload').addEventListener('click', () => {
    const overlay = $('webViewOverlay'), el = overlay && overlay._webEl;
    if (el) { try { if (el.reload) el.reload(); else el.src = overlay._webUrl; } catch (e) {} }
  });
}
if ($('btnWebViewExternal')) {
  $('btnWebViewExternal').addEventListener('click', () => {
    const overlay = $('webViewOverlay');
    const u = overlay && overlay._webUrl;
    if (u && typeof API.openExternal === 'function') API.openExternal(u);
  });
}
if (typeof API.onWebViewOpen === 'function') {
  API.onWebViewOpen((url) => openInlineWebView(url));
}

if ($('btnImportSeewoWidgets')) $('btnImportSeewoWidgets').addEventListener('click', async () => {
  if (typeof API.importSeewoWidgets !== 'function') { toast('当前环境不支持导入希沃配置'); return; }
  try {
    const r = await API.importSeewoWidgets();
    if (!r || !r.success) { toast('导入失败：' + ((r && r.error) || '未找到配置')); return; }
    const fresh = await API.getConfig();
    config = fresh;
    ensureLayoutConfig(); ensureIds(); ensureSchemes();
    syncSchemeFromConfig();
    persist();
    renderGroupList();
    renderSchemeList();
    render();
    toast('已从希沃桌面助手导入 ' + r.count + ' 个快捷方式' +
      (r.groups && r.groups.length ? '（' + r.groups.join(' / ') + '）' : ''));
  } catch (e) { toast('导入失败：' + e.message); }
});

/* ============================================================================
 * WearOS 局域网配对（v2.6.4）
 *
 * 数据流（见 lan-server.js 顶部）：
 *   · 渲染层是 config 的唯一拥有者 → 每次保存后把**脱敏快照**推给主进程
 *     （只含 id/名字/图标/结构，**不带 target 路径**，手表上不该看到电脑的
 *     文件路径）；主进程缓存后供手表轮询 /fcp/state。
 *   · 手表发来的动作由主进程转成 'wear-action' 回到这里执行（改 config + 重绘），
 *     执行完把最新快照一起回传，主进程直接当 HTTP 响应体给手表。
 * ==========================================================================*/
let wearInfo = null;

function wearSupported() { return typeof API.wearStatus === 'function'; }

/* 统一遍历：分组 → 条目 → 文件夹子项（第三个参数是"所在数组"，便于移动/删除） */
function walkItemTree(fn) {
  (config.groups || []).forEach((g, gi) => {
    (g.items || []).forEach((it, ii) => {
      fn(it, { kind: 'item', group: g, gi, arr: g.items, index: ii });
      if (isFolder(it)) {
        (it.children || []).forEach((c, ci) => {
          fn(c, { kind: 'child', group: g, gi, arr: it.children, index: ci, parent: it });
        });
      }
    });
  });
}

/* 老数据里条目没有稳定 id（使用统计里有 name|target 兜底的老逻辑）。
 * 手表端必须按 id 操作，所以启动时补一遍并落盘，之后就不再变。 */
function ensureIds() {
  let dirty = false;
  (config.groups || []).forEach((g, gi) => {
    if (!g.id) { g.id = 'g-' + (gi + 1) + '-' + Date.now().toString(36); dirty = true; }
  });
  walkItemTree((it) => {
    if (!it.id) { it.id = 'i-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6); dirty = true; }
  });
  if (dirty) persist();
  return dirty;
}

function wearItemNode(it) {
  const node = {
    id: it.id || '',
    name: it.name || '',
    kind: isFolder(it) ? 'folder' : (it.type || 'app'),
    icon: it.icon || 'i-star'
  };
  if (isFolder(it)) node.items = (it.children || []).map(wearItemNode);
  return node;
}

/* 脱敏快照：不含 target / iconPath / 自定义快捷键等本地信息。
 * v2.6.4A：多带一份设置（手表的「电脑设置」页要显示/调整它们），
 * themes 只带 id + 显示名，不带主题包内容。 */
function wearStateSnapshot() {
  return {
    app: 'FClassPal',
    title: config.title || 'FClassPal',
    theme: currentTheme,
    locked: !!config.locked,
    opacity: typeof config.opacity === 'number' ? config.opacity : 0.55,
    winW: Math.round(bounds.width),
    winH: Math.round(bounds.height),
    layout: layoutMode(),
    themes: THEMES.map((id) => ({ id, name: THEME_LABEL[id] || id })),
    groups: (config.groups || []).map((g) => ({
      id: g.id || '',
      name: g.name || '',
      items: (g.items || []).map(wearItemNode)
    }))
  };
}

function pushWearState() {
  if (typeof API.wearPushState !== 'function') return;
  try { API.wearPushState(wearStateSnapshot()); } catch (e) { /* 手表那条线不该影响界面 */ }
}

function findWearItem(id) {
  let hit = null;
  walkItemTree((it, loc) => { if (!hit && it.id === id) hit = { it, loc }; });
  return hit;
}

/* 手表动作执行器：所有改动都走这里，保证和桌面端一条路径（persist + render） */
async function handleWearAction(a) {
  const act = a && a.action;
  const reply = (msg) => ({ reqId: a && a.reqId, ok: true, result: { message: msg }, state: wearStateSnapshot() });

  if (act === 'refresh' || !act) return reply('已同步');

  if (act === 'launch') {
    const hit = findWearItem(a.itemId);
    if (!hit) throw new Error('未找到该快捷方式');
    if (isFolder(hit.it)) throw new Error('这是文件夹');
    await openItem(hit.it);
    return reply('已在电脑上打开：' + hit.it.name);
  }

  if (act === 'renameItem') {
    const hit = findWearItem(a.itemId);
    if (!hit) throw new Error('未找到该快捷方式');
    const name = String(a.name || '').trim().slice(0, 40);
    if (!name) throw new Error('名称不能为空');
    hit.it.name = name;
    persist(); render();
    return reply('已改名为 ' + name);
  }

  if (act === 'moveItem') {
    const hit = findWearItem(a.itemId);
    if (!hit) throw new Error('未找到该快捷方式');
    const arr = hit.loc.arr;
    const i = hit.loc.index;
    const to = a.dir === 'up' ? i - 1 : i + 1;
    if (to < 0 || to >= arr.length) throw new Error('已经在边上');
    const [moved] = arr.splice(i, 1);
    arr.splice(to, 0, moved);
    persist(); render();
    return reply('顺序已调整');
  }

  if (act === 'deleteItem') {
    const hit = findWearItem(a.itemId);
    if (!hit) throw new Error('未找到该快捷方式');
    const name = hit.it.name;
    hit.loc.arr.splice(hit.loc.index, 1);
    /* 文件夹被清空就连壳一起删（与桌面端行为一致） */
    if (hit.loc.kind === 'child' && hit.loc.parent && !hit.loc.parent.children.length) {
      const g = config.groups[hit.loc.gi];
      const pi = g.items.indexOf(hit.loc.parent);
      if (pi >= 0) g.items.splice(pi, 1);
    }
    persist(); render();
    return reply('已删除 ' + name);
  }

  if (act === 'renameGroup') {
    const g = (config.groups || []).find((x) => x.id === a.groupId);
    if (!g) throw new Error('未找到该分组');
    const name = String(a.name || '').trim().slice(0, 40);
    if (!name) throw new Error('名称不能为空');
    g.name = name;
    persist(); render();
    return reply('分组已改名为 ' + name);
  }

  if (act === 'moveGroup') {
    const i = (config.groups || []).findIndex((x) => x.id === a.groupId);
    if (i < 0) throw new Error('未找到该分组');
    const to = a.dir === 'up' ? i - 1 : i + 1;
    if (to < 0 || to >= config.groups.length) throw new Error('已经在边上');
    const [g] = config.groups.splice(i, 1);
    config.groups.splice(to, 0, g);
    persist(); render();
    return reply('分组顺序已调整');
  }

  /* v2.6.4A：手表「电脑设置」页的远程调整。只开放这几项，
   * 每一项都走桌面端同一个应用函数，改完 persist + 推新快照。 */
  if (act === 'set') {
    if (a.key === 'opacity') {
      applyOpacity(Math.min(1, Math.max(0.2, Number(a.value) || 0.55)));
    } else if (a.key === 'size') {
      if (config.locked) throw new Error('窗口已锁定，先在电脑上解锁');
      changeSize(Number(a.delta) >= 0 ? 40 : -40);
    } else if (a.key === 'layout') {
      const m = a.value === 'free' ? 'free' : 'grid';
      if (m !== layoutMode()) {
        ensureLayoutConfig();
        config.layout.mode = m;
        persist(); render(); syncLayoutSeg();
      }
    } else if (a.key === 'theme') {
      const t = String(a.value || '');
      if (THEMES.indexOf(t) < 0) throw new Error('电脑上没有这个主题');
      /* 比对的是 config.theme 而不是 currentTheme（v2.6.5 顺手修）：applyTheme
       * 本身不写 config，万一两者漂了，手表点"当前主题"就永远修不回来 ——
       * 表现是"手表上点了没反应，重启电脑又变回旧主题"。 */
      if (t !== config.theme) {
        config.theme = t;
        persist();
      }
      if (t !== currentTheme) applyTheme(t);
    } else {
      throw new Error('不认识的设置项：' + a.key);
    }
    pushWearState();
    return reply('已调整');
  }

  throw new Error('不认识的动作：' + act);
}

if (typeof API.onWearAction === 'function') {
  API.onWearAction((a) => {
    handleWearAction(a)
      .then((r) => API.wearActionResult(r))
      .catch((e) => API.wearActionResult({
        reqId: a && a.reqId, ok: false, error: String((e && e.message) || e)
      }));
  });
}

/* ---------- 设置面板：WearOS 那一块 ---------- */
function syncWearControls() {
  const box = $('wearBox');
  if (!box) return;
  /* 安卓/预览模式没有这套 IPC：整块藏起来，别让用户点了没反应 */
  box.classList.toggle('hidden', !wearSupported());
  if (!wearSupported()) return;
  /* v2.6.9：「本机去连别人」那几行**不再跟着本机开关走** ——
   * 本机开不开服务，与"我要连别人"是两件事。以前跟着开关一起藏，用户点开设置
   * 只看得到一个开关，就以为"电脑端连其他端根本没做"（他的原话）。
   * 现在它们在 HTML 里已经搬出 #wearPanel，常驻显示。 */
  API.wearStatus().then((info) => {
    wearInfo = info;
    $('setWearEnabled').checked = !!info.enabled;
    $('wearPanel').classList.toggle('hidden', !info.enabled);
    $('wearCode').textContent = info.code ? info.code.replace(/(\d{3})(\d{3})/, '$1 $2') : '------';
    const addrs = (info.addresses || []).join(' / ') || '未获取到局域网地址';
    $('wearHost').textContent = info.running
      ? '地址 ' + addrs + ' · 端口 ' + info.port + ' · 其他设备「配对电脑」里填这个'
      : '服务没起来（端口被占或被防火墙拦住），换一个码再试';
    renderWearDevices(info.devices || []);
  }).catch(() => { /* 主进程没准备好就下次打开设置再说 */ });
}

function renderWearDevices(devices) {
  const box = $('wearDevices');
  if (!box) return;
  box.innerHTML = '';
  if (!devices.length) {
    const empty = document.createElement('div');
    empty.className = 'wear-empty';
    empty.textContent = '还没有设备配对';
    box.appendChild(empty);
    return;
  }
  devices.forEach((d) => {
    const row = document.createElement('div');
    row.className = 'wear-dev-row';
    const name = document.createElement('span');
    name.className = 'wear-dev-name';
    name.textContent = d.name || '设备';
    const meta = document.createElement('small');
    meta.className = 'wear-dev-meta';
    meta.textContent = d.ip || '';
    const del = document.createElement('button');
    del.className = 'del-group';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ic');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-x');
    svg.appendChild(use);
    del.appendChild(svg);
    del.title = '解除这台设备的配对';
    del.addEventListener('click', () => {
      API.wearUnpair(d.id).then((info) => {
        wearInfo = info;
        renderWearDevices(info.devices || []);
        toast('已解除配对');
      });
    });
    row.appendChild(name);
    row.appendChild(meta);
    row.appendChild(del);
    box.appendChild(row);
  });
}

/* ---------- 电脑 → 其他设备：客户端（v2.6.8） ----------
 * 协议与手表/手机当客户端完全同一套：UDP 47822 广播发现 → HTTP 47820
 * /fcp/pair 用 6 位码换 token → /fcp/state 拿快照 → /fcp/action 发动作。
 * 实现在主进程（main.js），这里只管 UI。 */
let lanTarget = null;   // { ip, port, name }
function lanSupported() {
  return typeof API.lanDiscover === 'function';
}
function renderLanPeers(peers) {
  const box = $('lanPeers');
  if (!box) return;
  box.innerHTML = '';
  if (!peers || !peers.length) return;
  peers.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'wear-dev-row';
    const name = document.createElement('span');
    name.className = 'wear-dev-name';
    name.textContent = p.name || '设备';
    const meta = document.createElement('small');
    meta.className = 'wear-dev-meta';
    meta.textContent = (p.ip || '') + ':' + (p.port || '');
    const nextTheme = document.createElement('button');
    nextTheme.className = 'text-btn';
    nextTheme.textContent = '换主题';
    nextTheme.addEventListener('click', () => {
      API.lanState({ id: p.id }).then((r) => {
        const themes = (r && r.state && r.state.themes) || [];
        const cur = r && r.state ? r.state.theme : '';
        if (!themes.length) { toast('对方没上报主题列表'); return; }
        const idx = themes.map((t) => t.id).indexOf(cur);
        const nxt = themes[(idx + 1 + themes.length) % themes.length];
        return API.lanSend({ id: p.id, action: { action: 'set', key: 'theme', value: nxt.id } })
          .then(() => toast('已让「' + (p.name || '设备') + '」换到 ' + (nxt.name || nxt.id)));
      }).catch((e) => toast('发送失败：' + (e && e.message || e)));
    });
    const del = document.createElement('button');
    del.className = 'del-group';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ic');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-x');
    svg.appendChild(use);
    del.appendChild(svg);
    del.title = '解除这台设备的配对';
    del.addEventListener('click', () => {
      API.lanUnpair(p.id).then(() => {
        toast('已解除配对');
        return API.lanPeers();
      }).then((list) => renderLanPeers(list)).catch(() => {});
    });
    row.appendChild(name);
    row.appendChild(meta);
    row.appendChild(nextTheme);
    row.appendChild(del);
    box.appendChild(row);
  });
}
function syncLanPeers() {
  if (!lanSupported()) return;
  API.lanPeers().then((list) => renderLanPeers(list)).catch(() => {});
}
function bindLanClientUI() {
  const scan = $('btnLanScan');
  if (!scan || scan.__fcpLan) return;
  scan.__fcpLan = true;
  const hint = $('lanScanHint');
  const found = $('lanFound');
  const codeRow = $('lanCodeRow');
  const manualRow = $('lanManualRow');
  if (!lanSupported()) { scan.closest('.wear-code-row').classList.add('hidden'); return; }
  scan.addEventListener('click', () => {
    if (hint) hint.textContent = '正在搜索同一局域网里的设备…';
    if (hint) hint.classList.remove('hidden');
    if (found) { found.innerHTML = ''; found.classList.remove('hidden'); }
    API.lanDiscover().then((list) => {
      if (hint) hint.classList.add('hidden');
      if (!list || !list.length) {
        if (hint) { hint.textContent = '没搜到。确认对方开着「局域网连接」且在同一网络，或用 IP 直连。'; hint.classList.remove('hidden'); }
      }
      if (manualRow) manualRow.classList.remove('hidden');
      if (!found) return;
      (list || []).forEach((d) => {
        const row = document.createElement('div');
        row.className = 'wear-dev-row';
        const name = document.createElement('span');
        name.className = 'wear-dev-name';
        name.textContent = d.name || '设备';
        const meta = document.createElement('small');
        meta.className = 'wear-dev-meta';
        meta.textContent = d.ip + ':' + d.port;
        const btn = document.createElement('button');
        btn.className = 'text-btn';
        btn.textContent = '连接';
        btn.addEventListener('click', () => {
          lanTarget = { ip: d.ip, port: d.port, name: d.name || '' };
          if (codeRow) { codeRow.classList.remove('hidden'); $('lanCode').focus(); }
          toast('已选择「' + (d.name || d.ip) + '」，输入对方的 6 位配对码');
        });
        row.appendChild(name);
        row.appendChild(meta);
        row.appendChild(btn);
        found.appendChild(row);
      });
    }).catch((e) => {
      if (hint) { hint.textContent = '搜索失败：' + (e && e.message || e); hint.classList.remove('hidden'); }
    });
  });
  const pairBtn = $('btnLanPair');
  if (pairBtn) pairBtn.addEventListener('click', () => {
    const code = ($('lanCode').value || '').replace(/\D/g, '');
    if (!lanTarget) { toast('先点「连接」选中一台设备'); return; }
    if (code.length !== 6) { toast('配对码是 6 位数字'); return; }
    pairBtn.disabled = true;
    API.lanPair({ ip: lanTarget.ip, port: lanTarget.port, code: code }).then((r) => {
      pairBtn.disabled = false;
      if (r && r.ok) {
        toast('已连接「' + (r.name || lanTarget.name || lanTarget.ip) + '」');
        $('lanCode').value = '';
        if (codeRow) codeRow.classList.add('hidden');
        lanTarget = null;
        syncLanPeers();
      } else {
        toast(r && r.error === 'bad-code' ? '配对码不对' : '配对失败：' + ((r && r.error) || '未知原因'));
      }
    }).catch((e) => {
      pairBtn.disabled = false;
      toast('配对失败：' + (e && e.message || e));
    });
  });
  const manualBtn = $('btnLanManual');
  if (manualBtn) manualBtn.addEventListener('click', () => {
    const ip = ($('lanIp').value || '').trim();
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) { toast('先填对方的 IP 地址'); return; }
    lanTarget = { ip: ip, port: 47820, name: '' };
    if (codeRow) { codeRow.classList.remove('hidden'); $('lanCode').focus(); }
  });
}
bindLanClientUI();

function bindWearUI() {
  const chk = $('setWearEnabled');
  if (!chk) return;
  chk.addEventListener('change', () => {
    API.wearSetEnabled(chk.checked).then((info) => {
      wearInfo = info;
      $('wearPanel').classList.toggle('hidden', !info.enabled);
      syncWearControls();
      toast(info.enabled ? '局域网连接已开启' : '局域网连接已关闭');
    });
  });
  $('btnWearNewCode').addEventListener('click', () => {
    API.wearNewCode().then((info) => {
      wearInfo = info;
      syncWearControls();
      toast('配对码已更新');
    });
  });
  syncLanPeers();   // v2.6.8：电脑 → 其他设备的已配对清单
}
bindWearUI();

/* ---------- 按钮指针高光（v2.6.9）----------
 * 苹果那种「光跟着指针走」：白光是落在光标/手指位置的一团径向柔光，
 * 指针动它就跟着挪，离开淡出。CSS 侧读 --mx / --my（按钮内像素坐标）。
 * 只在玻璃族上生效（别的主题没有这套玻璃语言，写了也看不见），
 * 所以非玻璃主题直接跳过，省掉每帧的 getBoundingClientRect。
 * v2.6.8 那条"按下一片 18px inset 白光 + 斜切扫光"按用户要求删了。 */
const GLOW_SEL = '.primary-btn,.text-btn,.ghost-btn,.pick-btn,.seg-btn,.rail-btn,.ctx-item,.theme-mini';
function followGlow(e) {
  if (!blurAdjustable()) return;
  const t = e.target && e.target.closest ? e.target.closest(GLOW_SEL) : null;
  if (!t) return;
  const r = t.getBoundingClientRect();
  if (!r.width || !r.height) return;
  t.style.setProperty('--mx', Math.round(e.clientX - r.left) + 'px');
  t.style.setProperty('--my', Math.round(e.clientY - r.top) + 'px');
}
document.addEventListener('pointermove', followGlow, { passive: true });
document.addEventListener('pointerdown', followGlow, { passive: true });

/* ---------- 右键 / 长按 弹出菜单 ---------- */
let ctxOpen = false;
function showCtxMenu(x, y) {
  ctxMenu.classList.remove('hidden');
  ctxOpen = true;
  ctxMenu.style.left = (x || 8) + 'px';
  ctxMenu.style.top = (y || 8) + 'px';
  // 防止超出视口右/下边界
  setTimeout(() => {
    const r = ctxMenu.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight;
    if (r.right > W) ctxMenu.style.left = Math.max(4, W - r.width - 6) + 'px';
    if (r.bottom > H) ctxMenu.style.top = Math.max(4, H - r.height - 6) + 'px';
  }, 0);
}
function hideCtxMenu() { ctxMenu.classList.add('hidden'); ctxOpen = false; }

ctxMenu.addEventListener('click', (e) => {
  const btn = e.target.closest('.ctx-item');
  if (!btn) return;
  const act = btn.dataset.act;
  hideCtxMenu();
  if (act === 'add') openItemModalFromMenu();
  else if (act === 'edit') toggleEditMode();
  else if (act === 'sortAsc') sortGroupsByName(false);
  else if (act === 'sortDesc') sortGroupsByName(true);
  else if (act === 'settings') openSettings();
  else if (act === 'lock') toggleLocked();
  else if (act === 'hide') API.hideWindow();
  else if (act === 'quit') API.close();
});

// 右键（鼠标）
widget.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  // 拖动/缩放期间（含取消后的宽限期）不弹菜单：触摸"按住再拖"时系统仍会补发
  // contextmenu，菜单在拖动中途出现会带来一次整屏重绘 = 闪。
  if (dragging || dragPointerDown || resizing || rsPointerDown || dragEndTimer || rsEndTimer || dragPausedId) return;
  showCtxMenu(e.clientX, e.clientY);
});

// 长按（触摸）
let lpTimer = null, lpX = 0, lpY = 0, lpFired = false;
widget.addEventListener('pointerdown', (e) => {
  lpFired = false;
  // 正在拖动/缩放时不武装长按（标题栏也在这个 widget 里，pointerdown 会冒泡上来）
  if (dragging || dragPointerDown || resizing || rsPointerDown) return;
  // 表单控件与浮层不武装长按（v2.4.6）：否则触摸拖滑块 550ms 后会被右键菜单
  // 打断——用户的表现就是"圆角/透明度滑块拖不动"。
  // 编辑模式下 .item 也不武装：长按拖拽排序会被菜单打断。
  if (e.target.closest && e.target.closest('input, select, button, textarea, .panel, .ctx-menu, .usb-section')) return;
  if (editMode && e.target.closest && e.target.closest('.item')) return;
  if (e.pointerType === 'touch') {
    lpX = e.clientX; lpY = e.clientY;
    if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }   // 防多次 pointerdown 叠定时器
    lpTimer = setTimeout(() => {
      lpTimer = null;
      if (dragging || dragPointerDown) return;   // 550ms 内已经开始拖动 → 别弹菜单
      lpFired = true;
      showCtxMenu(lpX, lpY);
    }, 550);
  }
});
widget.addEventListener('pointermove', (e) => {
  if (lpTimer && (Math.abs(e.clientX - lpX) > 12 || Math.abs(e.clientY - lpY) > 12)) {
    clearTimeout(lpTimer); lpTimer = null;
  }
});
function cancelLp() { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } }
widget.addEventListener('pointerup', cancelLp);
widget.addEventListener('pointercancel', cancelLp);
// 长按触发后吞掉随后的 click，避免误开快捷方式
widget.addEventListener('click', (e) => {
  if (lpFired) { e.stopPropagation(); e.preventDefault(); lpFired = false; }
}, true);

// 点击别处 / 在 widget 外部再次右键 关闭菜单
document.addEventListener('click', (e) => { if (ctxOpen && !e.target.closest('#ctxMenu')) hideCtxMenu(); });
document.addEventListener('contextmenu', (e) => {
  if (ctxOpen && !e.target.closest('#ctxMenu') && !e.target.closest('#widget')) hideCtxMenu();
});

/* ---------- U 盘区域 ----------
 * 可移动磁盘由主进程的常驻 PowerShell 监听，插拔时通过 usb-changed 推过来。
 * 没有 U 盘时整块隐藏（连同那行安全提示），不占地方。 */
const usbSection = $('usbSection');
const usbList = $('usbList');
let usbDrives = [];

function fmtBytes(n) {
  if (!n || n <= 0) return '0 MB';
  const gb = n / (1024 * 1024 * 1024);
  if (gb >= 1) return gb.toFixed(1) + ' GB';
  return Math.round(n / (1024 * 1024)) + ' MB';
}

function renderUsb() {
  usbList.innerHTML = '';
  if (!usbDrives.length) {
    usbSection.classList.add('hidden');
    return;
  }
  usbSection.classList.remove('hidden');
  $('usbCount').textContent = usbDrives.length + ' 个';

  usbDrives.forEach((d, di) => {
    const row = document.createElement('div');
    row.className = 'usb-item';
    staggerIndex(row, di);
    row.classList.add('t-enter');

    const icon = document.createElement('span');
    icon.className = 'usb-icon';
    icon.innerHTML = svgIcon('i-plug');

    const info = document.createElement('div');
    info.className = 'usb-info';
    const nm = document.createElement('div');
    nm.className = 'usb-name';
    nm.textContent = d.name + ' (' + d.letter + ':)';
    nm.title = nm.textContent;                    // 名称过长时悬浮看全
    const meta = document.createElement('div');
    meta.className = 'usb-meta';
    meta.textContent = d.size
      ? ('剩余 ' + fmtBytes(d.free) + ' / 共 ' + fmtBytes(d.size))
      : '容量未知';
    info.append(nm, meta);

    const openBtn = document.createElement('button');
    openBtn.className = 'usb-btn primary';
    openBtn.textContent = '打开';
    openBtn.addEventListener('click', async () => {
      const r = await API.openDrive(d.letter);
      if (r && !r.success) toast('打开失败：' + r.error);
    });

    const ejectBtn = document.createElement('button');
    ejectBtn.className = 'usb-btn';
    ejectBtn.textContent = '弹出';
    /* 两次点击两套语义：
     *   ① 普通点击 = 用户态的五层弹出（免 UAC，绝大多数情况够用）
     *   ② 上一轮失败且主进程说"可能缺权限"→ 按钮变「管理员重试」，
     *      再点一次走 UAC 提权（CM 弹节点 + mountvol /p 在提权后才解锁）。
     * 不用 confirm 弹窗：无边框窗口一直置底，原生确认框容易被压在别的窗口下面。 */
    ejectBtn.addEventListener('click', async () => {
      const asAdmin = ejectBtn.dataset.admin === '1';
      ejectBtn.disabled = true;
      ejectBtn.textContent = asAdmin ? '提权中' : '弹出中';
      let r;
      if (asAdmin) {
        r = (typeof API.ejectDriveElevated === 'function')
          ? await API.ejectDriveElevated(d.letter)
          : { success: false, error: '当前环境不支持提权弹出' };
      } else {
        r = await API.ejectDrive(d.letter);
      }
      ejectBtn.disabled = false;
      if (r && r.success) {
        ejectBtn.textContent = '弹出';
        ejectBtn.dataset.admin = '0';
        toast('已弹出 ' + d.letter + ':，可以安全拔出了');
      } else if (r && Array.isArray(r.occupied) && r.occupied.length) {
        /* v2.4.6：有占用方 → 弹窗问"要不要关掉它们再试"，不再让用户自己猜 */
        ejectBtn.textContent = '弹出';
        showOccupiedDialog(d.letter, r.occupied, ejectBtn);
      } else {
        // detail 是各层策略的真实输出，打到控制台方便定位（界面上太长放不下）
        if (r && r.detail) console.warn('[eject] ' + d.letter + ': ' + r.detail);
        toast('弹出失败：' + ((r && r.error) || '请确认没有文件正在使用'));
        if (r && r.needAdmin) {
          ejectBtn.textContent = '管理员重试';
          ejectBtn.dataset.admin = '1';
          ejectBtn.title = '再点一次将以管理员身份重新弹出（会弹出系统授权提示）';
        } else {
          ejectBtn.textContent = '弹出';
        }
      }
    });

    row.append(icon, info, openBtn, ejectBtn);
    usbList.appendChild(row);
  });
}

/* ---------- 占用弹窗（v2.4.6）----------
 * 玻璃小卡片：列出占用 U 盘的窗口/进程，三个动作：
 *   关闭占用并重试 / 不关闭直接重试 / 取消。 */
function showOccupiedDialog(letter, occupied, ejectBtn) {
  closeOccupiedDialog();
  const dlg = document.createElement('div');
  dlg.className = 'ctx-menu occupied-menu';
  const title = document.createElement('div');
  title.className = 'occupied-title';
  title.textContent = letter + ': 正被这些窗口/程序占用：';
  dlg.appendChild(title);
  occupied.forEach((o) => {
    const row = document.createElement('div');
    row.className = 'occupied-row';
    row.innerHTML = svgIcon(o.kind === 'window' ? 'i-eye-off' : 'i-board') +
      '<span class="ctx-label"></span>';
    row.querySelector('.ctx-label').textContent =
      (o.kind === 'window' ? '窗口：' : '程序：') + o.name;
    dlg.appendChild(row);
  });
  const acts = document.createElement('div');
  acts.className = 'occupied-acts';
  const mk = (label, cls, fn) => {
    const b = document.createElement('button');
    b.className = 'usb-btn ' + cls;
    b.textContent = label;
    b.addEventListener('click', () => { closeOccupiedDialog(); fn(); });
    return b;
  };
  const retry = () => { if (ejectBtn) ejectBtn.click(); };
  acts.appendChild(mk('关闭占用并重试', 'primary', async () => {
    if (typeof API.closeDriveOccupants === 'function') {
      const r = await API.closeDriveOccupants(occupied);
      if (r && r.success) toast('已关闭 ' + r.closed + ' 个占用项');
      else toast((r && r.error) ? '关闭失败：' + r.error : '关闭失败');
    }
    retry();
  }));
  // 直接重试 / 取消
  const bRetry = document.createElement('button');
  bRetry.className = 'usb-btn';
  bRetry.textContent = '不关闭，直接重试';
  bRetry.addEventListener('click', () => { closeOccupiedDialog(); retry(); });
  const bCancel = document.createElement('button');
  bCancel.className = 'usb-btn';
  bCancel.textContent = '取消';
  bCancel.addEventListener('click', closeOccupiedDialog);
  acts.appendChild(bRetry);
  acts.appendChild(bCancel);
  dlg.appendChild(acts);
  document.body.appendChild(dlg);
  // 摆到弹出按钮附近，防出屏
  const r = ejectBtn ? ejectBtn.getBoundingClientRect() : { left: 40, top: 40, width: 0, height: 0 };
  dlg.style.left = Math.max(8, r.left - 40) + 'px';
  dlg.style.top = (r.bottom + 8) + 'px';
  setTimeout(() => {
    const mr = dlg.getBoundingClientRect();
    if (mr.right > window.innerWidth) dlg.style.left = Math.max(4, window.innerWidth - mr.width - 6) + 'px';
    if (mr.bottom > window.innerHeight) dlg.style.top = Math.max(4, window.innerHeight - mr.height - 8) + 'px';
  }, 0);
  occupiedDlg = dlg;
}
let occupiedDlg = null;
function closeOccupiedDialog() {
  if (occupiedDlg && occupiedDlg.parentNode) occupiedDlg.parentNode.removeChild(occupiedDlg);
  occupiedDlg = null;
}
document.addEventListener('pointerdown', (e) => {
  if (occupiedDlg && !e.target.closest('.occupied-menu')) closeOccupiedDialog();
}, true);

async function refreshUsb() {
  if (typeof API.getUsbDrives !== 'function') return;
  try {
    usbDrives = (await API.getUsbDrives()) || [];
    renderUsb();
  } catch (e) { /* 获取失败时保持上一次状态，不打断界面 */ }
}

if (typeof API.onUsbChange === 'function') {
  API.onUsbChange((list) => {
    usbDrives = list || [];
    renderUsb();
  });
}

/* ---------- 托盘菜单动作 ---------- */
if (typeof API.onTrayAction === 'function') {
  API.onTrayAction((action) => {
    if (action === 'add') openItemModalFromMenu();
    else if (action === 'settings') openSettings();
  });
}

/* ---------- 初始化 ---------- */
(async function init() {
  config = await API.getConfig();
  ensureLayoutConfig();   // v2.6.0：layout 字段兜底（老配置没有它）
  ensureIds();            // v2.6.4：给老数据补稳定 id（WearOS 手表按 id 操作）
  ensureSchemes();        // v2.7.0-beta1：老配置迁移成「方案1」
  syncSchemeFromConfig();
  bounds = {
    x: config.x ?? 100, y: config.y ?? 100,
    width: config.width ?? 480, height: config.height ?? 420
  };
  titleInput.value = config.title || 'FClassPal';
  /* v2.6.8：老配置补新字段（模糊度 / 图标大小 / 字体），首次就按默认档刷上 */
  if (typeof config.blur !== 'number') config.blur = 1;
  if (typeof config.itemBlur !== 'number') config.itemBlur = 1;
  if (typeof config.updateChannel !== 'string') config.updateChannel = 'stable';
  if (typeof config.itemSize !== 'number') config.itemSize = 84;
  ensureFontConfig();
  document.body.style.setProperty('--glass-alpha', config.opacity ?? 0.55);
  document.documentElement.style.setProperty('--item-size', config.itemSize + 'px');
  document.documentElement.style.setProperty('--item-scale', String(config.itemSize / 84));
  const setItemSize0 = $('setItemSize');
  if (setItemSize0) setItemSize0.value = config.itemSize;
  const itemSizeVal0 = $('itemSizeVal');
  if (itemSizeVal0) itemSizeVal0.textContent = config.itemSize + 'px';
  applyBlur(config.blur);
  applyItemBlur(config.itemBlur);
  if (typeof config.bgBlur !== 'number') config.bgBlur = 1;
  applyBgBlur(config.bgBlur);
  syncHomeBar();
  applyFont();
  syncFontControls();
  /* 主题注册表 + 主题包 CSS 必须先到位：下面 applyTheme 要按 config.theme 上皮肤，
   * 主题包还没读进来就会被退回基线（用户看到的就是"升级完主题没了"）。
   * 主进程在建窗前其实已经自动装过随包离线包，这里是渲染层的第二道保险。 */
  await loadThemeRegistry();
  /* 随包主题没装的补装上（安卓重点，见 autoInstallBundledPacks 注释）。
   * 不 await：库存为空时本就是零成本，有活干时也不该卡住首屏。 */
  /* v2.6.8f：补装 + 失败重试都交给 bootThemes（清单刚才已经拉过，传 true 跳过首拉） */
  bootThemes(true).catch((e) => console.warn('[themes] boot', e));
  /* 配置里记的主题已经不在本机（包被删了、或从别的机器同步过来的配置）→ 收回基线，
   * 顺手落盘，别让"配置说是 kitty、界面却是玻璃"这种状态一直挂着 */
  if (THEMES.indexOf(config.theme) < 0) config.theme = DEFAULT_THEME;
  /* v2.6.2 每日随机主题：开机按日期挑一套（同一天只挑一次）。
   * 必须排在 applyTheme 之前 —— 它自己会 applyTheme，先跑它才不会先闪默认皮肤。 */
  applyDailyTheme();
  /* v2.6.2 调试模式里的平台效果预览：开过就按配置的模拟平台摆好界面 */
  if (config.simPlatform && config.simPlatform !== 'auto') applySimPlatform(config.simPlatform, true);
  applyRadius(config.cornerRadius ?? null, false);
  API.setBounds(bounds);
  enableLiquidGlass();   // 能力探测通过后点亮 .lg-ready
  // 界面风格要在第一帧就位，否则会看到"先玻璃后 MD3"的闪一下
  applyTheme(config.theme || DEFAULT_THEME);
  // 取色方式的默认值：没配过 = 走壁纸莫奈取色
  if (config.colorMode !== 'manual' && config.colorMode !== 'auto') config.colorMode = 'auto';
  if (!/^#?[0-9a-f]{6}$/i.test(String(config.accentColor || ''))) {
    config.accentColor = THEME_ACCENT[config.theme] || '#6750A4';
  }
  accentPicked = config.accentPicked === true;
  // 明暗模式要在第一帧就位（和主题同理，否则会看到"先亮后暗"的闪一下）
  if (['light', 'dark', 'auto'].indexOf(config.appearance) < 0) config.appearance = 'light';
  // 「跟随系统」得先问主进程系统现在是亮是暗，否则第一帧会按明亮画（'auto' 解析不到值）
  try {
    const sys = API.getSystemAppearance ? await API.getSystemAppearance() : null;
    systemDark = !!(sys && sys.isDark);
  } catch (e) { systemDark = false; }
  refreshAppearance();
  // 图标外观（v2.4.2 起）：老配置里没有这几个键，非法值一律收回默认
  if (config.iconFit !== 'contain') config.iconFit = 'cover';
  if (['glass', 'auto', 'theme', 'none'].indexOf(config.iconBorder) < 0) config.iconBorder = 'glass';
  if (['circle', 'rounded', 'square'].indexOf(config.iconShape) < 0) config.iconShape = 'auto';
  config.iconRadius = Math.max(4, Math.min(50, Number(config.iconRadius) || 22));
  config.iconRingColor = normalizeHex(config.iconRingColor);
  config.iconMono = !!config.iconMono;
  syncSettingsControls();
  // 折射基底：自定义背景图优先，其次桌面壁纸（取不到就用内置渐变）
  loadCustomBackground();
  refreshWallpaper();
  // 实时底材默认**关**（用户要的是"只模糊壁纸"）。只有明确开启时才去采集
  // 真实桌面，采集失败/未开启都留在静态壁纸基底。
  // v2.5.0 安卓：**绝不在启动时弹录屏授权**（用户点名"打开实时选项才要权限"）。
  // 旧版本存过 realtime:true 的，静默降级一次，等用户手动打开选项再授权。
  if (typeof API.onRealtimeFrame === 'function' && config.realtime === true) {
    config.realtime = false;
    persist();
  } else if (config.realtime === true) {
    startRealtimeBackdrop().catch(() => { /* 失败已在函数内降级 */ });
  } else {
    updateRealtimeInfo('静态壁纸', 'ok');
  }
  applyLocked();     // 锁定时隐藏缩放手柄、切换菜单文案
  /* 图标外观（v2.4.2）：填充与边框状态必须在第一帧就位。
   * 自动取色模式下先把主色算完再 render —— 否则首帧会先画一圈主题强调色、
   * 下一帧才跳成图片自己的颜色，看上去就是"闪了一下"（这个项目一直在躲这种毛病）。 */
  applyIconLook();
  if (config.iconBorder === 'auto' && !config.iconRingColor) {
    try { await ensureIconColors(); } catch (e) { /* 取不到色 → 走主题强调色回退 */ }
  }
  render();
  renderUsage();   // v2.5.0：config 就位后再刷一次使用统计
  /* render 之后再刷一次外观：形状选「跟随主题」且填充是「内部」时，内缩量要**实测**
   * 主题给的圆角半径，而上面那次 applyIconLook 跑在 render 之前、网格还是空的，
   * 量不到就只能退回圆形的值 —— 圆角主题（MD3/Fluent/MIUIX）里会白白多留一圈白。 */
  refreshIconLook();
  refreshUsb();   // 启动时先拉一次，已插着的 U 盘要立刻显示出来

  // 环境信息：v1.7 起放弃 mica（它要求窗口不透明，会在四角露出方形底色），
  // 一律 transparent 窗口 + 渲染层自己画真实壁纸当玻璃底材。
  if (typeof API.getEnv === 'function') {
    try {
      const env = await API.getEnv();
      REAL_ANDROID = env && env.platform === 'android';
      /* 调试模式的平台效果优先：模拟值在跑就以模拟值决定界面，别被真实平台覆盖 */
      if (!config.simPlatform || config.simPlatform === 'auto') {
        applyThemePickVisibility(REAL_ANDROID);   // v2.6.0：以真实环境为准校正
      } else {
        applyThemePickVisibility(config.simPlatform === 'android');
      }
      const bi = $('blurInfo');
      if (env && env.platform === 'browser') {
        document.body.classList.add('preview');   // 浏览器预览：深色渐变替身，让玻璃可见
        bi.textContent = '预览模式';
        bi.className = 'val blur-info no';
      } else {
        bi.textContent = wallInfo ? '壁纸基底' : '内置渐变基底';
        bi.className = 'val blur-info ok';
      }
    } catch (e) { /* 环境信息获取失败不影响主功能 */ }
  }
  /* v2.6.2：首屏稳定后静默查一次更新 —— 有新版就弹更新日志，「忽略过」的版本不弹。
   * 延迟 4s 是为了不跟首屏的壁纸取色/主题包加载抢网络与主线程。 */
  setTimeout(() => { runCheckUpdate(true); }, 4000);
  /* v2.6.4：把手表的快照先推一次，手表一联上就能看到分组（不必等用户改配置） */
  pushWearState();
  /* v2.7.0-beta1：读取希沃管家助手接管状态（HKLM 注册表，不写 config） */
  syncTakeoverStatus();
  /* v2.7.0-beta3：回填 CI 联动状态（开着的话把地址与令牌填到提示里） */
  refreshCiStatus();
  syncWindowMode();
  /* v2.7.0-beta2：预发布版本默认进预发布更新通道，方便后续 beta 之间应用内升级；
   * 用户手动切过通道就尊重他的选择，不再自动改。 */
  if (typeof API.getAppVersion === 'function') {
    try {
      const ver = await API.getAppVersion();
      if (/-beta|-alpha|-rc/i.test(String(ver || '')) && !config.updateChannelSet) {
        config.updateChannel = 'pre';
        persist();
        syncChannelSeg();
      }
    } catch (e) { /* 取不到版本不影响启动 */ }
  }
})();
