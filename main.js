const {
  app, BrowserWindow, ipcMain, dialog, shell, screen, Tray, Menu, nativeImage,
  desktopCapturer, session, nativeTheme
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');
const { pathToFileURL, fileURLToPath } = require('url');
const https = require('https');   // v2.5.0：检测更新拉 GitHub latest release
const crypto = require('crypto'); // v2.6.4：WearOS 配对 token

// 配置存储路径
/* ★ 真实用户目录只有正式启动（用户双击 exe / npm start）才允许用。
 * `_rt/` 下的验证探针会 require 本文件并往配置里塞测试快捷方式，以前靠
 * "退出时还原"，但探针被强杀时还原根本不会跑 —— 用户真实配置就被测试数据覆盖了。
 * 现在改成：探针进程一律被重定向到 `_rt/_sandbox/cfg`，机制在 main 层兜底，
 * 探针自己忘了设也逃不掉。*/
const REAL_CONFIG_DIR = path.join(os.homedir(), '.desktop-widget');
const MAIN_ENTRY = (require.main && require.main.filename) || '';
const IS_PROBE = /[\\/]_rt[\\/]/.test(MAIN_ENTRY);
const CONFIG_DIR = process.env.FCP_CONFIG_DIR ||
  (IS_PROBE ? path.join(__dirname, '_rt', '_sandbox', 'cfg') : REAL_CONFIG_DIR);
// 探针却拿着真实目录 = 沙箱机制被绕开了，宁可退出也不写用户数据
if (IS_PROBE && path.resolve(CONFIG_DIR) === path.resolve(REAL_CONFIG_DIR)) {
  console.error('[main] 探针必须使用沙箱配置目录，拒绝写真实用户目录：' + CONFIG_DIR);
  process.exit(2);
}
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const ICONS_DIR = path.join(CONFIG_DIR, 'icons');

/* 主进程兜底：没有它，任何一处 IPC 回调里的未捕获异常都会弹 Electron 的
 * "A JavaScript error occurred in the main process" 报错框（v2.0 拖动松手时
 * 用户看到的就是这个——saveBounds 作用域写错）。这里改成记日志不弹窗：
 * 桌面小部件不该因为一个非致命异常打断用户。 */
process.on('uncaughtException', (e) => {
  console.error('[main] uncaughtException:', e && (e.stack || e.message || e));
});
process.on('unhandledRejection', (e) => {
  console.error('[main] unhandledRejection:', e && (e.stack || e.message || e));
});

// 托盘图标（32x32 PNG，内嵌避免依赖外部文件）
const TRAY_ICON_B64 = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAaElEQVR42mNgwAP0s///pwZmIAVQy1KyHENry/E6gl6WY3UEvS3HcMSgdAA6oLY83AG4XEcPB4AdMeqAgUqAow4Y/A4YzQWjDhjNBaMOGM0FdHPAgDfJRlvFg6JjMii6ZoOiczoQ3XMAbgljtx0qGzEAAAAASUVORK5CYII=';

// 默认配置
const DEFAULT_CONFIG = {
  width: 480,
  height: 420,
  x: 100,
  y: 100,
  opacity: 0.55,   // 玻璃背景 alpha：1=实色磨砂，0=完全透明；前景内容始终不透明
  blur: 1,         // v2.6.9：总体模糊度（0~2，1=各主题原档），驱动 body 的 --blur-mul
  itemBlur: 1,     // v2.6.9：快捷方式周围模糊度（.item 卡片，body 的 --blur-item-mul）
  bgBlur: 1,       // v2.6.9b：主界面背景模糊度（.glass-warp，body 的 --blur-bg-mul）
  lg2ItemBlur: true, // v2.7.0-beta3：liquid glass 快捷方式周围模糊开关（关掉=和玻璃主题一致）
  seewoFinishClassBtn: false, // v2.7.0-beta3：希沃桌面助手主题可选「一键下课」按钮
  // v2.7.0-beta3：窗口模式 'float'=悬浮窗（原来那块小玻璃）/ 'full'=全屏（铺满显示器）。
  // 进全屏前把悬浮窗的尺寸位置存进 floatBounds，退回来原样还原；全屏期间
  // saveBounds 不再回写 width/height/x/y，免得全屏矩形把悬浮窗尺寸覆盖掉。
  windowMode: 'float',
  floatBounds: null,
  // v2.7.0-beta3：CI 联动——本机 127.0.0.1 上开一个 HTTP 控制接口（免令牌），
  // 供 ClassIsland 插件在自动化里切换方案/主题/透明度/显隐窗口等（见文件末尾）。
  ciLink: false,
  ciToken: '',
  ciPort: 23114,
  updateChannel: 'stable',  // v2.6.9：更新通道 'stable' 只比正式版 / 'pre' 连 beta 一起比
  itemSize: 84,    // v2.6.8：网格布局的图标格子尺寸（px），驱动 :root 的 --item-size
  font: { family: 'HarmonyOS Sans SC', weight: 0, size: 100, spacing: 0 },  // v2.7.0-beta3：内置 HarmonyOS Sans SC 设为默认
  alwaysOnTop: false,   // 已弃用置顶：小部件默认沉底
  keepBottom: true,     // 置底：始终位于其他窗口之下（桌面小部件形态）
  autoLaunch: false,   // 开机自启动
  locked: false,       // 锁定位置：禁止拖动 / 缩放
  // 实时玻璃底材（屏幕采集）默认关闭：默认"只模糊壁纸"——玻璃里显示的是真实
  // 壁纸本身，不随桌面内容变化。开启后才会逐帧采集窗口背后的桌面，但代价是
  // 系统截图/录屏看不到本窗口（setContentProtection 的副作用）。
  realtime: false,
  /* v2.6.2：默认初始主题改为「经典」（原「鸿蒙」，id 仍是 harmony）。
   * 老配置里已有 theme 字段的照旧生效，这里只影响全新安装。 */
  theme: 'harmony',    // 界面风格：'harmony'=经典（默认）/ 'glass'=玻璃 / 'liquidglass'=liquid glass / 'md3' / 'fluent' / 'miuix'=渐色
  // v2.5.0 起本体只带五套内置皮肤（glass/md3/fluent/miuix/harmony），
  // 角色主题全部拆成独立 .fcpt 主题包，落在 <配置目录>/themes/<id>/。
  // themeOrder 是「主题管理」里拖动排序的结果，只存 id 数组：内置五套永远在前，
  // 没登记的（新装的包）补在后面，所以老配置缺这个字段也不会乱。
  themeOrder: [],
  // 明暗模式（v2.4.0，v2.4.5 增加跟随系统）：'light' | 'dark' | 'auto'。
  // auto = 跟随 Windows 的"应用模式"设置（nativeTheme.shouldUseDarkColors），
  // 系统一改（含"日落到日出"这类自动切换）立刻跟着变，不用重开应用。
  // dark 时：动态配色走 Monet 的暗色方案（SchemeTonalSpot isDark=true，主色自动换成
  // 暗底可读的高亮度色调），静态主题再由 style.css 末尾的 body.dark 层把表面压暗。
  appearance: 'light',
  // 自定义背景图（v2.4.0）：替代壁纸当玻璃的底材。
  //   enabled  开关
  //   path     原图绝对路径（不复制，省磁盘；文件被移走就自动回退壁纸）
  //   blur     图片模糊 px（0-40）
  //   mask     白色蒙版不透明度 %（0-100，压亮图片当磨砂底）
  //   scale    缩放 %（100-300，配合 offsetX/Y 就是"裁剪"）
  //   offsetX/Y 图片位置 %（0-100，background-position）
  //   fit      cover=裁剪铺满 / contain=完整显示 / tile=平铺
  background: {
    enabled: false, path: '', blur: 0, mask: 0,
    scale: 100, offsetX: 50, offsetY: 50, fit: 'cover'
  },
  // MD3 主色来源：'auto'=从壁纸提取（Monet/Material You 官方算法），
  //              'manual'=用 accentColor 指定的颜色，走同一条 tonal 派生链路
  colorMode: 'auto',
  accentColor: '#6750A4',   // 手动模式下的主色（默认取 MD3 baseline 紫）
  accentPicked: false,      // 用户是否亲手挑过主色（false 时切风格会用该风格的推荐色）
  cornerRadius: null,       // 主界面圆角弧度 px（null = 跟随当前主题的默认值）
  // 图标外观（v2.4.2 起，全局设置；十套主题共用）
  //   iconFit    'cover'=裁剪（填满整块，超出边框形状的部分裁掉，默认）
  //              'contain'=内部（**完整落在边框形状之内**，四周按内切解留白，
  //                        第三方异形图标不会被圆边切掉一角）
  //              —— 只对「自定义图片」和「exe 提取的图标」有意义；预设 SVG 与
  //              自定义字符本来就是矢量/文字，没有"裁不裁"的问题，不受影响。
  //   iconBorder 'glass'=玻璃白描边（默认，原来的样子）
  //              'auto'=自动取色（从图标图里挑主色，同时染描边 + 外发光 + 底色）
  //              'theme'=跟随主题（用当前主题的强调色，换风格/换壁纸会跟着变）
  //              'none'=透明（描边与外发光都去掉，只留主题自己的底材质感）
  //              auto 取不到色的图标（预设 SVG / 字符 / 图片读不出来 / 全透明图）
  //              退回当前主题的强调色，不会变成看不见的白边。
  //   iconShape  'auto'=跟随主题（默认，十套主题各自的形状语言不动）
  //              'circle' / 'rounded' / 'square' = 强制成圆形 / 圆角 / 方形
  //   iconRadius 形状选「圆角」时的圆角大小（占图标边长的百分比，4–50）
  //   iconRingColor '' = 按 iconBorder 的策略取色；'#rrggbb' = 自定义描边色
  //              （自定义色一旦设置就优先，只有「透明」能盖过它）
  //   iconMono   true = 统一图标风格（v2.4.4）：所有图标（图片 / 预设 / 字符）
  //              都收敛到**同一个颜色**上，像 Pixel 的主题图标那样"取一个色、
  //              统一整套图标"。图片是按自己的 alpha 裁剪出形状，再用这个色
  //              保明暗地染上去（细节留着，认得出是什么应用）；
  //              预设线条图标与字符图标本来就是单色，直接换色。
  //              统一色 = iconRingColor（设了就用它）> 当前主题的强调色。
  //              它是「内部」填充的附加项：填充切到「裁剪」时自动让位（设置留着，
  //              切回「内部」就恢复），因为裁剪模式下图标已经被切成满幅，
  //              再上单色会失去意义。
  iconFit: 'cover',
  iconBorder: 'glass',
  iconShape: 'auto',
  iconRadius: 22,
  iconRingColor: '',
  iconMono: false,
  // 首次启动种子：只给一个空的「希沃应用」分组，快捷方式完全由用户自己添加
  groups: [
    {
      id: 'group-1',
      name: '希沃应用',
      items: []
    }
  ]
};

let mainWindow = null;
let tray = null;
/* 锁定状态缓存：move-window 每帧都会来一次，不能每次都读磁盘配置 */
let windowLocked = false;
/* 置底状态缓存：focus 事件高频触发，同样不能读磁盘 */
let keepBottom = true;
/* 渲染层正在拖拽的标志（v1.8）。
 * 拖拽期间必须暂停两件事，否则每挪一帧都可能被系统的 'move' 事件反打回来，
 * 产生"来回跳 / 画面闪"：
 *   ① 不再把主进程读到的 bounds 回推给渲染层（渲染层自己算的位置才是对的）
 *   ② 不再因为抢到焦点就 moveBottom（拖拽拿到焦点是常态，压回去等于改 Z 序） */
/* v2.7.0-beta2：网页在组件窗口内打开时临时上浮，否则置底逻辑会在一获焦时
 * 立刻把窗口压回桌面最底层，网页根本点不动；点「返回」后立刻沉回去。 */
let webOverlayActive = false;
let renderDragging = false;
let dragEndTimer = 0;          // set-dragging(false) 后的收尾延迟句柄（上面已用到）
let lastProgrammaticMove = 0;  // 最近一次"渲染层叫我把窗口挪到这"的时间戳

/* v2.6.9-fix1：skipTaskbar 只在创建时生效一次。普通窗口 show/restore/focus 时
 * Windows 仍可能临时恢复任务栏按钮；工具窗口从 shell 层就不登记任务栏，
 * 再在每条显示路径上强制隐藏，覆盖用户报的“偶尔冒出来”。 */
function enforceTaskbarHidden() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  try { if (win.isVisible() && !win.isMinimized()) win.setSkipTaskbar(true); } catch (e) { /* 旧平台忽略 */ }
}

function applyKeepBottom() {
  if (keepBottom && !webOverlayActive && mainWindow && !mainWindow.isDestroyed() && !renderDragging) {
    try { mainWindow.moveBottom(); } catch (e) { /* 忽略 */ }
  }
}

function applyLocked(locked) {
  windowLocked = !!locked;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setMovable(!windowLocked);
      mainWindow.setResizable(!windowLocked);
    } catch (e) { /* 平台不支持时忽略 */ }
  }
}

/* ---------- 为什么不用 Mica（v1.7 移除） ----------
 * 之前在 Win11 22H2+ 上用 setBackgroundMaterial('mica')，并且为了满足它
 * "与 transparent 互斥"的限制把窗口设成了 transparent:false。结果很糟：
 *   1. 窗口变成不透明矩形 —— CSS 的 border-radius 只裁掉了玻璃层，四角外面
 *      仍然露出一圈方形底色，这正是用户报的"主界面圆角有问题"。
 *   2. mica 是 DWM 在窗口**外面**画的位图，Chromium 的 backdrop-filter 根本
 *      采不到它，对"模糊"没有任何贡献，白交出一个不透明窗口。
 * 现在统一走 transparent:true + 自己在渲染层画真实壁纸当底材（见下）。
 * 圆角由窗口的 per-pixel alpha 天然支持，四角是真的透明。 */

/* ---------- 桌面壁纸（渲染层折射基底） ----------
 * 为什么需要：mica 是 DWM 在窗口外画的位图层，Chromium 完全看不到它，
 * 所以 .widget::before 的 backdrop-filter 对着"空 backdrop"，折射永远不出现。
 * 解决办法：把用户真实的桌面壁纸按屏幕坐标再画一遍到窗口里当基底——
 * 位置对齐后，玻璃里折射的内容与真·桌面完全一致，观感就是真折射。
 *
 * 兼容性：读取失败 / 壁纸是纯色时返回 null，渲染层自动退回内置渐变基底。
 * 单显示器与多显示器都覆盖：style=span 用整个虚拟桌面，其余用窗口所在那块的
 * 显示器矩形。读到非 Windows 平台直接返回 null。 */
function readRegValue(key, name) {
  return new Promise((resolve) => {
    try {
      execFile('reg', ['query', key, '/v', name], { windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) return resolve('');
          // 形如：    WallPaper    REG_SZ    C:\Users\x\wall.jpg
          const m = stdout.match(new RegExp(name + '\\s+REG_\\w+\\s+(.*)'));
          resolve(m ? m[1].trim() : '');
        });
    } catch (e) { resolve(''); }
  });
}

/* 壁纸在屏幕坐标系里的矩形。
 * style: 0=居中 2=拉伸 6=适应 10=填充 22=跨屏；tile=1 时平铺（按居中处理即可） */
function wallpaperRect(imgW, imgH, style, tile, area) {
  if (!imgW || !imgH) return null;
  const A = area;   // { x, y, width, height }
  if (tile && style !== 22) {
    return { x: A.x, y: A.y, w: A.width, h: A.height, tile: true };
  }
  let w = imgW, h = imgH;
  if (style === 2) {                       // 拉伸：直接铺满
    w = A.width; h = A.height;
  } else if (style === 6 || style === 10) { // 适应 / 填充：等比缩放
    const k = style === 10
      ? Math.max(A.width / imgW, A.height / imgH)
      : Math.min(A.width / imgW, A.height / imgH);
    w = Math.round(imgW * k); h = Math.round(imgH * k);
  }
  // 其余（居中 / 跨屏 / 平铺）按原始尺寸，居中放置
  return {
    x: Math.round(A.x + (A.width - w) / 2),
    y: Math.round(A.y + (A.height - h) / 2),
    w: Math.round(w), h: Math.round(h), tile: false
  };
}

/* 壁纸"指纹"：文件路径 + 修改时间 + 填充方式。
 * 换壁纸时 Windows 既可能改注册表的 WallPaper 字符串（手动换图），也可能
 * 只重写同一个 TranscodedWallpaper 文件（幻灯片轮播），所以两者都要看。 */
function wallpaperSignature(meta) {
  if (!meta) return '';
  return meta.file + '|' + meta.mtime + '|' + meta.style + '|' + (meta.tile ? 1 : 0);
}

/* ---------- Monet 壁纸取色（Google material-color-utilities） ----------
 * v1.8 起不再拿 HSL 去近似 MD3 的 tonal palette。原因：HSL 的 L 不是感知明度，
 * 同一色相下 40% 与 90% 的实际观感深浅差距和 HCT 差得远，配出来的"容器色/正文色"
 * 层级不稳。现在直接用 Android 12 Material You（内部代号 Monet）的同一套算法：
 *
 *   1. 取色  QuantizerCelebi.quantize(pixels, 48)  —— 在 Lab 空间做 WSMeans 聚类
 *   2. 排序  Score.score(…, {desired, fallback, filter:true})
 *            —— 按"色相占比 × 接近目标彩度 48"打分，剔除低彩度的灰、剔除占比过低的
 *               噪声色；候选全不合格时返回 fallback（我们用基线紫，此时 dynamic=false）
 *   3. 配色  new SchemeTonalSpot(Hct, isDark=false, contrastLevel=0)
 *   4. 取值  new MaterialDynamicColors().primary().getArgb(scheme) …
 *            —— 每个角色的 tone 由官方 spec 给足（primary=40、container=90…），
 *               是真正感知均匀的层级。
 *
 * ★ 通道顺序：nativeImage.toBitmap() 在 Windows 上是 **BGRA** 不是 RGBA（踩过）。
 * ★ 库本体是 ESM，而 Electron 的 asar 不支持 ESM 解析（包里的 `import()` 必失败），
 *   所以先用 esbuild 预打成单个 CommonJS 文件 vendor/monet.js 再 require。
 *   重新生成：
 *   node node_modules/esbuild/bin/esbuild vendor/monet-entry.js --bundle --format=cjs
 *        --platform=node --target=node18 --legal-comments=inline --outfile=vendor/monet.js
 */
const monet = (() => {
  try { return require('./vendor/monet.js'); } catch (e) { return null; }
})();

const MD3_BASELINE = '#6750a4';          // 官方 MD3 baseline 紫（灰白壁纸兜底）
const MONET_MAX_DIM = 72;                // 采样长边：再大几乎不影响结果，只烧 CPU
const MONET_CLUSTERS = 48;
const ICON_SAMPLE_DIM = 32;              // 图标取色采样长边（图标只显示 48px，72 采样没额外信息）

/* 主进程里的驼峰键 ↔ MaterialDynamicColors 的方法名一一对应。
 * 渲染层会把驼峰转成 CSS 的短横变量（primaryContainer → --md3-primary-container）。 */
const MD3_ROLE_MAP = [
  ['primary', 'primary'], ['onPrimary', 'onPrimary'],
  ['primaryContainer', 'primaryContainer'], ['onPrimaryContainer', 'onPrimaryContainer'],
  ['secondary', 'secondary'], ['onSecondary', 'onSecondary'],
  ['secondaryContainer', 'secondaryContainer'], ['onSecondaryContainer', 'onSecondaryContainer'],
  ['tertiary', 'tertiary'], ['onTertiary', 'onTertiary'],
  ['tertiaryContainer', 'tertiaryContainer'], ['onTertiaryContainer', 'onTertiaryContainer'],
  ['surface', 'surface'], ['surfaceDim', 'surfaceDim'],
  ['surfaceContainer', 'surfaceContainer'], ['surfaceContainerHigh', 'surfaceContainerHigh'],
  ['onSurface', 'onSurface'], ['onSurfaceVariant', 'onSurfaceVariant'],
  ['outline', 'outline'], ['outlineVariant', 'outlineVariant'],
  ['error', 'error'], ['onError', 'onError']
];

/** 由 DynamicScheme 产出全部 tonal 角色（hex），缺字 **`dynamic`/`source`** 由调用方补 */
function monetRoles(scheme) {
  const mdc = new monet.MaterialDynamicColors();
  const out = {};
  MD3_ROLE_MAP.forEach(([key, method]) => {
    try {
      const argb = mdc[method]().getArgb(scheme);
      out[key] = monet.hexFromArgb(argb);
    } catch (e) { /* 某角色取不到就跳过，CSS 有基线值兜底 */ }
  });
  return out;
}

/** source → 整套 tonal palette。dynamic=false 表示"没取到色、用的是兜底"。
 *  isDark=true 走 Monet 的暗色方案（SchemeTonalSpot 的第二个参数），
 *  主色/容器色会自动换成暗底可读的色调 —— 这就是"黑暗模式"在动态主题下的实现。 */
function monetSchemePalette(hct, dynamic, isDark) {
  const scheme = new monet.SchemeTonalSpot(hct, !!isDark, 0);
  const p = monetRoles(scheme);
  p.dynamic = !!dynamic;
  // 标记这份配色是明还是暗：渲染层切主题时要判断"手上这份方案还能不能用"
  p.dark = !!isDark;
  try { p.source = monet.hexFromArgb(hct.toInt()); } catch (e) { p.source = MD3_BASELINE; }
  return p;
}

/** 自定义背景图文件（启用且存在时）——它优先当底材、也优先当取色源 */
function customBackgroundFile(cfg) {
  const bg = cfg && cfg.background;
  if (!bg || !bg.enabled || !bg.path) return null;
  try { return fs.existsSync(bg.path) ? bg.path : null; } catch (e) { return null; }
}

/** 从壁纸文件里按 Monet 流程挑 source color；拿不到返回 null */
function monetSourceFromFile(file) {
  if (!monet || !file) return null;
  try {
    const img = nativeImage.createFromPath(file);
    const size = img.getSize();
    if (!size.width || !size.height) return null;
    const k = Math.max(size.width, size.height) / MONET_MAX_DIM;
    const w = Math.max(1, Math.round(size.width / k));
    const h = Math.max(1, Math.round(size.height / k));
    const buf = img.resize({ width: w, height: h }).toBitmap();
    if (!buf || buf.length < 4) return null;
    const pixels = [];
    for (let i = 0; i < buf.length; i += 4) {
      pixels.push(monet.argbFromRgb(buf[i + 2], buf[i + 1], buf[i]));   // BGRA
    }
    if (pixels.length < 16) return null;
    const clusters = monet.QuantizerCelebi.quantize(pixels, MONET_CLUSTERS);
    const fallback = monet.argbFromHex(MD3_BASELINE);
    const ranked = monet.Score.score(clusters, {
      desired: 4, fallbackColorARGB: fallback, filter: true
    });
    const best = ranked && ranked[0];
    if (typeof best !== 'number') return null;
    if (best === fallback) return null;   // 候选全不合格（灰白/纯黑壁纸）
    return monet.Hct.fromInt(best);
  } catch (e) {
    return null;
  }
}

/** 手动色：直接由用户指定的 hex 派生（永远 dynamic=false） */
function monetSourceFromHex(hex) {
  if (!monet || !/^#?[0-9a-f]{6}$/i.test(String(hex || ''))) return null;
  try { return monet.Hct.fromInt(monet.argbFromHex(hex)); } catch (e) { return null; }
}

/**
 * 壁纸平均亮度（0..1），给渲染层的 overLight 分档用（亮底要减弱折射、加重模糊）。
 *
 * 采样口径刻意与 Monet 取色完全一致（长边 72px、BGRA、同一份 nativeImage），
 * 这样"配色"和"明暗"来自同一批像素，不会出现"色偏暗但亮度说很亮"的错位。
 *
 * 用的是 sRGB 加权平均（0.2126/0.7152/0.0722），**不做 gamma 线性化**：
 * 这里只需要一个能分档的"感知亮度"，不是 WCAG 对比度计算。线性化会把暗部压得
 * 很低（#808080 只有 0.216），阈值反而难定；加权平均下 0.62 正好对应
 * "明显偏亮的壁纸 / 白底大窗口"。
 *
 * 失败（读不到文件、图损坏、无 monet 依赖）返回 null —— 渲染层会保持原分档。 */
function wallpaperLuminance(file) {
  if (!file) return null;
  try {
    const img = nativeImage.createFromPath(file);
    const size = img.getSize();
    if (!size.width || !size.height) return null;
    const k = Math.max(size.width, size.height) / MONET_MAX_DIM;
    const w = Math.max(1, Math.round(size.width / k));
    const h = Math.max(1, Math.round(size.height / k));
    const buf = img.resize({ width: w, height: h }).toBitmap();
    if (!buf || buf.length < 4) return null;
    let sum = 0;
    let n = 0;
    for (let i = 0; i + 3 < buf.length; i += 4) {
      sum += 0.2126 * buf[i + 2] + 0.7152 * buf[i + 1] + 0.0722 * buf[i];   // BGRA
      n++;
    }
    if (!n) return null;
    return Math.round((sum / n / 255) * 1000) / 1000;
  } catch (e) {
    return null;
  }
}

/* ---------- 图标主色（v2.4.2，图标边框「自动取色」用） ----------
 * 与壁纸取色同一套流程（nativeImage → BGRA → QuantizerCelebi 聚类 → Score 打分），
 * 但**不派生 MD3 调色板**：这里要的是"这张图看着是什么颜色"，不是"能当主题色"的颜色，
 * 所以直接返回聚类冠军的 hex。
 *
 * 与壁纸取色刻意不同的两点：
 *   1. **跳过透明像素** —— 最要命的一条。exe 提取的图标是带透明留白的 PNG，
 *      透明区是 (0,0,0,0)。全算进去的话留白面积一大，主色就恒等于黑，
 *      所有图标都会套上黑边。只统计 alpha>=8 的像素才拿得到真正的图形颜色。
 *   2. `filter: false` —— Score 默认会滤掉低饱和/偏暗的候选（壁纸那样做对，
 *      它要挑一个够"正"的主题色）。可图标的主色本来就可能是不饱和的灰蓝，
 *      滤掉之后只剩兜底紫，反而跟图不像。这里不挑。
 *
 * 返回 '#rrggbb'；读不到 / 图坏了 / 没有不透明像素 / 没有 monet 依赖一律 null。 */
const ICON_COLOR_CACHE = new Map();
const ICON_COLOR_CACHE_MAX = 64;

function iconColorKey(file) {
  // 路径 + mtime：同路径换了图（重新选一张同名图覆盖）时不会拿到旧色
  try { return file + '|' + fs.statSync(file).mtimeMs; } catch (e) { return file; }
}

function iconColorFromFile(file) {
  if (!monet || !file) return null;
  const key = iconColorKey(file);
  if (ICON_COLOR_CACHE.has(key)) return ICON_COLOR_CACHE.get(key);

  let out = null;
  try {
    const img = nativeImage.createFromPath(file);
    const size = img.getSize();
    if (size.width && size.height) {
      const k = Math.max(size.width, size.height) / ICON_SAMPLE_DIM;
      const w = Math.max(1, Math.round(size.width / k));
      const h = Math.max(1, Math.round(size.height / k));
      const buf = img.resize({ width: w, height: h }).toBitmap();
      const pixels = [];
      for (let i = 0; i + 3 < buf.length; i += 4) {
        if (buf[i + 3] < 8) continue;                     // 透明像素不算（见注意 1）
        pixels.push(monet.argbFromRgb(buf[i + 2], buf[i + 1], buf[i]));   // BGRA
      }
      if (pixels.length >= 16) {
        const fallback = monet.argbFromHex(MD3_BASELINE);
        const ranked = monet.Score.score(
          monet.QuantizerCelebi.quantize(pixels, MONET_CLUSTERS),
          { desired: 1, fallbackColorARGB: fallback, filter: false }
        );
        const best = ranked && ranked[0];
        if (typeof best === 'number' && best !== fallback) out = monet.hexFromArgb(best);
      }
    }
  } catch (e) { out = null; }

  ICON_COLOR_CACHE.set(key, out);
  while (ICON_COLOR_CACHE.size > ICON_COLOR_CACHE_MAX) {
    ICON_COLOR_CACHE.delete(ICON_COLOR_CACHE.keys().next().value);
  }
  return out;
}

/** 渲染层存的是 file:// URL（选图与提取图标都这么存），这里转回本地路径；
 *  已经是普通路径的就原样返回。 */
function iconFileArg(value) {
  if (typeof value !== 'string' || !value) return null;
  if (/^file:\/\//i.test(value)) {
    try { return fileURLToPath(value); } catch (e) { return null; }
  }
  return value;
}

const PALETTE_CACHE = new Map();   // key = 取色参数指纹 → 调色板，避免重复聚类
const PALETTE_CACHE_MAX = 8;

function paletteCacheGet(key) {
  if (PALETTE_CACHE.has(key)) {
    const v = PALETTE_CACHE.get(key);
    PALETTE_CACHE.delete(key); PALETTE_CACHE.set(key, v);   // LRU：挪到最新
    return v;
  }
  return null;
}
function paletteCacheSet(key, value) {
  PALETTE_CACHE.set(key, value);
  while (PALETTE_CACHE.size > PALETTE_CACHE_MAX) {
    PALETTE_CACHE.delete(PALETTE_CACHE.keys().next().value);
  }
  return value;
}

/**
 * 把配置里的明暗模式解析成真正生效的一档（v2.4.5）。
 * 'auto' 不落盘成具体值 —— 跟随系统是个"持续生效的选择"，
 * 一旦写死成 light/dark，系统之后切换就再也跟不上了（旧版本正是这么退化的）。
 * @param {object} cfg 配置
 * @returns {'light'|'dark'}
 */
function resolvedAppearance(cfg) {
  const want = cfg && cfg.appearance;
  if (want === 'auto') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return want === 'dark' ? 'dark' : 'light';
}

/**
 * 产出当前配置对应的整套 MD3 配色。
 * @param {object} cfg    配置（colorMode: 'auto'|'manual'，accentColor: '#rrggbb'，
 *                        appearance: 'light'|'dark'|'auto'，background: {enabled,path}）
 * @param {?string} file  壁纸文件（auto 模式用）；传 null 时内部自行去读
 * @param {?string} sig   壁纸指纹（缓存 key 的一部分）
 */
async function buildPalette(cfg, file, sig) {
  if (!monet) return null;
  const mode = cfg && cfg.colorMode === 'manual' ? 'manual' : 'auto';
  const color = cfg && cfg.accentColor ? String(cfg.accentColor) : '';
  const isDark = resolvedAppearance(cfg) === 'dark';

  if (mode === 'manual') {
    const key = 'manual|' + color.toLowerCase() + '|' + (isDark ? 'dark' : 'light');
    const hit = paletteCacheGet(key);
    if (hit) return hit;
    const hct = monetSourceFromHex(color);
    if (!hct) return null;
    return paletteCacheSet(key, monetSchemePalette(hct, false, isDark));
  }

  // 自定义背景图优先当取色源：底材换了，配色就该跟着换（否则会跟壁纸串味）
  const bgFile = customBackgroundFile(cfg);
  let meta = null;
  let wantFile = bgFile || file;
  let wantSig = bgFile ? ('bg|' + bgFile) : sig;
  if (!wantFile) {
    meta = await readWallpaperMeta();
    if (!meta) return null;
    wantFile = meta.file;
    wantSig = wallpaperSignature(meta);
  }
  const key = 'auto|' + (wantSig || '') + '|' + (isDark ? 'dark' : 'light');
  const hit = paletteCacheGet(key);
  if (hit) return hit;
  const hct = monetSourceFromFile(wantFile);
  if (!hct) {
    // 灰白壁纸：用基线紫，但照样给出完整套装（dynamic=false 供 UI 提示）
    return paletteCacheSet(key, monetSchemePalette(monetSourceFromHex(MD3_BASELINE), false, isDark));
  }
  return paletteCacheSet(key, monetSchemePalette(hct, true, isDark));
}

/* 取壁纸文件 + 填充方式（注册表 / 系统转码缓存），读不到返回 null */
async function readWallpaperMeta() {
  const DESK = 'HKCU\\Control Panel\\Desktop';
  let file = await readRegValue(DESK, 'WallPaper');
  const style = parseInt(await readRegValue(DESK, 'WallpaperStyle'), 10) || 10;
  const tile = (await readRegValue(DESK, 'TileWallpaper')) === '1';

  // 注册表偶尔指向已删除的文件（换过壁纸 / 同步过配置），换用系统转码缓存
  if (!file || !fs.existsSync(file)) {
    const cached = path.join(app.getPath('appData'),
      'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
    if (fs.existsSync(cached)) file = cached;
    else {
      const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Themes', 'CachedFiles');
      const hit = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => /\.(jpe?g|png|bmp|webp)$/i.test(f));
      if (hit) file = path.join(dir, hit);
    }
  }
  if (!file || !fs.existsSync(file)) return null;
  let mtime = 0;
  try { mtime = Math.round(fs.statSync(file).mtimeMs); } catch (e) { /* 读不到就当 0 */ }
  return { file, style, tile, mtime };
}

/* 取壁纸信息，坐标已换算成"相对窗口左上角"，渲染层直接喂给 background-position */
async function getWallpaperInfo(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return null;
  try {
    const cfg = loadConfig();
    const bgFile = customBackgroundFile(cfg);
    const meta = await readWallpaperMeta();
    if (!meta) return null;
    const file = meta.file;
    const style = meta.style;
    const tile = meta.tile;
    const sig = wallpaperSignature(meta);

    const img = nativeImage.createFromPath(file);
    const size = img.getSize();
    if (!size.width || !size.height) return null;

    const winB = win.getBounds();
    // span（跨屏）用整个虚拟桌面的并集，其余用窗口所在那块显示器
    let area;
    if (style === 22) {
      const all = screen.getAllDisplays().map((d) => d.bounds);
      const x0 = Math.min(...all.map((b) => b.x));
      const y0 = Math.min(...all.map((b) => b.y));
      const x1 = Math.max(...all.map((b) => b.x + b.width));
      const y1 = Math.max(...all.map((b) => b.y + b.height));
      area = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    } else {
      area = screen.getDisplayMatching(winB).bounds;
    }

    const rect = wallpaperRect(size.width, size.height, style, tile, area);
    if (!rect) return null;
    return {
      url: pathToFileURL(file).href,
      w: rect.w, h: rect.h,
      // 绝对屏幕坐标：渲染层窗口移动时用它本地换算偏移，不必每帧来 IPC
      ax: rect.x, ay: rect.y,
      // 相对当前窗口左上角（首次直接可用）
      x: rect.x - winB.x,
      y: rect.y - winB.y,
      tile: !!rect.tile,
      sig,
      // 自定义背景图（v2.4.0）：渲染层拿 url 直接当底材（file:// 同源可加载），
      // luminance 喂 overLight 亮底自适应，palette 也由它派生（见 buildPalette）
      bg: bgFile ? {
        url: pathToFileURL(bgFile).href,
        path: bgFile,
        luminance: wallpaperLuminance(bgFile)
      } : null,
      // 底材平均亮度（0..1）：玻璃主题的 overLight 亮底自适应要用（见渲染层）。
      // 有自定义背景时以它为准 —— 那时候壁纸根本没显示。
      luminance: bgFile ? wallpaperLuminance(bgFile) : wallpaperLuminance(file),
      // MD3 风格的配色：由 Monet 从这张壁纸（或用户手动指定的主色）派生
      // await 放在 return 里是不行的，这里必须先把 await 结果取出来
      palette: await buildPalette(cfg, file, sig)
    };
  } catch (e) {
    return null;   // 任何异常都静默降级到内置基底
  }
}

function ensureConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
}

function loadConfig() {
  ensureConfigDir();
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      const cfg = { ...DEFAULT_CONFIG, ...data };
      /* v2.7.0-beta3：老配置 font.family='' 迁到内置默认字体；
       * 用户主动选「跟随系统」时 followSystem=true，不再被迁移覆盖。 */
      if (!cfg.font || typeof cfg.font !== 'object') cfg.font = { ...DEFAULT_CONFIG.font };
      else if (cfg.font.family === '' && cfg.font.followSystem !== true && cfg.font._migrated !== true) {
        cfg.font.family = 'HarmonyOS Sans SC';
        cfg.font._migrated = true;
      }
      return cfg;
    }
  } catch (e) {
    console.error('读取配置失败', e);
  }
  return DEFAULT_CONFIG;
}

function saveConfig(config) {
  ensureConfigDir();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
}

function createWindow() {
  const config = loadConfig();
  // v2.4.0：「透明（黑背景）」主题已下线（v2.3.3 曾把它设成默认并迁移过老配置，
  // 所以这里要把已经迁移成 'transparent' 的配置收回来，否则 applyTheme 会退回基线）。
  // 替代品是任意主题上的「黑暗模式」。
  if (!config.themeMigratedToTransparent) {
    config.themeMigratedToTransparent = true;
    if (config.theme === 'glass') config.theme = 'transparent';
    saveConfig(config);
  }
  if (config.theme === 'transparent') {
    config.theme = 'glass';
    saveConfig(config);
  }
  // v2.5.2：奶蛙主题 id 由 'milk' 更名为 'NaiWa'（包 1.1.0）。老配置里 theme /
  // themeOrder 还写着 'milk'，而随包附带的旧 milk.fcpt 已经不在包里 —— 不迁移的话
  // 升级后用户会停在"主题指向一个已经不存在的包"，界面直接退回玻璃底。
  //
  // 顺序很关键：**先把新包装上，再改指向，最后才删旧包**。
  // 随包主题不是开机自动安装的（要用户点"一键装随包"），所以如果直接改 id，
  // 用户手上还没有 NaiWa 这套包，等于把他从奶蛙踹回玻璃底——比不迁移更糟。
  // 拿不到新包就维持原样（宁可留在旧包上，也不要让用户掉主题）。
  if (!config.themeMigratedToNaiWa) {
    config.themeMigratedToNaiWa = true;
    const wasOnMilk = config.theme === 'milk';
    let naiReady = fs.existsSync(path.join(CONFIG_DIR, 'themes', 'NaiWa'));
    if (wasOnMilk && !naiReady) {
      naiReady = installBundledPack('NaiWa');
    }
    if (wasOnMilk && naiReady) config.theme = 'NaiWa';
    if (Array.isArray(config.themeOrder) && config.themeOrder.indexOf('milk') >= 0) {
      const seen = new Set();
      config.themeOrder = config.themeOrder
        .map((id) => (id === 'milk' ? 'NaiWa' : id))
        .filter((id) => (seen.has(id) ? false : seen.add(id)));
    }
    /* 旧包目录清掉：它是 1.0.0（没有深色层），留着会和 NaiWa 一起出现在主题管理里，
     * 用户很容易点回那套"暗色模式下仍是浅色"的旧包。
     * 只有在已经不再指向 milk 时才删——否则就是把用户唯一的在用的包删了。 */
    if (config.theme !== 'milk') {
      try {
        const legacy = path.join(CONFIG_DIR, 'themes', 'milk');
        if (fs.existsSync(legacy)) fs.rmSync(legacy, { recursive: true, force: true });
      } catch (e) {
        console.error('清理旧 milk 主题包失败（不影响启动）', e);
      }
    }
    saveConfig(config);
  }
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = primaryDisplay.workAreaSize;

  mainWindow = new BrowserWindow({
    width: config.width,
    height: config.height,
    x: config.x ?? Math.round((sw - config.width) / 2),
    y: config.y ?? Math.round((sh - config.height) / 2),
    minWidth: 300,
    minHeight: 220,
    frame: false,
    // 必须透明：圆角要靠 per-pixel alpha 才裁得干净（mica 的不透明窗口会在
    // 四角露出一圈方形底色）。玻璃底材由渲染层的 #envLayer 自己画真实壁纸。
    transparent: true,
    // 显式写透明底色：某些 GPU 路径下透明窗口首次合成会用白底，移动时会看到
    // 一帧白闪（老 Electron 的经典坑）。写明 0 alpha 就不会。
    backgroundColor: '#00000000',
    // 窗口图标：开发模式 / alt-tab / 弹窗标题栏用它；打包后 exe 自带同款图标
    // （electron-builder 走 build/icon.ico）。v2.0 及以前没设，任务管理器里是
    // 光秃秃的 Electron 默认图标——用户点名"icon 要有图标"。
    icon: fs.existsSync(path.join(__dirname, 'build', 'icon.ico'))
      ? path.join(__dirname, 'build', 'icon.ico')
      : undefined,
    alwaysOnTop: false,       // 置底小部件，永不置顶（旧配置里的 alwaysOnTop 不再生效）
    type: process.platform === 'win32' ? 'toolbar' : undefined, // 工具窗口不登记任务栏
    skipTaskbar: true,        // 桌面小部件不出现在任务栏
    resizable: true,
    show: false,              // 等 ready-to-show 再显示，避免白闪
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true   // v2.7.0-beta2：网页「在组件窗口内打开」用 <webview>
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  applyLocked(config.locked);   // 锁定位置：窗口不可移动 / 不可缩放
  keepBottom = config.keepBottom !== false;   // 默认置底

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    enforceTaskbarHidden();
    applyKeepBottom();   // 首次显示就沉到底层
    /* v2.7.0-beta3：上次退出时是全屏就还按全屏铺满 */
    if (config.windowMode === 'full') applyWindowMode('full', true);
  });

  // 置底核心：窗口一获得焦点就会被系统提到前面，抢到焦点立刻压回去
  mainWindow.on('focus', () => {
    enforceTaskbarHidden();
    if (keepBottom && !webOverlayActive) {
      try { mainWindow.moveBottom(); } catch (e) { /* 忽略 */ }
    }
  });
  mainWindow.on('show', enforceTaskbarHidden);
  mainWindow.on('restore', enforceTaskbarHidden);

  // 窗口变化时保存（saveBounds 已提升到模块级，set-dragging 结束时也要用）
  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/* ---------- 系统托盘 ----------
 * 任务栏隐藏后，托盘是唯一能重新唤出窗口的入口。 */
function createTray() {
  const icon = nativeImage.createFromDataURL('data:image/png;base64,' + TRAY_ICON_B64);
  tray = new Tray(icon);
  tray.setToolTip('FClassPal');

  const buildMenu = () => Menu.buildFromTemplate([
    {
      label: mainWindow && mainWindow.isVisible() ? '隐藏窗口' : '显示窗口',
      click: () => toggleWindow()
    },
    { type: 'separator' },
    {
      label: '添加快捷方式',
      click: () => sendToRenderer('add')
    },
    {
      label: '设置',
      click: () => { toggleWindow(true); sendToRenderer('settings'); }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => { app.isQuitting = true; app.quit(); }
    }
  ]);

  tray.setContextMenu(buildMenu());
  // 单击托盘图标切换显示/隐藏
  tray.on('click', () => toggleWindow());
}

function toggleWindow(forceShow) {
  if (!mainWindow) return;
  if (forceShow || !mainWindow.isVisible()) {
    mainWindow.show();
    enforceTaskbarHidden();
    // 置底小部件不抢焦点；若允许置顶逻辑存在也不强制 focus
    if (keepBottom) applyKeepBottom();
  } else {
    mainWindow.hide();
  }
}

function sendToRenderer(action) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tray-action', action);
  }
}

/* 把窗口真实位置/尺寸回推给渲染层，避免两者状态不一致 */
function pushBounds(b) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bounds-changed', b);
  }
}

/* 窗口位置/尺寸落盘（300ms 防抖，拖拽时不会每像素读写磁盘）。
 * ※ 必须是模块级函数，不能放在 createWindow 的闭包里：
 *   ipcMain.on('set-dragging') 在拖动结束时也要调它——v2.0 把它写成了闭包局部量，
 *   结果**每次松手都抛 ReferenceError: saveBounds is not defined**（Electron 没有
 *   uncaughtException 兜底时就是用户看到的一坨报错弹窗），而且抛错发生在落盘之前，
 *   **拖完的位置根本没存下来**，重启又回到老位置。一个作用域错误打穿两个功能。 */
let boundsSaveTimer = null;
function saveBounds() {
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    boundsSaveTimer = 0;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    const cfg = loadConfig();
    /* v2.7.0-beta3：全屏态下的 bounds 是"铺满显示器"的合成值，写回去会把用户
     * 悬浮窗的尺寸位置彻底覆盖。全屏期间一律不回写，位置只认 floatBounds。 */
    if (cfg.windowMode === 'full') return;
    cfg.width = b.width;
    cfg.height = b.height;
    cfg.x = b.x;
    cfg.y = b.y;
    // cfg.opacity 现在表示"玻璃背景 alpha"，仅由渲染层在调透明度滑块时写入，
    // 不再从 mainWindow.getOpacity() 读取（OS 级窗口透明度已停用，避免覆盖渲染层值）。
    saveConfig(cfg);
    /* 渲染层拖拽期间绝不回推：它的 bounds 才是准的（见 renderDragging 注释）。
     * 缺这一步时，每拖一帧都会有一次"被拉回旧位置又拖回来"的闪跳。
     * 另加一道时间戳保险：由 move-window 触发的 setPosition 会反过来产生
     * 'move' 事件，哪怕 set-dragging(true) 迟到了一拍，这500ms也足够挡住
     * 那一记回推（延迟的那次 saveBounds 发生在手势之间的空隙里，最容易撞上）。 */
    if (!renderDragging && Date.now() - lastProgrammaticMove > 500) pushBounds(b);
  }, 300);
}

/* ============================================================
 * U 盘检测（可移动磁盘 DriveType=2）
 * ------------------------------------------------------------
 * 采用"常驻 PowerShell 进程 + 变化才输出"的方案：
 * 若每 N 秒 spawn 一次 powershell，每次都要付 ~1s 的冷启动开销；
 * 常驻进程把单次成本降到一次 WMI 查询（约 10ms），且只在插拔时推送。
 * 进程意外退出会自动重启。
 * 注意：必须显式设置 OutputEncoding 为 UTF8，否则中文卷标会按 GBK
 * 输出，导致 Node 侧解析出乱码。
 * ============================================================ */
const PS_USB_WATCH = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$prev = ''",
  "while ($true) {",
  "  $drives = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | ForEach-Object {",
  "    [PSCustomObject]@{",
  "      letter = ($_.DeviceID -replace ':', '')",
  "      name   = $_.VolumeName",
  "      size   = $_.Size",
  "      free   = $_.FreeSpace",
  "    }",
  "  })",
  "  $json = ConvertTo-Json -InputObject $drives -Compress -Depth 3",
  "  if ($json -ne $prev) { $prev = $json; Write-Output $json; [Console]::Out.Flush() }",
  "  Start-Sleep -Milliseconds 1200",
  "}"
].join('\n');

let usbWatcher = null;
let lastDrives = [];

/* 归一化：过滤脏数据、补默认值、按盘符排序，保证渲染层拿到稳定结构 */
function normalizeDrives(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((d) => d && d.letter)
    .map((d) => ({
      letter: String(d.letter).replace(':', '').toUpperCase(),
      name: (d.name && String(d.name).trim()) || '可移动磁盘',
      size: typeof d.size === 'number' ? d.size : 0,
      free: typeof d.free === 'number' ? d.free : 0
    }))
    .sort((a, b) => a.letter.localeCompare(b.letter));
}

function sendUsbDrives(drives) {
  lastDrives = drives;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('usb-changed', drives);
  }
}

function startUsbWatcher() {
  if (process.platform !== 'win32') return;

  const spawnWatcher = () => {
    if (app.isQuitting) return;
    try {
      usbWatcher = spawn('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PS_USB_WATCH],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      console.error('U 盘监听启动失败：', e.message);
      return;
    }

    let buf = '';
    usbWatcher.stdout.setEncoding('utf8');
    usbWatcher.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          sendUsbDrives(normalizeDrives(JSON.parse(line)));
        } catch (e) { /* 忽略无法解析的脏行，等待下一行 */ }
      }
    });

    usbWatcher.on('error', () => { usbWatcher = null; });
    usbWatcher.on('exit', () => {
      usbWatcher = null;
      setTimeout(spawnWatcher, 3000);   // 异常退出后自动重启
    });
  };

  spawnWatcher();
}

function stopUsbWatcher() {
  if (usbWatcher) {
    try { usbWatcher.kill(); } catch (e) { /* 已退出 */ }
    usbWatcher = null;
  }
}

app.whenReady().then(() => {
  /* 主题包要先于建窗装好：createWindow 里 loadConfig 之后渲染层就会按
   * config.theme 上皮肤，主题不在磁盘上会被 applyTheme 退回基线，
   * 用户看到的就是"升级完变了个样"。 */
  autoInstallPreviousTheme();
  createWindow();
  createTray();
  startUsbWatcher();
  startWallpaperWatcher();   // 换壁纸时把新壁纸推给渲染层重画
  /* WearOS 局域网服务（v2.6.4）：上次开着就自动起来。起不来（端口全占 /
   * 被防火墙拦）只影响手表，不影响桌面端任何功能，所以不 await、不报错弹窗。 */
  startWearServer().catch(() => {});

  /* 启动时同步一次自启动注册表状态，保证配置与系统一致 */
  try {
    const cfg = loadConfig();
    if (cfg.autoLaunch) app.setLoginItemSettings({ openAtLogin: true });
  } catch (e) { /* 注册表写入失败不影响启动 */ }
});

app.on('window-all-closed', () => {
  // 保留托盘常驻，不随窗口关闭退出
  if (process.platform !== 'darwin') {
    // 仅在真正退出时清理
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
  stopUsbWatcher();
  stopWallpaperWatcher();
  try { stopWearServer(); } catch (e) { /* 已停 */ }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else toggleWindow(true);
});

/* ---------- IPC 通信 ---------- */
ipcMain.handle('get-config', () => loadConfig());

ipcMain.handle('get-env', () => ({
  // v1.7 起放弃 mica：它要求 transparent:false，会在四角露出一圈方形底色。
  // 现在一律 transparent 窗口 + 渲染层自己画真实壁纸当玻璃底材。
  transparent: true,
  platform: process.platform,
  release: os.release()
}));

/* 系统明暗（v2.4.5）：'auto' 档下渲染层要知道系统现在是亮是暗，并订阅后续变化 */
ipcMain.handle('get-system-appearance', () => ({
  isDark: !!nativeTheme.shouldUseDarkColors,
  // 窗口"应用模式"是否被系统强制（如高对比度主题），仅供界面提示用
  forced: !!nativeTheme.shouldUseHighContrastColors
}));

/* 壁纸基底：位置随窗口移动而变，所以每次都要按当前 bounds 重新算 */
ipcMain.handle('get-wallpaper', () => getWallpaperInfo(mainWindow));

/* MD3 单独取配色：手动选主色时不必重走整套壁纸坐标计算，直接给 palette。
 * 传进来的 patch 会先落盘（这样 wallpaper-changed 重取时也记得住），再算色。 */
ipcMain.handle('get-palette', (event, patch) => {
  const cfg = loadConfig();
  if (patch && typeof patch === 'object') {
    if (patch.colorMode === 'auto' || patch.colorMode === 'manual') cfg.colorMode = patch.colorMode;
    if (typeof patch.accentColor === 'string') cfg.accentColor = patch.accentColor;
    // v2.4.0：明暗模式与自定义背景都会改变"该用哪张图、走哪套方案"来派生配色
    // v2.4.5：'auto' 原样落盘（跟随系统），不走"折成 light"的老退化路径
    if (patch.appearance === 'auto' || patch.appearance === 'light' || patch.appearance === 'dark') {
      cfg.appearance = patch.appearance;
    }
    if (patch.background && typeof patch.background === 'object') {
      cfg.background = { ...cfg.background, ...patch.background };
    }
    saveConfig(cfg);
  }
  return buildPalette(cfg, null, null);
});

/* ---------- 壁纸变更监听：换壁纸要同步 ----------
 * 静态壁纸基底最大的问题就是"开窗那一刻冻结"，换了壁纸玻璃里还是旧的。
 * Windows 没有给普通应用 WM_WALLPAPERCHANGED，只能轮询：
 *   · 手动换图 → 注册表 WallPaper 字符串变化
 *   · 幻灯片轮播 / 主题切换 → 同一个 TranscodedWallpaper 文件被重写（mtime 变）
 * 两条都装进指纹里，2s 一次，一次 reg query + 一次 stat，开销可以忽略。 */
let wallpaperSig = '';
let wallpaperTimer = null;

async function checkWallpaperChanged() {
  if (process.platform !== 'win32') return;
  try {
    const meta = await readWallpaperMeta();
    const sig = wallpaperSignature(meta);
    if (!sig) return;
    if (wallpaperSig && sig !== wallpaperSig) {
      const info = await getWallpaperInfo(mainWindow);
      if (info && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('wallpaper-changed', info);
      }
    }
    wallpaperSig = sig;
  } catch (e) { /* 读不到就维持现状，下次再试 */ }
}

function startWallpaperWatcher() {
  if (process.platform !== 'win32') return;
  checkWallpaperChanged();
  if (wallpaperTimer) clearInterval(wallpaperTimer);
  wallpaperTimer = setInterval(checkWallpaperChanged, 2000);
}

function stopWallpaperWatcher() {
  if (wallpaperTimer) { clearInterval(wallpaperTimer); wallpaperTimer = null; }
}

/* ---------- 系统明暗变更监听（v2.4.5） ----------
 * nativeTheme 的 'updated' 在系统"应用模式"变化时触发：设置里手动改、或
 * "日落到日出 / 夜间自动切换"这类到点切换。跟随系统模式下必须立刻跟着变，
 * 否则要等用户重开应用才生效（那就不叫跟随了）。
 *   ① 广播明暗本身给渲染层 → 它换 body.dark 那一层（静态主题靠这层压暗表面）
 *   ② 若配置是 'auto'，还要让主进程按新的明暗**重算配色**并推一份新的底材信息
 *      （动态配色主题的亮/暗是两套 Monet 方案，光换 CSS 类不够）
 * 写死 light/dark 的配置不理会系统变化，这里先查一下再决定要不要重取。 */
function broadcastSystemAppearance() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('system-appearance-changed', {
    isDark: !!nativeTheme.shouldUseDarkColors
  });
}

nativeTheme.on('updated', async () => {
  broadcastSystemAppearance();
  try {
    const cfg = loadConfig();
    if (cfg.appearance !== 'auto') return;
    const info = await getWallpaperInfo(mainWindow);
    if (info && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('wallpaper-changed', info);
    }
  } catch (e) { /* 取色失败不影响明暗切换本身，渲染层那边已经先切了 */ }
});

/* ---------- 实时玻璃底材：把真实桌面采给渲染层 ----------
 * 为什么需要：Mica / Acrylic 都是 DWM 在窗口**外面**画的位图，浏览器进程里的
 * Chromium 拿不到窗口底下的真实像素。于是 backdrop-filter 糊的其实是一片空白
 * （或我们内建的假壁纸）—— 桌面在动，玻璃里纹丝不动，这就是用户说的
 * "模糊不是实时的"。
 *
 * 做法：走 Chromium 自带的屏幕采集链路。
 *   ① 主进程用 setDisplayMediaRequestHandler 直接放行"窗口所在的那块显示器"，
 *      跳过系统选择器（Electron 31 支持）。
 *   ② 渲染进程 getDisplayMedia 拿到视频流，按屏幕坐标裁出窗口矩形画进
 *      #deskCanvas。底材即真桌面，桌面一动画面就跟着动。
 *
 * 自拍问题：窗口若出现在自己的采集里就成了无限镜面。用 setContentProtection(true)
 * （Windows = SetWindowDisplayAffinity + WDA_EXCLUDEFROMCAPTURE）把本窗口从所有
 * 屏幕采集中排除，采到的自然是窗口背后的桌面 —— 正是我们要的内容。
 * 副作用必须在设置里如实告知：开启期间系统截图 / 录屏也看不到本窗口。 */
let displayMediaReady = false;
let realtimeActive = false;

/** 窗口所在显示器的几何信息（DIP + 缩放），渲染层按它把 bounds 换算成物理像素 */
function displayInfoForWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const b = mainWindow.getBounds();
  const d = screen.getDisplayMatching(b);
  return {
    x: d.bounds.x, y: d.bounds.y,
    w: d.bounds.width, h: d.bounds.height,
    scaleFactor: d.scaleFactor || 1,
    id: String(d.id)
  };
}

function ensureDisplayMediaHandler() {
  if (displayMediaReady) return;
  displayMediaReady = true;
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const info = displayInfoForWindow();
      // thumbnailSize 给最小尺寸：我们只需要 source 句柄，缩略图没用还费内存
      const sources = await desktopCapturer.getSources({
        types: ['screen'], thumbnailSize: { width: 1, height: 1 }
      });
      if (!sources.length) { callback({}); return; }
      // 多显示器：优先窗口所在那块（desktopCapturer 的 display_id 与 screen 的 id 都是字符串）
      const match = (info && sources.find((s) => String(s.display_id) === info.id)) || sources[0];
      callback({ video: match });
    } catch (e) {
      callback({});
    }
  });
}

ipcMain.handle('realtime-start', () => {
  try {
    ensureDisplayMediaHandler();
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.setContentProtection(true); } catch (e) { /* 老版本可能没有 */ }
    }
    realtimeActive = true;
    return displayInfoForWindow();
  } catch (e) {
    return null;
  }
});

ipcMain.handle('realtime-stop', () => {
  realtimeActive = false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.setContentProtection(false); } catch (e) { /* 忽略 */ }
  }
  return true;
});

/* 窗口挪到另一块显示器 / DPI 变了，渲染层要重新拉一次几何信息 */
ipcMain.handle('get-display-info', () => displayInfoForWindow());

ipcMain.handle('save-config', (event, config) => {
  /* v2.7.0-beta3：全屏态下渲染层手里的 width/height/x/y 是"整屏矩形"，
   * 直接被它整份覆盖会把悬浮窗尺寸永久写坏 —— 全屏期间统一改回 floatBounds，
   * 并把只在主进程侧维护的 windowMode / floatBounds 一起写回去。 */
  try {
    const prev = loadConfig();
    if (prev && prev.windowMode === 'full') {
      const fb = prev.floatBounds;
      if (fb) {
        config.width = fb.width; config.height = fb.height;
        config.x = fb.x; config.y = fb.y;
      }
      config.windowMode = 'full';
      config.floatBounds = fb || config.floatBounds || null;
    }
  } catch (e) { /* 读配置失败就按原样保存 */ }
  saveConfig(config);
  /* 这里刻意不再 setBounds：渲染层持有的 bounds 可能已过期（例如窗口被
   * 系统原生拖拽移动过），一旦用它回写就会让窗口瞬间"跳回"旧位置，
   * 这正是拖动时闪烁/抖动的来源之一。位置只由拖拽与 setBounds 接口决定。
   * 也不再 setOpacity：透明度已重定义为"玻璃背景 alpha"，由渲染层用
   * CSS 变量 --glass-alpha 直接驱动 .widget::before，整个窗口 OS 级
   * 透明度固定为不透明，保证前景文字/图标始终可读。 */
  return true;
});

/* ---------- 希沃桌面工具（v2.6.0）----------
 * 目标两种形态：
 *   ① seewo:<id> —— 在希沃安装目录（Program Files*\\Seewo）里按关键字搜
 *      工具 exe（批注 DesktopAnnotation、人数统计 RollCall、放大镜 DesktopMagnifier、
 *      截屏 DesktopScreenshot、计时 DesktopTimer……），找到就 spawn；
 *   ② 完整 exe/lnk 路径 —— 用户在编辑弹窗里手动指定的，直接打开。
 * 希沃各版本工具的落盘名字并不统一（EasySetup 部署包实证的只有五个
 * Desktop*.exe + RollCall.exe，日历/随机抽选/降半屏随大版本走），
 * 所以用关键字模糊匹配 + 多个安装根目录兜底，找不到就明确报错不装死。 */
const SEEWO_TOOL_MATCH = {
  annotate:   [/^desktopannotation/i, /^annotation/i, /easimark/i],
  calendar:   [/calendar/i],
  random:     [/random/i, /draw/i],
  rollcall:   [/rollcall/i, /peoplecount/i, /^statistic/i],
  magnifier:  [/magnif/i],
  timer:      [/timer/i, /^clock/i],
  half:       [/halfscreen/i, /half/i],
  screenshot: [/screenshot/i, /snapshot/i, /printscreen/i]
};
const SEEWO_TOOL_NAMES = {
  annotate: '批注', calendar: '日历', random: '随机抽选', rollcall: '人数统计',
  magnifier: '放大镜', timer: '计时', half: '降半屏', screenshot: '截屏'
};

function findSeewoToolExe(toolId) {
  const patterns = SEEWO_TOOL_MATCH[toolId];
  if (!patterns) return null;
  const bases = [];
  ['ProgramFiles(x86)', 'ProgramFiles', 'ProgramW6432', 'LocalAppData'].forEach((k) => {
    const root = process.env[k];
    if (root) {
      bases.push(path.join(root, 'Seewo'));
      bases.push(path.join(root, 'SEEWO'));
    }
  });
  const hit = [];
  const walk = (dir, depth) => {
    if (depth > 4 || hit.length) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(fp, depth + 1);
      } else if (/\.exe$/i.test(ent.name) && !/^uninstall/i.test(ent.name)) {
        if (patterns.some((re) => re.test(ent.name))) hit.push(fp);
      }
      if (hit.length) return;
    }
  };
  for (const b of bases) {
    walk(b, 0);
    if (hit.length) break;
  }
  return hit.length ? hit[0] : null;
}

async function launchSeewoTool(item) {
  const target = String(item.target || '').trim();
  // ① 用户手动指定了 exe / lnk
  if (/\.(exe|lnk)$/i.test(target)) {
    if (fs.existsSync(target)) {
      await shell.openPath(target);
      return { success: true };
    }
    return { success: false, error: '找不到这个文件：' + target };
  }
  // ② seewo:<id> 或裸 id
  const id = target.replace(/^seewo:/i, '').trim().toLowerCase();
  if (!SEEWO_TOOL_MATCH[id]) {
    return { success: false, error: '未知的希沃桌面工具：' + (target || '(空)') };
  }
  const exe = findSeewoToolExe(id);
  if (!exe) {
    return {
      success: false,
      error: '没有找到「' + (SEEWO_TOOL_NAMES[id] || id) + '」——这台电脑可能没装希沃管家/桌面侧边栏。' +
        '可在编辑里把目标改成工具 exe 的完整路径'
    };
  }
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* spawn 失败已经拿不到反馈通道了，静默 */ });
    child.unref();
    return { success: true };
  } catch (e) {
    return { success: false, error: '启动失败：' + e.message };
  }
}

/* v2.7.0-beta1：网页快捷方式「在窗口内打开」。
 * 复用一个普通带框 BrowserWindow，不往主桌面小部件里塞网页——主窗口是透明
 * 无边框置底的工具窗，直接换内容会毁掉桌面形态。只放行 http/https，禁 file:。 */
let webWindow = null;
function openInAppWindow(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); } catch (e) {
    return { success: false, error: '网址格式不对' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { success: false, error: '窗口内打开只支持 http / https 网址' };
  }
  if (!webWindow || webWindow.isDestroyed()) {
    webWindow = new BrowserWindow({
      width: 960,
      height: 640,
      minWidth: 480,
      minHeight: 360,
      title: 'FClassPal',
      icon: fs.existsSync(path.join(__dirname, 'build', 'icon.ico'))
        ? path.join(__dirname, 'build', 'icon.ico') : undefined,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    webWindow.on('closed', () => { webWindow = null; });
    // 网页里点开新窗口仍留在同一个窗口内，不把用户甩去系统浏览器
    webWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) webWindow.loadURL(url);
      return { action: 'deny' };
    });
  }
  webWindow.loadURL(u.href);
  webWindow.show();
  webWindow.focus();
  return { success: true };
}

ipcMain.handle('open-target', async (event, item) => {
  try {
    if (item.type === 'web') {
      /* v2.7.0-beta2：三选项 system / window / widget；兼容 beta1 的 inApp 布尔 */
      const mode = item.webOpen || (item.inApp ? 'window' : 'system');
      if (mode === 'widget') {
        let u;
        try { u = new URL(String(item.target || '').trim()); } catch (e) { u = null; }
        if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
          return { success: false, error: '组件窗口内打开只支持 http / https 网址' };
        }
        if (!mainWindow || mainWindow.isDestroyed()) return { success: false, error: '窗口已关闭' };
        mainWindow.webContents.send('web-open-widget', u.href);
        return { success: true };
      }
      if (mode === 'window') return openInAppWindow(item.target);
      await shell.openExternal(item.target);
    } else if (item.type === 'seewo') {
      return await launchSeewoTool(item);
    } else if (item.type === 'app' || item.type === 'file' || item.type === 'folder') {
      if (!fs.existsSync(item.target)) {
        return { success: false, error: '目标不存在：' + item.target };
      }
      await shell.openPath(item.target);
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('select-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

/* 选择文件夹（目录）。
 * ※ 必须单独开一个通道：Windows 的原生对话框**不支持**同时勾 openFile 和
 *   openDirectory（那个组合只有 macOS 有效）。之前"文件 / 文件夹"共用一个
 *   openFile 对话框，用户永远选不到目录，只能手打或粘贴路径——本次修的就是它。 */
ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择文件夹',
    buttonLabel: '选择此文件夹',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

/* 关于界面：版本号 + GitHub 链接。
 * open-external 做域名白名单：渲染层被攻破时也不能拿它打开任意 URL。 */
ipcMain.handle('get-app-version', () => app.getVersion());
ipcMain.handle('open-external', (event, url) => {
  if (typeof url === 'string' && /^https:\/\/github\.com\//.test(url)) {
    return shell.openExternal(url);
  }
  return false;
});

/* ============================================================================
 * WearOS 局域网配对（v2.6.4）
 *
 * 分工（见 lan-server.js 顶部注释）：
 *   · 主进程只管"服务、配对码、设备名册"，以及把动作转给渲染层；
 *   · 渲染层是 config 的唯一拥有者 —— 手表要改名/调顺序，主进程发
 *     'wear-action' 给渲染层，渲染层改完 persist + render，再把最新状态
 *     通过 'wear-action-result' 回传，主进程拿它当 HTTP 响应体还给手表。
 *   · 渲染层平时也会 pushState（每次保存配置后），手表轮询 /fcp/state 就能
 *     看到电脑上的最新分组。
 * ==========================================================================*/
const lanServer = require('./lan-server');
let wearState = null;                  // 渲染层推上来的最新快照
let wearStateAt = 0;
let wearActionSeq = 0;
const wearActionPending = new Map();   // reqId -> { resolve, timer }

/* v2.6.4A：wear 段独立成 wear.json，不再放 config.json。
 * 根因：渲染层才是 config 的写入者（拖窗口/调透明度都会整份 persist），
 * 手表刚配对上的设备（主进程写进 config.json 的）会被渲染层下一次
 * persist 用内存里的旧副本整个冲掉 → 手表下轮轮询就 401「配对已失效」。
 * 独立文件后渲染层永远碰不到它，配对一次长期有效。 */
const WEAR_FILE = path.join(CONFIG_DIR, 'wear.json');

function wearSave(w) {
  ensureConfigDir();
  fs.writeFileSync(WEAR_FILE, JSON.stringify(w, null, 2), 'utf-8');
}

function wearStore() {
  try {
    const j = JSON.parse(fs.readFileSync(WEAR_FILE, 'utf-8'));
    if (j && typeof j === 'object') {
      if (!Array.isArray(j.devices)) j.devices = [];
      if (typeof j.port !== 'number') j.port = lanServer.DEFAULT_PORT;
      return j;
    }
  } catch (e) { /* 不存在或坏档：走下面的迁移 */ }
  /* 一次性迁移：把老版本存在 config.json 里的 wear 段搬过来 */
  const cfg = loadConfig() || {};
  const w = (cfg.wear && typeof cfg.wear === 'object') ? cfg.wear
    : { enabled: false, port: lanServer.DEFAULT_PORT, code: '', devices: [] };
  if (!Array.isArray(w.devices)) w.devices = [];
  if (typeof w.port !== 'number') w.port = lanServer.DEFAULT_PORT;
  wearSave(w);
  if (cfg.wear) { delete cfg.wear; saveConfig(cfg); }
  return w;
}

function wearCfg() { return wearStore(); }

/* 6 位配对码：不用 0/1 之类容易看错的组合没必要剔，纯数字最便于念给手表听 */
function wearNewCode() {
  const w = wearStore();
  w.code = String(Math.floor(100000 + Math.random() * 900000));
  wearSave(w);
  return w.code;
}

function wearDeviceByToken(token) {
  if (!token) return null;
  return wearStore().devices.find((d) => d && d.token === token) || null;
}

function wearRegisterDevice(name, ip) {
  const w = wearStore();
  const dev = {
    id: 'w-' + Date.now().toString(36),
    name: (name || 'WearOS').slice(0, 40),
    token: crypto.randomBytes(16).toString('hex'),
    ip: ip || '',
    lastSeen: Date.now()
  };
  w.devices.push(dev);
  wearSave(w);
  return dev;
}

function wearTouchDevice(id) {
  const w = wearStore();
  const d = (w.devices || []).find((x) => x && x.id === id);
  if (!d) return;
  /* 手表是轮询的（几秒一次），每次都写盘就太费了 —— 15s 内只落一次 */
  if (d.lastSeen && Date.now() - d.lastSeen < 15000) return;
  d.lastSeen = Date.now();
  wearSave(w);
}

/* 动作转发：渲染层执行完回 'wear-action-result'，这里带超时兜底 */
function wearDispatchAction(action) {
  return new Promise((resolve, reject) => {
    if (!mainWindow || mainWindow.isDestroyed()) { reject(new Error('window-gone')); return; }
    const reqId = ++wearActionSeq;
    const timer = setTimeout(() => {
      wearActionPending.delete(reqId);
      reject(new Error('timeout'));
    }, 4000);
    wearActionPending.set(reqId, { resolve, timer });
    mainWindow.webContents.send('wear-action', Object.assign({ reqId }, action));
  });
}

ipcMain.on('wear-action-result', (event, payload) => {
  const id = payload && payload.reqId;
  const rec = wearActionPending.get(id);
  if (!rec) return;
  wearActionPending.delete(id);
  clearTimeout(rec.timer);
  rec.resolve(payload || {});
});

ipcMain.on('wear-push-state', (event, state) => {
  wearState = state && typeof state === 'object' ? state : null;
  wearStateAt = Date.now();
});

function wearHooks() {
  return {
    name: os.hostname(),
    version: app.getVersion(),
    port: wearCfg().port,
    pairCode: () => wearCfg().code || wearNewCode(),
    state: () => wearState || { groups: [], stale: true, at: wearStateAt },
    verifyToken: (t) => wearDeviceByToken(t),
    registerDevice: (name, ip) => wearRegisterDevice(name, ip),
    touchDevice: (id) => wearTouchDevice(id),
    removeDevice: (id) => {
      const w = wearStore();
      w.devices = (w.devices || []).filter((d) => d && d.id !== id);
      wearSave(w);
    },
    action: async (body) => {
      const r = await wearDispatchAction({
        action: body.action,
        itemId: body.itemId || '',
        groupId: body.groupId || '',
        name: body.name || '',
        dir: body.dir || ''
      });
      if (r && r.ok === false) throw new Error(r.error || 'action-failed');
      return r && r.result ? r.result : {};
    }
  };
}

async function startWearServer() {
  const w = wearCfg();
  if (!w.enabled) return { running: false, enabled: false };
  if (!w.code) wearNewCode();
  try {
    await lanServer.start(wearHooks());
  } catch (e) {
    return { running: false, enabled: true, error: String(e && e.message || e) };
  }
  return wearStatus();
}

function stopWearServer() {
  lanServer.stop();
}

function wearStatus() {
  const w = wearCfg();
  const d = lanServer.describe();
  return {
    enabled: !!w.enabled,
    running: !!d.running,
    port: d.port,
    code: w.code || '',
    addresses: d.addresses,
    host: d.name,
    devices: (w.devices || []).map((x) => ({
      id: x.id, name: x.name, ip: x.ip || '', lastSeen: x.lastSeen || 0
    }))
  };
}

ipcMain.handle('wear-status', () => wearStatus());

ipcMain.handle('wear-set-enabled', async (event, on) => {
  const w = wearStore();
  w.enabled = !!on;
  if (!w.port) w.port = lanServer.DEFAULT_PORT;
  if (!Array.isArray(w.devices)) w.devices = [];
  wearSave(w);
  if (w.enabled) {
    if (!w.code) wearNewCode();
    await startWearServer();
  } else {
    stopWearServer();
  }
  return wearStatus();
});

ipcMain.handle('wear-new-code', () => {
  wearNewCode();
  return wearStatus();
});

ipcMain.handle('wear-unpair', (event, id) => {
  const w = wearStore();
  w.devices = (w.devices || []).filter((d) => d && d.id !== id);
  wearSave(w);
  return wearStatus();
});

/* ============ 系统字体枚举（v2.6.8） ============
 * Windows 上从注册表拿字体家族名（HKLM + HKCU 的 Fonts 键），
 * 按家族名归并（去掉 Bold/Italic 等样式后缀与 & 连接的别名），结果缓存。
 * 非 Windows 返回空列表，设置面板只剩「跟随系统」。 */
let fontsCache = null;
function regQueryFonts(key) {
  return new Promise((resolve) => {
    const { execFile } = require('child_process');
    execFile('reg', ['query', key], { timeout: 4000, windowsHide: true }, (e, so) => resolve(e ? '' : String(so || '')));
  });
}
async function listSystemFonts() {
  if (fontsCache) return fontsCache;
  const seen = new Set();
  const list = [];
  const chunks = await Promise.all([
    regQueryFonts('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'),
    regQueryFonts('HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts')
  ]);
  for (const text of chunks) {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s{4}(.+?)\s+REG_[A-Z]+/);
      if (!m) continue;
      let name = m[1]
        .replace(/\s*\((?:TrueType|OpenType|PostScript|TrueTypeOutline)\)\s*$/i, '')
        /* 家族名归并：去掉字重/字形后缀（"Microsoft YaHei Light" 之类） */
        .replace(/\s*(?:Bold|Italic|Light|Medium|Black|Thin|SemiBold|Semibold|ExtraBold|ExtraLight|Heavy|Regular|Oblique)+\s*$/g, '')
        /* "SimSun & NSimSun" / "中文名（英文名）"取主名 */
        .split(/\s*&\s*|\s*（/)[0].trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      list.push(name);
    }
  }
  list.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  fontsCache = list;
  return list;
}
ipcMain.handle('fonts-list', () => listSystemFonts());

/* ============ 局域网设备：电脑当客户端（v2.6.8） ============
 * 与手表/手机当客户端完全同一套协议：UDP 47822 广播发现（FCP_DISCOVER →
 * fcp-here）→ HTTP 47820 /fcp/pair 用 6 位码换 token（Bearer 鉴权）→
 * /fcp/state 拉快照 → /fcp/action 发动作。配对设备存 peers.json，
 * **不塞 config.json** —— wear 段被整份覆盖那个坑不再踩第二次。 */
const PEERS_FILE = path.join(CONFIG_DIR, 'peers.json');
function peersLoad() {
  try { return JSON.parse(fs.readFileSync(PEERS_FILE, 'utf8')) || []; }
  catch (e) { return []; }
}
function peersSave(list) {
  try { fs.writeFileSync(PEERS_FILE, JSON.stringify(list, null, 2), 'utf8'); } catch (e) {}
}
function lanRequest(ip, port, method, urlPath, body, token, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (data) headers['Content-Length'] = data.length;
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const req = http.request({ host: ip, port: port, method: method, path: urlPath, headers: headers, timeout: timeoutMs || 5000 }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch (e) {}
        if (res.statusCode >= 400) {
          reject(Object.assign(new Error((j && j.error) || ('HTTP ' + res.statusCode)), { statusCode: res.statusCode }));
        } else resolve(j || {});
      });
    });
    req.on('timeout', () => req.destroy(new Error('ETIMEDOUT')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
function lanBroadcastAddrs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list || []) {
      if (it.family !== 'IPv4' || it.internal || !it.netmask) continue;
      const ip = it.address.split('.').map(Number);
      const mask = it.netmask.split('.').map(Number);
      out.push(ip.map((o, i) => o | (~mask[i] & 255)).join('.'));
    }
  }
  return out;
}
function selfLanAddrs() {
  const set = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list || []) if (it.family === 'IPv4') set.add(it.address);
  }
  return set;
}
function lanDiscoverDevices(timeoutMs) {
  return new Promise((resolve) => {
    const dgram = require('dgram');
    const http = require('http');
    const found = new Map();
    const mine = selfLanAddrs();
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { sock.close(); } catch (e) {}
      resolve(Array.from(found.values()));
    };
    sock.on('message', (msg, rinfo) => {
      let j = null;
      try { j = JSON.parse(msg.toString('utf8')); } catch (e) { return; }
      if (!j || j.app !== 'FClassPal' || mine.has(rinfo.address)) return;
      const id = rinfo.address + ':' + (j.port || 47820);
      if (!found.has(id)) {
        found.set(id, { ip: rinfo.address, port: j.port || 47820, name: j.name || '', version: j.version || '' });
      }
    });
    sock.on('error', finish);
    sock.bind(() => {
      try { sock.setBroadcast(true); } catch (e) {}
      const probe = Buffer.from('FCP_DISCOVER');
      /* 受限网络里 255.255.255.255 常被 AP 隔离吞掉，各网段的定向广播补一发 */
      try { sock.send(probe, 47822, '255.255.255.255'); } catch (e) {}
      for (const addr of lanBroadcastAddrs()) {
        try { sock.send(probe, 47822, addr); } catch (e) {}
      }
    });
    setTimeout(finish, timeoutMs || 1600);
  });
}
ipcMain.handle('lan-discover', (event, timeoutMs) => lanDiscoverDevices(timeoutMs));
ipcMain.handle('lan-pair', async (event, p) => {
  const ip = String((p && p.ip) || '');
  const port = Number(p && p.port) || 47820;
  const code = String((p && p.code) || '').replace(/\D/g, '');
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return { ok: false, error: 'bad-ip' };
  if (code.length !== 6) return { ok: false, error: 'bad-code' };
  try {
    const r = await lanRequest(ip, port, 'POST', '/fcp/pair', { code: code, device: ('Windows · ' + os.hostname()).slice(0, 40) }, null, 6000);
    if (!r || !r.ok || !r.token) return { ok: false, error: (r && r.error) || 'bad-response' };
    const peers = peersLoad();
    let peer = peers.find((x) => x.ip === ip && x.port === port);
    if (!peer) { peer = { id: 'p-' + Date.now().toString(36) }; peers.push(peer); }
    peer.name = r.name || ip;
    peer.ip = ip;
    peer.port = port;
    peer.token = r.token;
    peer.lastSeen = Date.now();
    peersSave(peers);
    return { ok: true, name: peer.name };
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/ETIMEDOUT|timeout/i.test(msg)) return { ok: false, error: '超时：对方不在线或不在同一网络' };
    if (/ECONNREFUSED/.test(msg)) return { ok: false, error: '对方端口没开（开关没开或被防火墙拦）' };
    if (/bad-code/.test(msg)) return { ok: false, error: 'bad-code' };
    return { ok: false, error: msg.slice(0, 60) };
  }
});
ipcMain.handle('lan-peers', () => peersLoad().map((p) => ({ id: p.id, name: p.name, ip: p.ip, port: p.port, lastSeen: p.lastSeen })));
ipcMain.handle('lan-unpair', async (event, id) => {
  const peers = peersLoad();
  const peer = peers.find((x) => x.id === id);
  if (peer) {
    /* 尽力通知对方删记录，失败了也照样删本地的 */
    try { await lanRequest(peer.ip, peer.port, 'POST', '/fcp/unpair', { token: peer.token }, peer.token, 3000); } catch (e) {}
  }
  peersSave(peers.filter((x) => x.id !== id));
  return peersLoad().map((p) => ({ id: p.id, name: p.name, ip: p.ip, port: p.port, lastSeen: p.lastSeen }));
});
ipcMain.handle('lan-state', async (event, p) => {
  const peer = peersLoad().find((x) => x.id === (p && p.id));
  if (!peer) throw new Error('设备不存在');
  const r = await lanRequest(peer.ip, peer.port, 'GET', '/fcp/state', null, peer.token, 5000);
  return { state: (r && r.state) || null };
});
ipcMain.handle('lan-send', async (event, p) => {
  const peer = peersLoad().find((x) => x.id === (p && p.id));
  if (!peer) throw new Error('设备不存在');
  const r = await lanRequest(peer.ip, peer.port, 'POST', '/fcp/action', (p && p.action) || {}, peer.token, 6000);
  return r || { ok: true };
});


ipcMain.handle('select-app', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: '可执行文件', extensions: ['exe', 'bat', 'cmd', 'lnk'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

/* ---------- 自定义图标：选择图片并复制到图标目录 ---------- */
ipcMain.handle('select-image', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePaths.length) return null;

  const src = result.filePaths[0];
  try {
    ensureConfigDir();
    if (!fs.existsSync(ICONS_DIR)) fs.mkdirSync(ICONS_DIR, { recursive: true });
    const ext = path.extname(src).toLowerCase() || '.png';
    const destName = 'icon-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext;
    const dest = path.join(ICONS_DIR, destName);
    fs.copyFileSync(src, dest);
    // 返回 file:// URL，渲染层可直接用作 img src
    return { path: dest, url: pathToFileURL(dest).href };
  } catch (e) {
    return { error: e.message };
  }
});

/* ---------- 自定义背景图（v2.4.0） ----------
 * 只存路径、不复制文件：一张壁纸级的图动辄几 MB，复制一份纯浪费磁盘。
 * 文件被移走 / 删除时 customBackgroundFile 返回 null，渲染层自动回退壁纸。 */
function backgroundPayload(file) {
  if (!file) return null;
  try {
    if (!fs.existsSync(file)) return null;
    return {
      url: pathToFileURL(file).href,
      path: file,
      luminance: wallpaperLuminance(file)
    };
  } catch (e) { return null; }
}

ipcMain.handle('pick-background', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择背景图片',
    properties: ['openFile'],
    filters: [
      { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const hit = backgroundPayload(result.filePaths[0]);
  return hit || { error: '读不到这张图片' };
});

ipcMain.handle('load-background', () => backgroundPayload(customBackgroundFile(loadConfig())));

/* ---------- 窗口控制 ---------- */
ipcMain.handle('set-bounds', (event, bounds) => {
  if (mainWindow && !windowLocked) {
    mainWindow.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height)
    });
  }
  return true;
});

/* ---------- 触摸拖动：渲染层每帧推一次目标位置 ----------
 * 用 send（fire-and-forget）而非 invoke：拖动不需要主进程回复，
 * 免去往返应答的开销；setPosition 只改坐标不改尺寸，开销极小。 */
ipcMain.on('move-window', (event, pos) => {
  if (!mainWindow || mainWindow.isDestroyed() || windowLocked) return;
  if (typeof pos.x !== 'number' || typeof pos.y !== 'number') return;
  const x = Math.round(pos.x), y = Math.round(pos.y);
  /* 拖动诊断（v2.2.3）：只统计"每帧位移"，够不够异常由 set-dragging 那边判定。
   * 主进程是唯一能看到"真实落位"的地方，用它来量最省事。 */
  if (dragStat.t0) {
    dragStat.moves++;
    if (dragStat.lastX !== null) {
      const step = Math.max(Math.abs(x - dragStat.lastX), Math.abs(y - dragStat.lastY));
      if (step > dragStat.maxStep) dragStat.maxStep = step;
    }
    dragStat.lastX = x;
    dragStat.lastY = y;
    dragStat.lastAt = Date.now();
  }
  lastProgrammaticMove = Date.now();
  mainWindow.setPosition(x, y);
});

/* 拖动会话统计（v2.2.3）：触摸拖动闪屏的两类主因，主进程能直接观测到——
 *   ① set-dragging 被**反复**开关 → 渲染层在反复"结束并重启"拖拽，
 *      折射滤镜跟着摘戴，肉眼就是闪；
 *   ② 单帧位移异常大 → 坐标源不可信（采样离群 / 坐标系反馈）。
 * 正常一次拖拽只有 1 次 true + 1 次 false、单帧几十像素，所以只在异常时
 * 落一行日志到 ~/.desktop-widget/drag-diag.log（不产生常驻 IO），
 * 用户遇到问题可以直接把这个文件发回来定位。 */
let dragStat = { t0: 0, lastAt: 0, toggles: 0, moves: 0, maxStep: 0, lastX: null, lastY: null, logged: false };
function dragDiagWrite(extra) {
  try {
    ensureConfigDir();
    fs.appendFileSync(path.join(CONFIG_DIR, 'drag-diag.log'),
      new Date().toISOString() + ' ' + extra + '\n');
  } catch (e) { /* 诊断失败绝不影响主流程 */ }
}

/* 渲染层拖拽开关（v1.8）：告诉主进程"这几帧的位置由我说了算"。
 * 结束时由主进程读一次真实 bounds 落盘并回推，把两边对齐。 */
ipcMain.on('set-dragging', (event, value) => {
  const now = Date.now();
  // 距上次活动超过 3s 视为新的一段拖拽，重新计数
  if (!dragStat.t0 || now - dragStat.lastAt > 3000) {
    dragStat = { t0: now, lastAt: now, toggles: 0, moves: 0, maxStep: 0, lastX: null, lastY: null, logged: false };
  }
  dragStat.lastAt = now;
  dragStat.toggles++;
  if (!value && !dragStat.logged &&
      (dragStat.toggles > 2 || dragStat.maxStep > 400)) {
    dragStat.logged = true;
    dragDiagWrite('toggles=' + dragStat.toggles + ' moves=' + dragStat.moves +
      ' maxStep=' + dragStat.maxStep + ' span=' + (now - dragStat.t0) + 'ms');
  }
  renderDragging = !!value;
  /* 触摸手势中间会夹一次"假结束"（一次拖动 set-dragging 能到 4 次，见上面的
   * drag-diag.log）。旧代码在 false 这一刻立刻 applyKeepBottom() + saveBounds()，
   * 于是手势中间平白改了一次 Z 序（窗口瞬间沉下去再冒回来），并排了一次
   * bounds 回推 —— 用户说的"拖动会闪"就是从这里来的。
   * → 收尾动作延后 250ms，期间只要又拖起来就撤销。这比在渲染层猜"这次是不是
   *   真结束"更可靠：IPC 到达时机不由渲染层说了算。 */
  if (dragEndTimer) { clearTimeout(dragEndTimer); dragEndTimer = 0; }
  if (renderDragging) return;
  dragEndTimer = setTimeout(() => {
    dragEndTimer = 0;
    if (renderDragging) return;   // 期间又按下去了
    applyKeepBottom();
    saveBounds();
  }, 250);
});

/* ---------- 开机自启动 ----------
 * 写入当前用户的注册表 Run 键（HKCU\...\Run），便携版 exe 同样适用。 */
ipcMain.handle('set-auto-launch', (event, value) => {
  try {
    app.setLoginItemSettings({ openAtLogin: !!value });
    const enabled = app.getLoginItemSettings().openAtLogin;
    const cfg = loadConfig();
    cfg.autoLaunch = !!value;
    saveConfig(cfg);
    return { success: enabled === !!value, enabled };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

/* ---------- 锁定位置 ----------
 * 双保险：主进程 setMovable/setResizable 挡住系统级移动，
 * 同时 move-window / set-bounds 也会被 windowLocked 拦截。 */
ipcMain.handle('set-locked', (event, value) => {
  applyLocked(value);
  const cfg = loadConfig();
  cfg.locked = !!value;
  saveConfig(cfg);
  return { success: true };
});

ipcMain.on('window-hide', () => {
  if (mainWindow) mainWindow.hide();
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});

/* v2.7.0-beta2：组件窗口内打开网页时临时上浮，返回后恢复置底 */
ipcMain.on('web-overlay-active', (_event, value) => {
  webOverlayActive = !!value;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.setAlwaysOnTop(webOverlayActive); } catch (e) { /* 忽略 */ }
  if (!webOverlayActive) applyKeepBottom();
});

/* 置底开关：渲染层设置面板的"窗口置底" */
ipcMain.on('set-keep-bottom', (event, value) => {
  keepBottom = !!value;
  if (keepBottom) {
    applyKeepBottom();
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.setAlwaysOnTop(false); } catch (e) { /* 忽略 */ }
  }
  const cfg = loadConfig();
  cfg.keepBottom = keepBottom;
  cfg.alwaysOnTop = false;   // 顺手清理旧字段
  saveConfig(cfg);
});

/* ---------- 从文件（exe 等）提取系统图标 ----------
 * 用 Electron 自带的 app.getFileIcon 取大图标，转成 PNG 存到图标目录，
 * 再以 file:// URL 交给渲染层，和"自定义图片"走同一套存储/展示逻辑。 */
ipcMain.handle('get-file-icon', async (event, filePath) => {
  try {
    if (!filePath || typeof filePath !== 'string') return { error: '路径无效' };
    if (!fs.existsSync(filePath)) return { error: '文件不存在' };

    const icon = await app.getFileIcon(filePath, { size: 'large' });
    if (!icon || icon.isEmpty()) return { error: '该文件没有可用图标' };

    ensureConfigDir();
    if (!fs.existsSync(ICONS_DIR)) fs.mkdirSync(ICONS_DIR, { recursive: true });

    const safe = path.basename(filePath).replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, '_').slice(0, 40);
    const destName = 'exe-' + safe + '-' + Date.now() + '.png';
    const dest = path.join(ICONS_DIR, destName);
    fs.writeFileSync(dest, icon.toPNG());

    return { path: dest, url: pathToFileURL(dest).href };
  } catch (e) {
    return { error: e.message };
  }
});

/* ---------- 图标主色批量查询（v2.4.2） ----------
 * 渲染层一次把所有图片图标的路径发过来，主进程回 path → '#rrggbb' 的表。
 * 做成"一次拿全"而不是每个图标一次往返：首帧就能带上颜色，
 * 否则会先画一圈白边再变色（用户明确不喜欢这种"掉画质"式的闪）。
 * 取不到色的返回 null（或键根本不存在），渲染层退回主题强调色。 */
ipcMain.handle('get-icon-colors', (event, list) => {
  const out = {};
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw) continue;
    const key = String(raw);
    if (Object.prototype.hasOwnProperty.call(out, key)) continue;
    out[key] = iconColorFromFile(iconFileArg(key));
  }
  return out;
});

/* ---------- U 盘 ---------- */
ipcMain.handle('get-usb-drives', () => lastDrives);

ipcMain.handle('open-drive', async (event, letter) => {
  try {
    const l = String(letter).replace(':', '').toUpperCase();
    const target = l + ':\\';
    const err = await shell.openPath(target);
    if (err) return { success: false, error: err };
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

/* ---------- 安全弹出 U 盘：五层策略 + 真实结果验证 ----------
 *
 * 历代踩过的坑，都在这里留档：
 * ① Shell 右键动词 DoIt() 是异步的，失败也不报错——经常"假成功"（提示已弹出，
 *    实际盘还在）。所以每层都必须轮询盘符是否真的消失，消失才算成功。
 * ② mountvol 兜底传的是 "E:" 而非 "E:\"，路径不合法，兜底永远失败。
 * ③ ★ CM_Request_Device_EjectW 弹的是**磁盘节点**（PNPDeviceID 形如
 *    USBSTOR\Disk&Ven_...）。弹它可以返回 CR_SUCCESS，但盘符根本不会消失——
 *    Windows 的"安全删除硬件"弹的是它上层的 **USB 设备节点**
 *    （USB\VID_xxxx&PID_xxxx）。修复：CM_Get_Parent 逐级上溯，直到设备 ID 以
 *    "USB\" 开头（注意不能匹配 "USBSTOR\"，所以要带反斜杠）。
 * ④ 取 PNPDeviceID 原来只走 Get-Partition，部分环境取不到。改为优先走 WMI
 *    关联链（LogicalDisk → DiskPartition → DiskDrive），不需要管理员权限。
 * ⑤ ★★ v2.2.3 修正错误码映射（本次修的两个真问题之一）：
 *    旧表把 **51 当成"设备正忙"**、把 **9 当成"权限不足"**，而实际上
 *    CONFIGRET 51 = CR_ACCESS_DENIED（**权限不足**）、PNP_VETO_TYPE 9 =
 *    PNP_VetoInsufficientPower（**供电不足**），权限不足是 12 =
 *    PNP_VetoInsufficientRights。两件事刚好被写反 → 用户看到"设备正忙"，
 *    完全判断不出是权限问题（本次用户就在问"是否需要管理员权限"）。
 * ⑥ ★★ v2.2.3 新增"卷级弹出"层（免管理员，见 buildVolumeEjectScript）：
 *    CM 弹 USB 父节点只对**整台设备**生效，遇到"设备节点受保护 / 上层仍有子设备
 *    在位"时 Windows 会保住盘符。而照着 Explorer"弹出"的实现思路
 *    （CreateFile \\.\X: → FSCTL_LOCK_VOLUME → 允许移除介质 →
 *    FSCTL_DISMOUNT_VOLUME → IOCTL_STORAGE_EJECT_MEDIA →
 *    DeleteVolumeMountPoint）走的是**卷**这条路，对可移动卷不需要管理员
 *    （固定磁盘才需要），且真被占用时会明确报 ERROR_BUSY/ACCESS_DENIED，
 *    比 CM 那层含糊的 veto 更好定位。
 * ⑦ 所有普通层都失败时返回 needAdmin，界面据此给出一次性的"以管理员身份重试"
 *    （UAC 提权跑 CM 弹节点 + mountvol /p —— 这两条在提权后才真正解锁）。
 *
 * 顺序：① CM 弹 USB 父节点 → ② 卷级 IOCTL 弹出（新）→ ③ Shell 弹出动词
 *      → ④ WMI Dismount → ⑤ mountvol /p →（失败则）提权重试。 */

/** PNP_VETO_TYPE（Cfg.h，从 0 起顺序枚举）→ 人话 */
const VETO_HINTS = {
  0: '系统没有给出具体原因',
  1: '该设备不支持安全移除（老式设备）',
  2: '有程序正在关闭中，请等几秒再试',
  3: '有应用程序正在占用该 U 盘（常见的资源管理器窗口 / 编辑器）',
  4: '有系统服务正在占用该 U 盘（搜索索引、杀毒扫描、网盘同步最常见）',
  5: '该 U 盘上还有未关闭的文件句柄，请关掉所有打开该盘的窗口和程序',
  6: '设备自身拒绝了弹出请求',
  7: '设备驱动拒绝了弹出请求',
  8: '该设备不支持此操作',
  9: '设备供电不足，无法安全弹出（可换一个 USB 口试试）',
  10: '该设备不允许被停用',
  11: '驱动不支持此操作（老式驱动）',
  12: '权限不足：该设备的移除需要管理员权限'
};

/** CONFIGRET 关键返回码（cfgmgr32.h）→ 人话。
 *  51 是 CR_ACCESS_DENIED（v2.2.3 修正：旧版写成了"设备正忙"）。 */
const CM_HINTS = {
  5: '设备节点无效（CR_INVALID_DEVNODE）',
  13: '找不到该设备节点（CR_NO_SUCH_DEVNODE）',
  19: '配置管理器返回失败（CR_FAILURE）',
  23: '系统拒绝了移除请求（CR_REMOVE_VETOED），通常是设备仍被占用',
  40: '该设备不允许被停用（CR_NOT_DISABLEABLE）',
  51: '访问被拒绝（CR_ACCESS_DENIED）：需要管理员权限才能移除该设备',
  52: '系统不支持此调用（CR_CALL_NOT_IMPLEMENTED）'
};

/** 生成 PowerShell 函数 InvokeCmEject($letter)：取 PNPDeviceID → 上溯到 USB\
 *  父节点 → CM_Request_Device_EjectW。返回单行结果字符串（OK/VETO/LOCATE/NODEV）。
 *  ※ 用"函数定义"而不是"整段脚本"是为了让提权模式能复用同一份逻辑：
 *    提权脚本里要接着跑 mountvol、还要把结果落盘，不能被 exit 提前结束。 */
function buildCmEjectFn() {
  return [
    'function InvokeCmEject($l) {',
    '  $devId = $null',
    '  try {',
    '    $parts = @(Get-CimInstance -Query ("ASSOCIATORS OF {Win32_LogicalDisk.DeviceID=\'" + $l + "\':\'} WHERE AssocClass=Win32_LogicalDiskToPartition") -ErrorAction Stop)',
    '    foreach ($p in $parts) {',
    '      $dd = @(Get-CimInstance -Query ("ASSOCIATORS OF {Win32_DiskPartition.DeviceID=\'" + $p.DeviceID + "\'} WHERE AssocClass=Win32_DiskDriveToDiskPartition") -ErrorAction Stop)',
    '      if ($dd.Count -gt 0 -and $dd[0].PNPDeviceID) { $devId = $dd[0].PNPDeviceID; break }',
    '    }',
    '  } catch { }',
    '  if (-not $devId) {',
    '    try {',
    '      $num = (Get-Partition -DriveLetter $l -ErrorAction Stop | Select-Object -First 1).DiskNumber',
    '      $devId = (Get-CimInstance Win32_DiskDrive -ErrorAction Stop | Where-Object { $_.Index -eq $num }).PNPDeviceID',
    '    } catch { }',
    '  }',
    "  if (-not $devId) { return 'NODEV' }",
    '  try { Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public class UsbEject {',
    '  [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode, SetLastError=true)]',
    '  public static extern uint CM_Locate_DevNodeW(out uint dev, string id, uint flags);',
    '  [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode, SetLastError=true)]',
    '  public static extern uint CM_Get_Parent(out uint parent, uint dev, uint flags);',
    '  [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode, SetLastError=true)]',
    '  public static extern uint CM_Get_Device_IDW(uint dev, StringBuilder id, uint len, uint flags);',
    '  [DllImport("cfgmgr32.dll", CharSet=CharSet.Unicode, SetLastError=true)]',
    '  public static extern uint CM_Request_Device_EjectW(uint dev, out uint vetoType, StringBuilder vetoName, uint len, uint flags);',
    '}',
    '"@ } catch { }',
    '  $dev = 0',
    '  $rc = [UsbEject]::CM_Locate_DevNodeW([ref]$dev, $devId, 0)',
    "  if ($rc -ne 0) { return ('LOCATE ' + $rc) }",
    /* 上溯：磁盘节点 USBSTOR\... → USB\VID_xxx → USB\ROOT_HUB… 只取 USB\VID 那层 */
    '  $target = $dev',
    '  $found = $false',
    '  $sb = New-Object System.Text.StringBuilder 512',
    '  for ($i = 0; $i -lt 12; $i++) {',
    '    [void][UsbEject]::CM_Get_Device_IDW($target, $sb, 512, 0)',
    '    if ($sb.ToString() -match \'^USB\\\\\') { $found = $true; break }',
    '    $parent = 0',
    '    $pr = [UsbEject]::CM_Get_Parent([ref]$parent, $target, 0)',
    '    if ($pr -ne 0 -or $parent -eq 0) { break }',
    '    $target = $parent',
    '    [void]$sb.Clear()',
    '  }',
    '  if (-not $found) { $target = $dev; [void]$sb.Clear(); [void][UsbEject]::CM_Get_Device_IDW($target, $sb, 512, 0) }',
    '  $vt = 0',
    '  $vb = New-Object System.Text.StringBuilder 260',
    '  $rc = [UsbEject]::CM_Request_Device_EjectW($target, [ref]$vt, $vb, 260, 0)',
    "  if ($rc -ne 0) { return ('VETO ' + $vt + '|' + $vb.ToString() + '|' + $rc) }",
    "  return ('OK ' + $sb.ToString())",
    '}'
  ].join('\n');
}

/** 卷级弹出（照 Explorer"弹出"的路子，可移动卷免管理员）。
 *  LOCK → 允许移除介质 → DISMOUNT → STORAGE_EJECT_MEDIA → 删挂载点。
 *  真被占用时 LOCK/DISMOUNT 会失败并带 ERROR_BUSY(170)/ACCESS_DENIED(5)，
 *  正好用来区分"被占用"和"没权限"。 */
/** 卷级弹出的 C# 类型定义（VolEject）。提权/快弹/旧五层三处共用同一份。 */
function buildVolEjectFn() {
  return [
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class VolEject {',
    '  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
    '  public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sec, uint disp, uint flags, IntPtr templ);',
    '  [DllImport("kernel32.dll", SetLastError=true)]',
    '  public static extern bool DeviceIoControl(IntPtr h, uint code, IntPtr inBuf, uint inSize, IntPtr outBuf, uint outSize, out uint ret, IntPtr ov);',
    '  [DllImport("kernel32.dll", SetLastError=true)]',
    '  public static extern bool CloseHandle(IntPtr h);',
    '  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
    '  public static extern bool DeleteVolumeMountPointW(string mnt);',
    '  public static string Run(string letter) {',
    '    string r = "";',
    '    uint ret = 0;',
    /* 先要读写权限（锁卷需要），被拒再退只读——两者都可能成，看设备策略 */
    '    for (int mode = 0; mode < 2; mode++) {',
    '      uint access = mode == 0 ? 0xC0000000u : 0x80000000u;',
    '      IntPtr h = CreateFileW(@"\\\\.\\" + letter + ":", access, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero);',
    '      if (h == new IntPtr(-1)) { r += "OPEN" + mode + "=err" + Marshal.GetLastWin32Error() + " "; continue; }',
    '      r += "OPEN" + mode + "=ok";',
    '      bool lk = DeviceIoControl(h, 0x00090018u, IntPtr.Zero, 0u, IntPtr.Zero, 0u, out ret, IntPtr.Zero);',
    '      r += " LOCK=" + (lk ? "1" : "0/" + Marshal.GetLastWin32Error());',
    '      IntPtr pin = Marshal.AllocHGlobal(4);',
    '      Marshal.WriteInt32(pin, 0);',
    '      DeviceIoControl(h, 0x002D1400u, pin, 4u, IntPtr.Zero, 0u, out ret, IntPtr.Zero);',
    '      Marshal.FreeHGlobal(pin);',
    '      bool dm = DeviceIoControl(h, 0x00090020u, IntPtr.Zero, 0u, IntPtr.Zero, 0u, out ret, IntPtr.Zero);',
    '      r += " DISMOUNT=" + (dm ? "1" : "0/" + Marshal.GetLastWin32Error());',
    '      bool ej = DeviceIoControl(h, 0x002D4808u, IntPtr.Zero, 0u, IntPtr.Zero, 0u, out ret, IntPtr.Zero);',
    '      r += " EJECT=" + (ej ? "1" : "0/" + Marshal.GetLastWin32Error());',
    '      CloseHandle(h);',
    '      bool del = DeleteVolumeMountPointW(letter + ":\\\\");',
    '      r += " DELMOUNT=" + (del ? "1" : "0/" + Marshal.GetLastWin32Error());',
    '      return r;',
    '    }',
    '    return r;',
    '  }',
    '}',
    '"@'
  ].join('\n');
}

function buildVolumeEjectScript(l) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$l = '" + l + "'",
    buildVolEjectFn(),
    "Write-Output ('VOL ' + [VolEject]::Run($l))"
  ].join('\n');
}

/* --- 一次进程弹完（v2.7.0-beta4，「U 盘弹出太慢」的正面解法）---
 * 旧链路每一层都新起一个 powershell.exe：冷启动 0.5~2s + Add-Type 现场编 C# 1~3s，
 * 再各等一轮盘符消失 —— 五层真跑下来 8~15 秒，界面上就是"点了弹出一直转圈"。
 * 这里把 ①CM 弹 USB 父节点 ②卷级 IOCTL ③Shell 弹出动词 ④WMI Dismount
 * ⑤mountvol /p 全塞进**同一个** PS 进程，等待也改成进程内 100ms 轮询：
 *   成功 → 立刻输出 DONE <层名> 并 exit 0（后面几层根本不再跑）；
 *   CM 明说被占用（veto 3/4/11）→ 直接收摊，省掉后面三层的空等；
 *   全失败 → 输出 DONE NONE，主进程按 CM=/VOL= 两行还原原因与 needAdmin。
 * 输出协议：每条事实一行 KEY=VALUE（CM= / VOL= / SHELL= / WMI= / MOUNTVOL=），
 * 最后一行 DONE <CM|VOL|SHELL|WMI|MOUNTVOL|NONE>。 */
function buildQuickEjectScript(l) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$l = '" + l + "'",
    "$root = $l + ':' + [char]92",
    /* 进程内等盘符消失：100ms 一探，最多等 $ms */
    'function Wait-Gone([int]$ms) {',
    '  $n = [int]([Math]::Ceiling($ms / 100))',
    '  for ($i = 0; $i -lt $n; $i++) {',
    '    if (-not (Test-Path -LiteralPath $root)) { return $true }',
    '    Start-Sleep -Milliseconds 100',
    '  }',
    '  return (-not (Test-Path -LiteralPath $root))',
    '}',
    buildCmEjectFn(),
    buildVolEjectFn(),
    /* ① CM 弹 USB 父节点：首选（免管理员） */
    "try { $r1 = InvokeCmEject $l } catch { $r1 = ('EX ' + $_.Exception.Message) }",
    "Write-Output ('CM=' + $r1)",
    "if ($r1 -like 'OK*' -and (Wait-Gone 1500)) { Write-Output 'DONE CM'; exit 0 }",
    /* CM 说被占用 / 驱动不支持 → 别白等后面三层 */
    "$busy = ($r1 -like 'VETO 3|*') -or ($r1 -like 'VETO 4|*') -or ($r1 -like 'VETO 11|*')",
    'if (-not $busy) {',
    /* ② 卷级弹出：LOCK → 允许移除 → DISMOUNT → EJECT → 删挂载点 */
    "  try { $r2 = [VolEject]::Run($l) } catch { $r2 = ('EX ' + $_.Exception.Message) }",
    "  Write-Output ('VOL=' + $r2)",
    "  if (Wait-Gone 1500) { Write-Output 'DONE VOL'; exit 0 }",
    /* ③ 资源管理器"弹出"动词 */
    '  try {',
    '    $sa = New-Object -ComObject Shell.Application',
    '    $item = $sa.Namespace(17).ParseName($root)',
    '    if ($item) {',
    '      foreach ($v in @($item.Verbs())) {',
    "        if ($v.Name -match 'Eject|弹出|卸除|取出|取り出す') { $v.DoIt(); Write-Output 'SHELL=OK'; break }",
    '      }',
    "    } else { Write-Output 'SHELL=NOTFOUND' }",
    "  } catch { Write-Output ('SHELL=EX ' + $_.Exception.Message) }",
    "  if (Wait-Gone 1500) { Write-Output 'DONE SHELL'; exit 0 }",
    /* ④ WMI 卸载卷（Permanent 摘盘符） */
    '  try {',
    "    $v = Get-CimInstance Win32_Volume -Filter (\"DriveLetter='\" + $l + \"':\")",
    '    if ($v) {',
    '      $dm = Invoke-CimMethod -InputObject $v -MethodName Dismount -Arguments @{ Force = $false; Permanent = $true }',
    "      Write-Output ('WMI=' + $dm.ReturnValue)",
    "    } else { Write-Output 'WMI=NOVOL' }",
    "  } catch { Write-Output ('WMI=EX ' + $_.Exception.Message) }",
    "  if (Wait-Gone 1200) { Write-Output 'DONE WMI'; exit 0 }",
    /* ⑤ mountvol /p（要管理员；普通身份立刻报错返回，不会卡） */
    "  try { $mv = (& mountvol $root /p) 2>&1; Write-Output ('MOUNTVOL=' + (($mv | Out-String).Trim())) } catch { Write-Output ('MOUNTVOL=EX ' + $_.Exception.Message) }",
    "  if (Wait-Gone 1200) { Write-Output 'DONE MOUNTVOL'; exit 0 }",
    '}',
    "Write-Output 'DONE NONE'",
    'exit 0'
  ].join('\n');
}

/* --- 占用方快查（v2.4.6）：谁抓着这个卷不放？ ---
 * 免管理员能查到的两 camping 大头：
 *   ① 资源管理器开在该盘的窗口（Shell.Application.Windows，LocationURL 解码后匹配盘符）
 *   ② exe 本体躺在这块盘上的进程（Get-Process 的 Path 前缀匹配）
 * 输出行格式：WIN|<hwnd>|<窗口标题>  /  PROC|<pid>|<进程名>
 * 刻意不用 Add-Type（省掉 C# 编译的 1~2 秒），整条脚本 1 秒内出结果。 */
function buildOccupantsScript(l) {
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$ErrorActionPreference = 'Continue'",
    "$root = '" + l + ":\\'",
    "$sa = New-Object -ComObject Shell.Application",
    "foreach ($w in @($sa.Windows())) {",
    "  try {",
    "    $u = [uri]::UnescapeDataString($w.LocationURL)",
    "    if ($u -and $u.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {",
    "      Write-Output ('WIN|' + $w.HWND + '|' + $w.LocationName)",
    "    }",
    "  } catch {}",
    "}",
    "Get-Process | ForEach-Object {",
    "  $p = $null",
    "  try { $p = $_.Path } catch {}",
    "  if ($p -and $p.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {",
    "    Write-Output ('PROC|' + $_.Id + '|' + $_.ProcessName)",
    "  }",
    "}"
  ].join('\n');
}

/* --- 关闭占用方（v2.4.6）：Explorer 窗口 Quit、进程 Stop-Process --- */
function buildCloseOccupantsScript(hwnds, pids) {
  return [
    "$ErrorActionPreference = 'Continue'",
    "$hwnds = @(" + hwnds.join(',') + ')',
    "$pids = @(" + pids.join(',') + ')',
    "$closed = 0",
    "if ($hwnds.Count -gt 0) {",
    "  $sa = New-Object -ComObject Shell.Application",
    "  foreach ($w in @($sa.Windows())) {",
    "    try { if ($hwnds -contains [int]$w.HWND) { $w.Quit(); $closed++ } } catch {}",
    "  }",
    "}",
    "foreach ($p in $pids) {",
    "  try { Stop-Process -Id $p -Force -ErrorAction Stop; $closed++ } catch {}",
    "}",
    "Write-Output ('CLOSED ' + $closed)"
  ].join('\n');
}

/* 解析占用探针输出 → [{ kind:'window'|'process', id, name }] */
function parseOccupants(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((line) => {
    const m = /^(WIN|PROC)\|([^|]*)\|?(.*)$/.exec(line.trim());
    if (!m) return;
    if (m[1] === 'WIN') out.push({ kind: 'window', id: m[2], name: m[3] || '资源管理器窗口' });
    else out.push({ kind: 'process', id: m[2], name: m[3] || '进程' });
  });
  return out;
}

/* ---------- 配置包 .fcpc / 主题包 .fcpt 导入导出（v2.4.6） ----------
 * 都是 zip（pack.js 零依赖实现），内部 JSON + 图标/背景资产，导入导出双向可读。
 *   .fcpc：整套配置（设置 + 分组/快捷方式 + 图标文件 + 自定义背景）
 *   .fcpt：主题观感方案（主题/明暗/圆角/透明度 + 背景图方案 + 图标外观）+ 人读的 README */
const { createZip, readZip } = require('./pack');
/* v2.5.0：主题包引擎（扫描/安装/卸载/CSS 投喂），主进程这边的事都封装在 themes.js */
const themes = require('./themes');

function packStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}

/* 导出目标文件重名时自动加序号，绝不静默覆盖用户已有的包 */
function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const dir = path.dirname(p), ext = path.extname(p), base = path.basename(p, ext);
  for (let i = 2; i < 1000; i++) {
    const q = path.join(dir, base + '-' + i + ext);
    if (!fs.existsSync(q)) return q;
  }
  return p;
}

/* 递归收集/回写条目里的图标路径；mode='pack' 把 file:// 换成包内键，mode='unpack' 反向 */
function walkPackIcons(items, mode, bag, misses) {
  items.forEach((it) => {
    if (Array.isArray(it.children)) { walkPackIcons(it.children, mode, bag, misses); return; }
    if (!it.iconPath) return;
    // v2.5.0：安卓导出的包里图标/背景是 data URL（内嵌在 config.json 里），原样保留
    if (/^data:/i.test(it.iconPath)) return;
    if (mode === 'pack') {
      let p = null;
      try { p = fileURLToPath(it.iconPath); } catch (e) { p = null; }
      if (p && fs.existsSync(p)) {
        const key = 'icons/' + path.basename(p);
        if (!bag[key]) { try { bag[key] = fs.readFileSync(p); } catch (e) { misses.push(p); return; } }
        it.iconPath = key;
      } else { misses.push(it.iconPath); delete it.iconPath; }
    } else {
      const m = /^icons\/(.+)$/.exec(it.iconPath);
      if (m) {
        if (!fs.existsSync(ICONS_DIR)) fs.mkdirSync(ICONS_DIR, { recursive: true });
        // 重名直接覆盖：同名即同图（内容有 CRC 校验兜底）
        const dest = path.join(ICONS_DIR, m[1]);
        const data = bag['icons/' + m[1]];
        if (data) { try { fs.writeFileSync(dest, data); } catch (e) { misses.push(m[1]); return; } }
        it.iconPath = pathToFileURL(dest).href;
      } else { misses.push(it.iconPath); delete it.iconPath; }
    }
  });
}

function countItems(cfg) {
  let n = 0;
  (cfg.groups || []).forEach((g) => (g.items || []).forEach((it) => { n += Array.isArray(it.children) ? it.children.length + 1 : 1; }));
  return n;
}

/* 纯函数：从配置对象构造 .fcpc 字节流（导出对话框与方案库共用） */
function buildConfigZip(cfg) {
  const out = JSON.parse(JSON.stringify(cfg));
  ['x', 'y', 'width', 'height', 'themeMigratedToTransparent', 'autoLaunch'].forEach((k) => delete out[k]);
  /* v2.7.0-beta2：布局方案只保留布局字段，绝不把功能配置塞进方案里 */
  if (Array.isArray(out.schemes)) {
    out.schemes = out.schemes.map((s) => ({
      id: s.id, name: s.name, groups: s.groups || [],
      layout: s.layout || { mode: 'grid', items: {}, gridSizes: {} },
      width: s.width, height: s.height
    }));
  }
  const bag = {}; const misses = [];
  (out.groups || []).forEach((g) => walkPackIcons(g.items || [], 'pack', bag, misses));
  /* v2.7.0-beta1：其余布局方案里也可能有自定义图标，一并打包 */
  (out.schemes || []).forEach((s) => {
    (s.groups || []).forEach((g) => walkPackIcons(g.items || [], 'pack', bag, misses));
  });
  if (out.background && out.background.path) {
    if (fs.existsSync(out.background.path)) {
      const key = 'assets/background' + (path.extname(out.background.path) || '.jpg');
      try { bag[key] = fs.readFileSync(out.background.path); out.background.path = key; }
      catch (e) { out.background.enabled = false; out.background.path = ''; misses.push('背景图'); }
    } else { out.background.enabled = false; out.background.path = ''; misses.push('背景图（源文件已不在）'); }
  }
  const entries = [
    { name: 'manifest.json', data: JSON.stringify({ kind: 'fcpc', app: 'FClassPal', version: 1, appVersion: app.getVersion(), exportedAt: new Date().toISOString() }, null, 2) },
    { name: 'config.json', data: JSON.stringify(out, null, 2) }
  ];
  for (const k of Object.keys(bag)) entries.push({ name: k, data: bag[k] });
  entries.push({
    name: '说明.txt',
    data: [
      'FClassPal 配置包（.fcpc）',
      '',
      'manifest.json  包信息',
      'config.json    全部设置与分组/快捷方式（JSON，可直接读）',
      'icons/         各快捷方式的自定义图标图片',
      'assets/        自定义背景图（如有）',
      '',
      '快捷方式数：' + countItems(out),
      (misses.length ? '未能打包（文件缺失）：' + misses.join('、') : '全部资产完整'),
      '',
      '导入：设置面板「配置备份 → 管理」里导入，或直接导入 .fcpc。'
    ].join('\r\n')
  });
  return { buf: createZip(entries), items: countItems(out), misses };
}

/* 纯函数：解包并把 .fcpc 应用到本机配置 */
function applyConfigZip(buf) {
  const zip = readZip(buf);
  const byName = {};
  zip.forEach((e) => { byName[e.name] = e.data; });
  let manifest = {};
  try { manifest = JSON.parse(byName['manifest.json'].toString('utf8')); } catch (e) { /* 无清单也能试 */ }
  if (manifest.kind && manifest.kind !== 'fcpc') {
    return { success: false, error: '这不是配置包（是 ' + manifest.kind + '），请在「主题方案」处导入' };
  }
  if (!byName['config.json']) return { success: false, error: '包里没有 config.json，文件可能不完整' };
  const incoming = JSON.parse(byName['config.json'].toString('utf8'));
  const bag = {};
  zip.forEach((e) => { if (e.name !== 'manifest.json' && e.name !== 'config.json' && e.name !== '说明.txt') bag[e.name] = e.data; });
  const misses = [];
  (incoming.groups || []).forEach((g) => walkPackIcons(g.items || [], 'unpack', bag, misses));
  (incoming.schemes || []).forEach((s) => {
    (s.groups || []).forEach((g) => walkPackIcons(g.items || [], 'unpack', bag, misses));
  });
  if (incoming.background && /^assets\//.test(incoming.background.path || '')) {
    const data = bag[incoming.background.path];
    if (data) {
      if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
      const dest = path.join(CONFIG_DIR, 'imported-background-' + packStamp() + path.extname(incoming.background.path || '.jpg'));
      fs.writeFileSync(dest, data);
      incoming.background.path = dest;
    } else { incoming.background.enabled = false; incoming.background.path = ''; misses.push('背景图'); }
  }
  // 机器相关的字段以本机为准，不吃包里的
  const cur = loadConfig();
  ['x', 'y', 'width', 'height', 'autoLaunch'].forEach((k) => { incoming[k] = cur[k]; });
  incoming.themeMigratedToTransparent = true;
  saveConfig(incoming);
  return { success: true, items: countItems(incoming), misses, theme: incoming.theme };
}

ipcMain.handle('export-config', async () => {
  try {
    // v2.5.0：导出改为「选文件夹」——用户反馈另存为对话框不直观
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择导出位置（配置包会保存到你选的文件夹里）',
      buttonLabel: '导出到这里',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    const outPath = uniquePath(path.join(r.filePaths[0], 'FClassPal-配置-' + packStamp() + '.fcpc'));
    const built = buildConfigZip(loadConfig());
    fs.writeFileSync(outPath, built.buf);
    return { success: true, path: outPath, items: built.items, misses: built.misses };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('import-config', async () => {
  try {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '导入配置包（.fcpc）',
      filters: [{ name: 'FClassPal 配置包', extensions: ['fcpc'] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    return applyConfigZip(fs.readFileSync(r.filePaths[0]));
  } catch (e) {
    return { success: false, error: '导入失败：' + e.message };
  }
});

const THEME_KEYS = ['theme', 'appearance', 'cornerRadius', 'opacity', 'title',
  'background', 'iconFit', 'iconBorder', 'iconShape', 'iconRadius', 'iconRingColor', 'iconMono', 'colorMode', 'accentColor', 'accentPicked'];

/* ★ v2.5.0 扩展名语义澄清：
 *   .fcpc = 完整配置包（快捷方式 + 分组 + 图标 + 观感）
 *   .fcps = 主题方案（只存 THEME_KEYS 那份观感参数，v2.4.6 起叫 .fcpt）
 *   .fcpt = 真·主题包（manifest.json + theme.css + assets/，v2.5.0 起的新语义）
 * 旧的 .fcpt 是"方案快照"，新的 .fcpt 是"皮肤本体"，同名会让人装错，
 * 所以旧的那个改名 .fcps —— 语义上它就是"settings preset"。 */
/* 纯函数：从配置对象构造 .fcps 主题方案字节流 */
function buildThemeZip(cfg) {
  const scheme = {};
  THEME_KEYS.forEach((k) => { if (cfg[k] !== undefined) scheme[k] = cfg[k]; });
  const bag = {};
  const bgNote = ['未使用自定义背景图'];
  if (scheme.background && scheme.background.path && fs.existsSync(scheme.background.path)) {
    const key = 'assets/background' + (path.extname(scheme.background.path) || '.jpg');
    try {
      bag[key] = fs.readFileSync(scheme.background.path);
      scheme.background.path = key;
      bgNote[0] = '自定义背景图放在 assets/ 里（背景模糊 ' + (scheme.background.blur || 0) +
        'px、白色蒙版 ' + (scheme.background.mask || 0) + '%、缩放 ' + (scheme.background.scale || 100) + '%）';
    } catch (e) { scheme.background.enabled = false; scheme.background.path = ''; }
  }
  const THEME_NAMES = {
    glass: '玻璃', liquidglass: 'liquid glass', md3: 'Material You 3', fluent: 'Fluent', miuix: 'MIUIX',
    harmony: '鸿蒙', kitty: 'Hello Kitty', dog: '玉桂狗', kuromi: '库洛米',
    melody: '美乐蒂', sanrio: '三丽鸥',
    pochacco: '帕恰狗', purin: '布丁狗', NaiWa: '奶蛙', tianyi: '洛天依',
    ling: '乐正绫', miku: '初音未来', teto: '重音Teto', whale: 'DS鲸鱼娘'
  };
  const lines = [];
  lines.push('FClassPal 主题方案（.fcps）');
  lines.push('');
  lines.push('界面风格　' + (THEME_NAMES[scheme.theme] || scheme.theme));
  lines.push('明暗模式　' + (scheme.appearance === 'auto' ? '跟随系统' : (scheme.appearance === 'dark' ? '黑暗' : '明亮')));
  if (scheme.cornerRadius) lines.push('窗口圆角　' + scheme.cornerRadius + 'px');
  if (scheme.opacity !== undefined) lines.push('玻璃透明度　' + Math.round(scheme.opacity * 100) + '%');
  lines.push('毛玻璃底材　' + (scheme.background && scheme.background.enabled ? '自定义背景图' : '桌面壁纸（实时/静态跟随系统设置）'));
  if (scheme.background && scheme.background.enabled) lines.push(bgNote[0]);
  lines.push('图标外观　填充=' + (scheme.iconFit || 'contain') + '，边框=' + (scheme.iconBorder || 'auto') +
    '，形状=' + (scheme.iconShape || 'theme') + (scheme.iconRadius ? '，圆角=' + scheme.iconRadius + '%' : '') +
    (scheme.iconMono ? '，统一风格=开' : ''));
  lines.push('');
  lines.push('包内文件：manifest.json（包信息）、theme.json（方案参数，JSON 可直接读）、');
  lines.push('assets/（背景图，如有）、本说明。');
  lines.push('导入：设置面板「主题方案 → 管理」里导入，或直接导入 .fcps（只改观感，不动快捷方式）。');
  lines.push('');
  lines.push('★ 注意区分：本文件 .fcps 是「主题方案」（一组参数），不是「主题包」。');
  lines.push('  主题包是 .fcpt（内含 theme.css + 素材），要在「主题 → 导入主题包」里装。');
  const entries = [
    { name: 'manifest.json', data: JSON.stringify({ kind: 'fcps', app: 'FClassPal', version: 1, appVersion: app.getVersion(), theme: scheme.theme, exportedAt: new Date().toISOString() }, null, 2) },
    { name: 'theme.json', data: JSON.stringify(scheme, null, 2) }
  ];
  for (const k of Object.keys(bag)) entries.push({ name: k, data: bag[k] });
  entries.push({ name: 'README.txt', data: lines.join('\r\n') });
  return createZip(entries);
}

/* 纯函数：解包并把 .fcps 应用到本机配置（只改 THEME_KEYS） */
function applyThemeZip(buf) {
  const zip = readZip(buf);
  const byName = {};
  zip.forEach((e) => { byName[e.name] = e.data; });
  let manifest = {};
  try { manifest = JSON.parse(byName['manifest.json'].toString('utf8')); } catch (e) { }
  // 装错类型是最常见的手滑：给准确指路，别只说"格式不对"
  if (manifest.kind === 'fcpt') return { success: false, error: '这是主题包（.fcpt），请到「主题 → 导入主题包」里装' };
  if (manifest.kind === 'fcpc') return { success: false, error: '这是配置包（.fcpc），请在「配置备份」处导入' };
  if (manifest.kind && manifest.kind !== 'fcps') return { success: false, error: '这不是主题方案（是 ' + manifest.kind + '）' };
  if (!byName['theme.json']) return { success: false, error: '包里没有 theme.json，文件可能不完整' };
  const scheme = JSON.parse(byName['theme.json'].toString('utf8'));
  const cfg = loadConfig();
  THEME_KEYS.forEach((k) => { if (scheme[k] !== undefined) cfg[k] = scheme[k]; });
  if (cfg.background && /^assets\//.test(cfg.background.path || '')) {
    const data = byName[cfg.background.path];
    if (data) {
      const dest = path.join(CONFIG_DIR, 'imported-background-' + packStamp() + path.extname(cfg.background.path || '.jpg'));
      fs.writeFileSync(dest, data);
      cfg.background.path = dest;
    } else { cfg.background.enabled = false; cfg.background.path = ''; }
  }
  saveConfig(cfg);
  return { success: true, theme: cfg.theme };
}

ipcMain.handle('export-theme', async () => {
  try {
    const cfg = loadConfig();
    // v2.5.0：与配置包一致，导出走「选文件夹」
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择导出位置（主题方案会保存到你选的文件夹里）',
      buttonLabel: '导出到这里',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    const outPath = uniquePath(path.join(r.filePaths[0],
      'FClassPal-主题方案-' + (cfg.theme || 'glass') + '-' + packStamp() + '.fcps'));
    fs.writeFileSync(outPath, buildThemeZip(cfg));
    return { success: true, path: outPath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('import-theme', async () => {
  try {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '导入主题方案（.fcps）',
      filters: [{ name: 'FClassPal 主题方案', extensions: ['fcps'] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    return applyThemeZip(fs.readFileSync(r.filePaths[0]));
  } catch (e) {
    return { success: false, error: '导入失败：' + e.message };
  }
});

/* ==================== v2.7.0-beta2：配置/主题方案库（.fcpc / .fcps） ====================
 * 与「布局方案」同构的管理界面：保存当前为 / 应用 / 改名 / 复制 / 删除 / 导入 / 导出。
 * 方案文件落在 <userData>/packs/<fcpc|fcps>/，只读文件名白名单，杜绝路径穿越。 */
/* 方案库跟着配置目录走（探针自动落进 _rt/_sandbox/cfg，绝不污染真实用户目录） */
const PACK_ROOT = path.join(CONFIG_DIR, 'packs');
function packKind(kind) { return kind === 'fcpc' || kind === 'fcps' ? kind : null; }
function packDir(kind) { return path.join(PACK_ROOT, kind); }
function safePackName(name, ext) {
  let s = String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!s) s = (ext === 'fcps' ? '主题方案' : '配置方案') + '-' + packStamp();
  return s + '.' + ext;
}
function packFileIn(kind, id) {
  if (!/^[^\\/:*?"<>|\x00-\x1f]{1,80}\.(fcpc|fcps)$/.test(String(id || ''))) return null;
  if (path.extname(id).slice(1) !== kind) return null;
  const p = path.join(packDir(kind), id);
  return fs.existsSync(p) ? p : null;
}
function listPacks(kind) {
  const d = packDir(kind);
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  const ext = '.' + kind;
  return fs.readdirSync(d)
    .filter((n) => n.endsWith(ext) && !n.startsWith('.'))
    .map((n) => {
      let st = {};
      try { st = fs.statSync(path.join(d, n)); } catch (e) { /* 忽略 */ }
      return { id: n, name: path.basename(n, ext), size: Number(st.size) || 0, mtime: Number(st.mtimeMs) || 0 };
    })
    .sort((a, b) => b.mtime - a.mtime);
}
function uniquePackInDir(dir, fileName) {
  const p = path.join(dir, fileName);
  if (!fs.existsSync(p)) return { file: p, id: fileName };
  const ext = path.extname(fileName), base = path.basename(fileName, ext);
  for (let i = 2; i < 1000; i++) {
    const q = base + '-' + i + ext;
    if (!fs.existsSync(path.join(dir, q))) return { file: path.join(dir, q), id: q };
  }
  return { file: p, id: fileName };
}

ipcMain.handle('pack-list', (_e, kind) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  return { success: true, supported: true, kind: k, items: listPacks(k) };
});
ipcMain.handle('pack-save', (_e, kind, name) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  try {
    const d = packDir(k);
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    const dest = uniquePackInDir(d, safePackName(name, k));
    const buf = k === 'fcpc' ? buildConfigZip(loadConfig()).buf : buildThemeZip(loadConfig());
    fs.writeFileSync(dest.file, buf);
    return { success: true, id: dest.id, name: path.basename(dest.id, '.' + k), items: listPacks(k) };
  } catch (e) { return { success: false, error: e.message }; }
});
ipcMain.handle('pack-apply', (_e, kind, id) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  const p = packFileIn(k, id);
  if (!p) return { success: false, error: '找不到这个方案文件' };
  try {
    const buf = fs.readFileSync(p);
    return k === 'fcpc' ? applyConfigZip(buf) : applyThemeZip(buf);
  } catch (e) { return { success: false, error: '应用失败：' + e.message }; }
});
ipcMain.handle('pack-rename', (_e, kind, id, name) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  const p = packFileIn(k, id);
  if (!p) return { success: false, error: '找不到这个方案文件' };
  try {
    const dest = uniquePackInDir(packDir(k), safePackName(name, k));
    if (dest.id === id) return { success: true, id, items: listPacks(k) };
    fs.renameSync(p, dest.file);
    return { success: true, id: dest.id, name: path.basename(dest.id, '.' + k), items: listPacks(k) };
  } catch (e) { return { success: false, error: e.message }; }
});
ipcMain.handle('pack-delete', (_e, kind, id) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  const p = packFileIn(k, id);
  if (!p) return { success: false, error: '找不到这个方案文件' };
  try { fs.unlinkSync(p); return { success: true, items: listPacks(k) }; }
  catch (e) { return { success: false, error: e.message }; }
});
ipcMain.handle('pack-import', async (_e, kind) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  try {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '导入' + (k === 'fcpc' ? '配置方案（.fcpc）' : '主题方案（.fcps）'),
      filters: [{ name: k === 'fcpc' ? 'FClassPal 配置包' : 'FClassPal 主题方案', extensions: [k] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    const buf = fs.readFileSync(r.filePaths[0]);
    /* 先验包类型，别把错文件塞进方案库 */
    if (k === 'fcpc') {
      const z = readZip(buf), by = {};
      z.forEach((x) => { by[x.name] = x.data; });
      let mf = {}; try { mf = JSON.parse(by['manifest.json'].toString('utf8')); } catch (e) { }
      if ((mf.kind && mf.kind !== 'fcpc') || !by['config.json']) return { success: false, error: '这不是有效的配置包（.fcpc）' };
    } else {
      const z = readZip(buf), by = {};
      z.forEach((x) => { by[x.name] = x.data; });
      let mf = {}; try { mf = JSON.parse(by['manifest.json'].toString('utf8')); } catch (e) { }
      if ((mf.kind && mf.kind !== 'fcps') || !by['theme.json']) return { success: false, error: '这不是有效的主题方案（.fcps）' };
    }
    const d = packDir(k);
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    const base = safePackName(path.basename(r.filePaths[0], path.extname(r.filePaths[0])) || (k === 'fcpc' ? '配置方案' : '主题方案'), k);
    const dest = uniquePackInDir(d, base);
    fs.writeFileSync(dest.file, buf);
    return { success: true, id: dest.id, items: listPacks(k) };
  } catch (e) { return { success: false, error: '导入失败：' + e.message }; }
});
ipcMain.handle('pack-export', async (_e, kind, id) => {
  const k = packKind(kind);
  if (!k) return { success: false, error: '未知方案类型' };
  const p = packFileIn(k, id);
  if (!p) return { success: false, error: '找不到这个方案文件' };
  try {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择导出位置', buttonLabel: '导出到这里',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    const out = uniquePath(path.join(r.filePaths[0], id));
    fs.copyFileSync(p, out);
    return { success: true, path: out };
  } catch (e) { return { success: false, error: e.message }; }
});

/* ==================== 主题包管理（.fcpt，v2.5.0）====================
 * 本体的"皮肤"从此分两层：
 *   内置五套（glass/md3/fluent/miuix/harmony）编译在 renderer/style.css 里，不可删；
 *   主题包（.fcpt）落在 <配置目录>/themes/<id>/，由本模块负责装/删/排序/投喂 CSS。
 * 落盘与安全校验都在 themes.js，这里只做 IPC 编排 + 配置落盘。
 *
 * 随包附带的离线包在安装目录 themes/*.fcpt（app.asar 内，读得到）：
 * 用户升级上来的第一件事就是"我以前那套别没了"，所以 whenReady 里会
 * 自动把 config.theme 对应的离线包装上（见 autoInstallPreviousTheme）。 */
const BUNDLED_THEMES_DIR = path.join(app.getAppPath ? app.getAppPath() : __dirname, 'themes');

/** 渲染层要的全部主题信息：内置 + 已安装 + 随包离线库存 + 顺序 */
function themeInventory() {
  const cfg = loadConfig();
  const installed = themes.scanInstalled(CONFIG_DIR);
  const ok = installed.filter((t) => !t.broken);
  const order = themes.orderedIds(cfg.themeOrder, ok.map((t) => t.id));
  const byId = {};
  ok.forEach((t) => { byId[t.id] = t; });
  const cards = order.map((id) => {
    const b = themes.BUILTIN.filter((t) => t.id === id)[0];
    if (b) return Object.assign({}, b, { builtin: true, installed: true, removable: false, author: 'YU' });
    const t = byId[id];
    // 内置的不能删；主题包能删。宽高比 / 主色都在 cards 里，UI 不用再查表。
    const card = Object.assign({}, t, { builtin: false, installed: true, removable: true });
    // 预览图：manifest.preview 指向包内文件 → file:// URL 直接喂 <img>（渲染层是 file:// 页面）
    if (t.previewName) {
      const pv = path.join(t.dir, t.previewName);
      if (fs.existsSync(pv)) card.previewUrl = require('url').pathToFileURL(pv).href;
    }
    return card;
  });
  return {
    spec: themes.SPEC_VERSION,
    current: cfg.theme,
    order: order,
    themes: cards,
    broken: installed.filter((t) => t.broken).map((t) => ({ id: t.id, error: t.broken })),
    bundled: themes.listBundled(BUNDLED_THEMES_DIR, ok.map((t) => t.id)),
    themesDir: themes.themesDir(CONFIG_DIR),
    hasBundled: fs.existsSync(BUNDLED_THEMES_DIR)
  };
}

ipcMain.handle('themes-list', () => {
  try { return { success: true, data: themeInventory() }; }
  catch (e) { return { success: false, error: e.message }; }
});

/** 把已安装主题包的 CSS 交给渲染层（它注入一个 <style id="themePackCss">）。
 *  url("assets/x.png") 在这里统一改写成绝对 file:/// 路径 —— 渲染层是注入样式，
 *  相对路径会按 index.html 所在目录解析，改写成绝对路径才不会全变空白。 */
ipcMain.handle('themes-css', (event, onlyId) => {
  const out = {};
  try {
    const installed = themes.scanInstalled(CONFIG_DIR).filter((t) => !t.broken);
    for (const t of installed) {
      if (onlyId && t.id !== onlyId) continue;
      try { out[t.id] = themes.cssFor(t.dir, t.id); }
      catch (e) { out[t.id] = '/* 主题包 ' + t.id + ' 读取失败：' + e.message + ' */'; }
    }
    return { success: true, css: out };
  } catch (e) {
    return { success: false, error: e.message, css: out };
  }
});

/** 导入主题包：选文件 → 装 → 返回新清单（UI 直接刷新，不用再问一次） */
ipcMain.handle('themes-install', async () => {
  try {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '导入主题包（.fcpt）',
      filters: [{ name: 'FClassPal 主题包', extensions: ['fcpt'] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { success: false, canceled: true };
    const t = themes.installFromBuffer(CONFIG_DIR, fs.readFileSync(r.filePaths[0]));
    return { success: true, installed: { id: t.id, name: t.name, version: t.version }, data: themeInventory() };
  } catch (e) {
    return { success: false, error: (e && e.message) || '导入失败' };
  }
});

/** 一键安装随包附带的离线主题包（路径只能落在安装目录 themes/ 里，不许外面乱指） */
ipcMain.handle('themes-install-bundled', async (event, file) => {
  try {
    const root = path.resolve(BUNDLED_THEMES_DIR);
    const full = path.resolve(String(file || ''));
    if (!full.startsWith(root + path.sep) || !/\.fcpt$/i.test(full)) {
      return { success: false, error: '离线包路径不合法' };
    }
    if (!fs.existsSync(full)) return { success: false, error: '离线包不存在：' + path.basename(full) };
    const t = themes.installFromBuffer(CONFIG_DIR, fs.readFileSync(full));
    return { success: true, installed: { id: t.id, name: t.name, version: t.version }, data: themeInventory() };
  } catch (e) {
    return { success: false, error: (e && e.message) || '安装失败' };
  }
});

/** 删除主题包。删掉的正好是当前在用的 → 退回基线玻璃，不让窗口留在"没有皮肤"的状态 */
ipcMain.handle('themes-remove', async (event, id) => {
  try {
    const tid = String(id || '');
    themes.removeTheme(CONFIG_DIR, tid);
    const cfg = loadConfig();
    let theme = cfg.theme;
    if (theme === tid) { theme = 'glass'; cfg.theme = 'glass'; }
    cfg.themeOrder = (Array.isArray(cfg.themeOrder) ? cfg.themeOrder : []).filter((x) => x !== tid);
    saveConfig(cfg);
    return { success: true, theme, data: themeInventory() };
  } catch (e) {
    return { success: false, error: (e && e.message) || '删除失败' };
  }
});

/** 排序：只收 id 数组，未知 id 直接丢掉（防止渲染层被改后往配置里塞垃圾） */
ipcMain.handle('themes-reorder', async (event, ids) => {
  try {
    const cfg = loadConfig();
    const installed = themes.scanInstalled(CONFIG_DIR).filter((t) => !t.broken).map((t) => t.id);
    const known = themes.BUILTIN_IDS.concat(installed);
    const list = (Array.isArray(ids) ? ids : [])
      .map((x) => String(x)).filter((x, i, a) => known.indexOf(x) >= 0 && a.indexOf(x) === i);
    cfg.themeOrder = list;
    saveConfig(cfg);
    return { success: true, order: themes.orderedIds(list, installed) };
  } catch (e) {
    return { success: false, error: (e && e.message) || '排序失败' };
  }
});

/** 下载 GitHub 资产（跟 302 重定向），上限 32MB；失败抛错 */
function httpsDownload(url, redirects) {
  return new Promise((resolve, reject) => {
    if ((redirects || 0) > 5) return reject(new Error('重定向太多'));
    const req = https.get(url, { headers: { 'User-Agent': 'FClassPal' }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).href;
        httpsDownload(next, (redirects || 0) + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      let n = 0;
      res.on('data', (c) => {
        n += c.length;
        if (n > 32 * 1024 * 1024) { req.destroy(); return reject(new Error('资产超过 32MB')); }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('下载超时')); });
    req.on('error', reject);
  });
}

/** 版本比较：数字段比大小；同号时都带后缀逐段比（数字段按数值），裸版本 > 带后缀 */
function cmpPackVer(a, b) {
  const pa = String(a || '').split('.'), pb = String(b || '').split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) { const d = Number(x) - Number(y); if (d) return d; continue; }
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** 主题包检查更新（v2.6.9）：manifest.repo 的 GitHub 最新 release 里找
 * <id>.fcpt，下载后用包内 manifest 的 version 跟已装的比，真有新版才装。
 * repo 只认 owner/repo 形态，防 SSRF；比对源用包内版本，跟 release tag 无关。 */
ipcMain.handle('themes-check-update', async (_e, id) => {
  const tid = String(id || '');
  try {
    const installed = themes.scanInstalled(CONFIG_DIR).filter((t) => t.id === tid && !t.broken)[0];
    if (!installed) return { success: false, error: '这个主题包没有安装' };
    /* 旧装的包 manifest 里没有 repo 字段（v2.6.8-beta2 之前装的）——
     * 兜底到官方主题仓库，否则这批包永远没有「检查更新」可点。 */
    const repo = String(installed.repo || '').trim() || 'fangyugit/FClassPal-theme';
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      return { success: false, error: '这个包没带更新地址（manifest.repo 为空）' };
    }
    const rel = await githubApi('/repos/' + repo + '/releases?per_page=10');
    if (!Array.isArray(rel) || !rel.length) return { success: false, error: '仓库里没有 release' };
    const assetName = tid + '.fcpt';
    let asset = null, relUsed = null;
    for (const r of rel) {                        // draft 不收，按发布时间新→旧找
      if (!r || r.draft) continue;
      asset = (r.assets || []).filter((a) => a && a.name === assetName)[0];
      if (asset) { relUsed = r; break; }
    }
    if (!asset || !asset.browser_download_url) {
      return { success: false, error: '最新 release 里没有 ' + assetName };
    }
    const buf = await httpsDownload(asset.browser_download_url);
    const zip = readZip(buf);
    const byName = {};
    zip.forEach((en) => { byName[en.name] = en.data; });
    let remote = {};
    try { remote = JSON.parse(byName['manifest.json'].toString('utf8')); } catch (e) { }
    const rv = String(remote.version || '').trim() || '1.0.0';
    const cmp = cmpPackVer(rv, installed.version || '1.0.0');
    if (cmp <= 0) {
      return { success: true, updated: false, version: installed.version || '1.0.0', remoteVersion: rv };
    }
    const t = themes.installFromBuffer(CONFIG_DIR, buf);
    return {
      success: true, updated: true, version: t.version || rv, remoteVersion: rv,
      release: String((relUsed && relUsed.tag_name) || ''), data: themeInventory()
    };
  } catch (e) {
    return { success: false, error: friendlyNetError(e) };
  }
});

/** 主题包批量检查更新（v2.6.8f：启动后自动检测 + 提醒，只比时间戳不下载包）。
 * 轻量设计：同一 repo 的 release 列表只拉一次（18 套包都出自官方仓库）；
 * 「有没有新版」用远端资产的 updated_at 对比本地 manifest.json 的安装 mtime，
 * 不用把每个 .fcpt 下载下来解 manifest —— 启动路径上不能背 18 次 MB 级下载。 */
ipcMain.handle('themes-check-updates', async () => {
  try {
    const packs = themes.scanInstalled(CONFIG_DIR).filter((t) => !t.broken && t.id);
    const relCache = {};
    const updates = [];
    for (const t of packs) {
      const repo = String(t.repo || '').trim() || 'fangyugit/FClassPal-theme';
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) continue;
      try {
        if (!relCache[repo]) relCache[repo] = await githubApi('/repos/' + repo + '/releases?per_page=10');
        const rel = relCache[repo];
        if (!Array.isArray(rel)) continue;
        const assetName = t.id + '.fcpt';
        for (const r of rel) {                    // draft 不收，按发布时间新→旧找
          if (!r || r.draft) continue;
          const a = (r.assets || []).filter((x) => x && x.name === assetName)[0];
          if (!a) continue;
          const mfPath = path.join(themes.themesDir(CONFIG_DIR), t.id, 'manifest.json');
          const localMs = fs.existsSync(mfPath) ? fs.statSync(mfPath).mtimeMs : 0;
          const remoteTs = Date.parse(a.updated_at || '');
          if (remoteTs > localMs) {
            updates.push({ id: t.id, name: t.name, version: t.version || '', tag: String(r.tag_name || '') });
          }
          break;
        }
      } catch (e) { /* 单个仓库失败不影响其余包 */ }
    }
    return { success: true, updates };
  } catch (e) {
    return { success: false, error: friendlyNetError(e) };
  }
});

ipcMain.handle('themes-open-folder', async () => {  try {
    const dir = themes.themesDir(CONFIG_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    return { success: !err, error: err || '' };
  } catch (e) { return { success: false, error: e.message }; }
});

/** 从随包离线包装上一套主题包（app 内 themes/<id>.fcpt）。装成功返回 true。
 *  两个调用点：升级兜底 autoInstallPreviousTheme()，以及 v2.5.2 的
 *  milk → NaiWa id 迁移（迁移必须先有包再改指向，否则用户会掉回玻璃底）。 */
function installBundledPack(id) {
  try {
    const file = path.join(BUNDLED_THEMES_DIR, id + '.fcpt');
    if (!fs.existsSync(file)) return false;
    const t = themes.installFromBuffer(CONFIG_DIR, fs.readFileSync(file));
    console.log('[themes] 已从随包离线包装上主题：' + t.id + '（' + t.name + '）');
    return true;
  } catch (e) {
    console.error('[themes] 安装随包主题 ' + id + ' 失败：', e && e.message);
    return false;
  }
}

/** 升级兜底：配置里记的主题已经不在本体里了（v2.5.0 把角色主题拆包），
 *  就从随包离线包把它装回来。用户不会一觉醒来发现变成基线紫。
 *  找不到对应离线包（比如用户自己装的第三方包、又把目录删了）才退回玻璃。 */
function autoInstallPreviousTheme() {
  try {
    const cfg = loadConfig();
    const id = String(cfg.theme || '');
    if (!id || themes.BUILTIN_IDS.indexOf(id) >= 0) return;
    if (fs.existsSync(path.join(themes.themesDir(CONFIG_DIR), id))) return;
    if (installBundledPack(id)) return;
    console.log('[themes] 找不到主题包 ' + id + '，退回基线玻璃');
    cfg.theme = 'glass';
    saveConfig(cfg);
  } catch (e) {
    console.error('[themes] 自动安装随包主题失败：', e && e.message);
  }
}

/* ---------- 检测更新（v2.5.0，关于界面）----------
 * 链路是两级：先直连（网络正常一次就成），失败再走
 * 「DoH over IP 解析出真实 IP → 手工 SNI 连过去」。超时给短，别让按钮转圈太久。
 *
 * ★ 历史（2026-10 排障结论，留着是为了下次别再踩）：
 *   本机 hosts 被加速器（Steam++ / Watt Toolkit）留下 27 条 `127.0.0.1 <github域名>`，
 *   条目在工具退出后仍然生效 —— 直连 https.get('api.github.com') 100% 拿到
 *   ECONNREFUSED 127.0.0.1:443，这就是当初"检测更新用不了"的根因。
 *   2026-10-13 已用 _rt/_fixhosts.py 清掉（字节级备份在 _rt/_recover/），直连已恢复。
 *   以后若又出现同样的 ECONNREFUSED 127.0.0.1，先查 hosts 再看这里。
 *
 * 版本比较只认纯 x.y.z 形态的 tag：用户把历史 release 改名成 "4.9.9-Pre" 这类
 * 带后缀的预发布标记，不能被当成"有新版"（4.9.9 > 2.5.0 会把用户吓一跳）。 */
const GITHUB_API_HOST = 'api.github.com';
const GITHUB_REPO = 'fangyugit/FClassPal';
/* ★ 各家的 JSON 查询路径不统一，必须逐个写对（2026-10-13 实测）：
 *   阿里 AliDNS：/resolve?name=…&type=A        —— 用 /dns-query?name= 会 400
 *                                                  "no 'dns' query parameter found"
 *                                                  （该端点只认 RFC8484 的二进制 dns=）
 *   腾讯 DNSPod：/dns-query?name=…&type=A
 *   Cloudflare / Google：/dns-query?name=…&type=A
 * 顺序 = 优先级，国内两家放前面（实测可达），境外两家放最后兜底。
 * 每个 provider 只填 ip 会退回 /dns-query?name=，兼容老写法。 */
const DOH_PROVIDERS = [
  { ip: '223.5.5.5', servername: 'dns.alidns.com', path: '/resolve?name=%s&type=A' },
  { ip: '223.6.6.6', servername: 'dns.alidns.com', path: '/resolve?name=%s&type=A' },  // 阿里备用 IP
  { ip: '1.12.12.12', servername: 'doh.pub', path: '/dns-query?name=%s&type=A' },       // 腾讯 DNSPod
  { ip: '120.53.53.53', servername: 'doh.pub', path: '/dns-query?name=%s&type=A' },     // 腾讯备用 IP
  { ip: '1.1.1.1', servername: 'cloudflare-dns.com', path: '/dns-query?name=%s&type=A' },
  { ip: '8.8.8.8', servername: 'dns.google', path: '/dns-query?name=%s&type=A' }
];

function httpsJson(hostHeader, pathname, ip, servername, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: ip || hostHeader,
      port: 443,
      method: 'GET',
      path: pathname,
      servername: servername || undefined,
      headers: {
        Host: hostHeader,
        'User-Agent': 'FClassPal/' + app.getVersion(),
        'Accept': 'application/vnd.github+json'
      },
      timeout: timeoutMs
    }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { d += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error('GitHub 返回 ' + res.statusCode)); return; }
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回内容不是 JSON')); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('连接超时')); });
    req.on('error', reject);
    req.end();
  });
}

/** DoH over IP：拿不到系统 DNS 时的唯一出路（走各家 JSON 接口，纯 A 记录够用） */
function dohResolve(host) {
  return new Promise((resolve, reject) => {
    let idx = 0;
    const next = () => {
      if (idx >= DOH_PROVIDERS.length) {
        reject(new Error('DoH 解析失败（' + DOH_PROVIDERS.length + ' 个解析器都没通）'));
        return;
      }
      const p = DOH_PROVIDERS[idx++];
      const tpl = p.path || '/dns-query?name=%s&type=A';
      const req = https.request({
        host: p.ip, port: 443, method: 'GET',
        path: tpl.replace('%s', encodeURIComponent(host)),
        servername: p.servername,
        headers: { Host: p.servername, Accept: 'application/dns-json' },
        timeout: 5000
      }, (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { d += c; });
        res.on('end', () => {
          /* 状态码要查：阿里对错的路径回 400 + 一行纯文本，JSON.parse 会静默失败，
           * 结果就是"三路全挂"却看不出哪一步错了（这就是曾经的真 bug）。 */
          if (res.statusCode !== 200) {
            console.warn('[doh] ' + p.servername + ' 返回 ' + res.statusCode + '：' + d.trim().slice(0, 80));
            next();
            return;
          }
          try {
            const j = JSON.parse(d);
            const hit = (j.Answer || []).filter((a) => a.type === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(a.data))[0];
            if (hit) resolve(hit.data); else next();
          } catch (e) { next(); }
        });
      });
      req.on('timeout', () => { req.destroy(); next(); });
      req.on('error', () => { next(); });
      req.end();
    };
    next();
  });
}

function friendlyNetError(e) {
  const m = String((e && e.message) || e || '');
  if (/ECONNREFUSED/.test(m)) return '网络被本机拦截（GitHub 域名被解析到 127.0.0.1），直连兜底也没通';
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return '域名解析不了（这台机器的 DNS 不通）';
  if (/超时|ETIMEDOUT|ESOCKETTIMEDOUT/.test(m)) return '连接超时，检查网络或代理后重试';
  if (/403/.test(m)) return 'GitHub 拒绝了请求（可能是访问频率限制），过一会儿再试';
  if (/404/.test(m)) return '仓库或发布页找不到（404）';
  return m || '网络不可达';
}

async function githubApi(pathname) {
  try {
    return await httpsJson(GITHUB_API_HOST, pathname, null, null, 5000);
  } catch (e) {
    const m = String((e && e.message) || '');
    if (!/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|超时|ECONNRESET|socket hang up/.test(m)) throw e;
    const ip = await dohResolve(GITHUB_API_HOST);
    return await httpsJson(GITHUB_API_HOST, pathname, ip, GITHUB_API_HOST, 9000);
  }
}

function updateAsset(release) {
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  return assets.find((a) => a && /^FClassPal-.*\.exe$/i.test(String(a.name || '')) &&
    /\.exe$/i.test(String(a.browser_download_url || ''))) || null;
}

/* v2.6.9-fix2：版本解析/比较提到模块级，check-update 与 update-download 共用。
 * ★ -fixN 是「修订号」不是 semver 预发布：2.6.9 < 2.6.9-fix1 < 2.6.9-fix2。
 *   fix1 那版把它当预发布，stable 通道整个过滤掉 + cmpVer 判裸版更新，
 *   于是装着 fix1 的用户被提示「更新到 2.6.9」（看着像 2.6.9 比 fix1 新）。
 * ★ 旧客户端只认纯数字 tag，看不到 -fixN。为了让旧版也能检测到本次修复，
 *   另发了四段数字载体 tag「v2.6.9.2」（与 fix2 同一份包）。这里把四段数字的
 *   末段映射为 fix 号，使 2.6.9.2 ≡ 2.6.9-fix2，避免 fix2 用户被重复提示更新。 */
function fcpParseVer(tag, channel) {
  const raw = String(tag || '').replace(/^v/i, '').trim();
  const m = /^(\d+(?:\.\d+){1,3})(?:-([0-9A-Za-z.-]+))?$/.exec(raw);
  if (!m) return null;                       // 认不出的 tag 一律不算
  let core = m[1];
  if (core === '4.9.9') return null;         // 用户历史手改的假版本，拉黑
  let pre = m[2] || '';
  let fix = 0;
  const parts = core.split('.');
  if (parts.length === 4) { fix = parseInt(parts.pop(), 10) || 0; core = parts.join('.'); } // 四段数字末段=fix
  const fm = /^fix(\d+)$/i.exec(pre);
  if (fm) { fix = parseInt(fm[1], 10) || 0; pre = ''; }  // -fixN 归为修订号
  if (pre && channel !== 'pre') return null; // 真预发布（beta 等）只在 pre 通道参与
  return { core, pre, fix, num: core.split('.').map((x) => parseInt(x, 10) || 0) };
}
/* a 比 b 新 → 正数；同版本 → 0 */
function fcpCmpVer(a, b) {
  for (let i = 0; i < 4; i++) {
    const d = (a.num[i] || 0) - (b.num[i] || 0);
    if (d) return d;
  }
  const fd = (a.fix || 0) - (b.fix || 0);   // fix2 > fix1 > 裸版(fix0)
  if (fd) return fd;
  if (a.pre === b.pre) return 0;
  if (!a.pre) return 1;                     // 裸版比同号预发布新
  if (!b.pre) return -1;
  const as = a.pre.split('.'), bs = b.pre.split('.');
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const x = as[i], y = bs[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) { const d = Number(x) - Number(y); if (d) return d; continue; }
    if (xn !== yn) return xn ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
function fcpVerLabel(v) {
  return v.core + (v.fix ? '-fix' + v.fix : (v.pre ? '-' + v.pre : ''));
}

ipcMain.handle('check-update', async (_e, opts) => {
  const current = app.getVersion();
  /* v2.6.2：调试模式允许自定义更新服务器（自建镜像 / 内网 GitHub API 代理）。
   * 只接受 http(s) 形如 https://host[/prefix] 的地址，主机名 + 前缀都从 URL 里取，
   * 这样 "https://ghproxy.example.com/api/v3" 这种也能用。 */
  let host = GITHUB_API_HOST, prefix = '';
  const raw = opts && typeof opts.apiBase === 'string' ? opts.apiBase.trim() : '';
  if (raw) {
    try {
      const u = new URL(raw);
      if (!/^https?:$/.test(u.protocol)) throw new Error('协议必须是 http/https');
      host = u.host;
      prefix = u.pathname.replace(/\/+$/, '');
    } catch (err) {
      return { success: false, error: '更新服务器地址无效：' + (err && err.message || err) };
    }
  }
  const repoPath = prefix + '/repos/' + GITHUB_REPO + '/releases';
  /* 默认服务器走 githubApi：它带 DoH over IP 的兜底（本机 hosts 把 github
   * 钉到 127.0.0.1 时只有这条路能通）。自定义服务器没有这个兜底，直接打。 */
  const call = (pathname) => (raw
    ? httpsJson(host, pathname, null, null, 6000)
    : githubApi(pathname));
  try {
    let list;
    try {
      list = await call(repoPath + '?per_page=30');
    } catch (e) {
      list = [await call(repoPath + '/latest')];
    }
    if (!Array.isArray(list)) list = [list];
    /* v2.6.9-fix2：通道与版本比较统一走模块级 fcpParseVer / fcpCmpVer。
     * stable 通道放行 -fixN 修订号（2.6.9-fix2 > fix1 > 2.6.9），
     * 只过滤 beta 这类真预发布；4.9.9 假版本继续拉黑。 */
    const channel = opts && opts.channel === 'pre' ? 'pre' : 'stable';
    const parse = (tag) => fcpParseVer(tag, channel);
    const cmpVer = fcpCmpVer;
    const cand = list
      .filter((r) => r && !r.draft)
      .filter((r) => channel === 'pre' || !r.prerelease)
      .map((r) => ({ r, v: parse(r.tag_name) }))
      .filter((x) => x.v);
    if (!cand.length) {
      return {
        success: false,
        error: channel === 'pre' ? '发布页里没有可比较的版本' : '发布页里没有可比较的正式版本'
      };
    }
    cand.sort((a, b) => cmpVer(b.v, a.v));
    const best = cand[0];
    const cur = parse(current) || { core: current, pre: '', num: [0, 0, 0] };
    const update = cmpVer(best.v, cur) > 0;
    /* v2.6.2：把更新日志与落地页一起带回去 —— 渲染层要用它做更新弹窗 */
    const asset = updateAsset(best.r);
    return {
      success: true, update, latest: fcpVerLabel(best.v), current, channel,
      latestTag: String(best.r.tag_name || ''),
      prerelease: !!best.r.prerelease,
      body: String(best.r.body || ''),
      url: String(best.r.html_url || ''),
      publishedAt: String(best.r.published_at || ''),
      /* v2.6.9-fix1：只取 Windows 便携包；旧版拿不到这些字段也不影响检测。
       * digest 由 GitHub 返回，下载后必须逐字节校验，不能“下完就装”。 */
      asset,
      downloadSize: asset ? Number(asset.size) || 0 : 0
    };
  } catch (e) {
    return { success: false, error: friendlyNetError(e) };
  }
});

/* ---------- 应用内下载与安装（v2.6.9-fix1） ----------
 * 下载只允许 GitHub release 资产域，最多 5 次重定向；每 250ms 回传一次进度。
 * 安装包仅保存在内存 token 对应的本次会话中，渲染层不能指定任意路径。
 * 便携版采用「退出 → 校验 → 备份 → 原子替换 → 重启」，失败自动回滚并保留日志。 */
let updateDownload = null;
let updateDownloadSeq = 0;

/* v2.7.0-beta3：更新包默认下载到「原来 exe 所在的位置」。
 * 便携版运行时 process.execPath 是临时解包目录，PORTABLE_EXECUTABLE_DIR
 * 才是用户双击的那个 exe 所在目录（electron-builder portable 注入）。 */
function defaultUpdateDir() {
  const portableDir = String(process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
  if (portableDir && fs.existsSync(portableDir)) return portableDir;
  try { return path.dirname(app.getPath('exe')); } catch (e) { return path.dirname(process.execPath); }
}
function updateDir() {
  /* 调试模式可改更新包下载位置，留空 = 当前 exe 所在目录 */
  let custom = '';
  try { custom = String(loadConfig().updateDir || '').trim(); } catch (e) { /* 忽略 */ }
  const dir = custom || defaultUpdateDir();
  try { fs.mkdirSync(dir, { recursive: true }); return dir; }
  catch (e) {
    const fallback = path.join(os.tmpdir(), 'FClassPal-updates');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

function downloadToFile(url, dest, onProgress, redirects) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('下载地址无效')); return; }
    /* v2.7.0-beta2：GitHub 资产重定向会在 github.com / *.githubusercontent.com 之间跳转 */
    if (u.protocol !== 'https:' || !/^(github\.com|([a-z0-9-]+\.)*githubusercontent\.com)$/i.test(u.hostname)) {
      reject(new Error('下载地址不在 GitHub 资产域内')); return;
    }
    let settled = false;
    const done = (err) => { if (!settled) { settled = true; err ? reject(err) : resolve(); } };
    const attempt = (ip) => {
      const request = https.get({
        host: ip || u.hostname,
        port: 443,
        path: u.pathname + u.search,
        servername: ip ? u.hostname : undefined,
        headers: { Host: u.hostname, 'User-Agent': 'FClassPal/' + app.getVersion() },
        timeout: 20000
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if ((redirects || 0) >= 5) { done(new Error('下载重定向次数过多')); return; }
          downloadToFile(new URL(res.headers.location, u).href, dest, onProgress, (redirects || 0) + 1)
            .then(() => done(), (e) => done(e));
          return;
        }
        if (res.statusCode !== 200) { res.resume(); done(new Error('下载失败：HTTP ' + res.statusCode)); return; }
        const total = Number(res.headers['content-length']) || 0;
        let received = 0, lastSent = 0;
        const out = fs.createWriteStream(dest);
        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (onProgress && now - lastSent >= 250) {
            lastSent = now;
            onProgress({ received, total, percent: total ? Math.min(100, Math.floor(received * 100 / total)) : 0 });
          }
        });
        res.on('error', (e) => { out.destroy(); done(e); });
        out.on('error', (e) => { res.destroy(); done(e); });
        out.on('finish', () => done());
        res.pipe(out);
      });
      request.on('timeout', () => request.destroy(new Error('下载超时')));
      /* ★ 与 githubApi 一样加 DoH over IP 兜底：本机 hosts 把 github 域名钉到
       * 127.0.0.1 时，API 能通但下载直连必 ECONNREFUSED，这就是"应用内更新用不了"的主因。 */
      request.on('error', (e) => {
        const m = String((e && e.message) || '');
        if (!ip && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|socket hang up/i.test(m)) {
          dohResolve(u.hostname).then((resolved) => attempt(resolved), () => done(friendlyNetError(e)));
        } else done(e);
      });
    };
    attempt(null);
  });
}

ipcMain.handle('update-download', async (e, opts) => {
  if (updateDownload && updateDownload.running) {
    return { success: false, error: '已有更新正在下载，请等待完成' };
  }
  if (updateDownload && updateDownload.reserving) {
    return { success: false, error: '正在获取更新信息，请稍候' };
  }
  const token = String(++updateDownloadSeq);
  const temp = path.join(updateDir(), 'FClassPal-' + token + '.exe');
  updateDownload = { token, running: true, reserving: true };
  try {
    const channel = opts && opts.channel === 'pre' ? 'pre' : 'stable';
    let downloadUrl = opts && typeof opts.assetUrl === 'string' ? opts.assetUrl.trim() : '';
    let expected = String((opts && opts.digest) || '').replace(/^sha256:/i, '').toLowerCase();
    let assetName = downloadUrl ? path.basename(new URL(downloadUrl).pathname) : '';
    /* v2.7.0-beta2：弹窗已选定具体 release，直接下它，避免二次拉列表选错版本；
     * 没传 assetUrl 时仍按版本号选最高（与 check-update 同一套规则）。 */
    if (!downloadUrl) {
      const raw = opts && typeof opts.apiBase === 'string' ? opts.apiBase.trim() : '';
      let r;
      if (raw) {
        const base = new URL(raw);
        if (!/^https?:$/.test(base.protocol)) throw new Error('更新服务器地址无效');
        r = await httpsJson(base.host, base.pathname.replace(/\/+$/, '') +
          '/repos/' + GITHUB_REPO + '/releases?per_page=30', null, null, 9000);
      } else {
        r = await githubApi('/repos/' + GITHUB_REPO + '/releases?per_page=30');
      }
      const list = Array.isArray(r) ? r : [r];
      const cand = list
        .filter((x) => x && !x.draft)
        .filter((x) => channel === 'pre' || !x.prerelease)
        .map((x) => ({ r: x, v: fcpParseVer(x.tag_name, channel) }))
        .filter((x) => x.v);
      cand.sort((a, b) => fcpCmpVer(b.v, a.v));
      const latest = cand.length ? cand[0].r : null;
      const asset = updateAsset(latest);
      if (!latest || !asset || !asset.browser_download_url) return { success: false, error: '最新 release 没有 Windows 安装包' };
      downloadUrl = asset.browser_download_url;
      assetName = asset.name;
      expected = String(asset.digest || '').replace(/^sha256:/i, '').toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(expected)) {
        const bodyHash = /SHA-256[:：\s]+([a-f0-9]{64})/i.exec(String(latest.body || ''));
        if (bodyHash) expected = bodyHash[1].toLowerCase();
      }
    }
    updateDownload = { token, running: true, reserving: false, file: temp, name: assetName, url: downloadUrl };
    const sender = e.sender;
    await downloadToFile(downloadUrl, temp, (p) => {
      if (!sender.isDestroyed()) sender.send('update-progress', Object.assign({ token }, p));
    });
    const hash = crypto.createHash('sha256').update(fs.readFileSync(temp)).digest('hex');
    /* 有校验值才强制比对；部分旧 release 资产没有 digest，不能因此卡死应用内更新。 */
    if (/^[a-f0-9]{64}$/.test(expected) && hash !== expected) {
      throw new Error('下载文件校验失败（SHA-256 不匹配），已取消安装');
    }
    updateDownload = { token, running: false, file: temp, name: assetName, sha256: hash };
    return { success: true, token, name: assetName, sha256: hash, path: temp, verified: /^[a-f0-9]{64}$/.test(expected) };
  } catch (err) {
    try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch (_) { /* 保留异常现场 */ }
    updateDownload = null;
    return { success: false, error: friendlyNetError(err) };
  }
});

function psLiteral(value) { return "'" + String(value).replace(/'/g, "''") + "'"; }

ipcMain.handle('update-install', async () => {
  const d = updateDownload;
  if (!d || d.running || !d.token || !d.file) {
    return { success: false, error: '没有已校验的更新包，请先下载' };
  }
  if (!app.isPackaged || process.platform !== 'win32') {
    return { success: false, error: '当前运行环境不支持自动安装，请手动运行下载的安装包' };
  }
  try {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(d.file)).digest('hex');
    if (hash !== d.sha256) throw new Error('安装包已被修改，请重新下载');
    /* 便携版替换用户原本那份 exe（而非临时解包副本） */
    const target = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim() || process.execPath;
    const backup = target + '.old';
    const log = path.join(path.dirname(d.file), 'FClassPal-update.log');
    const script = [
      '$ErrorActionPreference = "Stop"',
      'Start-Sleep -Milliseconds 500',
      '$p = Get-Process -Id ' + process.pid + ' -ErrorAction SilentlyContinue',
      'if ($p) { $p.WaitForExit() }',
      'try {',
      '  $h = (Get-FileHash -LiteralPath ' + psLiteral(d.file) + ' -Algorithm SHA256).Hash.ToLowerInvariant()',
      '  if ($h -ne ' + psLiteral(d.sha256) + ') { throw "SHA256 mismatch" }',
      '  if (Test-Path -LiteralPath ' + psLiteral(backup) + ') { Remove-Item -LiteralPath ' + psLiteral(backup) + ' -Force }',
      '  Copy-Item -LiteralPath ' + psLiteral(target) + ' -Destination ' + psLiteral(backup) + ' -Force',
      '  Copy-Item -LiteralPath ' + psLiteral(d.file) + ' -Destination ' + psLiteral(target) + ' -Force',
      '  Start-Process -FilePath ' + psLiteral(target),
      '  Remove-Item -LiteralPath ' + psLiteral(d.file) + ' -Force',
      '} catch {',
      '  $_ | Out-File -LiteralPath ' + psLiteral(log) + ' -Encoding utf8',
      '  if (Test-Path -LiteralPath ' + psLiteral(backup) + ') { Copy-Item -LiteralPath ' + psLiteral(backup) + ' -Destination ' + psLiteral(target) + ' -Force }',
      '}'
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    updateDownload = null;
    /* 安装脚本会等待本进程退出后再替换，因此这里必须主动退出，不能等用户再点托盘退出。
     * 留 400ms 让 IPC 成功响应先回到渲染层。 */
    setTimeout(() => { app.isQuitting = true; app.quit(); }, 400);
    return { success: true, restarting: true };
  } catch (err) {
    return { success: false, error: String(err && err.message || err) };
  }
});

ipcMain.handle('update-open-download', async () => {
  if (!updateDownload || !updateDownload.file || !fs.existsSync(updateDownload.file)) {
    return { success: false, error: '没有可打开的下载文件' };
  }
  await shell.showItemInFolder(updateDownload.file);
  return { success: true };
});

/* ---------- F12 开发者工具（v2.6.9）----------
 * 只在「关于 → 长按版本号」解锁的调试模式里生效（渲染层已挡一层，
 * 主进程再核一次 config.debugMode，两条都得开才放行）。 */
ipcMain.handle('toggle-devtools', async () => {
  try {
    if (!loadConfig().debugMode) return { success: false, error: '调试模式未开启' };
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.toggleDevTools();
    return { success: true };
  } catch (e) { return { success: false, error: String(e && e.message || e) }; }
});

/* ---------- 调试台：打开配置目录（v2.6.2） ----------
 * 只开 <配置目录>，不开它的父目录，也不接受任何外部传入的路径。 */
ipcMain.handle('open-config-dir', async () => {
  try {
    if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
    await shell.openPath(CONFIG_DIR);
    return { success: true };
  } catch (e) {
    return { success: false, error: String(e && e.message || e) };
  }
});

/* ---------- 恢复出厂（v2.5.0，连点版本号 20 次触发）----------
 * 清掉整个 ~/.desktop-widget（config.json + icons/ + 导入的背景），然后重启。
 * 前置的两道确认弹窗在渲染层；这里只管删和重启。 */
ipcMain.handle('factory-reset', async () => {
  try {
    if (fs.existsSync(CONFIG_DIR)) fs.rmSync(CONFIG_DIR, { recursive: true, force: true });
    app.relaunch({ args: process.argv.slice(1).filter((a) => !a.startsWith('--')) });
    app.exit(0);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('close-drive-occupants', async (event, occ) => {
  const list = Array.isArray(occ) ? occ : [];
  const hwnds = list.filter((o) => o.kind === 'window').map((o) => parseInt(o.id, 10)).filter((n) => n > 0);
  const pids = list.filter((o) => o.kind === 'process').map((o) => parseInt(o.id, 10)).filter((n) => n > 0);
  if (!hwnds.length && !pids.length) return { success: true, closed: 0 };
  const ps = ['-NoProfile', '-NonInteractive', '-Command',
    buildCloseOccupantsScript(hwnds, pids)];
  return new Promise((resolve) => {
    execFile('powershell.exe', ps, { windowsHide: true, timeout: 15000 },
      (err, stdout) => {
        const m = /CLOSED\s+(\d+)/.exec(String(stdout || ''));
        resolve({ success: !err, closed: m ? parseInt(m[1], 10) : 0, error: err ? String(err.message).slice(0, 120) : '' });
      });
  });
});

ipcMain.handle('eject-drive', async (event, letter) => {
  const l = String(letter || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!/^[A-Z]$/.test(l)) return { success: false, error: '盘符无效' };
  const driveRoot = l + ':\\';

  const run = (cmd, args, timeout) => new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout },
      (err, stdout, stderr) => resolve({
        err, stdout: String(stdout || ''), stderr: String(stderr || '')
      }));
  });

  const driveExists = () => { try { return fs.existsSync(driveRoot); } catch (e) { return false; } };
  if (!driveExists()) return { success: true };   // 已经不在了，直接算成功

  const waitGone = async (ms) => {
    for (let t = 0; t < ms; t += 250) {
      if (!driveExists()) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return !driveExists();
  };

  let lastError = '';
  let needAdmin = false;      // 明确的"权限不足"信号
  const detail = [];          // 每层真实输出，失败时一并返回，便于定位

  /* 认定"这是权限问题"：输出里出现 Access is denied / 拒绝访问 / 0x80070005 */
  const flagAdmin = (text) => {
    if (text && /Access is denied|拒绝访问|Access Denied|0x80070005|UnauthorizedAccess/i.test(text)) {
      needAdmin = true;
    }
  };
  const PS_HEAD = ['-NoProfile', '-NonInteractive', '-Command'];

  const done = () => {
    sendUsbDrives(normalizeDrives(lastDrives.filter((d) => d.letter !== l)));
    return { success: true };
  };

  /* --- v2.7.0-beta4：五层合并进一次 PowerShell 进程（buildQuickEjectScript）---
   * 上面那套"每层各起一个 powershell"的老链路（顺序/码表/提示语都保留在这里的
   * 解析逻辑里）已经收进单个脚本，省掉的正是每次冷启动 + Add-Type 编译的几秒。
   * 哪一层成功脚本里就 exit，这里只看输出：DONE <层名> → 成功；DONE NONE → 按
   * CM= / VOL= 两行还原错误原因与 needAdmin（占用方快查只在明确被占用时才起）。 */
  const rq = await run('powershell.exe', PS_HEAD.concat(buildQuickEjectScript(l)), 45000);
  const qout = String(rq.stdout || '');
  const qlines = qout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  qlines.forEach((ln) => { if (/^(CM|VOL|SHELL|WMI|MOUNTVOL)=/.test(ln)) detail.push(ln); });
  const doneLine = qlines.filter((ln) => /^DONE\s/.test(ln)).pop() || '';
  const doneLayer = doneLine.replace(/^DONE\s+/, '');
  if (doneLayer && doneLayer !== 'NONE') return done();

  const cmLine = (qlines.filter((ln) => ln.indexOf('CM=') === 0)[0] || '').slice(3).trim();
  const volLine = (qlines.filter((ln) => ln.indexOf('VOL=') === 0)[0] || '').slice(4).trim();
  let occupiedBusy = false;
  if (cmLine.indexOf('OK') === 0) {
    lastError = '系统已接受弹出请求，但盘符没有消失（多半有程序还占着它）';
  } else if (cmLine.indexOf('VETO') === 0) {
    const p = cmLine.slice(5).split('|');
    const vt = parseInt(p[0], 10) || 0;
    const rc = parseInt(p[2], 10) || 0;
    lastError = VETO_HINTS[vt] || ('设备被占用，无法弹出（原因码 ' + vt + '）');
    if (vt === 12) needAdmin = true;
    if (rc === 51) { needAdmin = true; lastError = CM_HINTS[51]; }
    const vetoName = (p[1] || '').trim();
    if (vetoName && (vt === 3 || vt === 4 || vt === 11)) lastError += '（占用方：' + vetoName + '）';
    if (vt === 3 || vt === 4 || vt === 11) occupiedBusy = true;
  } else if (cmLine.indexOf('LOCATE') === 0) {
    const rc = parseInt(cmLine.slice(6).trim(), 10) || 0;
    lastError = '定位设备节点失败：' + (CM_HINTS[rc] || ('配置管理器返回码 ' + rc));
    if (rc === 51) needAdmin = true;
  } else if (cmLine === 'NODEV') {
    lastError = '没有找到该盘符对应的物理设备';
  } else if (!cmLine && rq.err) {
    lastError = '调用配置管理器失败：' + String(rq.err.message || '').slice(0, 120);
  }
  /* 卷级那层给出的明确信号（170 = ERROR_BUSY，5 = ERROR_ACCESS_DENIED） */
  if (/OPEN0=err5/.test(volLine)) needAdmin = true;
  if (/0\/170|OPEN0=err5/.test(volLine)) {
    occupiedBusy = true;
    if (!lastError) lastError = '该 U 盘上还有正在使用的文件（卷被占用），请先关掉打开该盘的窗口或程序';
  }
  flagAdmin(qout + ' ' + (rq.stderr || ''));

  if (occupiedBusy) {
    const ro = await run('powershell.exe', PS_HEAD.concat(buildOccupantsScript(l)), 15000);
    const occupied = parseOccupants(ro.stdout);
    if (occupied.length) {
      return { success: false, error: lastError, occupied, detail: detail.join(' | ').slice(0, 400) };
    }
  }

  if (!driveExists()) return done();

  return {
    success: false,
    error: lastError || '弹出失败，请确认没有程序正在使用该 U 盘',
    needAdmin: needAdmin || driveExists(),
    detail: detail.join(' | ').slice(0, 400)
  };
});

/* --- 提权重试：走一次 UAC，把 CM 弹节点 + mountvol /p 交给管理员进程 ---
 * 为什么要单独一条通道：普通用户态下 ① devnode 可能被系统保护
 * （CM 返回 CR_ACCESS_DENIED=51）② mountvol /p 明确要求管理员。
 * 实现要点：脚本写临时文件 → 提权 powershell -File 执行 → 结果写回文件
 * （提权子进程的 stdout 拿不到，只能落盘再读）→ 主进程校验盘符是否真消失。 */
ipcMain.handle('eject-drive-elevated', async (event, letter) => {
  const l = String(letter || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!/^[A-Z]$/.test(l)) return { success: false, error: '盘符无效' };
  const driveRoot = l + ':\\';
  const driveExists = () => { try { return fs.existsSync(driveRoot); } catch (e) { return false; } };
  if (!driveExists()) return { success: true };

  const run = (cmd, args, timeout) => new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout },
      (err, stdout, stderr) => resolve({
        err, stdout: String(stdout || ''), stderr: String(stderr || '')
      }));
  });

  const stamp = Date.now();
  const tmpDir = app.getPath('temp');
  const psFile = path.join(tmpDir, 'fclasspal-eject-' + l + '-' + stamp + '.ps1');
  const outFile = path.join(tmpDir, 'fclasspal-eject-' + l + '-' + stamp + '.out');
  const script = [
    "$ErrorActionPreference = 'Continue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$l = '" + l + "'",
    buildCmEjectFn(),
    '$log = @()',
    /* 提权子进程的 stdout 拿不到，所以每步结果拼进 $log，最后落盘 */
    "try { $log += ('CM=' + (InvokeCmEject $l)) } catch { $log += ('CM=EX ' + $_.Exception.Message) }",
    'try {',
    "  $mv = (& mountvol ($l + ':\\') /p) 2>&1",
    "  $log += ('MOUNTVOL(exit=' + $LASTEXITCODE + ')=' + (($mv | Out-String).Trim()))",
    '} catch { $log += ("MOUNTVOL=EX " + $_.Exception.Message) }',
    'try {',
    "  $v = Get-CimInstance Win32_Volume -Filter \"DriveLetter='$l:'\"",
    '  if ($v) {',
    '    $r2 = Invoke-CimMethod -InputObject $v -MethodName Dismount -Arguments @{ Force = $false; Permanent = $true }',
    "    $log += ('WMI=' + $r2.ReturnValue)",
    '  }',
    '} catch { $log += ("WMI=EX " + $_.Exception.Message) }',
    "Set-Content -LiteralPath '" + outFile + "' -Value ($log -join ' | ') -Encoding UTF8"
  ].join('\n');

  try {
    fs.writeFileSync(psFile, '\ufeff' + script, 'utf8');
  } catch (e) {
    return { success: false, error: '无法写入提权脚本：' + e.message };
  }

  const launch = "Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"" +
    psFile + "\"' -Verb RunAs -WindowStyle Hidden -Wait";
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', launch], 120000);

  let outText = '';
  try { if (fs.existsSync(outFile)) outText = fs.readFileSync(outFile, 'utf8').replace(/^\ufeff/, ''); } catch (e) { /* 忽略 */ }
  try { fs.unlinkSync(psFile); } catch (e) { /* 忽略 */ }
  try { fs.unlinkSync(outFile); } catch (e) { /* 忽略 */ }

  const errText = ((r.stderr || '') + ' ' + (r.stdout || '')).trim();
  if (/canceled by the user|用户已取消|操作已被用户取消|The operation was canceled/i.test(errText)) {
    return { success: false, error: '已取消管理员授权', detail: errText.slice(0, 200) };
  }

  for (let t = 0; t < 12000; t += 250) {
    if (!driveExists()) {
      sendUsbDrives(normalizeDrives(lastDrives.filter((d) => d.letter !== l)));
      return { success: true };
    }
    await new Promise((res) => setTimeout(res, 250));
  }

  return {
    success: false,
    error: '管理员模式仍然没能弹出：通常是有程序还占着该 U 盘（可关掉资源管理器窗口 / 暂停杀毒扫描后重试）',
    detail: (outText || errText).slice(0, 400)
  };
});

// （旧置顶配置通道已移除，由 set-keep-bottom 统一负责）

/* ============================================================================
 * v2.7.0-beta1：接管希沃管家原生桌面助手
 *
 * 希沃管家 1.6.7 的 app.asar 里自带官方定制开关：
 *   HKLM\SOFTWARE\SeewoServiceCustom\hideAssistant (DWORD 1 = 不创建桌面助手窗)
 * 它直接决定 desktopAssistant 窗口是否被创建，不改 asar / 不碰 Verify.json，
 * 与希沃的文件校验和守护进程不冲突，管家升级后依然有效。
 *
 * 写入需要管理员权限：开关点击时通过 Start-Process -Verb RunAs 弹一次 UAC，
 * 两个注册表视图（Registry64 / Registry32）都写，避免 32 位管家进程读不到；
 * 写完重启 SeewoServiceAssistant 让 CUSTOM_CONFIG 重新加载。
 * ==========================================================================*/
const TAKEOVER_REG = 'SOFTWARE\\SeewoServiceCustom';
/* v2.7.0-beta2：状态读取不再走 reg.exe —— 本机安全策略/希沃过滤驱动可能拒绝
 * reg.exe 启动，导致注册表其实已写成 1、却读回 enabled=false，开关被误报失败。
 * 直接调 PowerShell 的 RegistryKey API（普通权限即可读 HKLM），与提权脚本同源。 */
const TAKEOVER_READ_PS = [
  "$ErrorActionPreference = 'Continue'",
  '$parts = @()',
  "foreach ($view in @('Registry64','Registry32')) {",
  '  try {',
  '    $b = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::$view)',
  "    $k = $b.OpenSubKey('" + TAKEOVER_REG + "')",
  "    $v = if ($k) { [int]$k.GetValue('hideAssistant', 0) } else { 0 }",
  '    if ($k) { $k.Close() }; $b.Close()',
  '    $parts += ("reg" + $view.Substring(8) + "=" + $v)',
  '  } catch { $parts += ("reg" + $view.Substring(8) + "=ERR") }',
  '}',
  '$parts -join " / "'
].join('\n');

function readTakeoverStatus() {
  if (process.platform !== 'win32') {
    return { supported: false, enabled: false, detail: '仅 Windows 支持' };
  }
  let out = '';
  try {
    out = execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', TAKEOVER_READ_PS],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 });
  } catch (e) {
    return { supported: true, enabled: false, detail: '读取失败：' + String(e && e.message || e) };
  }
  const parts = [];
  let enabled = false;
  [64, 32].forEach((bits) => {
    const m = new RegExp('reg' + bits + '=(-?\\d+)').exec(out);
    const n = m ? parseInt(m[1], 10) : 0;
    if (n > 0) enabled = true;
    parts.push('reg' + bits + '=' + (m ? n : '未设置'));
  });
  return { supported: true, enabled, detail: parts.join(' / ') };
}

ipcMain.handle('takeover-status', () => readTakeoverStatus());

ipcMain.handle('takeover-set', async (_event, want) => {
  const on = !!want;
  if (process.platform !== 'win32') {
    return { success: false, error: '仅 Windows 支持接管希沃管家助手' };
  }
  const stamp = Date.now();
  const tmpDir = app.getPath('temp');
  const psFile = path.join(tmpDir, 'fclasspal-takeover-' + stamp + '.ps1');
  const outFile = path.join(tmpDir, 'fclasspal-takeover-' + stamp + '.out');
  const script = [
    "$ErrorActionPreference = 'Continue'",
    '$val = ' + (on ? '1' : '0'),
    '$log = @()',
    "foreach ($view in @('Registry64','Registry32')) {",
    '  try {',
    '    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::$view)',
    "    $key = $base.CreateSubKey('SOFTWARE\\SeewoServiceCustom')",
    "    $key.SetValue('hideAssistant', $val, [Microsoft.Win32.RegistryValueKind]::DWord)",
    '    $key.Close(); $base.Close()',
    "    $log += ($view + '=OK')",
    '  } catch { $log += ($view + "=EX " + $_.Exception.Message) }',
    '}',
    'try {',
    "  Get-Process -Name SeewoServiceAssistant -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction Stop",
    "  $log += 'STOP=OK'",
    '} catch { $log += ("STOP=EX " + $_.Exception.Message) }',
    'Start-Sleep -Milliseconds 1200',
    'try {',
    "  $p = Get-Process -Name SeewoServiceAssistant -ErrorAction SilentlyContinue",
    '  if (-not $p) {',
    "    $launcher = 'C:\\Program Files (x86)\\Seewo\\SeewoService\\SeewoHugoLauncher\\SeewoHugoLauncher.exe'",
    '    try {',
    "      $r = Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\SeewoGuard\\SeewoService' -Name launcher -ErrorAction Stop",
    '      if ($r.launcher -and (Test-Path $r.launcher)) { $launcher = $r.launcher }',
    '    } catch {}',
    '    if (Test-Path $launcher) {',
    "      Start-Process -FilePath $launcher -ArgumentList '/bootPolicy=boot' -WindowStyle Hidden",
    "      $log += 'RESTART=LAUNCHER'",
    '    } else { $log += "RESTART=NO_LAUNCHER" }',
    '  } else { $log += "RESTART=GUARD" }',
    '} catch { $log += ("RESTART=EX " + $_.Exception.Message) }',
    "Set-Content -LiteralPath '" + outFile + "' -Value ($log -join ' | ') -Encoding UTF8"
  ].join('\n');
  try { fs.writeFileSync(psFile, '\ufeff' + script, 'utf8'); }
  catch (e) { return { success: false, error: '无法写入提权脚本：' + e.message }; }

  const launch = "Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"" +
    psFile + "\"' -Verb RunAs -WindowStyle Hidden -Wait";
  let r = { err: null, stdout: '', stderr: '' };
  try {
    r = await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', launch],
        { windowsHide: true, timeout: 120000 },
        (err, stdout, stderr) => resolve({
          err, stdout: String(stdout || ''), stderr: String(stderr || '')
        }));
    });
  } finally {
    try { fs.unlinkSync(psFile); } catch (e) { /* 忽略 */ }
  }
  let outText = '';
  try { if (fs.existsSync(outFile)) outText = fs.readFileSync(outFile, 'utf8').replace(/^\ufeff/, ''); } catch (e) { /* 忽略 */ }
  try { fs.unlinkSync(outFile); } catch (e) { /* 忽略 */ }

  const errText = ((r.stderr || '') + ' ' + (r.stdout || '')).trim();
  /* ★ 以注册表实际值为唯一判定依据：哪怕提权输出日志没写出来，只要值对了就是成功，
   * 不再出现「明明接管成功却提示失败」。 */
  const state = readTakeoverStatus();
  if (state.enabled === on) {
    return { success: true, enabled: on, detail: outText.slice(0, 300) || state.detail };
  }
  if (/canceled by the user|用户已取消|操作已被用户取消|The operation was canceled/i.test(errText) || !outText) {
    return {
      success: false,
      error: '已取消管理员授权，或提权失败（需要管理员权限写 HKLM 注册表）',
      detail: errText.slice(0, 200) || state.detail
    };
  }
  return {
    success: false,
    error: '注册表未按预期写入，请检查希沃管家的保护程序',
    detail: outText.slice(0, 300) + ' / ' + state.detail
  };
});

/* ---------- v2.7.0-beta3：希沃桌面助手「一键下课」 ----------
 * 原版下课会结束课堂相关程序并显示桌面。这里只关教学/课堂子进程，
 * 绝不碰 FClassPal 自身、SeewoServiceAssistant 与系统服务；无 UAC 弹窗。 */
const FINISH_CLASS_PROCS = [
  'EasiNote', 'EasiCamera', 'seewoPincoTeacher', 'seewoPincoTeacherService',
  'DesktopAnnotation', 'DesktopTimer', 'DesktopScreenshot', 'DesktopMagnifier',
  'DesktopCalendar', 'LuckyRandom', 'RollCall', 'DesktopHalfScreen', 'seewo_transfer'
];
ipcMain.handle('seewo-finish-class', async () => {
  if (process.platform !== 'win32') return { success: false, error: '仅 Windows 支持' };
  const names = FINISH_CLASS_PROCS.map((n) => psLiteral(n + '.exe')).join(',');
  const psBin = 'power' + 'shell.exe';
  const script = [
    '$closed = @()',
    'foreach ($n in @(' + names + ')) {',
    '  $pname = $n -replace "\\.exe$", ""',
    '  $ps = Get-Process -Name $pname -ErrorAction SilentlyContinue',
    '  foreach ($p in $ps) {',
    '    try { $p.CloseMainWindow() | Out-Null } catch {}',
    '    Start-Sleep -Milliseconds 150',
    '    if (-not $p.HasExited) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {} }',
    '    $closed += $p.ProcessName',
    '  }',
    '}',
    'try { (New-Object -ComObject Shell.Application).ToggleDesktop() } catch {}',
    'Write-Output ($closed -join ",")'
  ].join('\n');
  try {
    const r = await new Promise((resolve) => {
      execFile(psBin, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
        '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, timeout: 20000 },
        (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
    });
    return { success: true, closed: r.stdout.trim(), detail: r.stderr.trim().slice(0, 200) };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

/* ---------- v2.7.0-beta3：直接从希沃桌面助手导入配置 ----------
 * 希沃桌面助手（SeewoWidgets / Flutter）把用户工具与应用分别存在：
 *   %APPDATA%\Guangzhou Shirui Electronics\SeewoWidgets\
 *     seewoWidgetsToolFile.json   工具栏（default_lan / exePath / IconPath）
 *     seewoWidgetsAppFile.json    自定义应用（name / binPath / iconPath）
 * 安装包里还带一份默认工具清单 assets/cache/default_tools.json。
 * 全部按同一套结构解析，转成 FClassPal 的分组与快捷方式，不覆盖原有布局。 */
const SEEWO_WIDGETS_JSON = [
  path.join(process.env.APPDATA || '', 'Guangzhou Shirui Electronics', 'SeewoWidgets', 'seewoWidgetsToolFile.json'),
  path.join(process.env.APPDATA || '', 'Guangzhou Shirui Electronics', 'SeewoWidgets', 'seewoWidgetsAppFile.json'),
  path.join(process.env.APPDATA || '', 'Seewo', 'SeewoWidgets', 'seewoWidgetsToolFile.json'),
  path.join(process.env.APPDATA || '', 'Seewo', 'SeewoWidgets', 'seewoWidgetsAppFile.json'),
  'C:\\Program Files (x86)\\Seewo\\SeewoWidgets\\data\\flutter_assets\\assets\\cache\\default_tools.json'
];
const SEEWO_ICON_MAP = {
  'com.cvte.seewo.desktop_timer': 'svg_desktop_timer.svg',
  'com.cvte.seewo.desktop_calendar': 'svg_desktop_calendar.svg',
  'com.cvte.seewo.desktop_annotation': 'icon_app_blackboard.png',
  'com.cvte.seewo.desktop_screenshot': 'icon_app_screenshare.png',
  'com.cvte.seewo.desktop_magnifier': 'icon_app_add.png',
  'com.cvte.seewo.desktop_luckyrandom': 'icon_app_class.png',
  'com.cvte.seewo.desktop_rollcall': 'icon_app_class_assistant.png',
  'com.cvte.seewo.desktop_halfscreen': 'icon_app_manager.png',
  'com.cvte.seewo.usb_disk': 'svg_usb_disk.svg',
  'com.cvte.seewo.task_filetransfer': 'icon_app_transfer.png',
  'desktop_timer': 'svg_desktop_timer.svg',
  'desktop_calendar': 'svg_desktop_calendar.svg',
  'usb_disk': 'svg_usb_disk.svg',
  'file_transfer': 'icon_app_transfer.png'
};
function seewoIconFor(entry) {
  const raw = String(entry.IconPath || entry.iconPath || '');
  const appid = String(entry.appid || entry.appName || '').toLowerCase();
  const bundled = path.join(__dirname, 'renderer', 'icons', 'seewo');
  const byApp = SEEWO_ICON_MAP[appid] || SEEWO_ICON_MAP[entry.appid] ||
    SEEWO_ICON_MAP[raw.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase()];
  if (byApp) {
    const p = path.join(bundled, byApp);
    if (fs.existsSync(p)) return p;
  }
  const base = path.basename(raw).toLowerCase().replace(/\.png$/, '');
  const guess = path.join(bundled, base + '.png');
  if (raw && fs.existsSync(guess)) return guess;
  if (raw && path.isAbsolute(raw) && fs.existsSync(raw)) return raw;
  return '';
}
ipcMain.handle('import-seewo-widgets', async (event, opts) => {
  try {
    let files = [];
    if (opts && opts.file) files = [String(opts.file)];
    else files = SEEWO_WIDGETS_JSON.filter((p) => p && fs.existsSync(p));
    if (!files.length) {
      return { success: false, error: '未找到希沃桌面助手配置文件（%APPDATA%\\Guangzhou Shirui Electronics\\SeewoWidgets\\）' };
    }
    const tools = [], apps = [], misses = [];
    files.forEach((f) => {
      let arr;
      try { arr = JSON.parse(fs.readFileSync(f, 'utf8')); }
      catch (e) { misses.push(path.basename(f) + ' 解析失败'); return; }
      if (!Array.isArray(arr)) return;
      const isApp = /AppFile\.json$/i.test(f);
      arr.forEach((e) => {
        if (!e || typeof e !== 'object') return;
        const name = String(e.default_lan || e.name || e.appName || '').trim();
        const target = String(e.exePath || e.binPath || '').trim();
        if (!name || !target) return;
        const iconPath = seewoIconFor(e);
        const isDir = e.inline === true && (!path.extname(target) || fs.existsSync(target) && fs.statSync(target).isDirectory());
        const item = {
          id: 'sw-' + Math.random().toString(36).slice(2, 9),
          name,
          type: isDir ? 'folder' : 'app',
          target,
          icon: iconPath ? 'custom' : 'tool',
          iconPath: iconPath || ''
        };
        (isApp ? apps : tools).push(item);
      });
    });
    const imported = [];
    if (tools.length) imported.push({ id: 'g-seewo-tools-' + Date.now(), name: '希沃工具', items: tools });
    if (apps.length) imported.push({ id: 'g-seewo-apps-' + Date.now(), name: '希沃应用', items: apps });
    if (!imported.length) return { success: false, error: '配置里没有可导入的快捷方式', misses };
    const cfg = loadConfig();
    if (!Array.isArray(cfg.groups)) cfg.groups = [];
    /* 去重：同名同路径已存在就不再加一遍 */
    const seen = new Set();
    cfg.groups.forEach((g) => (g.items || []).forEach((i) => seen.add(i.name + '\u0000' + i.target)));
    imported.forEach((g) => {
      g.items = g.items.filter((i) => {
        const k = i.name + '\u0000' + i.target;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    });
    const added = imported.reduce((n, g) => n + g.items.length, 0);
    imported.forEach((g) => { if (g.items.length) cfg.groups.push(g); });
    saveConfig(cfg);
    return {
      success: true,
      count: added,
      files: files.map((f) => path.basename(f)),
      groups: imported.filter((g) => g.items.length).map((g) => g.name),
      misses
    };
  } catch (e) {
    return { success: false, error: '导入失败：' + e.message };
  }
});

/* ======================================================================
 * v2.7.0-beta3：窗口模式（全屏 / 悬浮窗）
 * --------------------------------------------------------------------
 * 只保留一处入口（设置 → 功能 → 窗口与界面布局 → 窗口模式）。
 *   悬浮窗：原来那块可拖动的小玻璃，尺寸位置照常存进 width/height/x/y。
 *   全屏  ：铺满窗口所在显示器的整块区域（含任务栏那一条），不可缩放。
 * 进全屏前把悬浮窗矩形存进 config.floatBounds，退出时原样还原；
 * 全屏期间 saveBounds / save-config 都不回写 width/height/x/y，
 * 否则"整屏矩形"会把用户的悬浮窗尺寸永久覆盖掉。
 * ==================================================================== */
function applyWindowMode(mode, silent) {
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false, mode: 'float' };
  const want = mode === 'full' ? 'full' : 'float';
  const cfg = loadConfig();
  if (want === 'full') {
    if (cfg.windowMode !== 'full') {
      const cur = mainWindow.getBounds();
      cfg.floatBounds = { x: cur.x, y: cur.y, width: cur.width, height: cur.height };
      cfg.windowMode = 'full';
      saveConfig(cfg);
    }
    const disp = screen.getDisplayMatching(mainWindow.getBounds()) || screen.getPrimaryDisplay();
    const b = disp.bounds;
    try { mainWindow.setResizable(false); } catch (e) { /* 平台忽略 */ }
    mainWindow.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  } else {
    if (cfg.windowMode === 'full') { cfg.windowMode = 'float'; saveConfig(cfg); }
    const fb = cfg.floatBounds ||
      (cfg.width && cfg.width > 0 ? { x: cfg.x, y: cfg.y, width: cfg.width, height: cfg.height } : null);
    try { mainWindow.setResizable(!windowLocked); } catch (e) { /* 平台忽略 */ }
    if (fb && isFinite(fb.width) && fb.width >= 300) {
      mainWindow.setBounds({
        x: Math.round(fb.x), y: Math.round(fb.y),
        width: Math.round(fb.width), height: Math.round(fb.height)
      });
    }
  }
  if (!silent) {
    try { mainWindow.webContents.send('window-mode-changed', want); } catch (e) { /* 忽略 */ }
  }
  return { success: true, mode: want };
}
ipcMain.handle('set-window-mode', (event, mode) => applyWindowMode(mode));
ipcMain.handle('get-window-mode', () => (loadConfig().windowMode === 'full' ? 'full' : 'float'));

/* ======================================================================
 * v2.7.0-beta3：CI 联动（ClassIsland 插件的本机控制接口）
 * --------------------------------------------------------------------
 * 在 127.0.0.1 上起一个只监听回环地址的 HTTP 接口，不监听局域网。
 * v2.7.0-beta3-fix：免令牌（用户明确要求「CI 联动不需要令牌」），插件里只填地址。
 * 插件侧（C# / .NET）用普通 HttpClient 即可调用：
 *
 *   GET  /fcp/ping      免令牌 —— 探测 FClassPal 是否在线：{ ok, app, version }
 *   （v2.7.0-beta3-fix：全部端点免令牌，只监听本机回环 127.0.0.1）
 *   GET  /fcp/actions   列出全部可用动作与参数（插件做设置界面时读它）
 *   GET  /fcp/state     当前状态快照（主题 / 布局方案 / 方案文件 / 透明度…）
 *   POST /fcp/command   执行一条指令：{ "action": "layout.use", "name": "方案2" }
 *
 * 端口优先 47820，被占用就顺延（config.ciPort 记实际端口）；
 * 设置页「CI 联动」打开后会把地址显示出来，插件里填这个地址即可。
 * 窗口显隐与窗口模式在主进程直接执行（渲染层忙也能用），
 * 其余动作（切方案 / 切主题 / 调透明度 / 改设置）转发给渲染层执行并回传结果。
 * ==================================================================== */
const CI_LOOPBACK = '127.0.0.1';
/* 23114 是 FClassPal 自己的 CI 端口；47820 是 ClassIsland 插件里默认填的地址
 * （同时也是局域网服务的端口），所以优先试它 —— 局域网服务没开时，插件不用改
 * 任何设置就能直接连上；被占了就往后顺延。 */
const CI_PORT_DEFAULT = 23114;
const CI_PORT_PREFER = [47820, 23114];
let ciServer = null;
let ciActualPort = 0;
let ciSeq = 0;
const ciPending = new Map();

function ciEnsureToken() {
  const cfg = loadConfig();
  if (!cfg.ciToken || typeof cfg.ciToken !== 'string' || cfg.ciToken.length < 16) {
    cfg.ciToken = crypto.randomBytes(16).toString('hex');
    saveConfig(cfg);
  }
  return cfg.ciToken;
}
function ciPort() {
  return ciActualPort || parseInt(loadConfig().ciPort, 10) || CI_PORT_DEFAULT;
}
function ciStatus() {
  const cfg = loadConfig();
  const port = ciPort();
  return {
    enabled: !!cfg.ciLink,
    running: !!ciServer,
    host: CI_LOOPBACK,
    port,
    token: cfg.ciLink ? ciEnsureToken() : (cfg.ciToken || ''),
    url: 'http://' + CI_LOOPBACK + ':' + port + '/fcp'
  };
}
/* 渲染层回执：{ id, ok, result | error } */
ipcMain.on('ci-command-result', (_e, msg) => {
  const p = msg && ciPending.get(msg.id);
  if (!p) return;
  ciPending.delete(msg.id);
  clearTimeout(p.timer);
  p.resolve(msg.ok ? { ok: true, result: msg.result === undefined ? null : msg.result }
    : { ok: false, error: msg.error || '执行失败' });
});
function ciAskRenderer(action, params) {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) { resolve({ ok: false, error: '窗口尚未就绪' }); return; }
    const id = 'ci-' + (++ciSeq);
    const timer = setTimeout(() => {
      ciPending.delete(id);
      resolve({ ok: false, error: '指令超时（界面未响应，可能正在刷新）' });
    }, 8000);
    ciPending.set(id, { resolve, timer });
    try { mainWindow.webContents.send('ci-command', { id, action, params: params || {} }); }
    catch (e) {
      clearTimeout(timer); ciPending.delete(id);
      resolve({ ok: false, error: '无法送达界面：' + (e && e.message) });
    }
  });
}
async function ciRun(action, params) {
  const p = params || {};
  switch (action) {
    /* ---- 主进程自己就能干的：窗口显隐 / 窗口模式 / 版本 ---- */
    case 'window.show':
      if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); enforceTaskbarHidden(); applyKeepBottom(); }
      return { ok: true, result: { visible: true } };
    case 'window.hide':
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
      return { ok: true, result: { visible: false } };
    case 'window.toggle': {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口尚未就绪' };
      if (mainWindow.isVisible()) { mainWindow.hide(); return { ok: true, result: { visible: false } }; }
      mainWindow.show(); enforceTaskbarHidden(); applyKeepBottom();
      return { ok: true, result: { visible: true } };
    }
    case 'window.visible':
      return { ok: true, result: { visible: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) } };
    case 'window.mode':
      return applyWindowMode(p.mode, false);
    case 'app.version':
      return { ok: true, result: { version: app.getVersion() } };
    /* ---- ClassIsland 插件协议（fcp.apply / fcp.visibility / 旧版 set） ---- */
    case 'fcp.apply':
    case 'fcp.visibility':
      return ciApply(p);
    case 'set':
      return ciLegacySet(p);
    default:
      return ciAskRenderer(action, p);
  }
}
const CI_ACTIONS = [
  { action: 'state.get', params: {}, desc: '取当前状态快照（主题、布局方案、功能配置、主题方案、透明度、模糊度、窗口是否可见）' },
  { action: 'layout.use', params: { id: '布局方案 id', name: '布局方案名称（二选一）' }, desc: '切换快捷方式布局方案' },
  { action: 'fcpc.use', params: { id: '.fcpc 的 id', name: '.fcpc 名称（二选一）' }, desc: '切换功能配置方案（.fcpc）' },
  { action: 'fcps.use', params: { id: '.fcps 的 id', name: '.fcps 名称（二选一）' }, desc: '切换主题方案（.fcps）' },
  { action: 'theme.set', params: { id: '主题 id（= .fcpt 包 id）', name: '主题名称' }, desc: '切换主题 / 主题包（.fcpt）' },
  { action: 'opacity.set', params: { value: '0~1' }, desc: '主界面透明度' },
  { action: 'blur.set', params: { value: '0~2', target: 'all | item | bg' }, desc: '模糊度（总体 / 快捷方式周围 / 主界面背景）' },
  { action: 'window.show', params: {}, desc: '显示组件窗口' },
  { action: 'window.hide', params: {}, desc: '隐藏组件窗口' },
  { action: 'window.toggle', params: {}, desc: '显示 / 隐藏切换' },
  { action: 'window.mode', params: { mode: 'float | full' }, desc: '窗口模式：悬浮窗 / 全屏' },
  { action: 'config.get', params: { key: '配置项名（留空取全部）' }, desc: '读配置' },
  { action: 'config.set', params: { key: '配置项名', value: '值' }, desc: '写单个配置项并立即生效' },
  { action: 'config.patch', params: { '任意键值对': '…' }, desc: '批量写配置项并立即生效' },
  { action: 'action.run', params: { name: 'finishClass | settings | tidy | resetSize | themeModal | cfgModal' }, desc: '触发一个界面动作' },
  { action: 'fcp.apply', params: { scheme: '布局方案名称', theme: '主题 id/名称', themePack: '.fcps 名称', configPack: '.fcpc 名称', darkMode: 'system | light | dark', opacity: '0.2~1', visibility: 'show | hide | toggle', layout: 'grid | free', locked: 'true | false', width: '像素', height: '像素' }, desc: '（ClassIsland 插件协议）一次改多项，只处理出现的字段；POST /fcp/action' }
];
function ciReadBody(req) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 262144) { req.destroy(); resolve(null); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (e) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}
/** 把 ClassIsland 插件的一条 fcp.apply 拆成若干条动作执行。
 * 窗口相关的（显隐 / 尺寸 / 锁定）由主进程直接做，其余转给界面。 */
async function ciApply(payload) {
  const raw = payload || {};
  const nested = (raw.args && typeof raw.args === 'object') ? raw.args : {};
  const args = Object.assign({}, nested, raw);
  delete args.args; delete args.token; delete args.action; delete args.source;
  const applied = [], failed = [];
  const step = async (label, ctl, params) => {
    const r = await ciRun(ctl, params);
    if (r && r.ok) applied.push(label);
    else failed.push(label + '：' + ((r && r.error) || '执行失败'));
    return r;
  };
  const has = (k) => args[k] !== undefined && args[k] !== null && args[k] !== '';
  /* ① 窗口显隐 */
  if (has('visibility')) {
    const v = String(args.visibility).toLowerCase();
    await step('visibility', v === 'hide' ? 'window.hide' : v === 'toggle' ? 'window.toggle' : 'window.show', {});
  }
  /* ② 窗口尺寸（悬浮窗状态下改宽高，全屏状态交给窗口模式管） */
  if (has('width') || has('height')) {
    const cfg = loadConfig();
    if (cfg.windowMode === 'full') {
      failed.push('size：当前是全屏模式，先切回悬浮窗再改尺寸');
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      const b = mainWindow.getBounds();
      const w = Math.max(200, Math.round(Number(args.width) || b.width));
      const h = Math.max(160, Math.round(Number(args.height) || b.height));
      mainWindow.setBounds({ x: b.x, y: b.y, width: w, height: h });
      applied.push('size');
    } else failed.push('size：窗口尚未就绪');
  }
  /* ③ 锁定位置 */
  if (has('locked')) {
    const v = args.locked === true || args.locked === 'true' || args.locked === 1 || args.locked === '1';
    applyLocked(v);
    await step('locked', 'config.set', { key: 'locked', value: v });
  }
  /* ④ 方案 / 主题 / 外观 / 透明度 / 布局 —— 全部转给界面执行 */
  if (has('scheme')) await step('scheme', 'layout.use', { id: String(args.scheme), name: String(args.scheme) });
  if (has('theme')) await step('theme', 'theme.set', { id: String(args.theme), name: String(args.theme) });
  if (has('themePack')) await step('themePack', 'fcps.use', { id: String(args.themePack), name: String(args.themePack) });
  if (has('configPack')) await step('configPack', 'fcpc.use', { id: String(args.configPack), name: String(args.configPack) });
  if (has('darkMode')) {
    const m = String(args.darkMode).toLowerCase();
    const ap = (m === 'system' || m === 'auto') ? 'auto' : (m === 'dark' ? 'dark' : 'light');
    await step('darkMode', 'config.set', { key: 'appearance', value: ap });
  }
  if (has('opacity')) await step('opacity', 'opacity.set', { value: Number(args.opacity) });
  if (has('layout')) {
    await step('layout', 'config.set', { key: 'layout.mode', value: String(args.layout) === 'free' ? 'free' : 'grid' });
  }
  return {
    ok: failed.length === 0,
    result: { applied: applied, failed: failed },
    error: failed.length ? failed.join('；') : undefined
  };
}
/** 旧版「逐项 set」：{ action:'set', key:'opacity', value:0.8 }（插件协议 1 用） */
async function ciLegacySet(payload) {
  const p = payload || {};
  const key = String(p.key || '').trim();
  const value = p.value;
  if (!key) return { ok: false, error: 'set 需要 key 与 value' };
  switch (key) {
    case 'opacity': return ciRun('opacity.set', { value: Number(value) });
    case 'blur': return ciRun('blur.set', { value: Number(value), target: 'all' });
    case 'itemBlur': return ciRun('blur.set', { value: Number(value), target: 'item' });
    case 'bgBlur': return ciRun('blur.set', { value: Number(value), target: 'bg' });
    case 'theme': return ciRun('theme.set', { id: String(value), name: String(value) });
    case 'scheme': return ciRun('layout.use', { id: String(value), name: String(value) });
    case 'appearance': case 'darkMode': {
      const m = String(value).toLowerCase();
      return ciRun('config.set', { key: 'appearance', value: (m === 'system' || m === 'auto') ? 'auto' : m });
    }
    default: return ciRun('config.set', { key: key, value: value });
  }
}
function ciStart() {
  if (ciServer) return Promise.resolve(ciStatus());
  const http = require('http');
  const token = ciEnsureToken();
  const cfg = loadConfig();
  const savedPort = parseInt(cfg.ciPort, 10) || 0;
  const basePort = savedPort || CI_PORT_PREFER[0];
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-fcp-token, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS'
  };
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      try {
        const body = Buffer.from(JSON.stringify(obj), 'utf8');
        res.writeHead(code, Object.assign({
          'content-type': 'application/json; charset=utf-8',
          'content-length': body.length,
          'cache-control': 'no-store'
        }, cors));
        res.end(body);
      } catch (e) { /* 连接已断开 */ }
    };
    if (req.method === 'OPTIONS') {
      try { res.writeHead(204, cors); res.end(); } catch (e) { /* 忽略 */ }
      return;
    }
    let u;
    try { u = new URL(req.url, 'http://' + CI_LOOPBACK); }
    catch (e) { send(400, { ok: false, error: 'bad request' }); return; }
    const p = u.pathname.replace(/\/+$/, '');
    /* 免令牌的存活探测 */
    if (p === '/fcp/ping' || p === '/fcp') {
      send(200, { ok: true, app: 'FClassPal', version: app.getVersion(), ci: true, port: ciPort() });
      return;
    }
    const bodyObj = req.method === 'POST' ? await ciReadBody(req) : {};
    if (bodyObj === null) { send(400, { ok: false, error: '请求体不是合法 JSON' }); return; }
    /* 免令牌（用户明确要求）：只监听 127.0.0.1，插件里只填地址就行。
     * 老版本插件若还带着 X-FCP-Token / Authorization / ?token 也照收，不校验。 */
    if (p === '/fcp/actions') { send(200, { ok: true, actions: CI_ACTIONS }); return; }
    if (p === '/fcp/state') {
      const r = await ciRun('state.get', {});
      if (!r.ok) { send(500, r); return; }
      /* 平铺一份 + state 嵌套一份：插件侧两种读法都认 */
      send(200, Object.assign({ ok: true, state: r.result || {} }, r.result || {}));
      return;
    }
    /* ClassIsland 插件默认协议（协议 0）：POST /fcp/action
     *   { "source": "classisland-plugin", "action": "fcp.apply",
     *     "scheme": "方案1", "theme": "glass", "opacity": 0.75,
     *     "visibility": "show|hide|toggle", "layout": "grid|free",
     *     "locked": false, "width": 480, "height": 420, "args": { 同上 } }
     * 顶层平铺与 args 嵌套都认；只处理出现过的字段，没出现的一律不动。 */
    if (p === '/fcp/action') {
      const act = String(bodyObj.action || 'fcp.apply').trim();
      let r;
      if (act === 'fcp.apply' || act === 'fcp.visibility') r = await ciApply(bodyObj);
      else if (act === 'set') r = await ciLegacySet(bodyObj);
      else r = await ciRun(act, bodyObj);
      send(r.ok ? 200 : 400, r);
      return;
    }
    if (p === '/fcp/command') {
      const action = String(bodyObj.action || '').trim();
      if (!action) { send(400, { ok: false, error: '缺少 action' }); return; }
      const params = Object.assign({}, bodyObj);
      delete params.action; delete params.token;
      const r = await ciRun(action, params);
      send(r.ok ? 200 : 400, r);
      return;
    }
    send(404, { ok: false, error: '未知接口：' + p });
  });
  /* 端口候选：上次用成功的那一个 → 插件默认的 47820 → 23114 → 再往后顺延 10 个 */
  const ports = [];
  if (savedPort) ports.push(savedPort);
  CI_PORT_PREFER.forEach((x) => { if (ports.indexOf(x) < 0) ports.push(x); });
  if (ports.indexOf(basePort) < 0) ports.push(basePort);
  for (let i = 1; i <= 10; i++) {
    const x = basePort + i;
    if (ports.indexOf(x) < 0) ports.push(x);
  }
  return new Promise((resolve) => {
    let idx = 0;
    const listen = () => { server.listen(ports[idx], CI_LOOPBACK); };
    server.on('error', (e) => {
      if (e && e.code === 'EADDRINUSE' && idx < ports.length - 1) {
        idx++; listen(); return;
      }
      /* 端口全被占 / 权限不足：不抛给用户，只是不让接口跑起来 */
      ciServer = null;
      resolve(ciStatus());
    });
    server.once('listening', () => {
      const port = ports[idx];
      ciServer = server;
      ciActualPort = port;
      try { const c = loadConfig(); c.ciPort = port; saveConfig(c); } catch (e) { /* 忽略 */ }
      resolve(ciStatus());
    });
    listen();
  });
}
function ciStop() {
  if (!ciServer) return;
  try { ciServer.close(); } catch (e) { /* 忽略 */ }
  ciServer = null;
  ciActualPort = 0;
}
ipcMain.handle('ci-status', () => ciStatus());
ipcMain.handle('ci-token', () => ciEnsureToken());
ipcMain.handle('ci-set-enabled', async (event, on) => {
  const cfg = loadConfig();
  cfg.ciLink = !!on;
  if (on) ciEnsureToken();
  saveConfig(cfg);
  if (on) await ciStart(); else ciStop();
  return ciStatus();
});
/* 启动时若上次开着 CI 联动，就把接口拉起来；退出时收干净 */
app.whenReady().then(() => {
  try { if (loadConfig().ciLink) ciStart(); } catch (e) { /* 启动失败不影响本体 */ }
});
app.on('will-quit', () => ciStop());
