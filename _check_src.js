const path = require('path');
const fs = require('fs');
const main = fs.readFileSync('main.js','utf-8').toString();
const pre = fs.readFileSync('preload.js','utf-8').toString();
const css = fs.readFileSync('renderer/style.css','utf-8').toString();
const app = fs.readFileSync('renderer/app.js','utf-8').toString();
const html = fs.readFileSync('renderer/index.html','utf-8').toString();
const preloadSrc = fs.readFileSync('preload.js','utf-8').toString();
const mapJs = (() => { try { return fs.readFileSync('renderer/lg-displacement-map.js','utf-8').toString(); } catch (e) { return ''; } })();
// v1.8：预打包好的 Monet 库（单个 CJS 文件），必须真的进了 asar
const mapJs2 = (() => { try { return fs.readFileSync('vendor/monet.js','utf-8').toString(); } catch (e) { return ''; } })();
/* v2.6.5：liquid glass 主题的透镜位移场生成器。v2.6.9 起并入 lg-displacement-map.js
 * （同为渲染层 <script>，少一次加载），所以从这里读；漏进 build.files 的表现是
 * "新主题边框不折"（滤镜拿不到贴图 → 退回磨砂）。 */
const lens2 = (() => { try { return fs.readFileSync('renderer/lg-displacement-map.js','utf-8').toString(); } catch (e) { return ''; } })();
/* v2.6.4：局域网服务必须真的进了 asar —— 它是 main.js 的运行时 require，
 * 漏进 build.files 的开发态全绿、打包态直接启动崩溃（v2.4.6 踩过的坑）。 */
const lan = (() => { try { return fs.readFileSync('lan-server.js','utf-8').toString(); } catch (e) { return ''; } })();
/* WearOS 壳的源码不进桌面 asar（手表是独立 App），所以从工作区直接读 */
const wearDir = path.join('wearos', 'app', 'src', 'main');
const rd = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
const wearManifest = rd(path.join(wearDir, 'AndroidManifest.xml'));
const wearMain = rd(path.join(wearDir, 'java', 'com', 'fclasspal', 'wear', 'MainActivity.java'));
const wearDiscovery = rd(path.join(wearDir, 'java', 'com', 'fclasspal', 'wear', 'Discovery.java'));
const wearGradle = rd(path.join('wearos', 'app', 'build.gradle'));
const wearApi = rd(path.join(wearDir, 'java', 'com', 'fclasspal', 'wear', 'Api.java'));
const cssNC = css.replace(/\/\*[\s\S]*?\*\//g, '');
/* v2.6.5 起有两套滤镜：#liquidGlass（旧玻璃主题）与 #liquidGlass2（liquid glass）。
 * 原先按全文计数（三次 feDisplacementMap / R,B 通道）的断言必须收窄到各自的
 * filter 块，否则新增一套就会把旧断言判红。 */
const lg1 = (() => {
  const a = html.indexOf('id="liquidGlass"');
  const b = html.indexOf('id="liquidGlass2"');
  return a >= 0 && b > a ? html.slice(a, b) : html;
})();
const lg2 = (() => {
  const a = html.indexOf('id="liquidGlass2"');
  return a >= 0 ? html.slice(a, html.indexOf('</filter>', a)) : '';
})();
// 同样剥掉 main.js 的块注释："某 API 已移除"这类断言不能被注释里的旧写法误伤
const mainNC = main.replace(/\/\*[\s\S]*?\*\//g, '');
// 取某条规则的声明体（停在第一个 }），别用 [\s\S]{0,N} 窗口——那会串到下一条规则
const ruleBody = (sel) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = cssNC.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : '';
};
const warpBody = ruleBody('.glass-warp');
const veilBody = ruleBody('.glass-veil');
const deskBody = ruleBody('.desk-canvas');
/* 选择器成组时（sel1,\nsel2 { … }）ruleBody 那条拼接 selector+' {' 的写法会落空，
 * 这种就按"从选择器出现处切到第一个 }"取。 */
const ruleBlockFrom = (sel) => {
  const i = cssNC.indexOf(sel);
  if (i < 0) return '';
  const j = cssNC.indexOf('}', i);
  return j < 0 ? '' : cssNC.slice(i, j);
};
/* 取某套主题的 token 块（body.theme-X { ... }）。
 * ※ 前导换行不能省：prefers-reduced-motion 里有一组
 *   "body.theme-md3, body.theme-fluent, ..., body.theme-kitty {" 的选择器列表，
 *   不加换行会先命中那一条，取到"动效归零块"而不是主题 token（实测踩过）。 */
const themeTokens = (t) => {
  /* 角色主题已经不在本体里了：它的"token"就是整个主题包（角色色一块、
   * 形状/模糊/veil 一块，分散在多个规则里，所以整包一起看）。 */
  if (PACK_IDS.indexOf(t) >= 0) return packNC[t] || '';
  const i = cssNC.indexOf('\nbody.theme-' + t + ' {');
  if (i < 0) return '';
  const j = cssNC.indexOf('}', i);
  return j < 0 ? '' : cssNC.slice(i, j);
};
const moveBody = ruleBody('body.is-moving .glass-warp');
const resizeBody = ruleBlockFrom('body.is-resizing .glass-warp');
const srcPkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
// README / CHANGELOG 不在 asar 里（不是运行时文件），从磁盘读，用来防"发版忘了同步文档"
const readme = (() => { try { return fs.readFileSync('README.md', 'utf8'); } catch (e) { return ''; } })();
const changelog = (() => { try { return fs.readFileSync('CHANGELOG.md', 'utf8'); } catch (e) { return ''; } })();
/* 主题包 id 清单在三个探针里各存一份（_check / smoke-test / _rt/_palettecheck），
 * 必须同步 —— 改 id 时漏掉一个，那个探针会读不到包文件、断言整片变红
 * （2026-10-14 milk → NaiWa 时 smoke-test 与 _palettecheck 就漏了）。
 * 后两个不在 asar 里，直接从磁盘抠出 PACK_IDS 数组字面量来比对。 */
const probeIds = (file) => {
  try {
    const src = fs.readFileSync(file, 'utf8');
    const m = src.match(/const PACK_IDS = \[([\s\S]*?)\]/);
    if (!m) return [];
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  } catch (e) { return []; }
};
const smokeIds = probeIds('smoke-test.js');
const paletteIds = probeIds(path.join('_rt', '_palettecheck.js'));
/* 安卓壳的桥接层也不在 asar 里（build.files 不收 mobile/），同样从磁盘读 */
const bridge = (() => {
  try { return fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8'); } catch (e) { return ''; }
})();
/* ============================================================================
 * v2.5.0：应用本体与主题分离
 *   本体只留五套内置皮肤（glass / md3 / fluent / miuix / harmony），
 *   13 套角色主题剥离成独立 .fcpt 主题包 —— 源树在 FClassPal-theme 仓库，
 *   随包附带的 themes/*.fcpt 是同一份内容。
 * 因此：凡是"某套角色主题应该有什么"的断言，一律改成查**主题包源文件**。
 * 不是删掉断言，而是换个正确的位置查（本体里已经查不到了，留着只会永远红）。
 * ==========================================================================*/
const PACK_ROOT = 'D:/workb/FClassPal-theme/themes';
const PACK_IDS = ['kitty', 'dog', 'kuromi', 'melody', 'sanrio', 'pochacco', 'purin',
  'NaiWa', 'tianyi', 'ling', 'teto', 'whale', 'miku'];
const packCss = {}, packNC = {}, packManifest = {};
PACK_IDS.forEach((t) => {
  try { packCss[t] = fs.readFileSync(path.join(PACK_ROOT, t, 'theme.css'), 'utf8'); } catch (e) { packCss[t] = ''; }
  packNC[t] = packCss[t].replace(/\/\*[\s\S]*?\*\//g, '');
  try { packManifest[t] = JSON.parse(fs.readFileSync(path.join(PACK_ROOT, t, 'manifest.json'), 'utf8')); } catch (e) { packManifest[t] = {}; }
});
const packsAll = () => PACK_IDS.map((t) => packNC[t]).join('\n');
/** 某套主题的 CSS：角色主题看它自己的包，内置主题看本体 */
const themeSrc = (t) => (PACK_IDS.indexOf(t) >= 0 ? (packNC[t] || '') : cssNC);
/** 某套主题里某条规则的声明体（包里的选择器和 `{` 之间没有空格） */
const ruleInTheme = (t, sel) => {
  const hay = themeSrc(t);
  const i = hay.indexOf(sel + '{');
  if (i < 0) return '';
  const j = hay.indexOf('}', i);
  return j < 0 ? '' : hay.slice(i, j);
};
const checks = [
  /* ★★★ v2.5.0 真机事故守卫：asar 必须能解析 main.js 的每一个相对 require。
   * v2.4.6/2.4.7 的 build.files 漏了 pack.js：开发态全绿（磁盘上有），
   * 打包版 main.js:1631 require('./pack') 崩 → 全局 uncaughtException 兜住后
   * 应用照常起窗，但 1631 行之后的四个导入导出 handler 根本没注册，
   * 用户点按钮只看到「操作失败」。探针两层全绿、真机全灭，就是这个类型。 */
  ['★ asar: main.js 的相对 require 全部可解析（防 build.files 漏文件）',
    (() => {
      const reqs = [...new Set([...mainNC.matchAll(/require\((['"])(\.[^'"]+)\1\)/g)].map((m) => m[2]))];
      if (!reqs.length) return false;
      for (const r of reqs) {
        const base = r.replace(/^\.\//, '');
        const candidates = [base, base + '.js', base + '.json', base + '/index.js'];
        let ok = false;
        for (const c of candidates) {
          try { fs.readFileSync(c,'utf-8'); ok = true; break; } catch (e) { /* 继续试 */ }
        }
        if (!ok) return false;
      }
      return true;
    })()],
  ['★ asar: pack.js 在包里（.fcpc/.fcpt 导入导出的依赖）',
    (() => { try { fs.readFileSync('pack.js','utf-8'); return true; } catch (e) { return false; } })()],
  ['html: SVG sprite svgDefs', html.includes('svgDefs')],
  ['html: 光斑宿主 sheen', html.includes('id="sheen"')],
  ['html: 液态玻璃滤镜 #liquidGlass（v1.6 standard）', html.includes('id="liquidGlass"') && /<feImage/.test(html)],
  ['html: feImage 载入预烘焙位移贴图 #lgMap', /<feImage[^>]*id="lgMap"/.test(html) &&
    /preserveAspectRatio="xMidYMid slice"/.test(html)],
  ['html: 三次 feDisplacementMap 色差链（v2.6.5 起只数旧滤镜 #liquidGlass）',
    (lg1.match(/<feDisplacementMap/g) || []).length === 3],
  ['html: 位移 scale -70/-77/-84（standard 模式取负号）',
    /scale="-70"/.test(html) && /scale="-77"/.test(html) && /scale="-84"/.test(html)],
  ['html: 位移通道 R/B（G 通道均值≈0，Y 必须取 B）',
    (lg1.match(/xChannelSelector="R"/g) || []).length === 3 &&
    (lg1.match(/yChannelSelector="B"/g) || []).length === 3],
  ['html: 新滤镜的位移通道取 R/G（贴图 G 通道就是 Y，见 lg2-lens.js 的通道约定）',
    (lg2.match(/yChannelSelector="G"/g) || []).length === 3 &&
    !/yChannelSelector="B"/.test(lg2)],
  ['html: 色散掩膜 feFuncA discrete + 反相 table',
    /feFuncA[^>]*type="discrete"/.test(html) && /feFuncA[^>]*type="table"[^>]*tableValues="1 0"/.test(html)],
  ['html: 滤镜区域 -35%/170% + sRGB', /x="-35%" y="-35%" width="170%" height="170%"/.test(html) &&
    /color-interpolation-filters="sRGB"/.test(html)],
  ['html: 收尾柔化 σ=0.3（原版 aberration 2 → 0.5-0.2）', /stdDeviation="0\.3"/.test(html)],
  ['html: 已移除 v1.5 的 Sobel feConvolveMatrix', !/<feConvolveMatrix/.test(html)],
  ['html: 双层边光环 div', html.includes('lg-border--screen') && html.includes('lg-border--overlay')],
  ['html: 折射基底层 #envLayer', html.includes('id="envLayer"')],
  ['html: 实时底材 canvas #deskCanvas 在 envLayer 内',
    html.includes('id="deskCanvas"') && /id="envLayer"[\s\S]{0,200}id="deskCanvas"/.test(html)],
  ['html: 四层玻璃结构 envLayer / glassWarp / glassVeil',
    html.includes('id="glassWarp"') && html.includes('id="glassVeil"') &&
    /glass-warp[\s\S]{0,400}glass-veil/.test(html)],
  ['html: 实时模糊开关 + 状态行', html.includes('id="setRealtime"') && html.includes('id="realtimeInfo"')],
  ['html: 贴图脚本先于 app.js 加载（v2.6.9 起透镜场已并入同一脚本，只剩一个 <script>）',
    /<script src="lg-displacement-map\.js"><\/script>\s*<script src="app\.js"><\/script>/.test(html)],
  ['asar: 位移贴图已随包（v2.3.0 起 PNG dataURL，JPEG 已不被 feImage 渲染）', /LG_DISPLACEMENT_MAP\s*=\s*'data:image\/png;base64,/.test(mapJs)],
  ['css: 滤镜挂在 .glass-warp（非 ::before）',
    /url\(#liquidGlass\)/.test(css) && /body\.lg-ready \.glass-warp/.test(css)],
  ['css: backdrop-filter 里绝不再出现 url()', !/backdrop-filter:[^;]*url\(#/.test(cssNC)],
  ['css: 玻璃底模糊走 --lg-blur 变量、默认 6px / saturate 140%（v2.3.1 overLight 会提到 14px）',
    /backdrop-filter:\s*blur\(var\(--lg-blur, 6px\)\) saturate\(140%\)/.test(css)],
  ['css: .glass-warp 自身无背景/无描边（滤镜输入必须干净）',
    /pointer-events:\s*none/.test(warpBody) && !/(box-shadow|border:|background:)/.test(warpBody)],
  ['css: 边光环空心 mask', css.includes('mask-composite: exclude') && css.includes('-webkit-mask-composite: xor')],
  ['css: 边光角度/亮度变量', css.includes('var(--lg-angle, 135deg)') && css.includes('var(--lg-glow, 0)')],
  ['css: 面纱/描边/投影已迁到 .glass-veil',
    /box-shadow/.test(veilBody) && /border:\s*1px solid/.test(veilBody) &&
    /background:/.test(veilBody)],
  ['css: 实时 canvas 默认透明，body.realtime 时点亮',
    /opacity:\s*0/.test(deskBody) &&
    /body\.realtime \.desk-canvas[\s\S]{0,120}opacity:\s*1/.test(cssNC)],
  ['css: 三层 z-index -1 / 0 / 1', /\.widget > \.env-layer\s*\{[\s\S]{0,80}z-index:\s*-1/.test(cssNC) &&
    /\.widget > \.glass-warp\s*\{[\s\S]{0,80}z-index:\s*0/.test(cssNC) &&
    /\.widget > \.glass-veil\s*\{[\s\S]{0,80}z-index:\s*1/.test(cssNC)],
  // v1.8：拖动只摘折射、保留模糊（全关会在按下/松手时"掉画质"，用户反馈成闪）；
  // 只有缩放才整套全关
  ['css: 拖动期间只关折射滤镜，模糊必须留着',
    /filter:\s*none\s*!important/.test(moveBody) && !/backdrop-filter/.test(moveBody)],
  ['css: 缩放期间才整套滤镜全关（含 backdrop-filter）',
    /backdrop-filter:\s*none\s*!important/.test(resizeBody) &&
    /filter:\s*none\s*!important/.test(resizeBody)],
  ['css: 白面纱系数 0.26/0.38', /calc\(0\.26 \* var\(--glass-alpha\)\)/.test(css) &&
    /calc\(0\.38 \* var\(--glass-alpha\)\)/.test(css)],
  // 只断言 glass 主题那条基础规则；MD3 的规则（body.theme-flat .opacity-bar）本来就该是
  // 近实色 tonal surface——别再用 [\\s\\S]{0,900} 窗口，那会串到后面的 MD3 规则里
  ['css: 透明度条改用玻璃语言（面纱乘 --glass-alpha）',
    /calc\(0\.34 \* var\(--glass-alpha\)\)/.test(ruleBody('.opacity-bar')) &&
    !/rgba?\([^)]*0\.95\)/.test(ruleBody('.opacity-bar'))],
  ['app.js: enableLiquidGlass 能力探测 + lg-ready',
    app.includes('function enableLiquidGlass') && app.includes("classList.add('lg-ready')")],
  ['app.js: 已移除 buildLiquidGlass 贴图方案', !app.includes('buildLiquidGlass')],
  ['app.js: refreshWallpaper 用 setTimeout（窗口隐藏时 rAF 不触发）',
    /function refreshWallpaper[\s\S]{0,600}setTimeout\(/.test(app)],
  ['app.js: repositionWallpaper 用屏幕坐标 bounds', /function repositionWallpaper[\s\S]{0,500}bounds\.x/.test(app)],
  ['app.js: 鼠标驱动边光变量', app.includes("setProperty('--lg-angle'") && app.includes("setProperty('--lg-glow'")],
  ['app.js: 贴图 dataURL 注入 #lgMap（含 xlink 兜底）',
    app.includes('LG_DISPLACEMENT_MAP') && app.includes("setAttribute('href'") && app.includes("'xlink:href'")],
  ['app.js: 能力探测改用 CSS.supports(filter, url())',
    app.includes("CSS.supports('filter'") && !app.includes("CSS.supports('backdrop-filter'")],
  ['app.js: 实时底材 RT_FPS=15', /const RT_FPS = 15/.test(app)],
  ['app.js: startRealtimeBackdrop 走 getDisplayMedia',
    app.includes('function startRealtimeBackdrop') && app.includes('getDisplayMedia')],
  ['app.js: 失败降级 + 首次交互重试 armRealtimeRetry',
    app.includes('function armRealtimeRetry') && app.includes('stopRealtimeBackdropQuiet')],
  ['app.js: 采集按窗口 bounds 裁剪 drawImage', /function drawRealtimeFrame[\s\S]{0,1600}drawImage\(/.test(app)],
  ['app.js: 拖动/缩放后刷新底材几何', app.includes('refreshRealtimeBounds')],
  ['app.js: 开关联动 + 回落提示', app.includes("$('setRealtime')") && app.includes('静态壁纸底材')],
  ['main.js: setDisplayMediaRequestHandler 自动放行本屏',
    main.includes('setDisplayMediaRequestHandler') && main.includes("types: ['screen']")],
  ['main.js: setContentProtection 防自拍无限镜面', main.includes('setContentProtection(true)')],
  ['main.js: realtime-start / realtime-stop / get-display-info',
    main.includes("'realtime-start'") && main.includes("'realtime-stop'") && main.includes("'get-display-info'")],
  ['preload: startRealtime / stopRealtime / getDisplayInfo',
    pre.includes('startRealtime') && pre.includes('stopRealtime') && pre.includes('getDisplayInfo')],
  ['html: 无 emoji', !/[\u{1F000}-\u{1FAFF}\u{2B50}\u{2600}-\u{27BF}\u{FE0F}]/u.test(html + css + app)],
  ['css: 液态玻璃 sheen 光斑', css.includes('.sheen')],
  ['css: hover 光感仅鼠标设备', /@media \(hover: hover\) and \(pointer: fine\)/.test(css)],
  ['css: 玻璃层已拆成 warp/veil 两层（不再用 ::before）',
    /\.glass-warp\s*\{/.test(css) && /\.glass-veil\s*\{/.test(css) && !/\.widget::before\s*\{/.test(cssNC)],
  ['css: --glass-alpha 变量', css.includes('--glass-alpha')],
  ['app.js: svgIcon 工厂', app.includes('function svgIcon')],
  ['app.js: sheen 光斑 rAF', app.includes('sheenRaf') && app.includes("pointerType !== 'mouse'")],
  ['app.js: 透明度只控玻璃（setProperty --glass-alpha）',
    !app.includes('widget.style.opacity') && app.includes("setProperty('--glass-alpha'")],
  ['app.js: browser 预览模式', app.includes("body.classList.add('preview')")],
  ['main.js: 已停止 OS 级 setOpacity（仅注释）',
    !/mainWindow\.setOpacity\s*\(/.test(main) && main.includes('OS 级窗口透明度已停用')],
  ['main.js: get-wallpaper IPC + 壁纸矩形计算',
    /ipcMain\.handle\('get-wallpaper'/.test(main) && /function wallpaperRect/.test(main) &&
    /function readRegValue/.test(main)],
  ['main.js: 窗口始终 transparent（圆角靠 per-pixel alpha）', /transparent:\s*true/.test(main)],
  ['main.js: 已移除 mica（不透明窗口会在四角露出方形底色）',
    !/setBackgroundMaterial/.test(mainNC) && !/useMica/.test(mainNC)],
  ['main.js: 壁纸变更监听 + wallpaper-changed 推送',
    /function checkWallpaperChanged/.test(main) && /send\('wallpaper-changed'/.test(main) &&
    /setInterval\(checkWallpaperChanged/.test(main)],
  ['main.js: 壁纸指纹含文件 mtime（幻灯片轮播只改 mtime）',
    /function wallpaperSignature/.test(main) && /meta\.mtime/.test(main)],
  ['preload: onWallpaperChanged', pre.includes('onWallpaperChanged')],
  ['app.js: 收到 wallpaper-changed 重画基底', app.includes('API.onWallpaperChanged')],
  ['main.js: 默认只模糊壁纸（realtime:false）', /realtime:\s*false/.test(main)],
  ['app.js: 只有显式开启才起屏幕采集', app.includes('config.realtime === true')],
  ['main.js: 弹出 U 盘时上溯到 USB 父节点（CM_Get_Parent）',
    /CM_Get_Parent/.test(main) && /CM_Get_Device_IDW/.test(main) && /USB\\{4,}/.test(main)],
  ['main.js: WMI 关联链取 PNPDeviceID（免管理员）',
    /Win32_LogicalDiskToPartition/.test(main) && /Win32_DiskDriveToDiskPartition/.test(main)],
  ['main.js: WMI Dismount 兜底层', /MethodName Dismount/.test(main)],
  /* ---- v2.2.3 三处修复的打包层断言（源码层在 smoke-test 里有更细的版本） ---- */
  ['main.js: VETO 码 9=供电不足 / 12=权限不足（旧版 9 被误写成权限）',
    /9: '设备供电不足/.test(main) && /12: '权限不足/.test(main) &&
    /5: '该 U 盘上还有未关闭的文件句柄/.test(main)],
  ['main.js: CM 码 51=CR_ACCESS_DENIED（旧版误写成"设备正忙"）',
    /51: '访问被拒绝（CR_ACCESS_DENIED）/.test(main) && !/51: '设备正忙/.test(main)],
  ['main.js: 卷级弹出层（LOCK/DISMOUNT/MEDIA_REMOVAL/EJECT + DeleteVolumeMountPointW）',
    /function buildVolumeEjectScript/.test(main) && /0x00090018u/.test(main) &&
    /0x00090020u/.test(main) && /0x002D1400u/.test(main) && /0x002D4808u/.test(main) &&
    /DeleteVolumeMountPointW/.test(main)],
  ['main.js: CM 弹出逻辑抽成 InvokeCmEject 函数（提权模式复用同一份）',
    /function buildCmEjectFn/.test(main) && /function InvokeCmEject\(\$l\)/.test(main)],
  ['main.js: 失败回传 needAdmin + 提权通道 eject-drive-elevated（UAC）',
    /needAdmin: needAdmin \|\| driveExists\(\)/.test(main) &&
    /ipcMain\.handle\('eject-drive-elevated'/.test(main) && /-Verb RunAs/.test(main)],
  ['preload: ejectDriveElevated 已暴露给渲染层', /ejectDriveElevated:/.test(pre)],
  ['app.js: 弹出失败后按钮变「管理员重试」，第二次点击才提权',
    /ejectBtn\.dataset\.admin/.test(app) && /'管理员重试'/.test(app) &&
    /API\.ejectDriveElevated/.test(app)],
  ['main.js: select-folder 通道用 openDirectory（Windows 的 openFile 选不到目录）',
    /ipcMain\.handle\('select-folder'/.test(main) && /properties: \['openDirectory'/.test(main)],
  ['main.js: select-file 仍是 openFile（没被改过头）',
    /ipcMain\.handle\('select-file'[\s\S]{0,120}properties: \['openFile'\]/.test(main)],
  ['main.js: open-target 支持 folder 类型', /item\.type === 'folder'/.test(main)],
  ['preload: selectFolder 已暴露', /selectFolder: \(\) => ipcRenderer\.invoke\('select-folder'\)/.test(pre)],
  ['html: 类型下拉栏拆出"文件夹（目录）"选项',
    /<option value="folder">文件夹（目录）<\/option>/.test(html) && !/文件 \/ 文件夹/.test(html)],
  ['app.js: folder 走 selectFolder + 自动套文件夹图标',
    /type === 'folder'\) p = await API\.selectFolder\(\)/.test(app) &&
    /setIconState\('folder', '', ''\)/.test(app)],
  ['app.js: 拖动改用整数位置（nx/ny），位置按 pointerId 归属',
    /API\.moveWindow\(nx, ny\)/.test(app) && /dragPointerId = e\.pointerId/.test(app) &&
    /e\.pointerId !== dragPointerId/.test(app)],
  ['app.js: 拖动卡死自救（旧指针 up 被吞掉时，静止 1.5s 后允许重新开始）',
    /dragLastAt/.test(app) && /Date\.now\(\) - dragLastAt < 1500/.test(app)],
  ['app.js: pointercancel 软结束（宽限期续拖，滤镜不反复摘戴）',
    /DRAG_CANCEL_GRACE = 260/.test(app) && /softEndDrag/.test(app) &&
    /softEndResize/.test(app)],
  ['app.js: 拖动期间不弹长按/右键菜单',
    /if \(dragging \|\| dragPointerDown \|\| resizing \|\| rsPointerDown\) return;/.test(app)],
  ['main.js: Monet 取色（QuantizerCelebi + Score + SchemeTonalSpot）',
    /QuantizerCelebi\.quantize/.test(main) && /Score\.score/.test(main) &&
    /new monet\.SchemeTonalSpot/.test(main) && /MD3_ROLE_MAP/.test(main) &&
    !/function pickSourceHue/.test(main)],
  ['main.js: toBitmap 按 BGRA 取通道', /argbFromRgb\(buf\[i \+ 2\], buf\[i \+ 1\], buf\[i\]\)/.test(main)],
  ['main.js: 灰白壁纸退回基线紫 + dynamic 标记',
    /MD3_BASELINE\s*=\s*'#6750a4'/.test(main) && /best === fallback/.test(main)],
  ['main.js: 手动指定主色 + get-palette IPC',
    /function monetSourceFromHex/.test(main) && /ipcMain\.handle\('get-palette'/.test(main) &&
    /palette: await buildPalette/.test(main)],
  ['main.js: 调色板缓存（key 含 mode + color + sig）',
    /PALETTE_CACHE/.test(main) && /paletteCacheSet/.test(main)],
  ['asar: vendor/monet.js 随包（ESM 在 asar 里 import 不了，必须预打成 CJS）',
    mapJs2.length > 50000 && /MaterialDynamicColors/.test(mapJs2)],
  // 注意：asar 内的 package.json 会被 builder 剥掉 build 字段（老坑），
  // 所以这条查的是源码那份；实际有没有打进去由上一条 extractFile 说话。
  ['打包白名单放行 vendor/**（漏了就无法 require）',
    (srcPkg.build && srcPkg.build.files || []).includes('vendor/**/*')],
  ['asar: 位移贴图随包（无 JPEG 残留）', /LG_DISPLACEMENT_MAP\s*=\s*'data:image\/png;base64,/.test(mapJs) && !/data:image\/jpeg/.test(mapJs)],
  ['html: 主题两处入口（v2.5.4：设置面板恢复老样式下拉管"切换"，管理弹窗管"安装/排序/导入"）',
    html.includes('id="rowThemePick"') && html.includes('id="themeSelectBtn"') &&
    html.includes('id="themeSelectPop"') && !/<select id="themeSelect"/.test(html) &&
    html.includes('id="rowThemeManage"') && html.includes('id="btnThemeManage"')],
  ['html: MD3 取色方式（莫奈取色 / 手动指定）',
    html.includes('id="colorModeSeg"') && /data-mode="auto"/.test(html) &&
    /data-mode="manual"/.test(html)],
  ['html: 手动模式的取色器 + 预设色板',
    html.includes('id="accentColor"') && html.includes('id="swatches"') && /class="swatch"/.test(html)],
  ['app.js: 拖动用屏幕坐标（clientX 会随窗口位移，是自激振荡的根源）',
    /dragStartX = lastX = e\.screenX/.test(app) && !/dragStartX = lastX = e\.clientX/.test(app)],
  ['app.js: 拖动每帧重算壁纸偏移', /repositionWallpaper\(\);\s*\n\}/.test(app)],
  ['app.js + main.js + preload: set-dragging 三件套',
    /API\.setDragging\(true\)/.test(app) && /ipcMain\.on\('set-dragging'/.test(main) &&
    /setDragging:/.test(pre)],
  /* v2.5.4：挪窗口时主进程绝不回推 bounds，也不顺手改 Z 序；另加一道时间戳保险
     （move-window 触发的 setPosition 会反过来发 'move'，set-dragging(true) 迟到
     一拍时靠它挡住那一记回推）；松手后的置底/落盘延后 250ms 执行。 */
  ['main.js: 拖拽期间不回推 bounds / 不改 Z 序（v2.5.4 加时间戳保险 + 延后置底）',
    /if \(!renderDragging && Date\.now\(\) - lastProgrammaticMove > 500\) pushBounds\(b\)/.test(main) &&
    /!renderDragging\)[\s\S]{0,80}moveBottom/.test(main) &&
    /if \(dragEndTimer\) \{ clearTimeout\(dragEndTimer\); dragEndTimer = 0; \}/.test(main) &&
    /dragEndTimer = setTimeout\([\s\S]{0,200}?\}, 250\)/.test(main)],
  ['main.js: 透明窗口显式 #00000000 底色（免首次合成白闪）',
    /backgroundColor: '#00000000'/.test(main)],
  ['main.js: 拖动诊断只在异常时落 drag-diag.log（正常拖拽零 IO）',
    /drag-diag\.log/.test(main) && /dragStat\.maxStep > 400/.test(main) &&
    /function dragDiagWrite/.test(main)],
  ['preload: getPalette', /getPalette:/.test(pre)],
  ['app.js: MD3 动效 helper（cross-fade / stagger / 重播）',
    /function motionCrossFade/.test(app) && /function staggerIndex/.test(app) &&
    /function motionReplay/.test(app)],
  ['app.js: 尊重 prefers-reduced-motion', /prefers-reduced-motion: reduce/.test(app)],
  ['css: MD3 motion token（缓动 + 时长档位）',
    /--md3-ease-standard:\s*cubic-bezier\(0\.2, 0, 0, 1\)/.test(css) &&
    /--md3-ease-emphasized-decelerate:\s*cubic-bezier\(0\.05, 0\.7, 0\.1, 1\)/.test(css) &&
    /--md3-dur-short1:\s*50ms/.test(css) && /--md3-dur-extra-long2:\s*800ms/.test(css)],
  ['css: 入场动效用 backwards（不用 both/forwards，否则压掉 :active 按压反馈）',
    // v2.5.0：13 套角色主题的入场动画已进各自主题包，所以要在本体 + 全部包里数
    /animation-fill-mode:\s*backwards/.test(cssNC) &&
    ((cssNC + packsAll()).match(/backwards/g) || []).length >= 19 &&
    /animation-delay:\s*calc\(var\(--i, 0\) \* var\(--t-stagger\)\)/.test(cssNC) &&
    !/animation:\s*t-(?:in|panel|toast)-[\w-]+[^;]*\b(?:both|forwards)\b/.test(cssNC + packsAll())],
  ['css: 入场动画名各套互不相同（内置在本体、角色主题在各自包里；keyframes 前缀统一小写）',
    ['md3', 'fluent', 'miuix', 'harmony'].every((t) =>
      new RegExp('@keyframes t-in-' + t + '\\b').test(cssNC)) &&
    PACK_IDS.every((t) => new RegExp('@keyframes t-in-' + t.toLowerCase() + '\\b').test(packNC[t]))],
  ['css: reduced-motion 让路', /@media \(prefers-reduced-motion: reduce\)/.test(css)],
  ['css: 预设色板样式', /\.swatch\s*\{/.test(css) && /\.swatch\[aria-pressed="true"\]/.test(css)],
  ['多主题: 已彻底移除 theme-flat 共底（十套风格各自自足）',
    !/theme-flat/.test(cssNC) && !/theme-flat/.test(app) &&
    !/md3-enter/.test(cssNC) && !/md3-enter/.test(app)],
  /* v2.5.4：安卓真机上"只靠弹窗切换"不稳，快速切换换回自绘下拉（v2.5.2 老样式），
   * 管理弹窗保留安装/导入/排序/删除。两条入口各管一件事，数据源都还是注册表。 */
  ['多主题 v2.5.4: 切换走自绘下拉（注册表驱动）+ 管理走弹窗',
    html.includes('id="themeModal"') && html.includes('id="btnThemeManage"') &&
    html.includes('id="themeSelectBtn"') && !/<select id="themeSelect"/.test(html) &&
    !/data-theme="/.test(html) &&
    /function openThemeModal\(\)/.test(app) &&
    /function renderThemeOptions\(\)/.test(app) && /pop\.innerHTML = THEMES\.map/.test(app) &&
    /function syncThemeSelect\(\)/.test(app)],
  ['v2.5.4: 随包主题启动自动补装（安卓"附带的用不了"的兜底）',
    /function autoInstallBundledPacks\(\)/.test(app) &&
    /* v2.6.8f：启动入口统一交给 bootThemes（补装 + 失败重试 + 报错可见） */
    (/autoInstallBundledPacks\(\)\.catch/.test(app) || /bootThemes\(true\)/.test(app)) &&
    /API\.themesInstallBundled\(b\.file\)/.test(app)],
  ['v2.5.4: 拖动/缩放走会话式降载（一次手势只摘戴一次滤镜，治触摸拖动闪动）',
    /function beginMoveSession\(/.test(app) && /function endMoveSession\(/.test(app) &&
    /beginMoveSession\(null\)/.test(app) && /beginMoveSession\('is-resizing'\)/.test(app) &&
    /const DRAG_SETTLE\s*=/.test(app)],
  /* v2.6.0：希沃桌面工具类型 + 自由布局 + 主题风格下拉只在安卓端显示 */
  ['v2.6.0: 快捷方式新增「希沃桌面工具」类型（8 个工具选择器自动填名称/图标/目标）',
    /<option value="seewo">希沃桌面工具<\/option>/.test(html) &&
    html.includes('id="seewoToolGrid"') && html.includes('id="seewoField"') &&
    /const SEEWO_TOOLS = \[/.test(app) &&
    /function buildSeewoToolGrid\(\)/.test(app) &&
    /function syncSeewoSelection\(\)/.test(app)],
  ['v2.6.0: 希沃工具图标随类型走（8 个 symbol + 预设映射齐）',
    ['annotate', 'calendar', 'random', 'people', 'magnifier', 'timer', 'half', 'screenshot']
      .every((k) => html.includes('id="i-seewo-' + k + '"') &&
        app.includes("'s-" + k + "': 'i-seewo-" + k + "'"))],
  ['v2.6.0: 主进程启动希沃桌面工具（open-target 分流 + 安装目录关键字搜索 + 手动路径直开）',
    /async function launchSeewoTool\(item\)/.test(mainNC) &&
    /item\.type === 'seewo'/.test(mainNC) &&
    /function findSeewoToolExe\(toolId\)/.test(mainNC) &&
    /const SEEWO_TOOL_MATCH = \{/.test(mainNC)],
  ['v2.6.0: 安卓端希沃工具明确报错（不许静默）',
    bridge.includes('希沃桌面工具是电脑端功能')],
  ['v2.6.0/2.6.2: 主题风格下拉只在安卓端显示（UA 兜底 → env 校正 → 调试模式可模拟）',
    /function applyThemePickVisibility\(/.test(app) &&
    /applyThemePickVisibility\(IS_ANDROID\)/.test(app) &&
    /REAL_ANDROID = env && env\.platform === 'android'/.test(app) &&
    /if \(!config\.simPlatform \|\| config\.simPlatform === 'auto'\) \{/.test(app) &&
    /applyThemePickVisibility\(config\.simPlatform === 'android'\)/.test(app)],
  ['v2.6.0: 主题下拉 portal 到 body（逃出设置面板 overflow 裁剪 + 放不下朝上弹）',
    /if \(pop\.parentNode !== document\.body\) document\.body\.appendChild\(pop\)/.test(app) &&
    /body > \.tselect-pop \{ position: fixed; \}/.test(css)],
  ['v2.6.0: 自由布局（网格/自由分段 + 拖动/手柄缩放 + 一键整理/还原尺寸/恢复默认）',
    html.includes('id="layoutSeg"') && html.includes('id="btnLayoutTidy"') &&
    html.includes('id="btnLayoutResetSize"') && html.includes('id="btnLayoutReset"') &&
    html.includes('id="itemLayoutField"') &&
    /function layoutMode\(\)/.test(app) && /function ensureFreeLayouts\(\)/.test(app) &&
    /function applyFreeLayout\(el, it\)/.test(app) &&
    /function syncItemLayoutField\(/.test(app) &&
    /#content\.free-layout \.group,/.test(css) && /\.item-grip/.test(css)],
  ['v2.6.0: 网格拖拽在自由布局下让位（同一次手势不会两套拖拽都接）',
    /if \(layoutMode\(\) === 'free'\) return;/.test(app)],
  /* v2.6.0 触摸热修（版本号不变，2026-10-26 下午）：win 触摸拖动还是抖的两个根因 */
  ['v2.6.0 热修: 拖拽/缩放事件挂 document 捕获段（pointercancel 丢捕获后也续得上）',
    /const onDragMove = \(e\) => \{/.test(app) &&
    /document\.addEventListener\('pointermove', onDragMove, true\)/.test(app) &&
    /document\.addEventListener\('pointerup', onDragUp, true\)/.test(app) &&
    /document\.addEventListener\('pointercancel', onDragCancel, true\)/.test(app) &&
    /document\.addEventListener\('pointermove', onRsMove, true\)/.test(app)],
  ['v2.6.2: 触摸坐标自适应滤波（死区滤噪 + 大位移 1:1 跟手，鼠标不动）',
    /const DRAG_DEADBAND = 1\.2/.test(app) &&
    /const DRAG_FULL_AT = 14/.test(app) &&
    /function touchFollow\(raw, prev\)/.test(app) &&
    /if \(ad < DRAG_DEADBAND\) return prev;/.test(app) &&
    /dragSmX = touchFollow\(e\.screenX, dragSmX\)/.test(app) &&
    /rsSmX = touchFollow\(e\.screenX, rsSmX\)/.test(app) &&
    /dragSmX = dragSmY = null/.test(app) && /rsSmX = rsSmY = null/.test(app) &&
    /if \(e\.pointerType === 'mouse'\) \{\s*\n\s*lastX = e\.screenX; lastY = e\.screenY;/.test(app)],
  /* v2.6.2：设置左侧栏 / 自由布局触摸缩放 / 每图标显示选项 / 按压白光 /
   * 滑块按住放大 / 更新弹窗 / 每日随机主题 / 调试模式 */
  ['v2.6.2: 设置面板左侧栏三分区（点 rail 定位 + 滚动同步高亮）',
    html.includes('class="panel-rail" id="panelRail"') &&
    html.includes('id="secFunction"') && html.includes('id="secPersonal"') &&
    html.includes('id="secAbout"') &&
    (html.match(/class="rail-btn"/g) || []).length === 3 &&
    app.includes('bindPanelRail') && app.includes('body.scrollTo({ top:') &&
    css.includes('.panel-rail') && css.includes('.rail-btn[aria-pressed="true"]')],
  ['v2.6.2: 自由布局触摸缩放（pointerdown 当场抓捕获 + document 兜底 + 手柄命中区放大）',
    /const FREE_TOUCH_THRESHOLD = \{ move: 5, resize: 2 \}/.test(app) &&
    /const onFreeMove = \(e\) => \{/.test(app) &&
    /document\.addEventListener\('pointermove', onFreeMove, true\)/.test(app) &&
    /document\.addEventListener\('pointerup', \(e\) => endFreeDrag\(e, false\), true\)/.test(app) &&
    /document\.addEventListener\('pointercancel', \(e\) => endFreeDrag\(e, true\), true\)/.test(app) &&
    /\(grip \|\| card\)\.setPointerCapture\(e\.pointerId\)/.test(app) &&
    /body\.edit-mode #content\.free-layout \.item \{ touch-action: none; \}/.test(css) &&
    /\.item-grip \{\s*\n\s*width: 34px;\s*\n\s*height: 34px;/.test(css)],
  ['v2.6.2: 自由模式每图标可调显示大小 / 边框 / 文字',
    app.includes('function applyFreeItemLook') &&
    /--fg-icon-scale/.test(app) && /--fg-icon-scale/.test(css) &&
    /classList\.toggle\('hide-ring', l\.showRing === false\)/.test(app) &&
    /classList\.toggle\('hide-label', l\.showLabel === false\)/.test(app) &&
    html.includes('id="itemIconScale"') && html.includes('id="itemShowRing"') &&
    html.includes('id="itemShowLabel"') &&
    /l\.iconScale = Math\.max\(0\.5, Math\.min\(2,/.test(app)],
  ['v2.6.2-fix: 全局白光斑已移除（按键不再怪异缩放/闪），玻璃质感只在液态玻璃',
    !app.includes('touch-light') && !app.includes('press-light') &&
    !css.includes('.touch-light') && !css.includes('@keyframes pl-fade') &&
    app.includes('function bindSliderHot') &&
    /body\.theme-glass \.text-btn,/.test(css) &&
    !/^\.text-btn,\s*\n\.primary-btn,/m.test(css) &&
    /html body\.dark \.debug-box/.test(css)],
  ['v2.6.2-fix: 滑块放大只做液态玻璃珠（.slider-hot 联动 .sl-bead），其它主题原样',
    app.includes("classList.add('slider-hot')") &&
    app.includes("classList.remove('slider-hot')") &&
    /body\.theme-glass \.sl-wrap input\[type="range"\]\.slider-hot ~ \.sl-bead/.test(css) &&
    !/input\[type="range"\]\.slider-hot::-webkit-slider-thumb/.test(css) &&
    !/body\.theme-miuix input\[type="range"\]\.slider-hot/.test(css)],
  ['v2.6.2: 透明度条触摸可见（手指按下主界面即出现，按住期间不被收走）',
    /widget\.addEventListener\('pointerdown', \(e\) => \{\s*\n\s*if \(e\.pointerType === 'mouse'\) return;/.test(app) &&
    app.includes('holdingBar') && /opacityBar\.addEventListener\('pointerdown'/.test(app)],
  /* ---------- v2.6.4 ---------- */
  ['v2.6.4: 分组排序（↑↓ 上下移，边界禁用）+ 就地重命名',
    app.includes('function moveGroup') && app.includes('function startGroupRename') &&
    /className = 'group-row'/.test(app) && /'group-rename-input'/.test(app) &&
    /e\.key === 'Enter'/.test(app) && /e\.key === 'Escape'/.test(app) &&
    /config\.groups\.splice\(to, 0, g\)/.test(app) &&
    app.includes("'#i-up'") && app.includes("'#i-down'") && app.includes("'#i-trash'") &&
    css.includes('.group-row-ops') && css.includes('.group-rename-input')],
  ['v2.6.4: WearOS 局域网服务（HTTP + UDP 发现 + 6 位码配对 + token 鉴权）',
    fs.existsSync('lan-server.js') &&
    /const DEFAULT_PORT = 47820;/.test(lan) && /const DISCOVERY_PORT = 47822;/.test(lan) &&
    /API_PREFIX = '\/fcp'/.test(lan) && /'\/pair'/.test(lan) && /'\/state'/.test(lan) &&
    /'\/action'/.test(lan) && /Bearer/.test(lan) && /PAIR_MAX_FAIL/.test(lan) &&
    /setBroadcast\(true\)/.test(lan) && /fcp-here/.test(lan)],
  ['v2.6.4: 主进程挂上局域网服务（配置持久化 + 动作转发 + IPC）',
    /require\('\.\/lan-server'\)/.test(main) && /function wearCfg\(/.test(main) &&
    /ipcMain\.handle\('wear-status'/.test(main) && /ipcMain\.handle\('wear-set-enabled'/.test(main) &&
    /ipcMain\.handle\('wear-new-code'/.test(main) && /ipcMain\.handle\('wear-unpair'/.test(main) &&
    /ipcMain\.on\('wear-push-state'/.test(main) && /ipcMain\.on\('wear-action-result'/.test(main) &&
    /startWearServer\(\)/.test(main) && /stopWearServer\(\)/.test(main) &&
    /crypto\.randomBytes\(16\)/.test(main) && /require\('crypto'\)/.test(main)],
  ['v2.6.4: 渲染层 wear 桥（脱敏快照 + 动作执行 + 设置面板）',
    app.includes('function wearStateSnapshot') && app.includes('function handleWearAction') &&
    app.includes('function pushWearState') && app.includes('function ensureIds') &&
    /API\.onWearAction\(/.test(app) && /API\.wearActionResult\(/.test(app) &&
    /pushWearState\(\);/.test(app) &&
    !/target: it\.target/.test(app.slice(app.indexOf('function wearItemNode'), app.indexOf('function wearItemNode') + 800)) &&
    html.includes('id="wearBox"') && html.includes('id="wearCode"') && html.includes('id="wearDevices"') &&
    html.includes('id="setWearEnabled"') && html.includes('id="i-watch"') &&
    pre.includes("wearPushState:") && pre.includes("onWearAction:") &&
    pre.includes("wearActionResult:")],
  ['v2.6.4: preload 暴露 6 个 wear 方法',
    ['wearStatus', 'wearSetEnabled', 'wearNewCode', 'wearUnpair', 'wearPushState', 'wearActionResult']
      .every((k) => pre.includes(k + ':'))],
  ['v2.6.4: WearOS 原生壳（无 WebView，Java + framework 视图，方/圆屏自适应）',
    fs.existsSync('wearos/app/src/main/AndroidManifest.xml') &&
    fs.existsSync('wearos/app/src/main/java/com/fclasspal/wear/MainActivity.java') &&
    fs.existsSync('wearos/app/src/main/java/com/fclasspal/wear/Api.java') &&
    fs.existsSync('wearos/app/src/main/java/com/fclasspal/wear/Discovery.java') &&
    /android\.hardware\.type\.watch/.test(wearManifest) &&
    /usesCleartextTraffic="true"/.test(wearManifest) &&
    /standalone/.test(wearManifest) &&
    !/import android\.webkit/.test(wearMain) && /isScreenRound\(\)/.test(wearMain) &&
    /"renameItem"/.test(wearMain) && /"moveGroup"/.test(wearMain) &&
    /FCP_DISCOVER/.test(wearDiscovery) &&
    /class Api/.test(wearApi) && /HttpURLConnection/.test(wearApi) &&
    /compileSdk 35/.test(wearGradle) &&
    /* 手表端版本号独立演进（2.6.4A → 2.6.5A），只要求是 2.6.x 且 versionCode 单调增 */
    /versionName '2\.6\.\d+A?'/.test(wearGradle) && /versionCode 206\d\d/.test(wearGradle)],

  ['v2.6.4A: 手表独立启动器（本机应用/网页添加、主题与配置导入目录）',
    /showAppPicker/.test(wearMain) && /addWebDialog/.test(wearMain) &&
    /ACTION_VIEW, Uri\.parse/.test(wearMain) &&
    /getLaunchIntentForPackage/.test(wearMain) &&
    /"themes"/.test(wearMain) && /optJSONArray\("groups"\) != null/.test(wearMain) &&
    wearManifest.includes('<queries>')],
  ['v2.6.4A: 远程设置（快照带设置字段 + set 动作走桌面端同一函数）',
    /opacity: typeof config\.opacity === 'number'/.test(app) &&
    /themes: THEMES\.map/.test(app) && /winW: Math\.round\(bounds\.width\)/.test(app) &&
    /act === 'set'/.test(app) && app.includes('applyOpacity(Math.min(1, Math.max(0.2') &&
    app.includes('changeSize(Number(a.delta) >= 0 ? 40 : -40)')],
  ['v2.6.4A: 配对信息独立成 wear.json（渲染层 persist 不再冲掉配对设备）',
    /WEAR_FILE = path\.join\(CONFIG_DIR, 'wear\.json'\)/.test(main) &&
    /function wearStore\(\)/.test(main) && /function wearSave\(w\)/.test(main)],

  ['v2.6.2: 更新弹窗带更新日志 + 忽略/去更新两个出口',
    html.includes('id="updateModal"') && html.includes('id="updateNotes"') &&
    html.includes('id="btnUpdateIgnore"') && html.includes('id="btnUpdateGo"') &&
    app.includes('function showUpdateDialog') &&
    /config\.ignoredUpdate = updateInfo\.latest/.test(app) &&
    /body: String\(best\.r\.body \|\| ''\)/.test(main) &&
    /url: String\(best\.r\.html_url \|\| ''\)/.test(main)],
  ['v2.6.2: 每日随机主题（按日期哈希 + 同一天只自动挑一次）',
    app.includes('function dailyThemeId') && app.includes('function applyDailyTheme') &&
    /config\.dailyThemeDate === today/.test(app) &&
    html.includes('id="setDailyTheme"') && app.includes('applyDailyTheme();')],
  ['v2.6.2: 调试模式（长按版本号 1.2s / 平台效果 / 调试台 / 自定义更新服务器）',
    /setTimeout\(\(\) => \{\s*\n\s*pressFired = true;/.test(app) &&
    /, 1200\);/.test(app) &&
    app.includes('function setDebugMode') && app.includes('function applySimPlatform') &&
    html.includes('id="debugBox"') && html.includes('id="simSeg"') &&
    html.includes('id="btnDebugConsole"') && html.includes('id="setUpdateApi"') &&
    html.includes('id="debugModal"') && html.includes('id="debugGrid"') &&
    main.includes("ipcMain.handle('open-config-dir'") &&
    pre.includes('openConfigDir') &&
    /apiBase/.test(main) && /checkUpdate: \(opts\) => ipcRenderer\.invoke\('check-update', opts\)/.test(pre)],
  ['v2.6.2: 默认主题「经典」+ 改名（鸿蒙→经典 / MIUI→渐色，id 不动）',
    /const DEFAULT_THEME = 'harmony'/.test(app) &&
    /harmony: '经典'/.test(app) && /miuix: '渐色'/.test(app) &&
    /theme: 'harmony',/.test(main) &&
    /id: 'harmony', name: '经典'/.test(fs.readFileSync('themes.js', 'utf8')) &&
    /id: 'miuix', name: '渐色'/.test(fs.readFileSync('themes.js', 'utf8'))],
  ['多主题 v2.5.0: 内置八套（玻璃拆两套 + v2.7.0-beta3 两套希沃）+ 运行时可刷新注册表',
    /const BUILTIN_THEMES = \['glass', 'liquidglass', 'md3', 'fluent', 'miuix', 'harmony',\s*'seewoassistant', 'seewowidgets'\]/.test(app) &&
    /let THEMES = BUILTIN_THEMES\.slice\(\)/.test(app) &&
    /function applyThemeRegistry\(cards\)/.test(app) &&
    /function loadThemeRegistry\(\)/.test(app) &&
    /glass:\s*'#6750A4'/.test(app) && /miuix:\s*'#3482FF'/.test(app) &&
    /harmony:\s*'#0A59F7'/.test(app) && /accentPicked/.test(app)],
  ['多主题 v2.6.2: 渐色/经典开放主色（不再固定配色），角色主题包仍按 manifest.fixedPalette',
    /const BUILTIN_FIXED = \[\];/.test(app) &&
    /const BRAND_ACCENT_THEMES = \['miuix', 'harmony', 'seewoassistant', 'seewowidgets'\]/.test(app) &&
    /function applyBrandAccent\(palette\)/.test(app) &&
    /applyBrandAccent\(lastPalette\)/.test(app) &&
    /fixedPalette: raw\.fixedPalette !== false/.test(fs.readFileSync('themes.js', 'utf8')) &&
    PACK_IDS.every((t) => packManifest[t].fixedPalette === true)],
  ['多主题: 每套主题各自定义完整 token（本体 5 套 + 主题包 13 套）',
    ['md3', 'fluent', 'miuix', 'harmony'].concat(PACK_IDS).every((t) => {
      const b = themeTokens(t);
      return /--t-r-win:/.test(b) && /--t-r-card:/.test(b) && /--t-btn-r:/.test(b) &&
        /--t-blur:/.test(b) && /--t-surface:/.test(b) && /--t-accent:/.test(b) &&
        /--t-ease:/.test(b) && /--t-dur:/.test(b) && /--t-stagger:/.test(b);
    })],
  ['多主题: 形状标度各就各位（本体 4 套 + 角色包老五套；16/8/16/20/24/22/20/22/22）',
    /--t-r-card:\s*16px/.test(themeTokens('md3')) &&
    /--t-r-card:\s*8px/.test(themeTokens('fluent')) &&
    /--t-r-card:\s*16px/.test(themeTokens('miuix')) &&
    /--t-r-card:\s*20px/.test(themeTokens('harmony')) &&
    /--t-r-card:\s*24px/.test(themeTokens('kitty')) &&
    /--t-r-card:\s*22px/.test(themeTokens('dog')) &&
    /--t-r-card:\s*20px/.test(themeTokens('kuromi')) &&
    /--t-r-card:\s*22px/.test(themeTokens('melody')) &&
    /--t-r-card:\s*22px/.test(themeTokens('sanrio'))],
  ['多主题: 模糊强度各就各位（本体 4 套 + 角色包老五套）',
    /* v2.6.9b：内置四套的 --t-blur 乘 --blur-bg-mul（主界面背景档） */
    /blur\(calc\(14px \* var\(--blur-bg-mul, 1\)\)\) saturate\(118%\)/.test(themeTokens('md3')) &&
    /blur\(calc\(30px \* var\(--blur-bg-mul, 1\)\)\) saturate\(125%\)/.test(themeTokens('fluent')) &&
    /blur\(calc\(22px \* var\(--blur-bg-mul, 1\)\)\) saturate\(150%\)/.test(themeTokens('miuix')) &&
    /blur\(calc\(24px \* var\(--blur-bg-mul, 1\)\)\) saturate\(140%\)/.test(themeTokens('harmony')) &&
    /blur\(calc\(18px \* var\(--blur-bg-mul, 1\)\)\) saturate\(140%\)/.test(themeTokens('kitty')) &&
    /blur\(calc\(26px \* var\(--blur-bg-mul, 1\)\)\) saturate\(130%\)/.test(themeTokens('dog')) &&
    /blur\(calc\(20px \* var\(--blur-bg-mul, 1\)\)\) saturate\(130%\)/.test(themeTokens('kuromi')) &&
    /blur\(calc\(18px \* var\(--blur-bg-mul, 1\)\)\) saturate\(135%\)/.test(themeTokens('melody')) &&
    /blur\(calc\(22px \* var\(--blur-bg-mul, 1\)\)\) saturate\(135%\)/.test(themeTokens('sanrio'))],
  ['多主题 v2.5.0: 17 套主题的配色身份互不相同 + 形状/模糊不塌成一套（不共底）',
    (() => {
      const all = ['md3', 'fluent', 'miuix', 'harmony'].concat(PACK_IDS);
      const pick = (t, name) => {
        const m = new RegExp('--' + name + ':\\s*([^;]+);').exec(themeTokens(t));
        return m ? m[1].trim() : '';
      };
      const accents = all.map((t) => pick(t, 't-accent'));
      // 八套生成主题（帕恰狗 / 布丁狗 / 奶蛙 / 洛天依 / 乐正绫 / 初音 / 重音Teto / 鲸鱼娘）
      // 当初是拿 kitty 当骨架生成的：形状与模糊沿用 24px / blur(18px)，只在配色和
      // 贴图上做出差异 —— 这是刻意的取舍（用户要的就是"kitty 那套感觉 + 新角色素材"），
      // 不是漏改。所以这里只要求"别塌成同一套"，同时配色身份必须各自独立
      // （sanrio 用 kitty 粉当主色是设计如此，所以放宽到 >= 14）。
      const combos = all.map((t) => pick(t, 't-r-card') + '|' + pick(t, 't-blur'));
      return accents.every((x) => x) && new Set(accents).size >= 14 &&
        combos.every((x) => x !== '|') && new Set(combos).size >= 9;
    })()],
  ['多主题: Fluent 小圆角 4px 控件 / 亚克力 / 噪点 / Reveal 高光',
    /--t-r-ctl:\s*4px/.test(themeTokens('fluent')) &&
    /feTurbulence/.test(cssNC) &&
    /radial-gradient\(circle at var\(--rv-x, ?50%\) var\(--rv-y, ?50%\)/.test(cssNC) &&
    /--rv-x/.test(app)],
  ['多主题: 渐色（原 MIUIX）对齐 compose-miuix-ui（16dp 家族 / 掠光 / HyperOS 缓动 / 主色可变）',
    /linear-gradient/.test(ruleBlockFrom('body.theme-miuix .glass-veil {')) &&
    /* v2.6.2：品牌色不再写死，改成 var(--t-accent)；默认值留在 --t-accent-rgb 上 */
    /--md3-primary:\s*var\(--t-accent\)/.test(themeTokens('miuix')) &&
    /--t-accent-rgb:\s*52 130 255/.test(themeTokens('miuix')) &&
    /--t-btn-r:\s*16px/.test(themeTokens('miuix')) &&
    /cubic-bezier\(0\.2, 0, 0, 1\)/.test(themeTokens('miuix')) &&
    /background-position:\s*130% 0, 0 0/.test(css)],
  ['多主题: 经典（原鸿蒙）对齐官方规范（沉浸光感边缘流光环 / 主色可变）',
    /--md3-primary:\s*var\(--t-accent\)/.test(themeTokens('harmony')) &&
    /--t-accent-rgb:\s*10 89 247/.test(themeTokens('harmony')) &&
    /@property --hl-angle/.test(cssNC) &&
    /conic-gradient\(from var\(--hl-angle\)/.test(css) &&
    /@keyframes hl-orbit/.test(cssNC) &&
    /body\.theme-harmony \.item-icon \{[^}]*border-radius:\s*50%/.test(cssNC)],
  ['多主题: Kitty = 固定粉白配色 + 真实裁剪图片（v2.5.0 起在主题包 kitty 里）',
    /--md3-primary:\s*#E8548A/.test(themeTokens('kitty')) &&
    /--t-accent:\s*#E8548A/.test(themeTokens('kitty')) &&
    /#FFF7FA/.test(themeTokens('kitty')) &&
    ruleInTheme('kitty', 'body.theme-kitty .titlebar::after').includes('assets/kitty-head.png') &&
    ruleInTheme('kitty', 'body.theme-kitty .widget::after').includes('assets/kitty-full.png') &&
    ruleInTheme('kitty', 'body.theme-kitty .glass-veil::before').includes('assets/kitty-wave.png') &&
    ruleInTheme('kitty', 'body.theme-kitty .usb-section::before').includes('assets/kitty-ballet.png') &&
    ruleInTheme('kitty', 'body.theme-kitty .group-title::before').includes('%3Csvg')],
  ['资产 v2.5.0: 角色素材随主题包分发（本体不再内嵌，asar 白名单已排除 renderer/theme）',
    ['kitty-head.png', 'kitty-full.png', 'kitty-sit.png', 'kitty-wave.png', 'kitty-ballet.png', 'kitty-kimono.png'].every((f) =>
      fs.existsSync(path.join(PACK_ROOT, 'kitty', 'assets', f))) &&
    fs.existsSync('themes/kitty.fcpt') && fs.existsSync('themes/miku.fcpt') &&
    srcPkg.build.files.some((x) => /^!renderer\/theme/.test(x))],
  ['多主题: 玉桂狗 = 固定蓝白配色 + 真实裁剪图片（头像/飞机/眨眼）',
    /--md3-primary:\s*#4FA8E8/.test(themeTokens('dog')) &&
    /--t-accent:\s*#4FA8E8/.test(themeTokens('dog')) &&
    /--t-r-card:\s*22px/.test(themeTokens('dog')) &&
    ruleInTheme('dog', 'body.theme-dog .titlebar::after').includes('assets/cinna-head.png') &&
    ruleInTheme('dog', 'body.theme-dog .widget::after').includes('assets/cinna-plane.png') &&
    ruleInTheme('dog', 'body.theme-dog .usb-section::after').includes('assets/cinna-wink.png')],
  ['资产: dog 素材随主题包分发（含单车/草莓）',
    ['cinna-head.png', 'cinna-plane.png', 'cinna-wink.png', 'cinna-bike.png', 'cinna-berry.png'].every((f) =>
      fs.existsSync(path.join(PACK_ROOT, 'dog', 'assets', f)))],
  ['多主题: 库洛米 = 固定紫粉配色（#8E5BC8/#F06292）+ 真实裁剪图片',
    /--md3-primary:\s*#8E5BC8/.test(themeTokens('kuromi')) &&
    /--md3-secondary:\s*#F06292/.test(themeTokens('kuromi')) &&
    /--t-accent:\s*#8E5BC8/.test(themeTokens('kuromi')) &&
    /--t-btn-r:\s*14px/.test(themeTokens('kuromi')) &&
    ruleInTheme('kuromi', 'body.theme-kuromi .titlebar::after').includes('assets/kuromi-head.png') &&
    ruleInTheme('kuromi', 'body.theme-kuromi .widget::after').includes('assets/kuromi-stand.png') &&
    ruleInTheme('kuromi', 'body.theme-kuromi .usb-section::after').includes('assets/kuromi-love.png') &&
    ruleInTheme('kuromi', 'body.theme-kuromi .panel::after').includes('assets/kuromi-face.png')],
  ['资产: kuromi 素材随主题包分发（含躺姿/伤心）',
    ['kuromi-stand.png', 'kuromi-love.png', 'kuromi-face.png', 'kuromi-head.png', 'kuromi-lie.png', 'kuromi-cry.png'].every((f) =>
      fs.existsSync(path.join(PACK_ROOT, 'kuromi', 'assets', f)))],
  ['多主题: 美乐蒂 = 固定粉白配色（#EC6FA8）+ 真实裁剪图片',
    /--md3-primary:\s*#EC6FA8/.test(themeTokens('melody')) &&
    /--t-accent:\s*#EC6FA8/.test(themeTokens('melody')) &&
    /--t-btn-r:\s*999px/.test(themeTokens('melody')) &&
    ruleInTheme('melody', 'body.theme-melody .titlebar::after').includes('assets/melody-cheer.png') &&
    ruleInTheme('melody', 'body.theme-melody .widget::after').includes('assets/melody-full.png') &&
    ruleInTheme('melody', 'body.theme-melody .usb-section::after').includes('assets/melody-cheer.png')],
  ['资产: melody 素材随主题包分发（含刺绣）',
    ['melody-full.png', 'melody-cheer.png', 'melody-head.png', 'melody-emb.png'].every((f) =>
      fs.existsSync(path.join(PACK_ROOT, 'melody', 'assets', f)))],
  ['多主题: 装饰不串（只有 Fluent 有噪点、md3/harmony 标题栏无贴图）',
    !/body\.theme-md3 \.titlebar::after/.test(cssNC) &&
    !/body\.theme-harmony \.titlebar::after/.test(cssNC) &&
    !/feTurbulence/.test(ruleBlockFrom('body.theme-md3 .glass-veil::after {'))],
  ['多主题: 三丽鸥混合 = 四家配色合体 + 每表面一个角色贴图（同屏四家同框）',
    /--md3-primary:\s*#E8548A/.test(themeTokens('sanrio')) &&
    /--md3-secondary:\s*#8E5BC8/.test(themeTokens('sanrio')) &&
    /--md3-tertiary:\s*#4FA8E8/.test(themeTokens('sanrio')) &&
    ruleInTheme('sanrio', 'body.theme-sanrio .titlebar::after').includes('assets/kitty-head.png') &&
    ruleInTheme('sanrio', 'body.theme-sanrio .widget::after').includes('assets/kuromi-stand.png') &&
    ruleInTheme('sanrio', 'body.theme-sanrio .glass-veil::before').includes('assets/cinna-plane.png') &&
    ruleInTheme('sanrio', 'body.theme-sanrio .usb-section::before').includes('assets/melody-cheer.png') &&
    ruleInTheme('sanrio', 'body.theme-sanrio .panel::after').includes('assets/melody-full.png') &&
    ruleInTheme('sanrio', 'body.theme-sanrio .ctx-menu::after').includes('assets/kitty-wave.png')],
  ['多主题: 贴图主题不改写 panel/ctx-menu 定位（v2.2.1 事故守卫；modal-card 锚点合法）',
    // v2.5.0：断言原来的正则被转义了两层（`\\\\.`），永远匹配不到东西 —— 等于空转。
    // 改回真匹配，并且覆盖全部 13 个角色主题包（贴图都在包里）。
    PACK_IDS.every((t) =>
      !new RegExp('body\\.theme-' + t + ' \\.(?:panel|ctx-menu)[^{};]*\\{[^}]*position:\\s*relative').test(packNC[t]))],
  ['圆角: 主界面圆角弧度可调（滑块写 --radius/--t-r-win，null 跟随主题）',
    html.includes('id="setRadius"') && html.includes('id="radiusVal"') &&
    /function applyRadius/.test(app) &&
    /setProperty\('--radius', config\.cornerRadius \+ 'px'\)/.test(app) &&
    /removeProperty\('--radius'\)/.test(app) &&
    /applyRadius\(config\.cornerRadius \?\? null, false\)/.test(app) &&
    /cornerRadius: null,/.test(main)],
  ['多主题: 分段控件保留（色板模式两键）+ 主题下拉样式',
    /\.seg \{[^}]*flex-wrap:\s*wrap/.test(cssNC) && /\.theme-select\s*\{/.test(cssNC)],
  ['css: MD3 tonal palette 变量 + 形状标度',
    css.includes('--md3-primary:') && css.includes('--md3-shape-xl: 28px') &&
    css.includes('--md3-shape-l: 16px')],
  ['css: MD3 主表面是平的 tonal 色（alpha 跟随透明度滑块）',
    /* v2.6.9b：透明度耦合放宽（0.74+0.26a 肉眼看不见，改成 0.34+0.66a） */
    /rgb\(var\(--md3-surface-rgb\) \/ calc\(0\.34/.test(cssNC)],
  ['css: --t-veil 与 background 声明在同一条规则内（否则整条声明作废）',
    // v2.5.0：md3 在本体；角色主题的 veil 规则在各自包里（那里面的 `{` 前没空格）
    /--t-veil:[\s\S]*?background:\s*var\(--t-veil\)/.test(ruleBlockFrom('body.theme-md3 .glass-veil {')) &&
    PACK_IDS.every((t) => /--t-veil:[\s\S]*?background:\s*var\(--t-veil\)/.test(ruleInTheme(t, 'body.theme-' + t + ' .glass-veil')))],
  ['css: MD3 关掉折射并隐藏 sheen/边光环',
    /body\.theme-md3 \.glass-warp[\s\S]*?filter:\s*none\s*!important/.test(cssNC) &&
    /body\.theme-md3 \.sheen/.test(cssNC)],
  ['css: MD3 state layer + ripple', /body\.theme-md3 \.item::before/.test(cssNC) &&
    /@keyframes md3-ripple/.test(cssNC)],
  ['app.js: applyTheme / applyPalette / spawnRipple',
    app.includes('function applyTheme') && app.includes('function applyPalette') &&
    app.includes('function spawnRipple')],
  ['app.js: 取色面板动态主题显示 / 固定配色主题隐藏并提示（不留"没反应"的入口）',
    /box\.classList\.toggle\('hidden', fixed\)/.test(app) &&
    /hint\.classList\.toggle\('hidden', !fixed\)/.test(app) &&
    !/toggle\('hidden',\s*!isMd3\)/.test(app)],
  ['app.js: 手动选色有防抖即时预览 + accentPicked 守卫',
    /function accentLivePreview/.test(app) && /accentInputTimer/.test(app) &&
    /accentPicked = true/.test(app) && /config\.accentPicked === true/.test(app)],
  ['app.js: 预览模式用本地近似算法派生调色板（不再恒返回 null）',
    /function previewPalette/.test(app) && /PREVIEW_ROLE_TONE/.test(app) &&
    !/getPalette:\s*\(\) => Promise\.resolve\(null\)/.test(app)],
  ['app.js: ripple 只在 MD3 生效', (app.match(/currentTheme !== 'md3'/g) || []).length >= 2],
  ['配置: productName = FClassPal', srcPkg.build && srcPkg.build.productName === 'FClassPal'],
  ['配置: appId = top.fangyum.classpal', srcPkg.build && srcPkg.build.appId === 'top.fangyum.classpal'],
  ['配置: artifactName = FClassPal-${version}.exe',
    srcPkg.build && srcPkg.build.artifactName === 'FClassPal-${version}.exe'],
  ['配置: win.icon 指向 build/icon.ico', srcPkg.build && srcPkg.build.win && srcPkg.build.win.icon === 'build/icon.ico'],
  ['资产: build/icon.ico 与 icon.png 存在',
    fs.existsSync('build/icon.ico') && fs.existsSync('build/icon.png')],
  ['main: BrowserWindow 挂 icon（开发模式/alt-tab 也有图标）',
    /icon:\s*fs\.existsSync\(path\.join\(__dirname, 'build', 'icon\.ico'\)\)/.test(main)],
  /* v2.6.0 起改为钉当前版本：dist 会清旧产物，钉死 2.4.6 的老断言只会永远假红 */
  ['产物: 便携 exe 已生成（当前版本）', fs.existsSync('dist/FClassPal-' + srcPkg.version + '.exe')],
  /* 版本一致性（不再钉死某个号）：源码版本 = README 徽章 = CHANGELOG 有对应小节
   * = dist 里真有这个版本的 exe。改版本只改 package.json 一处，其余不同步就判红。 */
  ['配置: 版本号三处同源（package.json / README 徽章 / CHANGELOG 小节）',
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(srcPkg.version) &&
    /* 徽章里预发布版本要把「-」写成「--」，shields 才认 */
    readme.includes('version-' + srcPkg.version.replace(/-/g, '--') + '-orange') &&
    new RegExp('##\\s*v' + srcPkg.version.replace(/\./g, '\\.') + '\\s*—').test(changelog)],
  ['配置: dist 里存在当前版本的便携 exe（防发版发了上一版产物）',
    fs.existsSync('dist/FClassPal-' + srcPkg.version + '.exe')],
  ['配置: 预览模式版本号与 package.json 同源（曾经漂成 2.4.3）',
    new RegExp("getAppVersion: \\(\\) => Promise\\.resolve\\('" +
      srcPkg.version.replace(/\./g, '\\.') + "'\\)").test(app)],
  ['配置: 已移除 package.json description（exe 属性不再带描述）',
    srcPkg.description === undefined],
  ['author = YU（用户在远端改的大写）', srcPkg.author === 'YU'],
  ['main: moveBottom 置底', main.includes('moveBottom')],
  ['main: keepBottom 状态', main.includes('keepBottom')],
  ['main: focus 时压回底层', main.includes("on('focus'")],
  ['main: 不再 alwaysOnTop 置顶创建', /alwaysOnTop:\s*false/.test(main)],
  ['main: set-keep-bottom IPC', main.includes("'set-keep-bottom'")],
  ['preload: setKeepBottom', pre.includes('setKeepBottom')],
  ['app.js: keepBottom 默认开', app.includes('keepBottom: true')],
  ['app.js: 置底开关联动', app.includes("$('setBottom')")],
  ['html: 窗口置底开关', html.includes('id="setBottom"') && html.includes('窗口置底')],
  ['html: 无旧置顶开关', !html.includes('setTop') && !html.includes('始终置顶')],
  ['托盘提示 = FClassPal', main.includes("setToolTip('FClassPal')")],
  ['v2.3.0: 位移贴图是 PNG data URL（feImage 不再渲染 JPEG）',
    /'data:image\/png;base64,/.test(mapJs) && !/data:image\/jpeg/.test(mapJs)],
  ['v2.3.0: 关于区块（版本号占位 / 作者 / GitHub 按钮）',
    html.includes('id="aboutVersion"') && html.includes('id="aboutGithub"') &&
    html.includes('作者 YU')],
  ['v2.3.0: app.js 填版本号 + GitHub 链接走 openExternal',
    /API\.getAppVersion\(\)\.then/.test(app) &&
    app.includes("'https://github.com/fangyugit/FClassPal'")],
  ['v2.3.0: main 提供版本号 IPC + open-external 域名白名单',
    main.includes("ipcMain.handle('get-app-version'") &&
    main.includes("ipcMain.handle('open-external'") &&
    /\^https:\\\/\\\/github\\\.com\\\//.test(main)],
  ['v2.3.0: preload 暴露 getAppVersion / openExternal',
    pre.includes('getAppVersion') && pre.includes('openExternal')],
  ['v2.3.1: 苹果滑块作用域锁在玻璃主题（轨道两段式；拇指隐藏由珠子接管）',
    /body\.theme-glass input\[type="range"\]::-webkit-slider-runnable-track/.test(css) &&
    /var\(--md3-primary[^)]*\) 0 var\(--sl-fill/.test(css) &&
    /body\.theme-glass \.sl-wrap input\[type="range"\]::-webkit-slider-thumb\s*\{\s*\n\s*opacity: 0;/.test(css)],
  ['v2.3.1: 其他主题滑块未被苹果风污染（md3 轨道里没有 systemFill 灰）',
    !/body\.theme-md3 input\[type="range"\]::-webkit-slider-runnable-track\s*\{[^}]*120, 120, 128/.test(css)],
  ['v2.3.1: app.js 填充段同步（事件委托 + 写 value 后补刷）',
    /document\.addEventListener\('input', \(e\) => syncRangeFill\(e\.target\), true\)/.test(app) &&
    /opacityRange\.value = v;\s*\n\s*syncRangeFill\(opacityRange\)/.test(app)],
  ['v2.3.1: glass 主题挂 theme-glass 标记类（v2.6.5 起由 GLASS_FAMILY 族清单判定）',
    /classList\.toggle\('theme-glass', GLASS_FAMILY\.indexOf\(t\) >= 0\)/.test(app)],
  ['v2.3.1: overLight 链路（阈值 / 状态类 / 折射减半 / 实时采样 / 静态接线）',
    /const OVER_LIGHT_LUM = 0\.62/.test(app) &&
    /setDisplacementScale\(on \? 0\.5 : 1\)/.test(app) &&
    /querySelectorAll\('#liquidGlass feDisplacementMap'\)/.test(app) &&
    /sampleRealtimeLuminance\(\)/.test(app) &&
    /applyOverLight\(info\.luminance\)/.test(app)],
  ['v2.3.1: main 壁纸亮度采样并随 wallInfo 下发',
    /function wallpaperLuminance\(file\)/.test(main) &&
    /luminance: wallpaperLuminance\(file\)/.test(main)],
  ['v2.3.1: html 三个 feDisplacementMap 有 id（overLight 改 scale 用）',
    html.includes('id="lgDispR"') && html.includes('id="lgDispG"') &&
    html.includes('id="lgDispB"')],
  ['v2.3.1: overLight 视觉（--lg-blur 14px + 薄墨），仅玻璃主题',
    /* v2.6.9b：--lg-blur 乘「主界面背景模糊度」（--blur-bg-mul） */
    /body\.theme-glass\.over-light\s*\{\s*\n(?:\s*\/\*[^\n]*\*\/\s*\n)?\s*--lg-blur: calc\(14px \* var\(--blur-bg-mul, 1\)\);/.test(css) &&
    /rgba\(10, 14, 30, 0\.22\)/.test(css)],
  ['v2.3.1: 液态玻璃珠（贴图 alpha=形状遮罩 + 药丸距离场 + 主贴图禁用兜底）',
    /const r = d \/ R;/.test(app) &&
    /px\[q \+ 3\] = Math\.round\(ss\(1\.03, 0\.97, r\) \* 255\)/.test(app) &&
    !/makeBeadMap\(\) \|\|/.test(app) &&
    !/EDGE_CIRCLED/.test(app)],
  ['v2.3.2: 液态玻璃珠药丸形（34x22 + border-radius:999px + 中间透明 + feImage none 拉伸）',
    /body\.theme-glass \.sl-bead\s*\{[\s\S]{0,700}?width: var\(--sl-bead-w, 34px\)/.test(css) &&
    /body\.theme-glass \.sl-bead\s*\{[\s\S]{0,700}?border-radius: 999px/.test(css) &&
    /inset 0 0 5px 1px rgba\(255, 255, 255, 0\.38\)/.test(css) &&
    /input\[type="range"\]:active ~ \.sl-bead\s*\{[\s\S]{0,120}?scale\(1\.42\)/.test(css) &&
    /dstMap\.setAttribute\('preserveAspectRatio', 'none'\)/.test(app)],
  ['v2.4.0: 黑暗模式（body.dark 黑纱 veil + Monet 暗色方案 isDark + 只压表面不动强调色）',
    /body\.dark \.glass-veil\s*\{[\s\S]{0,700}?rgba\(6, 8, 14, calc\(0\.62 \* var\(--glass-alpha\)\)\)/.test(css) &&
    /body\.dark:not\(\.dyn\) \{[\s\S]{0,900}?--md3-surface: #0F1116/.test(css) &&
    /new monet\.SchemeTonalSpot\(hct, !!isDark, 0\)/.test(main) &&
    /p\.dark = !!isDark;/.test(main) &&
    /classList\.toggle\('dark', a === 'dark'\)/.test(app)],
  ['★ v2.4.0 花屏事故守卫：CSS 里不存在裸 body.theme-* / body.dark 选择器（逗号紧跟类名）',
    !/(^|\n)body\.theme-[a-z0-9]+,(\s*\n|\s*\{)/.test(css) &&
    !/(^|\n)body\.dark,/.test(css) &&
    /body\.theme-glass \.sl-bead \{/.test(css) &&
    /body\.theme-glass\.lg-ready \.sl-bead \{/.test(css)],
  ['v2.4.0: 自定义背景图（选图 IPC + 蒙版渐变 + 模糊补偿缩放 + 顶替壁纸）',
    /ipcMain\.handle\('pick-background'/.test(main) &&
    /function customBackgroundFile\(cfg\)/.test(main) &&
    /layers\.push\('linear-gradient\(rgba\(255, 255, 255, '/.test(app) &&
    /if \(bgIsOn\(\)\) return;/.test(app) &&
    /body\.bg-custom \.env-layer/.test(css) &&
    /id="bgFitSelect"/.test(html)],
  ['★ v2.4.1 点不动事故守卫：body 状态标记类没有被写成裸「.类名」规则（会命中 body）',
    // 裸 `.bg-custom` 曾让 body 吃到 position:absolute + pointer-events:none，
    // 再顺着继承糊满整棵子树 → 界面看着完好却一个都点不动
    ['bg-custom', 'dark', 'dyn', 'lg-ready', 'over-light', 'preview', 'realtime']
      .every((m) => !new RegExp('(^|,)\\s*\\.' + m.replace(/-/g, '\\-') + '\\s*(,|\\{)', 'm')
        .test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) &&
    /#bgCustom \{/.test(css) &&
    /class="bg-layer"/.test(html) &&
    !/class="bg-custom"/.test(html) &&
    /\.widget \{[\s\S]{0,900}?pointer-events:\s*auto/.test(css)],
  ['v2.4.0: 已下线主题回收（配置里存着 transparent 时收回 glass）',
    /if \(config\.theme === 'transparent'\) \{[\s\S]{0,80}?config\.theme = 'glass';/.test(main)],
  ['★ v2.4.2 图标外观：body 状态标记类都在"裸类名①"守卫名单里',
    // ic-ring / ic-none / ic-contain / ic-shape 挂在 body 上。写成裸 `.ic-ring{...}`
    // 会命中 body 本身，一旦那条规则带 position/pointer-events 就整片界面点不动（v2.4.1 真事故）
    ['bg-custom', 'dark', 'dyn', 'lg-ready', 'over-light', 'preview', 'realtime',
      'ic-ring', 'ic-none', 'ic-contain', 'ic-shape']
      .every((m) => !new RegExp('(^|,)\\s*\\.' + m.replace(/-/g, '\\-') + '\\s*(,|\\{)', 'm')
        .test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) &&
    /body\.ic-ring \.item-icon\.item-icon,/.test(css) &&
    /body\.ic-none \.item-icon\.item-icon,/.test(css) &&
    /body\.ic-shape \.item-icon\.item-icon,/.test(css) &&
    /body\.ic-contain \.item-icon img,/.test(css)],
  ['★ v2.4.2/3 图标外观：选择器刻意重复类名压过主题块（(0,3,1) > (0,2,1)，不靠文件顺序）',
    /body\.ic-ring \.item-icon\.item-icon,\s*\nbody\.ic-ring \.icon-preview\.icon-preview \{/.test(css) &&
    /body\.ic-none \.icon-preview\.icon-preview \{/.test(css)],
  ['★ v2.4.3 描边色：一套解析链管三种取色策略，末层必须是确定值',
    // 自定义属性取不到值会让整条声明在计算期作废，border-color 是非继承属性，
    // 作废后落到 initial = currentColor —— 描边变成文字色，那是另一种 bug
    /--ic-c: var\(--ic-ring-c, var\(--t-accent, var\(--accent\)\)\)/.test(css) &&
    /border-color: var\(--ic-c\)/.test(css) &&
    /--accent\s*:/.test(css)],
  ['★ v2.4.3 跟随主题：靠 CSS 回退链，**不写任何 JS 颜色钩子**（否则换主题会留下陈旧色）',
    // theme 模式下 JS 一个颜色变量都不写 → --ic-ring-c 未定义 → 回退到 --t-accent
    /body\.classList\.toggle\('ic-ring',/.test(app) &&
    /function iconRingColorFor[\s\S]{0,900}?return '';/.test(app) &&
    // 「跟随主题」分支里不允许出现"算出颜色再写变量"的代码 —— 那正是要避免的钩子
    !/iconBorder === 'theme'[\s\S]{0,400}?setProperty\('--ic-ring-c'/.test(app)],
  ['★ v2.4.3 外发光/底色：透明度用 color-mix 现算（跟随主题模式才能免钩子自动变色）',
    /drop-shadow\(0 5px 11px color-mix\(in srgb, var\(--ic-c\) 45%, transparent\)\)/.test(css) &&
    /background: color-mix\(in srgb, var\(--ic-c\) 20%, transparent\)/.test(css)],
  ['★ v2.4.2 外发光：drop-shadow 只给三个长度（它没有 spread，多写一个会静默作废整条 filter）',
    // 真事故：写成 drop-shadow(0 5px 11px -2px var(--ic-glow)) →
    // 解析期整条声明作废、不报错，computed filter 变成 none，外发光凭空消失。
    // 这里查"四个连续长度"（规范里 drop-shadow 最多三个长度，第四个就是 spread）。
    // 注意别去 indexOf 找"第一条 drop-shadow"：style.css 里早有别的元素在用
    // drop-shadow(0 2px 4px rgb(...))，抓到它就会得到一串无关数字。
    !/drop-shadow\(\s*(?:-?(?:\d+|\d*\.\d+)(?:px|r?em|%|vw|vh|vmin|vmax|ch|ex|pt|pc|cm|mm|in|q)?\s+){3}-?(?:\d+|\d*\.\d+)(?:px|r?em|%|vw|vh|vmin|vmax|ch|ex|pt|pc|cm|mm|in|q)?(?=[\s,)])/.test(css) &&
    /filter: drop-shadow\(0 5px 11px color-mix/.test(css)],
  ['v2.4.2 图标外观：底色层 absolute（不参与 item-icon 的 flex 居中排布）',
    /body\.ic-ring \.item-icon::before,[\s\S]{0,120}?position: absolute;/.test(css)],
  ['v2.4.2 图标外观：img 的 object-fit 读 --ic-fit（主界面 + 弹窗预览两处）',
    (css.match(/object-fit: var\(--ic-fit, cover\)/g) || []).length >= 2],
  ['★ v2.4.2：--ic-fit / --ic-pad / 状态类都写在 body 上（#itemModal 是 #widget 的兄弟，挂 #widget 弹窗读不到）',
    /const body = document\.body;/.test(app) &&
    /body\.style\.setProperty\('--ic-fit', fit\)/.test(app) &&
    /body\.style\.setProperty\('--ic-pad',/.test(app) &&
    !/widget\.style\.setProperty\('--ic-fit'/.test(app)],
  ['v2.4.2 图标外观：状态类 toggle 到 body（ic-ring 有色 / ic-none 透明 / ic-contain 内部）',
    /body\.classList\.toggle\('ic-ring',/.test(app) &&
    /body\.classList\.toggle\('ic-none', bd === 'none'\)/.test(app) &&
    /body\.classList\.toggle\('ic-contain', fit === 'contain'\)/.test(app)],
  ['v2.4.3 图标外观：颜色来源只在一处决定（自定义 > 图自己的主色 > CSS 回退主题色）',
    /function iconRingColorFor/.test(app) &&
    /const custom = normalizeHex\(config\.iconRingColor\);\s*\n\s*if \(custom && config\.iconBorder !== 'none'\) return custom;/.test(app) &&
    // 透明必须能盖过自定义色：上面那行已经保证，这里再钉死"none 时不写任何色"
    /if \(config\.iconBorder === 'none'\)[\s\S]{0,200}?body\.classList\.toggle\('ic-none', true\)/.test(app) === false ||
    /bd !== 'glass' && bd !== 'none'/.test(app)],
  ['★ v2.4.3 自定义色管所有图标类型：refreshIconLook 只有一遍遍历（分"图片写/非图片清"会把自定义色清掉）',
    // 真事故：预设 SVG / 字符图标没有取色源，被当成"该清变量"的一类，
    // 结果设了自定义色只有图片图标变色。统一交给 iconRingColorFor() 决定。
    /document\.querySelectorAll\('\.item-icon, \.icon-preview'\)\.forEach\(\(el\) => \{[\s\S]{0,200}?applyIconColorVars\(el, img \? img\.getAttribute\('src'\) : ''\)/.test(app) &&
    !/el\.querySelector\('img'\) \? el\.style\.removeProperty/.test(app)],
  ['★ v2.4.2 图标取色：并发批次的刷新不能丢（Promise 串行化 + 落地后按差集重算）',
    // 用布尔标志"有批次在跑就 return"会把并发刷新静默吞掉：
    // 切到自动取色的同时保存了新图标 → 第二次调用啥也没干 → 图标一直是主题色
    /let iconColorsInFlight = null/.test(app) &&
    /if \(iconColorsInFlight\) \{ try \{ await iconColorsInFlight; \}/.test(app) &&
    /const want = \(paths \|\| \[\]\)\.filter\(\(p\) => p && !iconColors\.has\(p\)\)/.test(app) &&
    !/iconColorsPending/.test(app)],
  ['v2.4.2 图标取色：取不到色也记 null 缓存（避免每次 render 重问主进程）',
    /iconColors\.set\(p, got\[p\] \|\| null\)/.test(app)],
  ['v2.4.2 图标外观：切开关走就地刷新，不重建 DOM（否则重放 t-enter 入场动画）',
    // render() 会给每个格子加 t-enter 入场动画，切个开关整套重放会很跳。
    // ★ 判"函数体里有没有 render()"不能直接用 [\s\S]{0,N} 开窗：
    //   setIconBorder 后面隔着几十行就是 `/* ---- 渲染 ---- */ function render() {`，
    //   窗口一大就把下一个函数的 render() 数进来，得到永远为红的假失败。
    //   这里按"函数头 → 第一个行首 }"切出真正的函数体再判。
    (function () {
      const fnBody = (name) => {
        const i = app.indexOf('function ' + name + '(');
        if (i < 0) return null;
        const j = app.indexOf('\n}', i);
        return j < 0 ? null : app.slice(i, j);
      };
      const names = ['setIconFit', 'setIconBorder', 'setIconShape', 'setIconRadius',
        'setIconRingColor', 'refreshIconLook'];
      const bodies = names.map(fnBody);
      if (bodies.some((b) => b === null)) return false;
      return bodies.every((b) => !/\brender\(\)/.test(b));
    })() &&
    /config\.iconFit = next;\s*\n\s*syncSettingsControls\(\);\s*\n\s*refreshIconLook\(\);\s*\n\s*persist\(\);/.test(app) &&
    /config\.iconBorder = next;\s*\n\s*syncSettingsControls\(\);\s*\n\s*refreshIconLook\(\);\s*\n\s*persist\(\);/.test(app)],
  ['v2.4.3 图标外观：三个新 setter 也走就地刷新 + 落盘',
    /function setIconShape[\s\S]{0,420}?refreshIconLook\(\)/.test(app) &&
    /function setIconRadius[\s\S]{0,420}?refreshIconLook\(\)/.test(app) &&
    /function setIconRingColor[\s\S]{0,520}?persist\(\)/.test(app)],
  ['★ v2.4.3 「内部」= 完整落在边框形状内：内缩量 = 0.2929 × 圆角半径百分比',
    // 只写 object-fit: contain 是内切于**方框**，方形图的四角照样顶在圆外被切掉。
    // 0.2929 = 1 - 1/√2 的一半（正方形内切于圆角矩形的解析解）。
    /\(0\.2929 \* radiusPct\)\.toFixed\(2\)/.test(app) &&
    /body\.ic-contain \.item-icon img,[\s\S]{0,120}?padding:\s*var\(--ic-pad, 0\)/.test(css)],
  ['★ v2.4.3 内缩只作用于 contain 模式（cover 模式照旧铺满、由 overflow:hidden 裁）',
    !/\.item-icon img \{[\s\S]{0,260}?padding:\s*var\(--ic-pad/.test(css) &&
    /\.item-icon img \{[\s\S]{0,260}?box-sizing:\s*border-box/.test(css) &&
    /\.icon-preview img \{[\s\S]{0,260}?box-sizing:\s*border-box/.test(css)],
  ['★ v2.4.3 形状=跟随主题：不写 --ic-rad、不挂 ic-shape（十套主题各自的形状语言要活着）',
    /body\.classList\.toggle\('ic-shape', shape !== 'auto'\)/.test(app) &&
    /body\.style\.removeProperty\('--ic-rad'\)/.test(app) &&
    /function measureIconRadiusPct/.test(app) &&
    /measured === null \? 50 : measured/.test(app)],
  ['★ v2.4.3 换主题要重算内缩几何（否则 MD3 会沿用玻璃的 14.65%，白白多留一圈白）',
    /* 窗口卡的是顺序不是距离：v2.6.6 在 refreshIconLook 与 syncThemeSelect 之间
     插了 lg2 的模糊/标签同步两行，400 字符窗口就装不下了（断言本意不是量字数） */
    /function applyTheme[\s\S]{0,3200}?refreshIconLook\(\);[\s\S]{0,900}?syncThemeSelect\(\);/.test(app) &&
    /render\(\);[\s\S]{0,320}?refreshIconLook\(\);/.test(app)],
  ['v2.4.2 图标外观：首帧就带着颜色渲染（init 里 auto 模式先 await 取色再 render）',
    /if \(config\.iconBorder === 'auto' && !config\.iconRingColor\) \{[\s\S]{0,200}?await ensureIconColors\(\)[\s\S]{0,120}?render\(\);/.test(app)],
  ['v2.4.2 图标外观：弹窗预览也用未保存的图去取色（选图即见效果）',
    /function syncPreviewIconColor\(\)/.test(app) &&
    /fetchIconColors\(\[path\]\)/.test(app) &&
    /syncPreviewIconColor\(\)/.test(app)],
  ['v2.4.2 主进程：图标取色跳过透明像素（否则主色恒为黑，每个图标都套黑圈）',
    /if \(buf\[i \+ 3\] < 8\) continue;/.test(main) && /ICON_SAMPLE_DIM = 32/.test(main)],
  ['v2.4.2 主进程：图标取色关掉 Score 的 filter（默认过滤会拒绝低饱和候选→塌回回退紫）',
    /filter: false/.test(main) && /ipcMain\.handle\('get-icon-colors'/.test(main) &&
    /function iconColorFromFile/.test(main)],
  ['v2.4.2 主进程：取色缓存键含 mtime（换图立刻重新取色）',
    /iconColorKey/.test(main) && /mtimeMs/.test(main)],
  ['v2.4.2 preload 暴露 getIconColors；app.js 只在函数存在时才调',
    /getIconColors: \(paths\) => ipcRenderer\.invoke\('get-icon-colors', paths\)/.test(pre) &&
    /typeof API\.getIconColors !== 'function'/.test(app)],
  ['v2.4.2/3 配置项：五个图标外观键的默认值（全部等于"现在的样子"）',
    /iconFit: 'cover',/.test(mainNC) && /iconBorder: 'glass',/.test(mainNC) &&
    /iconShape: 'auto',/.test(mainNC) && /iconRadius: 22,/.test(mainNC) &&
    /iconRingColor: '',/.test(mainNC)],
  /* v2.5.2：奶蛙 id 'milk' → 'NaiWa'。老配置里 theme / themeOrder 还写着 'milk'，
   * 而随包附带的旧 milk.fcpt 已经不在包里了 —— 不迁移的话升级用户会停在
   * "主题指向一个不存在的包"，界面直接退回玻璃底。
   * ★ 顺序是这条迁移的全部难点：随包主题**不是开机自动安装的**（要用户点"一键装随包"），
   *   所以直接改 id 等于把用户从奶蛙踹回玻璃底，比不迁移更糟。必须先装包、再改指向、
   *   最后才删旧包；拿不到新包就维持原样。 */
  ['v2.5.2 配置迁移：老配置的 milk → NaiWa（单个标记键位，跑一次即止）',
    /themeMigratedToNaiWa/.test(mainNC) &&
    /const wasOnMilk = config\.theme === 'milk';/.test(mainNC) &&
    /id === 'milk' \? 'NaiWa' : id/.test(mainNC) &&
    /path\.join\(CONFIG_DIR, 'themes', 'milk'\)/.test(mainNC)],
  ['v2.5.2 迁移顺序：先装 NaiWa 包再改指向，且只在不再指向 milk 时才删旧包目录',
    /if \(wasOnMilk && naiReady\) config\.theme = 'NaiWa';/.test(mainNC) &&
    /if \(wasOnMilk && !naiReady\) \{\s*naiReady = installBundledPack\('NaiWa'\);/.test(mainNC) &&
    /if \(config\.theme !== 'milk'\) \{/.test(mainNC)],
  ['v2.5.2 随包安装抽成 installBundledPack()，升级兜底与 id 迁移共用一份实现',
    /function installBundledPack\(id\) \{/.test(mainNC) &&
    /if \(installBundledPack\(id\)\) return;/.test(mainNC)],
  ['v2.5.2 主题名表跟着改名（.fcps 方案导出不该把 NaiWa 显示成裸 id）',
    /NaiWa: '奶蛙'/.test(mainNC) && !/\bmilk:/.test(mainNC)],
  ['v2.5.2 主题包 id 清单三处同步（_check / smoke-test / _palettecheck 都不许留 milk）',
    PACK_IDS.indexOf('NaiWa') >= 0 && PACK_IDS.indexOf('milk') < 0 &&
    smokeIds.indexOf('NaiWa') >= 0 && smokeIds.indexOf('milk') < 0 &&
    paletteIds.indexOf('NaiWa') >= 0 && paletteIds.indexOf('milk') < 0],
  /* 安卓侧同一件事：配置在 WebView 的 localStorage 里，loadCfg 里做同名迁移。
   * 安卓不删旧包目录（主题包是用户自己导进 Android/data/<包名>/files/themes 的）。 */
  ['v2.5.2 安卓侧同步迁移：mobile-bridge 的 loadCfg 有 themeMigratedToNaiWa 分支',
    /themeMigratedToNaiWa/.test(bridge) &&
    /if \(base\.theme === 'milk'\) base\.theme = 'NaiWa';/.test(bridge) &&
    /if \(seenOrder\[id\]\) return false;/.test(bridge)],
  ['v2.4.2/3 配置项：渲染层只做"非法值收回默认"，不另立一套默认值（避免两边打架）',
    /if \(config\.iconFit !== 'contain'\) config\.iconFit = 'cover';/.test(app) &&
    /\['glass', 'auto', 'theme', 'none'\]\.indexOf\(config\.iconBorder\) < 0\) config\.iconBorder = 'glass';/.test(app) &&
    /\['circle', 'rounded', 'square'\]\.indexOf\(config\.iconShape\) < 0\) config\.iconShape = 'auto';/.test(app) &&
    /config\.iconRingColor = normalizeHex\(config\.iconRingColor\);/.test(app)],
  ['v2.4.2/3 预览 mock 与 DEFAULT_CONFIG 对齐（缺键会让面板读出一堆空值）',
    /iconFit: 'cover', iconBorder: 'glass',/.test(app) &&
    /iconShape:\s*'auto', iconRadius:\s*22, iconRingColor:\s*''/.test(app)],
  ['v2.4.2/3 UI：设置面板四组控件 + 圆角滑块 + 边框颜色自定义 + 弹窗预览容器',
    html.includes('id="iconFitSeg"') && html.includes('id="iconBorderSeg"') &&
    html.includes('id="iconShapeSeg"') && html.includes('id="iconRadius"') &&
    html.includes('id="iconRadiusRow"') && html.includes('id="iconRingColor"') &&
    html.includes('id="btnIconRingClear"') &&
    html.includes('data-fit="contain"') && html.includes('data-fit="cover"') &&
    html.includes('data-border="auto"') && html.includes('data-border="theme"') &&
    html.includes('data-border="none"') &&
    html.includes('data-shape="auto"') && html.includes('data-shape="circle"') &&
    html.includes('data-shape="rounded"') && html.includes('data-shape="square"') &&
    html.includes('id="iconPreview"')],
  ['v2.4.3 事件绑定：形状 seg / 圆角滑块 / 颜色取色器 / 恢复默认按钮',
    /iconShapeSeg\.addEventListener\('click'/.test(app) &&
    /iconRadiusEl\.addEventListener\('input'/.test(app) &&
    /iconRingColorEl\.addEventListener\('change'/.test(app) &&
    /\$\('btnIconRingClear'\)\.addEventListener\('click'/.test(app)],
  ['v2.4.3 圆角大小只在「圆角」形状下露出（调了没反应的控件不该出现）',
    /rRow\.classList\.toggle\('hidden', shape !== 'rounded'\)/.test(app)],
  ['★ v2.4.2 用户报的按钮溢出：选择图片 / 清除 移出 30×30 的 .size-controls',
    // .size-controls 是 30×30 的方形图标按钮容器，被复用去装文字按钮后
    // `.size-controls button`(0,1,1) 压过 `.text-btn`(0,1,0)，又把按钮挤成 30px 宽，
    // 而容器没有 overflow:hidden → 文字直接溢出到框外
    /\.btn-row \{ display: flex;/.test(css) &&
    /\.size-controls button\.text-btn \{ width: auto; height: auto; \}/.test(css) &&
    /\.text-btn \{[\s\S]{0,300}?white-space: nowrap;/.test(css) &&
    !/<div class="size-controls" id="bgRow"/.test(html)],
  ['★ v2.4.4 统一图标风格：iconMonoActive 要求 contain（它是「内部」的附加项，裁剪下让位）',
    /function iconMonoActive\(\)\s*\{[^}]*config\.iconFit === 'contain'/.test(app)],
  ['★ v2.4.4 统一色由 body 一处下发（逐图标写内联值会把"一个色"拆成 N 份）',
    /body\.classList\.toggle\('ic-mono', iconMonoActive\(\)\)/.test(app) &&
    /iconMonoActive\(\) && normalizeHex\(config\.iconRingColor\)\)[\s\S]{0,140}?setProperty\('--ic-ring-c'[\s\S]{0,140}?removeProperty\('--ic-ring-c'\)/.test(app)],
  ['★ v2.4.4 统一模式下逐图标取色一律返回空（返回 \'\'=交给 CSS 回退）',
    /function iconRingColorFor[\s\S]{0,120}?if \(iconMonoActive\(\)\) return '';/.test(app)],
  ['★ v2.4.4 蒙版变量：从元素自己的 <img> 取（img.src 已编码），关掉时真清掉，同一次遍历里刷',
    /function applyIconMaskVar\(el\)[\s\S]{0,700}?querySelector\('img'\)[\s\S]{0,700}?removeProperty\('--ic-mask'\)[\s\S]{0,700}?setProperty\('--ic-mask',/.test(app) &&
    /querySelectorAll\('\.item-icon, \.icon-preview'\)\.forEach\(\(el\) => \{[\s\S]{0,260}?applyIconMaskVar\(el\)/.test(app)],
  ['★ v2.4.4 CSS：蒙版层几何与图片内容盒一致（inset=--ic-pad / contain），且用 :has(img) 限定',
    /body\.ic-mono \.item-icon:has\(img\)::after[\s\S]{0,900}?inset:\s*var\(--ic-pad, 0\)[\s\S]{0,900}?mask-image:\s*var\(--ic-mask\)[\s\S]{0,900}?mask-size:\s*contain/.test(css) &&
    // 选择器是两个（.item-icon.item-icon + .icon-preview.icon-preview）的列表，别锚成单选择器加 {
    /body\.ic-mono \.item-icon\.item-icon,[\s\S]{0,200}?--ic-c: var\(--ic-ring-c, var\(--t-accent, var\(--accent\)\)\)/.test(css)],
  ['★ v2.4.4 CSS：color 混合保留明暗细节（满幅不透明图标才不会变成纯色方块）+ isolation',
    /body\.ic-mono \.item-icon:has\(img\)::after[\s\S]{0,900}?mix-blend-mode:\s*color/.test(css) &&
    /body\.ic-mono \.item-icon\.item-icon,[\s\S]{0,300}?isolation:\s*isolate/.test(css)],
  ['v2.4.4 事件绑定 + 开关行只在「内部」下露出 + 老配置回收布尔默认',
    /\$\('iconMono'\)\.addEventListener\('change'/.test(app) &&
    /mnRow\.classList\.toggle\('hidden', fitNow !== 'contain'\)/.test(app) &&
    /config\.iconMono = !!config\.iconMono/.test(app) &&
    /function setIconMono\(on\)[\s\S]{0,420}?persist\(\)/.test(app)],
  ['v2.4.4: README / CHANGELOG 已同步到本版（防"发版忘了改文档"）',
    /2\.4\.4/.test(readme) && /CHANGELOG\.md/.test(readme) &&
    /##\s*v2\.4\.4/.test(changelog) && /2\.4\.4/.test(changelog)],
  /* v2.4.5 那条原本是「README 里能搜到 2.4.5」——纯粹的历史字面量，v2.5.2 清理 README
   * 下载表时（原来那几行还写着"FClassPal-2.4.5-linux-*.deb 沿用上一版"）它必然变红。
   * 真正值得守的是"下载表指向当前版本"，所以改成查这个 —— 断言不删，换到正确的位置查。 */
  ['v2.4.5: README 下载表指向当前版本（别再留"沿用上一版"的陈旧行）',
    /* v2.6.9：本轮不发布（只出 Windows 包），下载表仍指上一个真发布页 ——
     * 预发布号时只要求表里有一批能点的 release tag，别去改成不存在的 tag（那是死链）。 */
    (srcPkg.version.indexOf('-') >= 0
      ? /releases\/tag\/v\d+\.\d+\.\d+/.test(readme)
      : readme.includes('releases/tag/v' + srcPkg.version)) &&
    !/沿用上一版/.test(readme) &&
    /* v2.6.8-beta：这轮只出 Windows 包，Linux 行仍指上一版发布页，故跳过该行核对 */
    (srcPkg.version.indexOf('-') >= 0 ||
      /* v2.6.8（2026-11-18 补丁）：Linux 三架构产物齐了，下载表必须指到本版，
       * 原来那条"README 显式说明仍指旧发布页就放行"的兜底随之撤掉。 */
      new RegExp('FClassPal-' + srcPkg.version.replace(/\./g, '\\.') + '-linux-loong64').test(readme)) &&
    /##\s*v2\.4\.5/.test(changelog)],
  ['v2.6.6: 下载链接的 tag 与文件名版本必须一致（tag 指错就是死链，例如把手表包写进新版页）',
    (() => {
      /* 发版时最容易犯的错：整张表批量替换 2.6.5 -> 2.6.6，顺手把「本轮没重打」的
         手表包也指到新 tag 上 —— 而那个资产只在旧 release 里，点开就是 404。
         规则很朴素：URL 里的 tag 版本必须是这个文件名的版本前缀。 */
      const re = /releases\/download\/(v[0-9][^/\s)]*)\/(FClassPal-[^\s)]+)/g;
      let m;
      let n = 0;
      while ((m = re.exec(readme)) !== null) {
        n++;
        const tag = m[1].replace(/^v/, '');
        if (m[2].indexOf('FClassPal-' + tag) !== 0) return false;
      }
      return n > 0;
    })()],
  ['v2.4.5: CHANGELOG 只写新增/改变（本版没有"测试"小节，规范改了）',
    /##\s*v2\.4\.5[\s\S]*?(?=\n##\s|\n*$)/.test(changelog) &&
    !/##\s*v2\.4\.5[\s\S]*?###\s*测试/.test(changelog)],
  ['v2.4.5: 明暗三档（主进程解析 + 渲染层解析 + 第三档按钮）',
    /function resolvedAppearance\(cfg\)/.test(main) &&
    /nativeTheme\.shouldUseDarkColors/.test(main) &&
    /nativeTheme\.on\('updated'/.test(main) &&
    main.includes("'system-appearance-changed'") &&
    pre.includes('getSystemAppearance') &&
    /function resolveDarkValue\(v\)/.test(app) &&
    /function effectiveDark\(\)/.test(app) &&
    html.includes('data-appearance="auto"')],
  ['v2.4.5: get-palette 不再把 auto 折叠成 light（跟随系统要被记住）',
    /get-palette', \(event, patch\) => \{[\s\S]{0,800}?cfg\.appearance = patch\.appearance/.test(main) &&
    /patch\.appearance === 'auto' \|\| patch\.appearance === 'light'/.test(main) &&
    !/patch\.appearance === 'auto' \? 'light' : patch\.appearance/.test(main)],
  ['v2.4.5: 安卓壳就位（装配脚本 / 桥接 / 原生插件 / 出包脚本）',
    fs.existsSync('mobile/tools/assemble-web.js') &&
    fs.existsSync('mobile/web/mobile-bridge.js') &&
    fs.existsSync('mobile/web/mobile.css') &&
    fs.existsSync('mobile/tools/build-apk.js') &&
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java') &&
    fs.existsSync('docs/ANDROID.md')],
  ['v2.4.5: 安卓桥接层在 app.js 之前注入 window.widgetAPI（装配自检保证顺序）',
    /check\.indexOf\('<script src="mobile-bridge\.js"><\/script>'\)/.test(
      fs.readFileSync('mobile/tools/assemble-web.js', 'utf8')) &&
    /atBridge < atApp/.test(fs.readFileSync('mobile/tools/assemble-web.js', 'utf8'))],
  ['v2.4.5: 多平台打包配置（linux deb/tar.gz 双架构 + mac dmg/zip 双架构）',
    !!srcPkg.build.linux && !!srcPkg.build.mac &&
    JSON.stringify(srcPkg.build.linux.target).includes('"x64"') &&
    JSON.stringify(srcPkg.build.linux.target).includes('"arm64"') &&
    JSON.stringify(srcPkg.build.mac.target).includes('"x64"') &&
    JSON.stringify(srcPkg.build.mac.target).includes('"arm64"') &&
    srcPkg.build.linux.artifactName === 'FClassPal-${version}-linux-${arch}.${ext}' &&
    srcPkg.build.mac.artifactName === 'FClassPal-${version}-mac-${arch}.${ext}'],
  /* v2.6.0 起改为钉当前版本：Windows 上本来只能打 tar.gz（deb 缺 fpm），
   * 老断言钉 2.4.5 的 deb 文件名，dist 一清就永远假红 */
  ['v2.4.5: Linux 产物已生成（x64 + arm64 + loong64 的 tar.gz，当前版本）',
    /* v2.6.8-beta：预发布轮次只打 Windows，带「-」的版本号跳过这条。
     * v2.6.8（2026-11-18 补丁）：Linux 三架构补齐，"README 有说明就放行"的
     * 兜底撤掉 —— 正式版就必须真有这三份文件。 */
    srcPkg.version.indexOf('-') >= 0 ||
    (fs.existsSync('dist/FClassPal-' + srcPkg.version + '-linux-x64.tar.gz') &&
    fs.existsSync('dist/FClassPal-' + srcPkg.version + '-linux-arm64.tar.gz') &&
    fs.existsSync('dist/FClassPal-' + srcPkg.version + '-linux-loong64.tar.gz'))],
  ['v2.3.2: 进度条跟随（--sl-fill 不在 input 上声明 + syncRangeFill 清元素自身陈旧变量）',
    !/body\.theme-glass input\[type="range"\]\s*\{[^}]*--sl-fill\s*:/.test(css) &&
    /el\.style\.removeProperty\('--sl-fill'\)/.test(app) &&
    /syncRangeFill\(\$\('setOpacity'\)\)/.test(app) &&
    /syncRangeFill\(\$\('setRadius'\)\)/.test(app)],
  ['v2.2.4: 首次启动种子只有一个「希沃应用」空分组',
    /name:\s*'希沃应用',\s*\n\s*items:\s*\[\]/.test(mainNC)],
  ['v2.2.4: 种子里不再预置任何示例快捷方式',
    !/希沃学苑/.test(mainNC) && !/希沃白板5/.test(mainNC) && !/易\+官网/.test(mainNC)],
  ['v2.2.4: 预览 mock 与种子对齐（空希沃应用分组）',
    /name:\s*'希沃应用',\s*items:\s*\[\]/.test(app)],
  ['v2.2.4: 标题栏默认 FClassPal（html + 全部 fallback）',
    /* v2.7.0-beta3：BUILTIN_LABEL 里现在真的有「管家助手」这个主题名了，
     * 所以这条不再靠"代码里不许出现管家助手"兜底，改成直接数 FClassPal 的
     * fallback 处数（少一处就红）。 */
    html.includes('value="FClassPal"') && html.includes('<title>FClassPal</title>') &&
    (app.match(/\|\| 'FClassPal'/g) || []).length >= 6],
  ['U盘弹出修复仍在', main.includes('CM_Request_Device_EjectW')],

  /* ---------------- v2.4.6 ---------------- */
  ['v2.4.6: 圆角滑杆拖动实时预览（input 只预览，不许同步 saveConfig）',
    /setRadius'\)\.addEventListener\('input',\s*\(e\)\s*=>\s*\{\s*applyRadius\(parseInt\(e\.target\.value,\s*10\),\s*false\);\s*syncRangeFill\(e\.target\);\s*\}\)/.test(app)],
  ['v2.4.6: 圆角滑杆 change 才 saveConfig', /setRadius'\)\.addEventListener\('change'/.test(app)],
  ['v2.4.6: veil 底部辉光改 -10px/16px（旧 -22px/34px 会被折射推出白液滴）',
    cssNC.includes('inset 0 -10px 16px -14px') && !cssNC.includes('inset 0 -22px 34px -26px')],
  ['v2.4.6: 长按菜单不抢表单控件（range 拖不动的根因）',
    app.includes("closest('input, select, button, textarea, .panel, .ctx-menu, .usb-section')")],
  ['v2.4.6: input[type=range] touch-action:none（触摸拖滑杆不被打断）',
    /input\[type="range"\]\s*\{[^}]*touch-action:\s*none/.test(css)],
  ['v2.4.6: 编辑模式拖动排序引擎（Pointer Events + ghost + 落点判定）',
    app.includes('startItemDrag') && app.includes('applyItemDrop') &&
    app.includes('dropTargetAt') && app.includes("drag-ghost")],
  ['v2.4.6: 拖动聚合文件夹用 children 标记（type:folder 已被"目录快捷方式"占用）',
    app.includes("function isFolder(it) { return !!(it && Array.isArray(it.children)); }")],
  ['v2.4.6: 文件夹二级菜单（点击文件夹弹出 / 可删除 / 可编辑子项）',
    app.includes('showFolderMenu') && app.includes('closeFolderMenu') &&
    css.includes('folder-menu') && css.includes('folder-badge')],
  ['v2.4.6: 按名称排序（正序/倒序，中文 localeCompare）',
    app.includes('sortGroupsByName') &&
    app.includes("localeCompare") && app.includes('zh-Hans-CN') &&
    html.includes('data-act="sortAsc"') && html.includes('data-act="sortDesc"')],
  ['v2.4.6: 编辑模式菜单项只在编辑态露出', css.includes('body.edit-mode .ctx-menu .ctx-sort')],
  ['v2.4.6: 设置面板描述文字已清空（只留 JS 回填的 fixedPaletteHint + v2.6.2 每日主题说明）',
    /* v2.6.8 又添了两条（模糊度说明 / 图标大小说明）；v2.7.0-beta1 加接管提示；
     * v2.7.0-beta2 加布局方案「只管布局」说明 */
    /* v2.7.0-beta3：设置重构后行内说明变多了（布局方案 / .fcpc / 接管提示 /
     * 自定义背景 / CI 联动令牌 等），只要求"至少 6 条且都是 js 回填的" */
    (html.match(/class="row-hint/g) || []).length >= 6 &&
    html.includes('id="fixedPaletteHint"') && !html.includes('themeManageHint')],
  ['v2.4.6: 占用程序弹窗（三键：关闭占用并重试 / 直接重试 / 取消）',
    app.includes('showOccupiedDialog') && main.includes("'close-drive-occupants'") &&
    pre.includes('closeDriveOccupants') && css.includes('occupied-menu')],
  ['v2.4.6: 弹出被拒立即返回占用列表（不再五层兜底硬磨）',
    /occupied/.test(main) && main.includes('parseOccupants') && main.includes('buildOccupantsScript')],
  ['★ v2.4.7: 配置/主题包按钮不在 .size-controls 里（30×30 会压爆文字且点不到，真机事故）',
    (() => {
      const m = html.match(/id="rowBackup"[\s\S]{0,300}?id="btnCfgImport"/);
      const m2 = html.match(/id="rowThemePack"[\s\S]{0,300}?id="btnThemeImport"/);
      return !!m && !!m2 && /class="btn-row"/.test(m[0]) && /class="btn-row"/.test(m2[0]) &&
        !/class="size-controls"/.test(m[0]) && !/class="size-controls"/.test(m2[0]);
    })()],
  ['★ v2.4.7: .size-controls 块内没有任何带文字/字母的按钮（只能是图标按钮）',
    (() => {
      const blocks = [];
      html.replace(/<div class="size-controls">([\s\S]*?)<\/div>/g, (mm, b) => { blocks.push(b); return mm; });
      return blocks.length > 0 && blocks.every((b) => {
        const t = [];
        b.replace(/<button[^>]*>([\s\S]*?)<\/button>/g, (mm, inner) => { t.push(inner.replace(/<[^>]+>/g, '').trim()); return mm; });
        return t.every((x) => !/[A-Za-z\u4e00-\u9fa5.]/.test(x));
      });
    })()],
  ['v2.4.6: 配置包 .fcpc / 主题包 .fcpt（零依赖 zip + 四个 IPC + 设置面板最下面两行）',
    fs.existsSync('pack.js') && main.includes("require('./pack')") &&
    main.includes("'export-config'") && main.includes("'import-config'") &&
    main.includes("'export-theme'") && main.includes("'import-theme'") &&
    html.includes('id="rowBackup"') && html.includes('id="rowThemePack"') &&
    pre.includes('exportConfig') && pre.includes('importConfig') &&
    pre.includes('exportTheme') && pre.includes('importTheme')],
  ['v2.4.6: 签名密钥已 gitignore（_signing/ 与 *.keystore 绝不入公开仓库）',
    fs.readFileSync('.gitignore', 'utf8').includes('_signing/')],
  ['v2.4.6: 安卓 · 悬浮窗/全屏窗口模式（原生 setWindowMode + 面板切换行）',
    fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8').includes('setWindowMode') &&
    fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8').includes('injectWindowModeRow')],
  ['v2.4.6: 安卓 · 录屏实时模糊（MediaProjection + 前台服务 + 帧事件过桥）',
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/RealtimeCapture.java') &&
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/ScreenCaptureService.java') &&
    fs.readFileSync('mobile/android-overlay/app/src/main/AndroidManifest.xml', 'utf8').includes('FOREGROUND_SERVICE_MEDIA_PROJECTION') &&
    fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8').includes('onRealtimeFrame')],
  ['v2.4.6: 渲染层外部帧模式（onRealtimeFrame 在则走原生帧，不走 getDisplayMedia）',
    app.includes('startExternalRealtime') && app.includes('onRealtimeFrame')],
  ['v2.4.6: 安卓版本号与桌面同源（package.json 是唯一版本源；"-fix" 后缀 = 安卓热修豁免）',
    (() => {
      const v = srcPkg.version;
      const mb = fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8');
      return mb.includes("APP_VERSION = '" + v + "'") || mb.includes("APP_VERSION = '" + v + "-fix'");
    })() &&
    JSON.parse(fs.readFileSync('mobile/package.json', 'utf8')).version === srcPkg.version],
  ['v2.6.6: 安卓「模拟 WearOS」= 原生局域网客户端（混合内容策略拦得住 fetch，拦不住原生）',
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/lan/LanApi.java') &&
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/lan/LanDiscovery.java') &&
    fs.readFileSync('mobile/web/mobile-wear.js', 'utf8').includes('window.FCP_LAN') &&
    /FCP_LAN = \{[\s\S]{0,900}?discover:/.test(bridge) &&
    /FCP_LAN = \{[\s\S]{0,1600}?pair:/.test(bridge) &&
    /lanPair\(/.test(fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8')) &&
    /FCP_DISCOVER/.test(fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/lan/LanDiscovery.java', 'utf8'))],
  ['v2.6.6: 安卓「被连接」= 手机自己跑一套与桌面逐字一致的协议',
    (() => {
      const j = fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/lan/LanServer.java', 'utf8');
      return ['/pair', '/state', '/action', '/unpair', 'fcp-here', 'too-many-tries']
        .every((k) => j.includes(k)) &&
        j.includes('DEVICES') === false &&          // 设备不能只在内存里：必须走 devicesChanged 持久化
        j.includes('devicesChanged');
    })()],
  ['v2.6.6: 手机端 wear* 桥接（渲染层原有手表设置块不改一行就能用）',
    ['wearStatus', 'wearSetEnabled', 'wearNewCode', 'wearUnpair', 'wearPushState',
      'wearActionResult', 'onWearAction'].every((k) => bridge.includes('API.' + k + ' =')) &&
    /lanAction[\s\S]{0,400}?body\.reqId = /.test(bridge)],
  ['v2.6.6: 面板脚本进装配（mobile-wear.js 在 app.js 之前、桥接之后）',
    fs.readFileSync('mobile/tools/assemble-web.js', 'utf8').includes('mobile-wear.js') &&
    /atWear > atBridge/.test(fs.readFileSync('mobile/tools/assemble-web.js', 'utf8')) &&
    fs.existsSync('mobile/web/mobile-wear.js')],
  ['v2.6.5A: 手表端应用图标（内存 + 磁盘两级缓存 / 取不到落回首字色块）',
    (() => {
      const a = fs.readFileSync('wearos/app/src/main/java/com/fclasspal/wear/AppIcons.java', 'utf8');
      const m = fs.readFileSync('wearos/app/src/main/java/com/fclasspal/wear/MainActivity.java', 'utf8');
      return /MAX_MEM/.test(a) && /getCacheDir\(\), "icons"/.test(a) &&
        /static Bitmap letterTile\(/.test(a) &&
        /private void cardIcon\(/.test(m) && /private void loadIcon\(/.test(m) &&
        /newSingleThreadExecutor/.test(m) && /pushRecent\(/.test(m) &&
        /BaseAdapter/.test(m) && /TextWatcher/.test(m);
    })()],
  ['v2.4.6: 应用图标 = 加号卡片（重绘源 + 安卓满幅前景层修圆角）',
    fs.existsSync('build/icon_fullsquare.png') &&
    fs.readFileSync('_rt/_mkandroidicons.js', 'utf8').includes('icon_fullsquare.png') &&
    srcPkg.build.win.icon === 'build/icon.ico'],
  ['v2.4.6: exe 体积优化（最大压缩 + 只留中英语言包）',
    srcPkg.build.win.compression === 'maximum' &&
    Array.isArray(srcPkg.build.electronLanguages) &&
    srcPkg.build.electronLanguages.join(',') === 'zh-CN,en-US'],
  /* 2026-10 真事故：8 个包的 `--t-veil: linear-gradient(...` 少了右括号，渲染层
   * 又把 13 个包拼成一个 <style>，Blink 从出错点往后整份丢弃 —— 一个字符带走了
   * 8 套主题。括号不配平这种错肉眼看着是配平的，必须机器数（_rt/_csslint.js，
   * 先剥注释和字符串再数，_packthemes.js 打包前也用同一份体检拦一道）。 */
  ['主题包: CSS 语法体检 —— 圆括号/大括号/注释配平，13 个包全部干净',
    (function () {
      const lint = require('./_rt/_csslint').lintCss;
      let ok = true;
      PACK_IDS.forEach((t) => {
        const ps = lint(packCss[t] || '', t);
        if (ps.length) {
          ok = false;
          console.log('      · ' + t + '：' +
            ps.map((x) => '第' + (x.line || '?') + '行 ' + x.msg).join('；'));
        }
      });
      return ok;
    })()],
  ['主题包: 渲染层一包一表注入（一个包写坏不许连坐其它主题）',
    app.includes("setAttribute('data-theme-pack'") &&
    app.includes("querySelectorAll('style[data-theme-pack]')") &&
    !app.includes("getElementById('themePackCss')")],
  ['v2.6.5: 玻璃拆两套（旧 glass 展示名「玻璃」/ 新 liquidglass「liquid glass」）',
    /const GLASS_FAMILY = \['glass', 'liquidglass'\]/.test(app) &&
    /glass: '玻璃', liquidglass: 'liquid glass',/.test(app) &&
    /liquidglass: '#0A84FF'/.test(app) &&
    /classList\.toggle\('theme-glass', GLASS_FAMILY\.indexOf\(t\) >= 0\)/.test(app) &&
    /classList\.toggle\('lg2', t === 'liquidglass'\)/.test(app) &&
    /if \(t === 'liquidglass'\) refreshLensMap\(\)/.test(app)],
  ['v2.6.5: 内置主题表两处同源（主进程 themes.js 才是列表来源，渲染层只是兜底）',
    /* ★ 曾经踩过：只在 renderer/app.js 的 BUILTIN_THEMES 里加了 liquidglass，
     *   忘了 themes.js 的 BUILTIN —— 主进程 themeInventory() 根本不会吐出这个 id，
     *   表现就是「新主题根本不在列表里面」（渲染层那份兜底永远走不到）。
     *   这里直接对两份清单做集合比对，以后加/删内置主题漏一边就会红。 */
    (function () {
      const t = fs.readFileSync('themes.js', 'utf8');
      const mb = t.slice(t.indexOf('const BUILTIN = ['), t.indexOf('const BUILTIN_IDS'));
      const mIds = (mb.match(/id: '([a-zA-Z0-9-]+)'/g) || []).map((x) => x.slice(5, -1));
      const rb = app.slice(app.indexOf('const BUILTIN_THEMES'), app.indexOf('const BUILTIN_LABEL'));
      const rIds = (rb.match(/'([a-zA-Z0-9-]+)'/g) || []).map((x) => x.slice(1, -1));
      /* v2.7.0-beta3：加了「管家助手」「希沃桌面助手」两套，内置共 8 套 */
      return mIds.length === 8 && rIds.length === 8 &&
        mIds.slice().sort().join() === rIds.slice().sort().join() &&
        /id: 'glass', name: '玻璃'/.test(mb) &&
        /id: 'liquidglass', name: 'liquid glass'/.test(mb) &&
        /id: 'seewoassistant'/.test(mb) && /id: 'seewowidgets'/.test(mb);
    })()],
  ['v2.6.5: 平面系判定跟着玻璃族走（两处 registry 重建都算）',
    (app.match(/FLAT_THEMES = [^;]*GLASS_FAMILY\.indexOf\(t\) < 0/g) || []).length === 2],
  ['v2.6.5: 旧滤镜 #liquidGlass 原封不动（glass 主题观感不变）',
    /<filter id="liquidGlass" x="-35%" y="-35%" width="170%" height="170%"/.test(html) &&
    /body\.lg-ready \.glass-warp/.test(cssNC) &&
    /url\(#liquidGlass\)/.test(cssNC) &&
    mapJs.length > 30000],
  ['v2.6.5: 新滤镜 #liquidGlass2（SDF 边框透镜，遮罩走 B 通道、绝不碰贴图 alpha）',
    /<filter id="liquidGlass2"/.test(html) &&
    /preserveAspectRatio="none"/.test(html) &&
    html.includes('0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0') &&
    /xChannelSelector="R" yChannelSelector="G"/.test(html) &&
    ['lg2DispR', 'lg2DispG', 'lg2DispB'].every((id) => html.includes('id="' + id + '"')) &&
    /tableValues="1 0"/.test(html)],
  ['v2.6.5: 透镜场生成器（中心零位移 / 环带 sin 曲线 / alpha 恒 255 / 朝内法线）',
    /function field\(w, h, radius, opts\)/.test(lens2) &&
    /function toDataURL\(f\)/.test(lens2) &&
    /Math\.sin\(Math\.PI \* t\)/.test(lens2) &&
    /data\[k \+ 3\] = 255/.test(lens2) &&
    /var nx = -gx \/ gl/.test(lens2) &&
    /root\.LG2_LENS\s*=/.test(lens2) &&
    !html.includes('src="lg2-lens.js"')],
  ['v2.6.5: 按真实尺寸现算（改尺寸/圆角要重算，120ms 节流）',
    /function paintLensMap\(\)/.test(app) && /function refreshLensMap\(\)/.test(app) &&
    /setTimeout\(paintLensMap, 120\)/.test(app) &&
    /clientWidth/.test(app) && /borderTopLeftRadius/.test(app) &&
    /addEventListener\('resize'/.test(app) &&
    /lg2-ready/.test(app)],
  ['v2.6.5: liquid glass 表面语言（1px 镜面环靠 mask 挖空 / 通透底 / 185% 饱和）',
    /body\.theme-glass\.lg2 \.glass-veil::after/.test(cssNC) &&
    /mask-composite: exclude/.test(cssNC) &&
    /body\.theme-glass\.lg2\.lg2-ready \.glass-warp/.test(cssNC) &&
    /saturate\(185%\)/.test(cssNC)],
  ['v2.6.5.1: 按压缩放只做按钮且幅度很小（v2.6.2-fix 那次是全屏白光斑，不是这个）',
    /* 按钮 :active 里必须有 0.95x 的 gel，且必须是 scale 而不是位移 */
    /body\.theme-glass\.lg2 \.text-btn:active[\s\S]{0,900}?transform: scale\(0\.9\d+\)/.test(cssNC) &&
    /* 手势区（.widget/.sheen/.item-grip）绝不许有 transform —— 那才是当初被骂的场景。
       .item 例外（v2.6.6-fix）：transform 只许出现在 :active 按压与 transform:none
       守卫里，逐条扫描把关（.item-grip / .item-dragging 这类前缀不算 .item） */
    !/body\.theme-glass\.lg2[^{}]*(?:\.widget|\.sheen|\.item-grip)[^{}]*\{[^}]*transform:/.test(cssNC) &&
    (() => {
      const re = /([^{}\n]+)\{([^{}]*transform:[^{}]*)\}/g;
      let m;
      while ((m = re.exec(cssNC)) !== null) {
        const sel = m[1], bodyTxt = m[2];
        if (!/body\.theme-glass\.lg2/.test(sel)) continue;
        if (!/(^|[\s,>+~(])\.item(?![\w-])/.test(sel)) continue;
        const isPress = /\.item:active/.test(sel) && /transform:\s*scale\(0\.9\d\)/.test(bodyTxt);
        const isGuard = /transform:\s*none/.test(bodyTxt);
        if (!isPress && !isGuard) return false;
      }
      return true;
    })() &&
    /* 减少动态效果时要能整体关掉 */
    /@media \(prefers-reduced-motion: reduce\)/.test(cssNC)],
  /* ---------- v2.6.6-fix：安卓连不上电脑 ---------- */
  ['v2.6.6-fix: 安卓放开明文 HTTP（Android 9+ 默认禁，局域网协议就是明文）',
    (() => {
      const m = fs.readFileSync('mobile/android-overlay/app/src/main/AndroidManifest.xml', 'utf8');
      /* 必须是 <application> 上的属性，写在别处或写成注释都不算 */
      return /<application[\s\S]{0,400}?android:usesCleartextTraffic="true"/.test(m);
    })()],
  ['v2.6.6-fix: 配对前先 ping 预检（把"连不上"拆成具体原因）',
    (() => {
      const j = fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8');
      const w = fs.readFileSync('mobile/web/mobile-wear.js', 'utf8');
      return /public void lanPing\(PluginCall call\)/.test(j) && /"\/fcp\/ping"/.test(j) &&
        /ping: function \(ip, port\)/.test(bridge) && /lanPing/.test(bridge) &&
        /LAN\.ping\(ip, port\)/.test(w) && /function whyFailed\(err\)/.test(w);
    })()],
  ['v2.6.6-fix: 失败原因翻译覆盖四大类（明文 / 超时 / 拒绝 / 不通）+ 兜底原文',
    (() => {
      const w = fs.readFileSync('mobile/web/mobile-wear.js', 'utf8');
      return /Cleartext/.test(w) && /ETIMEDOUT/.test(w) && /ECONNREFUSED/.test(w) &&
        /ENETUNREACH/.test(w) && /bad-code/.test(w) && /too-many-tries/.test(w) &&
        /连不上' \+ \(e \?/.test(w);
    })()],
  ['v2.6.6-fix: 手机端设置入口两套都认（手机壳没有 #btnSettings）',
    (() => {
      const w = fs.readFileSync('mobile/web/mobile-wear.js', 'utf8');
      return /t\.id === 'btnSettings'/.test(w) && /getAttribute\('data-act'\) === 'settings'/.test(w);
    })()],
  /* ---------- v2.6.6：liquid glass 的三处手感/观感（只准动 lg2） ---------- */
  ['v2.6.6: 滑块 Q 弹 = @property 变量 + linear() 弹簧（贝塞尔做不出连续过冲）',
    /@property --sl-sx \{ syntax: '<number>'/.test(css) &&
    /@property --sl-sy \{ syntax: '<number>'/.test(css) &&
    /* lg2 下的珠子变换必须走变量，而不是写死的 scale(1.42) */
    /body\.theme-glass\.lg2 \.sl-wrap input\[type="range"\] ~ \.sl-bead \{[\s\S]{0,400}?transform: scaleX\(var\(--sl-sx, 1\)\) scaleY\(var\(--sl-sy, 1\)\)/.test(css) &&
    /* 弹簧曲线：至少 6 个采样点才算"连续过冲" */
    /--sl-sx 520ms linear\([^)]*,[^)]*,[^)]*,[^)]*,[^)]*,[^)]*\)/.test(css) &&
    /* 按住期间要短（110ms），否则"按下变大"走 520ms 弹簧，手感发黏 */
    /\.sl-wrap\.lg2-drag input\[type="range"\] ~ \.sl-bead \{[\s\S]{0,200}?--sl-sx 110ms/.test(css) &&
    /* 减少动态效果要能整体关掉 */
    /@media \(prefers-reduced-motion: reduce\) \{[\s\S]{0,400}?\.sl-bead[\s\S]{0,400}?transform: none/.test(css)],
  ['v2.6.6: 滑块 Q 弹的驱动代码（按速度拉伸 + 停下回正 + 松手交给弹簧）',
    app.includes('function bindLg2Spring(') &&
    app.includes("classList.contains('lg2')") &&
    app.includes("classList.add('lg2-drag')") &&
    app.includes("classList.remove('lg2-drag')") &&
    /* 速度 = 位移/时间，不是位移本身 —— 慢慢拖不该被拉长 */
    /const st = Math\.min\(LG2_STRETCH_MAX, \(Math\.abs\(d\) \/ dt\) \* 90\)/.test(app) &&
    app.includes('setProperty(\'--sl-sx\'') &&
    /setTimeout\(relax, 90\)/.test(app) &&
    /* 松手/取消/失焦/窗口外抬起都要收，不能卡在拉长状态 */
    app.includes("addEventListener('pointercancel', release)") &&
    app.includes("window.addEventListener('pointerup', release)")],
  ['v2.6.6: 快捷方式卡片玻璃化（1px 镜面环 + backdrop 吃色；表面规则零 transform）',
    (() => {
      const i = css.indexOf('body.theme-glass.lg2 .item {');
      /* 只切第一条规则自己的块（到第一个 }）：transform 的合法性由按压那条
         断言单独管，玻璃表面这条只管"底/边/影/backdrop" */
      const seg = css.slice(i, css.indexOf('}', i) + 1);
      return i >= 0 &&
        /backdrop-filter: blur\(calc\(12px \* var\(--blur-item-mul, 1\)\)\) saturate\(190%\)/.test(seg) &&
        /border: 0;/.test(seg) &&
        /body\.theme-glass\.lg2 \.item::after \{[\s\S]{0,700}?padding: 1px;/.test(css) &&
        /mask-composite: exclude/.test(css) &&
        /* 玻璃表面这条规则本体不许写 transform（按压弹簧在 ⑧ 段单独管） */
        !/transform:/.test(seg) &&
        /* 深色要单独一套，否则深底上会是一片惨白 */
        /html body\.dark\.theme-glass\.lg2 \.item \{/.test(css) &&
        /* 缩放期间摘掉卡片自己的 backdrop-filter，否则"闪" */
        /body\.is-resizing\.theme-glass\.lg2 \.item \{[\s\S]{0,200}?backdrop-filter: none/.test(css);
    })()],
  ['v2.6.6-fix: 主界面卡片按压 Q 弹（:active 缩下去 + 松手弹簧过冲，拖拽态显式归零）',
    (() => {
      /* 上一轮把"拖动会闪"泛化成了"卡片永远不许 transform"，按压 Q 弹因此漏做。
         正确的边界是：transform 只活在按压/回弹里，拖拽路径显式归零。
         锚点用 ⑧ 段注释 —— `body.theme-glass.lg2 .item {` 在 CSS 里先命中
         ⑦ 表面规则，那条没有 transition，拿它当窗口会扑空。 */
      const i = css.indexOf('/* ⑧ 主界面卡片的按压 Q 弹');
      const seg = i >= 0 ? css.slice(i, i + 1400) : '';
      return i >= 0 &&
        /transition:[\s\S]{0,200}?transform 520ms linear\(0, 0\.42 12%/.test(seg) &&
        /body\.theme-glass\.lg2 \.item:active \{[\s\S]{0,200}?transform: scale\(0\.93\)[\s\S]{0,200}?110ms;[\s\S]{0,80}?ease-out/.test(seg) &&
        /body\.item-dragging\.theme-glass\.lg2 \.item,/.test(seg) &&
        /body\.theme-glass\.lg2 \.item\.free-moving,/.test(seg) &&
        /body\.theme-glass\.lg2 \.item\.free-resizing \{[\s\S]{0,80}?transition: none;[\s\S]{0,40}?transform: none/.test(seg) &&
        /* 主题层的 .item 基础规则（0,3,1）绝不许直接写 transform：它会把基础层
           的 :active 按压与全部拖拽守卫一起压掉 */
        !/body\.theme-glass\.lg2 \.item \{[^}]*transform:/.test(css) &&
        /* 减少动态效果：卡片弹簧也一起关 */
        /@media \(prefers-reduced-motion: reduce\)[\s\S]*?body\.theme-glass\.lg2 \.item,[\s\S]{0,200}?transition: none/.test(css);
    })()],
  ['v2.6.8: 「透明度」「模糊度」是两根独立的滑条（v2.6.6 那套 lg2 专改模糊已退役）',
    /* lg2 的白雾回到读 --glass-alpha（透明度的乘数），模糊交给全局 --blur-mul ——
     * 每个主题语义一致，不再有"这个主题下滑块换了个意思"的特例 */
    /--lg-alpha: var\(--glass-alpha, 0\.55\);/.test(css) &&
    /* 旧特例必须干净退役：函数、变量一个都不许留 */
    !app.includes('function lg2BlurPx(') &&
    !app.includes('function applyLg2Blur(') &&
    !app.includes('syncOpacityVerb') &&
    !app.includes('--lg-blur-user') &&
    !css.includes('var(--lg-blur-user')],
  /* ---------- v2.6.6：安卓内置全套主题 + 导入优化 ---------- */
  ['v2.6.6: 安卓内置**全部**主题包（不再只跟桌面 build.files 那 8 套）',
    (() => {
      const a = fs.readFileSync('mobile/tools/assemble-web.js', 'utf8');
      /* 必须是扫目录，而不是按 build.files 白名单复制 */
      const scan = /fs\.readdirSync\(SRC_THEMES\)[\s\S]{0,300}?endsWith\('\.fcpt'\)/.test(a) ||
        /readdirSync\(SRC_THEMES\)/.test(a) && /toLowerCase\(\)\.endsWith\('\.fcpt'\)/.test(a);
      return scan &&
        /* themes/ 里每一套都得真的能打进去 */
        fs.readdirSync('themes').filter((f) => f.endsWith('.fcpt')).length >= 13 &&
        /* 桌面端的随包清单不动（体积取舍是另一回事） */
        srcPkg.build.files.filter((x) => /^themes\/.*\.fcpt$/.test(x)).length === 8;
    })()],
  ['v2.6.6: 导入主题支持多选（SAF EXTRA_ALLOW_MULTIPLE + 逐个装 + 失败不静默）',
    (() => {
      const j = fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8');
      return /EXTRA_ALLOW_MULTIPLE, true/.test(j) &&
        /getClipData\(\)/.test(j) && /MAX_FILES/.test(j) &&
        /o\.put\("list", list\)/.test(j) &&
        /* 桥接侧：拿到 list 就逐个装、逐个记账 */
        /r\.list && r\.list\.length/.test(bridge) &&
        /bad\.push\(\{ name: label, error:/.test(bridge) &&
        /installedAll/.test(bridge) &&
        /* 渲染层：成功几套 / 失败几套都要报出来 */
        /* 提示里必须报出套数（只报第一套名字是旧版行为） */
        /cnt > 1 \? ' ' \+ cnt \+ ' 套'/.test(app) &&
        /r\.failed\.length/.test(app);
    })()],
  ['v2.6.6-fix: 导入多选的 Java 取值必须用 JSONArray 的 API（JSArray 没有 getJSObject）',
    (() => {
      const j = fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8');
      /* 编译期才炸的坑：JSArray extends org.json.JSONArray，没有 getJSObject(int)；
         同理 JSObject 的 getString(k, default) 在 JSONObject 上也拿不到 → 一律 optString */
      return !/\.getJSObject\(/.test(j) &&
        /list\.optJSONObject\(0\)/.test(j) &&
        /first\.optString\("name"/.test(j);
    })()],
  /* ---------- v2.6.8 Beta ---------- */
  ['v2.6.8: 玻璃主题的「主题颜色」能上按钮（tint 层垫在白渐变下，hover/按下抬高）',
    /--accent-rgb: 58 99 242;/.test(cssNC) &&
    /* 白渐变 + 主色 tint 两层：主色永远被白渐变盖住就是这个 bug 的根因 */
    /linear-gradient\(rgb\(var\(--accent-rgb, 58 99 242\) \/ var\(--btn-tint, 0\)\),/.test(cssNC) &&
    /body\.theme-glass \.theme-mini:hover \{ --btn-tint: 0\.14; \}/.test(cssNC) &&
    /body\.theme-glass \.theme-mini:active \{ --btn-tint: 0\.22; \}/.test(cssNC) &&
    /body\.theme-glass \.primary-btn \{ --btn-tint: 0\.5; \}/.test(cssNC) &&
    /* 调色流程必须把 --accent-rgb 也同步上，否则按钮永远停在兜底的品牌蓝 */
    /set\('--accent-rgb', tr\);/.test(app) &&
    /* 写死的品牌蓝不许再出现在按钮配色里（主色是用户可调的） */
    !/rgba\(58, 99, 242,/.test(cssNC)],
  ['v2.6.9b: 模糊度拆三根 —— 组件（--blur-mul）/ 快捷方式周围（--blur-item-mul）/ 主界面背景（--blur-bg-mul）分开',
    /id="setBlur"/.test(html) && /id="blurVal"/.test(html) &&
    /id="setItemBlur"/.test(html) && /id="setItemBlurVal"/.test(html) &&
    /id="setBgBlur"/.test(html) && /id="setBgBlurVal"/.test(html) &&
    /id="rowBlurTotal"/.test(html) && /id="rowBlurItem"/.test(html) && /id="rowBlurBg"/.test(html) &&
    app.includes('function applyBlur(') &&
    app.includes('function applyItemBlur(') &&
    app.includes('function applyBgBlur(') &&
    app.includes("setProperty('--blur-mul'") &&
    app.includes("setProperty('--blur-item-mul'") &&
    app.includes("setProperty('--blur-bg-mul'") &&
    /* 背景档：--lg-blur 与四套 --t-blur 在定义点就乘它 */
    (cssNC.match(/var\(--blur-bg-mul, 1\)/g) || []).length >= 7 &&
    /--lg-blur: calc\(8px \* var\(--blur-bg-mul, 1\)\);/.test(css) &&
    /body\.theme-glass\.lg2\.over-light \{ --lg-blur: calc\(14px \* var\(--blur-bg-mul, 1\)\); \}/.test(css) &&
    /* 快捷方式档：.item 的 backdrop（fluent + lg2 各一处，各带 webkit 变体） */
    (cssNC.match(/blur\(calc\(12px \* var\(--blur-item-mul, 1\)\)/g) || []).length >= 4 &&
    /* v2.6.9 的 #widget 整体换档必须真的拆掉（三档各走各的） */
    !/#widget \{\s*\n\s*--blur-mul: var\(--blur-item-mul/.test(css) &&
    /* 组件档照样乘全局的 backdrop 模糊 */
    (cssNC.match(/var\(--blur-mul, 1\)/g) || []).length >= 12],
  ['v2.6.9: 更新通道（稳定版 / 预发布）—— 主进程按通道过滤 + 带预发布号比较',
    /id="channelSeg"/.test(html) && /data-ch="pre"/.test(html) &&
    app.includes('function updateChannel(') &&
    app.includes('function syncChannelSeg(') &&
    /const opts = \{ channel: ch \};/.test(app) &&
    /* 主进程：预发布通道才收 prerelease，且 release > 同号 prerelease */
    /const channel = opts && opts\.channel === 'pre' \? 'pre' : 'stable';/.test(main) &&
    /\.filter\(\(r\) => channel === 'pre' \|\| !r\.prerelease\)/.test(main) &&
    /if \(!a\.pre\) return 1;/.test(main) &&
    main.includes("updateChannel: 'stable'")],
  ['v2.6.9b: 不支持调模糊的主题 —— 三根滑条置灰，主界面那根变透明度',
    app.includes('function blurAdjustable(') &&
    /if \(GLASS_FAMILY\.indexOf\(currentTheme\) >= 0\) return true;/.test(app) &&
    /* 内置非玻璃四套已适配（--t-blur 乘背景档） */
    /currentTheme === 'md3' \|\| currentTheme === 'fluent' \|\|/.test(app) &&
    /* 第三方包靠 manifest.blur === true 解锁 */
    /return THEME_BLUR\[currentTheme\] === true;/.test(app) &&
    app.includes('function syncHomeBar(') &&
    /lab\.textContent = bg \? '主界面背景模糊度' : '透明度';/.test(app) &&
    app.includes('function syncBlurControls(') &&
    /classList\.toggle\('is-disabled', !on\)/.test(app) &&
    /\.row\.is-disabled \{/.test(css) &&
    /* 主界面那根条：支持模糊的主题拖背景档，别的拖透明度 */
    /if \(homeBarMode\(\) === 'bgBlur'\) applyBgBlur\(v\);/.test(app) &&
    /else applyOpacity\(v\);/.test(app) &&
    /'rowBlurTotal', 'rowBlurItem', 'rowBlurBg'/.test(app) &&
    /* 换主题时重贴标签 */
    /syncHomeBar\(\);\s*\n\s*syncBlurControls\(\);/.test(app) &&
    /<span class="opacity-label" id="opacityLabel">/.test(html)],
  ['v2.6.8: 透明度变量挂 body（面板/菜单是 #widget 的兄弟节点，挂 widget 上它们读不到）',
    app.includes("document.body.style.setProperty('--glass-alpha'") &&
    !/widget\.style\.setProperty\('--glass-alpha'/.test(app)],
  ['v2.6.8: liquid glass 主界面滑条也能 Q 弹（父级捕获段不许 stopPropagation）',
    (() => {
      const i = app.indexOf("opacityBar.addEventListener('pointerdown'");
      if (i < 0) return false;
      const seg = app.slice(i, i + 700);
      /* 捕获段里 stopPropagation 会把事件挡在 input 自己的监听之前，
       * 弹簧的 pointerdown（挂在 input 上）就永远收不到 —— 主界面那根死的根因 */
      return !/e\.stopPropagation\(\)/.test(seg) && /holdingBar = true;/.test(seg);
    })() &&
    /body\.theme-glass\.lg2 \.sl-wrap input\[type="range"\]\.slider-hot ~ \.sl-bead,[\s\S]{0,300}?transform: scaleX\(var\(--sl-sx, 1\)\) scaleY\(var\(--sl-sy, 1\)\)/.test(css)],
  ['v2.6.9: lg2 按钮 Q 弹 + 指针高光（v2.6.8 的白光与扫光已删）',
    /transform 520ms linear\(0, 0\.42 12%[\s\S]{0,160}?background 0\.14s, box-shadow 0\.14s, color 0\.14s;/.test(cssNC) &&
    /body\.theme-glass\.lg2 \.theme-mini:active \{[\s\S]{0,90}?transform: scale\(0\.94\);/.test(cssNC) &&
    /* 用户明确嫌丑的那两样，必须真的没了 */
    !/inset 0 0 18px rgba\(255, 255, 255/.test(cssNC) &&
    !/skewX\(-18deg\)/.test(cssNC) &&
    /* 换成跟着指针走的径向柔光：CSS 读 --mx/--my，JS 写它 */
    /body\.theme-glass\.lg2 \.theme-mini::after \{/.test(cssNC) &&
    /radial-gradient\(96px circle at var\(--mx, 50%\) var\(--my, -40%\)/.test(cssNC) &&
    /* 高光必须真的落在这颗按钮上：给按钮定位上下文 + 裁剪 + 独立层叠上下文，
     * 光用 z-index:-1 压在文字之下（缺了这几条，绝对定位的 ::after 会挂到 .panel 上
     * 变成一大片乱糊的白光 —— 老扫光就是这么难看的） */
    /body\.theme-glass\.lg2 \.theme-mini \{[\s\S]{0,700}?position: relative;[\s\S]{0,200}?overflow: hidden;[\s\S]{0,200}?isolation: isolate;/.test(cssNC) &&
    /pointer-events: none;\s*\n\s*z-index: -1;/.test(cssNC) &&
    /const GLOW_SEL = '\.primary-btn,.text-btn/.test(app) &&
    app.includes('function followGlow(') &&
    /t\.style\.setProperty\('--mx'/.test(app) &&
    /document\.addEventListener\('pointermove', followGlow/.test(app) &&
    /* 减少动态效果照样整体关得掉 */
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?body\.theme-glass\.lg2 \.theme-mini:active,[\s\S]{0,140}?transform: none;/.test(cssNC)],
  ['v2.6.8: lg2 右键菜单与设置面板换成半透玻璃磨砂（深色单独一套）',
    /body\.theme-glass\.lg2 \.ctx-menu \{[\s\S]{0,420}?backdrop-filter: blur\(calc\(30px \* var\(--blur-mul, 1\)\)\)/.test(cssNC) &&
    /body\.theme-glass\.lg2 \.panel \{[\s\S]{0,420}?backdrop-filter: blur\(calc\(30px \* var\(--blur-mul, 1\)\)\)/.test(cssNC) &&
    /html body\.dark\.theme-glass\.lg2 \.ctx-menu \{/.test(cssNC) &&
    /html body\.dark\.theme-glass\.lg2 \.panel \{/.test(cssNC)],
  ['v2.6.8: 字体可选系统字体 + 字重/字号/字间距（全文 rem 跟着缩放）',
    /id="setFont"/.test(html) && /id="setFontWeight"/.test(html) &&
    /id="setFontSize"/.test(html) && /id="setFontSpacing"/.test(html) &&
    app.includes('function applyFont(') &&
    app.includes("setProperty('--font-scale'") &&
    app.includes("setProperty('--app-font'") &&
    app.includes("setProperty('--app-fw'") &&
    /* 字号：html 基准乘 scale（全文 85 处 rem 全靠这一步） */
    /html \{ font-size: calc\(16px \* var\(--font-scale, 1\)\); \}/.test(css) &&
    /font-family: var\(--app-font, -apple-system/.test(css) &&
    /* 字重：全文数值字重都改写成 var(--app-fw, N)，不设就回落原值 */
    (css.match(/font-weight: var\(--app-fw, \d{3}\);/g) || []).length >= 40 &&
    /* v2.7.0-beta3：@font-face 里的 font-weight 是描述符，不能用 var() —— 比对前先把它整块摘掉 */
    !/font-weight: \d{3};/.test(cssNC.replace(/@font-face\s*\{[^}]*\}/g, '')) &&
    /* 主进程枚举系统字体（注册表），preload 暴露 fontsList */
    main.includes("ipcMain.handle('fonts-list'") &&
    /regQueryFonts/.test(main) &&
    /fontsList: \(\) => ipcRenderer\.invoke\('fonts-list'\)/.test(preloadSrc)],
  ['v2.6.8: 网格布局编辑模式可拖拽调格子大小（跨度 + 高度，dense 补空档）',
    app.includes('let gridDrag = null;') &&
    app.includes('function gridSizeOf(') &&
    app.includes('function endGridResize(') &&
    /* 缩放手柄在网格编辑态也要挂出来，且重排拖动要给它让路 */
    /else if \(editMode\) \{[\s\S]{0,420}?gridColumn = 'span ' \+ gs\.c/.test(app) &&
    /if \(e\.target\.closest\('\.item-grip'\)\) return;/.test(app) &&
    app.includes("itemEl.style.gridColumn = 'span '") &&
    /grid-auto-flow: row dense;/.test(css) &&
    /* 整体布局尺寸：图标大小滑条 → :root 的 --item-size */
    /id="setItemSize"/.test(html) &&
    app.includes("setProperty('--item-size'")],
  ['v2.6.9: 「连接其他设备」常驻显示（不再跟着本机开关藏，用户以为没做）',
    /* 客户端那几行必须搬出 #wearPanel，否则开关没开就整块隐藏 */
    (() => {
      const i = html.indexOf('id="wearPanel"');
      const j = html.indexOf('id="btnLanScanRow"');
      const k = html.indexOf('id="lanPeers"');
      if (i < 0 || j < 0 || k < 0) return false;
      /* wearPanel 的闭合标签必须排在客户端块之前 */
      const close = html.indexOf('</div>', html.indexOf('id="wearDevices"'));
      return j > close && k > close;
    })() &&
    !/lanOn/.test(app) &&
    /本机开不开服务，与"我要连别人"是两件事/.test(app)],
  ['v2.6.8: 「局域网设备」双向 —— 电脑也能主动连其他端（发现/配对/发动作）',
    /* 字样统一：不再只叫手表 */
    !/WearOS 手表/.test(html) && /<span>局域网设备<\/span>/.test(html) &&
    /id="btnLanScan"/.test(html) && /id="lanCode"/.test(html) && /id="lanPeers"/.test(html) &&
    app.includes('function renderLanPeers(') &&
    app.includes('function bindLanClientUI(') &&
    /* 主进程客户端：UDP 发现 + HTTP 配对/状态/动作 */
    main.includes("ipcMain.handle('lan-discover'") &&
    main.includes("ipcMain.handle('lan-pair'") &&
    main.includes("ipcMain.handle('lan-send'") &&
    main.includes("ipcMain.handle('lan-state'") &&
    /dgram\.createSocket\('udp4'\)/.test(main) &&
    /FCP_DISCOVER/.test(main) &&
    /Bearer ' \+ token/.test(main) &&
    /* 配对设备存独立文件，别塞 config.json（wear 段被整份覆盖那个坑） */
    /peers\.json/.test(main) &&
    !/DEFAULT_CONFIG[\s\S]{0,4000}?peers:/.test(main) &&
    /lanDiscover: \(timeoutMs\)/.test(preloadSrc) &&
    /lanPair: \(p2\)/.test(preloadSrc)],
  ['v2.6.8-beta: 安卓 overlay 接受预发布版本号（否则 CI 的安卓 job 一上来就 die）',
    /* 源码里是 /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.]+)?$/
       用 includes 比对字面量，别再套一层正则（转义一偏就假红） */
    fs.readFileSync('mobile/tools/apply-android-overlay.js', 'utf8')
      .includes('(?:-[0-9A-Za-z.]+)?$/.exec(pkg.version')],
  ['v2.6.8-beta2: 版本号四处同源（根包 / mobile 包 / APP_VERSION / 预览 mock）',
    !!srcPkg.version &&
    JSON.parse(fs.readFileSync('mobile/package.json', 'utf8')).version === srcPkg.version &&
    new RegExp("var APP_VERSION = '" + srcPkg.version + "';").test(fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8')) &&
    new RegExp("getAppVersion: \\(\\) => Promise\\.resolve\\('" + srcPkg.version + "'\\)").test(app)],
  ['v2.6.9: 设置整理 —— 透明度/模糊度/图片都在「个性化」里，标签各叫得准',
    /<span class="opacity-label" id="opacityLabel">/.test(html) &&
    /<span>透明度<\/span>\s*\n?\s*<input type="range" id="setOpacity"/.test(html) &&
    /<span>组件模糊度<\/span>\s*\n?\s*<input type="range" id="setBlur"/.test(html) &&
    /<span>快捷方式周围<\/span>\s*\n?\s*<input type="range" id="setItemBlur"/.test(html) &&
    /<span>主界面背景模糊度<\/span>\s*\n?\s*<input type="range" id="setBgBlur"/.test(html) &&
    /* 这几段必须落在 #secPersonal 里，别再散在功能设置 */
    (() => {
      const i = html.indexOf('id="secPersonal"');
      const j = html.indexOf('id="secAbout"');
      if (i < 0 || j < 0) return false;
      const seg = html.slice(i, j);
      return ['id="setOpacity"', 'id="setBlur"', 'id="setItemBlur"', 'id="setBgBlur"',
        'id="btnBgPick"', 'id="bgFitSelect"'].every((x) => seg.indexOf(x) >= 0);
    })()],
  /* ---------- v2.6.8-beta2 新增 ---------- */
  ['v2.6.9b: F12 开 DevTools —— 调试模式（长按版本号）开了才响应，主进程再核一遍',
    /e\.key !== 'F12' \|\| !config\.debugMode/.test(app) &&
    /preventDefault\(\);\s*\n\s*if \(typeof API\.toggleDevTools === 'function'\) API\.toggleDevTools\(\);/.test(app) &&
    preloadSrc.includes("toggleDevTools: () => ipcRenderer.invoke('toggle-devtools')") &&
    /if \(!loadConfig\(\)\.debugMode\) return/.test(main)],
  ['v2.6.9b: pre 通道屏蔽 4.9.9（用户改过名的历史 release，不是真版本）',
    main.includes("if (core === '4.9.9') return null;")],
  ['v2.6.9b: 主题包模糊度标准字段（manifest.blur / manifest.repo 落进 themes.js）',
    /blur: raw\.blur === true,/.test(fs.readFileSync('themes.js', 'utf8')) &&
    fs.readFileSync('themes.js', 'utf8').includes('repo: String(raw.repo')],
  ['v2.6.9b: 主题包应用内检查更新（repo → GitHub release 资产，包内版本比对）',
    app.includes('async function checkThemePackUpdate(') &&
    /data-act="upd"/.test(app) &&
    /id="i-refresh"/.test(html) &&
    main.includes("ipcMain.handle('themes-check-update'") &&
    main.includes('cmpPackVer') &&
    /* 下载上限与重定向都要有，防呆 */
    main.includes('32 * 1024 * 1024') &&
    /'重定向太多'/.test(main)],
  ['v2.6.9b: 安卓主题行 —— 下拉旁边「导入」，「主题管理」行藏掉',
    /id="btnThemeQuickImport"/.test(html) &&
    /body\.is-android #btnThemeQuickImport \{ display: inline-flex; \}/.test(cssNC) &&
    /body\.is-android #rowThemeManage \{ display: none; \}/.test(cssNC) &&
    app.includes("if ($('btnThemeQuickImport')) $('btnThemeQuickImport').addEventListener('click', installThemeFromFile);")],
  ['v2.6.9b: 安卓首启默认 MD3',
    fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8').includes("theme: 'md3',")],
  ['v2.6.9b: 安卓融合 WearOS 界面（无 WebView 自动落 + 设置手动开）',
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/wear/MainActivity.java') &&
    fs.existsSync('mobile/android-overlay/app/src/main/java/com/fclasspal/wear/Api.java') &&
    /hasWebView\(\)/.test(fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/MainActivity.java', 'utf8')) &&
    /com\.fclasspal\.wear\.MainActivity/.test(fs.readFileSync('mobile/android-overlay/app/src/main/AndroidManifest.xml', 'utf8')) &&
    /openWearUi/.test(fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8')) &&
    /openWearUi/.test(fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8'))],
  ['v2.6.9b: 安卓预装主题仓库全套 + 界面版本切换行',
    fs.readFileSync('mobile/tools/assemble-web.js', 'utf8').includes("'FClassPal-theme', 'dist'") &&
    /id="rowWearUi"/.test(html) && /id="uiModeSeg"/.test(html) &&
    /bindUiModeSeg/.test(app)],
  ['v2.6.8f: 透明度真因修复 —— --glass-alpha 默认值只能在 :root，.widget 绝不再声明',
    /--glass-alpha: 0\.55;/.test(css) &&
    !/^\s*--glass-alpha:/m.test(css.slice(css.indexOf('.widget {'), css.indexOf('.widget {') + 700)) &&
    app.includes("document.body.style.setProperty('--glass-alpha'")],
  ['v2.6.8f: 网格形态图标大小真的缩放 —— --item-scale 由 app.js 写、style.css 网格规则消费',
    app.includes("setProperty('--item-scale'") &&
    /#content:not\(\.free-layout\) \.item-icon \{[\s\S]{0,120}?calc\(48px \* var\(--item-scale, 1\)\)/.test(css) &&
    /#content:not\(\.free-layout\) \.item-name \{[\s\S]{0,120}?calc\(0\.78rem \* var\(--item-scale, 1\)\)/.test(css)],
  ['v2.6.8f: 主题能力探测 —— 不支持透明度/圆角的主题把对应滑条灰掉',
    app.includes('function computeThemeCaps(') &&
    app.includes("css.indexOf('var(--glass-alpha')") &&
    app.includes('function themeSupports(') &&
    /syncCapsControls\(\)/.test(app) &&
    /computeThemeCaps\(\)/.test(app)],
  ['v2.6.8f: 设置归属 —— 观感类（圆角/图标大小/图标边框）在个性化，窗口大小与分组在功能',
    /* v2.7.0-beta3：设置改成「左 3 Tab + 右侧折叠分组」后，个性化分区里多了主题包/
     * 背景/字体几组，定位窗口拉长到 30000 字符；窗口大小与窗口模式按方案归到功能的
     * 「窗口与界面布局」组，这里跟着改判据。 */
    /id="secPersonal"[\s\S]{0,30000}?id="setRadius"/.test(html) &&
    /id="secPersonal"[\s\S]{0,30000}?id="setItemSize"/.test(html) &&
    /id="secPersonal"[\s\S]{0,30000}?id="iconBorderSeg"/.test(html) &&
    /id="secFunction"[\s\S]{0,30000}?id="btnSizeDown"/.test(html) &&
    /id="secFunction"[\s\S]{0,30000}?id="btnManageGroups"/.test(html)],
  ['v2.6.8f: 调试模式「win 端」模拟 —— 移动端可预览桌面 UI',
    /data-sim="win"/.test(html) &&
    app.includes("applyThemePickVisibility(\n    v === 'android' ? true :")],
  ['v2.6.8f: 主题包自动检查更新 —— 批量时间戳比对 + 提醒 + 数量标',
    main.includes("ipcMain.handle('themes-check-updates'") &&
    /themesCheckUpdates: \(\) => ipcRenderer\.invoke\('themes-check-updates'\)/.test(preloadSrc) &&
    app.includes('async function autoCheckThemeUpdates(') &&
    app.includes('syncThemeUpdateBadge()') &&
    /setTimeout\(autoCheckThemeUpdates, 8000\)/.test(app)],
  ['v2.6.8f: 安卓主题包"消失"兜底 —— 清单失败可见 + 重试 + 手动补装入口',
    /* 原生：清单里任何一条脏字符串都不许把整份清单炸掉 */
    (() => {
      const j = fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/PalBridgePlugin.java', 'utf8');
      return /private static String safeStr\(String s\)/.test(j) &&
        /card\.put\("name", safeStr\(/.test(j) &&
        /card\.put\("desc", safeStr\(/.test(j);
    })() &&
    /* JS：清单失败要留原因 + 二次重试 + 有手动补装入口 */
    app.includes('themeInvError') &&
    /async function bootThemes\(alreadyLoaded\)/.test(app) &&
    /await new Promise\(\(r\) => setTimeout\(r, 1500\)\)/.test(app) &&
    /id="rowThemeRepair"/.test(html) &&
    app.includes('function syncThemeRepairRow(') &&
    /* 安卓桥：原生 themesList 失败重试一次 */
    /var attempt = function \(times\)/.test(fs.readFileSync('mobile/web/mobile-bridge.js', 'utf8'))],
  /* ---------------------------------------------------------------------------
   * v2.6.8-fix3（用户批量反馈三条）
   *   ① 安卓页面顶部出现原生标题条 → 撤掉 HTML 标题条 + 断掉 ActionBar 回落
   *   ② 主题无法导入 → 改走 WebView 自己的文件选择器
   *   ③ 「直接完全自带内置而不是要补装」→ 装配期解包成同源静态主题
   * ------------------------------------------------------------------------- */
  ['v2.6.8-fix3: 安卓顶部标题条去掉（HTML 标题条 + ActionBar 双保险）',
    (() => {
      const mc = fs.readFileSync('mobile/web/mobile.css', 'utf8');
      const st = fs.readFileSync('mobile/android-overlay/app/src/main/res/values/styles.xml', 'utf8');
      const ma = fs.readFileSync('mobile/android-overlay/app/src/main/java/com/fclasspal/widget/MainActivity.java', 'utf8');
      return mc.includes('html.mobile:not(.float) #titlebar') &&
        mc.includes('display: none !important;') &&
        /* application 主题不能再是 DarkActionBar：任何回落都不许长出标题条 */
        st.includes('<style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">') &&
        !st.includes('Theme.AppCompat.Light.DarkActionBar') &&
        /* 启动屏主题要真的被换掉（Capacitor 不带 splash 插件时没人调它） */
        ma.includes('installSplashScreen') &&
        ma.includes('getSupportActionBar') &&
        ma.includes('hideActionBar');
    })()],
  ['v2.6.8-fix3: 主题包"真内置" —— 装配期解成 www/themepacks 同源静态文件',
    (() => {
      const aw = fs.readFileSync('mobile/tools/assemble-web.js', 'utf8');
      return aw.includes('function zipEntries(') &&
        aw.includes('function rewriteCssUrls(') &&
        aw.includes('themepacks/index.json') &&
        aw.includes('packSources') &&
        /* 内置之后不再把 .fcpt 也拷一份进 APK（白胖 5MB+） */
        !aw.includes('复制随包主题包 -> www/themes/');
    })() &&
    app.includes('async function loadBuiltinWebPacks(') &&
    app.includes('function ensureWebPackCss(') &&
    app.includes("fetch('themepacks/index.json'") &&
    /* 切过去之前先取样式，否则白一帧 */
    app.includes('function switchThemeNow(') &&
    app.includes('ensureWebPackCss(t).then(() => switchThemeNow(t)') &&
    /* 内置包不许出现在"可删除"里 */
    app.includes('removable: false, webPack: true')],
  ['v2.6.8-fix3: 安卓导入主题改走 WebView 文件选择器（SAF 只留兜底）',
    bridge.includes('themesInstallFiles: function ()') &&
    bridge.includes('function readFileBase64(') &&
    bridge.includes('readAsDataURL') &&
    app.includes("typeof API.themesInstallFiles === 'function'") &&
    app.includes('r.unsupported') &&
    app.includes("typeof API.themesInstall === 'function' ||")],
  ['v2.6.9-fix1: 任务栏工具窗口 + 每条显示路径强制隐藏',
    main.includes("type: process.platform === 'win32' ? 'toolbar' : undefined") &&
    main.includes('function enforceTaskbarHidden()') &&
    main.includes("mainWindow.on('show', enforceTaskbarHidden)") &&
    main.includes("mainWindow.on('restore', enforceTaskbarHidden)") &&
    /mainWindow\.on\('focus', \(\) => \{\s*enforceTaskbarHidden\(\);/.test(main)],
  ['v2.6.9-fix1: 应用内下载安装全链路',
    main.includes("ipcMain.handle('update-download'") &&
    main.includes("ipcMain.handle('update-install'") &&
    main.includes("crypto.createHash('sha256')") &&
    /githubusercontent\.com/.test(main) &&
    main.includes("if (hash !== d.sha256) throw new Error('安装包已被修改，请重新下载')") &&
    pre.includes("downloadUpdate: (opts) => ipcRenderer.invoke('update-download', opts)") &&
    pre.includes("installUpdate: () => ipcRenderer.invoke('update-install')") &&
    pre.includes("onUpdateProgress: (callback)")],
  ['v2.6.9-fix1: 更新弹窗进度与手动安装兜底',
    html.includes('id="updateStatus"') && html.includes('id="btnUpdateFallback"') &&
    app.includes('API.downloadUpdate(opts)') && app.includes('API.installUpdate()') &&
    app.includes('API.onUpdateProgress((p)') && app.includes('API.openUpdateDownload()')],
  ['v2.6.9-fix1: 正式 release 可被稳定通道识别',
    main.includes('latest: fcpVerLabel(best.v)') &&
    main.includes('function updateAsset(release)') && /asset,\s*downloadSize:/.test(main)],
  ['v2.6.9-fix2: -fixN 当修订号（stable 通道放行 + fix2>fix1>裸版）',
    main.includes('function fcpParseVer(tag, channel)') &&
    main.includes('function fcpCmpVer(a, b)') &&
    main.includes('function fcpVerLabel(v)') &&
    main.includes("const fm = /^fix(\\d+)$/i.exec(pre)") &&
    main.includes("if (parts.length === 4) { fix = parseInt(parts.pop(), 10) || 0; core = parts.join('.'); }") &&
    main.includes('const fd = (a.fix || 0) - (b.fix || 0)') &&
    main.includes('if (pre && channel !== \'pre\') return null;') &&
    main.includes('const parse = (tag) => fcpParseVer(tag, channel);') &&
    main.includes('const cmpVer = fcpCmpVer;') &&
    main.includes('latest: fcpVerLabel(best.v)')],
  ['v2.6.9-fix2: downloadUpdate 按版本号选最高（不看列表顺序）',
    main.includes('.map((x) => ({ r: x, v: fcpParseVer(x.tag_name, channel) }))') &&
    main.includes('cand.sort((a, b) => fcpCmpVer(b.v, a.v));') &&
    main.includes('const latest = cand.length ? cand[0].r : null;')],
  ['v2.6.9-fix2: toast 挂 body + fixed 浮在设置面板之上',
    app.includes("document.querySelector('body > .toast')") &&
    app.includes('document.body.appendChild(t);') &&
    /position:\s*fixed;[\s\S]{0,160}left:\s*50%;[\s\S]{0,40}bottom:\s*60px/.test(css) &&
    /\.toast \{[\s\S]{0,320}z-index:\s*100/.test(css)],
  ['v2.7.0-beta1: 接管希沃管家助手（UAC 提权写 hideAssistant 双视图）',
    html.includes('id="rowTakeoverSeewo"') && html.includes('id="setTakeoverSeewo"') &&
    main.includes("ipcMain.handle('takeover-status'") &&
    main.includes("ipcMain.handle('takeover-set'") &&
    main.includes("const TAKEOVER_REG = 'SOFTWARE\\\\SeewoServiceCustom'") &&
    main.includes('const TAKEOVER_READ_PS') &&
    main.includes("[Microsoft.Win32.RegistryView]::$view") &&
    main.includes("SetValue('hideAssistant', $val, [Microsoft.Win32.RegistryValueKind]::DWord)") &&
    main.includes('-Verb RunAs -WindowStyle Hidden -Wait') &&
    pre.includes("takeoverStatus: () => ipcRenderer.invoke('takeover-status')") &&
    pre.includes("setTakeoverSeewo: (on) => ipcRenderer.invoke('takeover-set', !!on)") &&
    app.includes('async function syncTakeoverStatus()') &&
    bridge.includes('takeoverStatus: function ()')],
  ['v2.7.0-beta3: CI 联动已启用 —— 本地 HTTP 接口（令牌鉴权）+ 插件指令通道',
    /* 从 beta1 的「敬请期待」占位正式转成可用：开关 → 主进程起 127.0.0.1 上的
     * HTTP 接口（/fcp/ping /fcp/actions /fcp/state /fcp/command，令牌三种带法），
     * 动作转给渲染层执行并回执。 */
    html.includes('id="rowCiLink"') && !html.includes('class="row is-disabled" id="rowCiLink"') &&
    !html.includes('敬请期待') &&
    html.includes('id="setCiLink"') && html.includes('id="ciLinkHint"') &&
    main.includes("const CI_LOOPBACK = '127.0.0.1'") &&
    main.includes("/fcp/ping") && main.includes("/fcp/actions") &&
    main.includes("/fcp/state") && main.includes("/fcp/command") &&
    main.includes("ipcMain.handle('ci-set-enabled'") && main.includes("ipcMain.on('ci-command-result'") &&
    pre.includes("onCiCommand:") && pre.includes("ciReply:") &&
    pre.includes("ciStatus: () => ipcRenderer.invoke('ci-status')") &&
    /* ClassIsland 插件默认协议：POST /fcp/action + fcp.apply（顶层平铺 + args 嵌套） */
    !/if \\(given !== token\\)/.test(main) && !main.includes('令牌无效') &&
    main.includes("p === '/fcp/action'") && main.includes('async function ciApply(payload)') &&
    main.includes('async function ciLegacySet(payload)') &&
    main.includes("case 'fcp.apply':") && main.includes('const CI_PORT_PREFER = [47820, 23114]') &&
    fs.existsSync('docs/CI-LINK.md') &&
    app.includes('async function runCiAction(') && app.includes('API.onCiCommand') &&
    app.includes("$('setCiLink').addEventListener('change'")],
  ['v2.7.0-beta1: 支持隐藏分组（数据保留、管理分组里可恢复）',
    app.includes('if (g.hidden) return;') &&
    app.includes("li.className = 'group-row' + (g.hidden ? ' is-hidden' : '')") &&
    app.includes("g.hidden ? '显示' : '隐藏'") &&
    css.includes('.group-row.is-hidden .group-row-name')],
  ['v2.7.0-beta1: 多布局方案（现存迁移为方案1 + 新增/切换/改名/复制/删除）',
    html.includes('id="rowScheme"') && html.includes('id="schemeSelect"') &&
    html.includes('id="schemeModal"') && html.includes('id="btnAddScheme"') &&
    app.includes("defaultLayoutScheme('方案1', 'scheme-1')") &&
    app.includes('function ensureSchemes()') &&
    app.includes('function activeScheme()') &&
    app.includes('function syncSchemeFromConfig()') &&
    app.includes('function applySchemeToConfig(s)') &&
    app.includes('function switchScheme(id)') &&
    app.includes('function renderSchemeList()') &&
    app.includes('function startSchemeRename(') &&
    app.includes('function duplicateScheme(s)') &&
    app.includes('syncSchemeFromConfig();') &&
    main.includes("(out.schemes || []).forEach((s) => {") &&
    main.includes("(incoming.schemes || []).forEach((s) => {")],
  ['v2.7.0-beta1: 网页快捷方式可选在应用内窗口打开',
    html.includes('id="webOpenField"') && html.includes('id="itemWebOpen"') &&
    app.includes("$('webOpenField').classList.toggle('hidden', t !== 'web')") &&
    main.includes('function openInAppWindow(rawUrl)')],
  /* ====== v2.7.0-beta2 ====== */
  ['v2.7.0-beta2: 接管状态以注册表实际值为准（不再依赖 reg.exe，消除误报失败）',
    !main.includes("execFileSync('reg.exe'") &&
    main.includes("execFileSync('powershell.exe'") &&
    main.includes('const state = readTakeoverStatus();') &&
    main.includes('if (state.enabled === on)')],
  ['v2.7.0-beta2: 布局方案只管布局 + 新建方案用默认布局',
    app.includes('function defaultLayoutScheme(name, id)') &&
    app.includes("groups: [{ id: 'group-1', name: '希沃应用', items: [] }]") &&
    app.includes('const s = defaultLayoutScheme(nextSchemeName(name));') &&
    app.includes('已新增默认布局') &&
    html.includes('仅切换布局与快捷方式，不影响功能配置') &&
    main.includes('布局方案只保留布局字段，绝不把功能配置塞进方案里')],
  ['v2.7.0-beta2: 配置 .fcpc / 主题 .fcps 管理界面（保存/应用/改名/复制/删除/导入/导出）',
    html.includes('id="packModal"') && html.includes('id="packList"') &&
    html.includes('id="btnCfgManage"') && html.includes('id="btnThemePackManage"') &&
    html.includes('id="btnAddPack"') && html.includes('id="btnPackImport"') &&
    app.includes('function openPackModal(kind)') && app.includes('function renderPackList()') &&
    ['pack-list', 'pack-save', 'pack-apply', 'pack-rename', 'pack-delete', 'pack-import', 'pack-export']
      .every((k) => main.includes("ipcMain.handle('" + k + "'")) &&
    ['packList', 'packSave', 'packApply', 'packRename', 'packDelete', 'packImport', 'packExport']
      .every((k) => pre.includes(k + ':')) &&
    main.includes('function buildConfigZip(cfg)') && main.includes('function buildThemeZip(cfg)')],
  ['v2.7.0-beta2: 更新弹窗保留跳转 GitHub + 下载走 DoH 兜底 + 调试模式可改下载位置',
    html.includes('id="btnUpdateGithub"') &&
    app.includes("$('btnUpdateGithub').addEventListener('click'") &&
    app.includes('opts.assetUrl = updateInfo.asset.browser_download_url') &&
    main.includes('dohResolve(u.hostname)') &&
    /githubusercontent\.com/.test(main) &&
    html.includes('id="setUpdateDir"') && html.includes('id="btnPickUpdateDir"') &&
    html.includes('id="btnSaveUpdateDir"') &&
    app.includes('config.updateDir = v;') &&
    main.includes('loadConfig().updateDir')],
  ['v2.7.0-beta2: 网页三选项（组件窗口内带返回 / 独立窗口 / 系统浏览器）',
    html.includes('value="system"') && html.includes('value="window"') && html.includes('value="widget"') &&
    html.includes('id="webViewOverlay"') && html.includes('id="btnWebViewBack"') &&
    app.includes('function webOpenMode(it)') && app.includes('function openInlineWebView(rawUrl)') &&
    app.includes('function closeInlineWebView()') &&
    main.includes('webviewTag: true') &&
    main.includes("mainWindow.webContents.send('web-open-widget', u.href)") &&
    main.includes("ipcMain.on('web-overlay-active'") &&
    pre.includes('onWebViewOpen: (callback)') &&
    app.includes('API.setWebViewOverlayActive(true)') &&
    app.includes('API.setWebViewOverlayActive(false)')],

  /* ====== v2.7.0-beta3 ====== */
  ['v2.7.0-beta3: 更新包默认下载到 exe 所在目录（便携版认 PORTABLE_EXECUTABLE_DIR）',
    main.includes('function defaultUpdateDir()') &&
    main.includes('process.env.PORTABLE_EXECUTABLE_DIR') &&
    main.includes('process.env.PORTABLE_EXECUTABLE_FILE') &&
    /function updateDir\(\)[\s\S]{0,700}?defaultUpdateDir\(\)/.test(main) &&
    /id="setUpdateDir"[^>]*placeholder="默认：当前 exe 所在目录"/.test(html)],
  ['v2.7.0-beta3: 组件窗口内的网页铺满整窗（overlay 提出 #widget + fixed 全屏 + 访客尺寸跟随）',
    /\.webview-overlay \{[\s\S]{0,400}?position: fixed;/.test(css) &&
    /\.webview-overlay \{[\s\S]{0,400}?width: 100vw;/.test(css) &&
    /\.webview-host \{[\s\S]{0,300}?position: relative;/.test(css) &&
    app.includes('function syncGuestSize()') && app.includes('new ResizeObserver'),
    /* overlay 必须落在 #widget 外面，否则又会被 isolation / 圆角裁回半个窗口 */
    (function () {
      const i = html.indexOf('id="webViewOverlay"');
      return i > 0 && i > html.indexOf('id="widget"');
    })()],
  ['v2.7.0-beta3: liquid glass 可调主题图标色 + 快捷方式周围模糊开关',
    /if \(BRAND_ACCENT_THEMES\.indexOf\(t\) >= 0 \|\| t === 'liquidglass'\) applyBrandAccent/.test(app) &&
    /useAccent = BRAND_ACCENT_THEMES\.indexOf\(currentTheme\) >= 0 \|\| currentTheme === 'liquidglass'/.test(app) &&
    app.includes("'lg2-no-item-blur'") && app.includes('function syncLg2ItemBlur()') &&
    /body\.theme-glass\.lg2\.lg2-no-item-blur \.item \{[\s\S]{0,200}?backdrop-filter: none/.test(css) &&
    html.includes('id="rowLg2ItemBlur"') && html.includes('id="setLg2ItemBlur"')],
  ['v2.7.0-beta3: 仿希沃管家助手 / 仿希沃桌面助手两套主题（可自定义 + 一键下课）',
    /id: 'seewoassistant', name: '管家助手'/.test(fs.readFileSync('themes.js', 'utf8')) &&
    /id: 'seewowidgets', name: '希沃桌面助手'/.test(fs.readFileSync('themes.js', 'utf8')) &&
    /body\.theme-seewoassistant \{/.test(css) && /body\.theme-seewowidgets \{/.test(css) &&
    /\.finish-class-btn \{/.test(css) && html.includes('id="btnFinishClass"') &&
    html.includes('id="rowSeewoFinishClass"') && html.includes('id="setSeewoFinishClass"') &&
    main.includes("ipcMain.handle('seewo-finish-class'") &&
    main.includes('const FINISH_CLASS_PROCS') && main.includes('ToggleDesktop()') &&
    pre.includes("seewoFinishClass: () => ipcRenderer.invoke('seewo-finish-class')") &&
    app.includes('function syncSeewoFinishClass()')],
  ['v2.7.0-beta3: 直接从希沃桌面助手导入配置（工具/应用两份 json → 分组与快捷方式）',
    main.includes('const SEEWO_WIDGETS_JSON') && main.includes('seewoWidgetsToolFile.json') &&
    main.includes('seewoWidgetsAppFile.json') && main.includes("ipcMain.handle('import-seewo-widgets'") &&
    /renderer', 'icons', 'seewo'/.test(main) &&
    pre.includes("importSeewoWidgets: (opts) => ipcRenderer.invoke('import-seewo-widgets', opts)") &&
    html.includes('id="rowImportSeewo"') && html.includes('id="btnImportSeewoWidgets"') &&
    app.includes("$('btnImportSeewoWidgets')")],
  ['v2.7.0-beta3: 设置界面重构 —— 左 3 Tab + 右侧折叠分组（默认只展开第一组）',
    html.includes('id="secFunction"') && html.includes('id="secPersonal"') && html.includes('id="secAbout"') &&
    /* v2.7.0-beta4：CI 联动并入「局域网与联动」后少了一组（15→14），默认展开 5→4 */
    (html.match(/class="set-group(?: is-open)?"/g) || []).length === 14 &&
    (html.match(/class="set-group is-open"/g) || []).length === 4 &&
    (html.match(/class="set-group-head"/g) || []).length === 14 &&
    /* 三个 section 必须是 #panelBody 的兄弟：中间那段只许有一个 </section> 且落在段尾。
     * （beta3 首版就是这里多写了一层闭合，secPersonal/secAbout 被挤到 settingsPanel
     *   外面，切 Tab 整块乱掉、还要把 CI 联动一并吞掉 —— 这条就此常驻兜底。） */
    (function () {
      const cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b));
      const seg1 = cut('id="secFunction"', 'id="secPersonal"');
      const seg2 = cut('id="secPersonal"', 'id="secAbout"');
      const seg3 = cut('id="secAbout"', 'id="itemModal"');
      const one = (seg) => (seg.match(/<\/section>/g) || []).length === 1;
      /* 段尾允许紧跟下一个 <section 的开标签（切到 id="..." 处会把它截断） */
      const tailToSection = (seg) => /<\/section>\s*<section[^>]*$/.test(seg);
      return seg1 && seg2 && seg3 && one(seg1) && one(seg2) && one(seg3) &&
        tailToSection(seg1) && tailToSection(seg2) &&
        /<\/section>\s*<\/div>\s*<\/div>\s*<\/div>/.test(seg3);
    })() &&
    html.includes('class="set-group-head"') && html.includes('aria-expanded="false"') &&
    html.includes('set-group-arrow') &&
    /* v2.7.0-beta4：折叠从 display:none 瞬切改成 grid 0fr→1fr 过渡（内容多高都到位） */
    css.includes('.set-group.is-open .set-group-body {') &&
    /\.set-group-body \{[\s\S]{0,400}?grid-template-rows: 0fr;/.test(css) &&
    /\.set-group\.is-open \.set-group-body \{[\s\S]{0,200}?grid-template-rows: 1fr;/.test(css) &&
    css.includes('.set-group-inner { min-height: 0; overflow: hidden; }') &&
    app.includes("inner.className = 'set-group-inner'") &&
    css.includes('.set-group-arrow {') &&
    app.includes('function bindPanelRail()') &&
    /\.set-group-head/.test(app) && app.includes('is-open') &&
    /* 文案去歧义：五行重命名后的名字都在 */
    html.includes('快捷方式布局方案') && html.includes('功能配置(.fcpc)') &&
    html.includes('主题方案(.fcps)') && html.includes('主题包管理(.fcpt)') &&
    html.includes('图标排列方式') &&
    /* 使用统计搬去关于页；窗口模式全篇只留一处；背景二级页只在开启时展开 */
    /id="secAbout"[\s\S]{0,6000}?id="rowUsage"/.test(html) &&
    (html.match(/data-wmode=/g) || []).length === 2 &&
    html.includes('id="bgDetail"') && css.includes('.bg-detail.is-open { display: block; }') &&
    /* 按钮文案不再写「处理中…」 */
    !app.includes("b.textContent = '处理中…'") && !app.includes("'处理中…'")],
  ['v2.7.0-beta3: 窗口模式（全屏 / 悬浮窗）—— 主进程切矩形 + 记 floatBounds 还原',
    main.includes('function applyWindowMode(mode, silent)') &&
    main.includes("ipcMain.handle('set-window-mode'") &&
    main.includes("ipcMain.handle('get-window-mode'") &&
    main.includes('cfg.floatBounds = { x: cur.x, y: cur.y, width: cur.width, height: cur.height }') &&
    /* 全屏期间不许回写悬浮窗矩形（两处兜底：saveBounds + save-config） */
    /if \(cfg\.windowMode === 'full'\) return;/.test(main) &&
    /if \(prev && prev\.windowMode === 'full'\)/.test(main) &&
    pre.includes("setWindowMode: (mode) => ipcRenderer.invoke('set-window-mode', mode)") &&
    app.includes('function syncWindowMode()') &&
    html.includes('id="windowModeSeg"')],
  ['v2.7.0-beta3: 内置 HarmonyOS Sans SC 字体并设为默认',
    /\.ttf'?\) format\('truetype'\)/.test(css) &&
    css.includes("@font-face") &&
    css.includes("font-family: 'HarmonyOS Sans SC'") &&
    fs.existsSync('renderer/fonts/HarmonyOS_Sans_SC_Regular.ttf') &&
    /font: \{ family: 'HarmonyOS Sans SC'/.test(main) &&
    /font: \{ family: 'HarmonyOS Sans SC'/.test(app) &&
    app.includes("'HarmonyOS Sans SC'") &&
    /* 老配置里 font.family 为空的要迁移成内置字体（主进程与渲染层各一处） */
    /_migrated/.test(main) && /_migrated/.test(app)],

  /* ====== v2.7.0-beta3-2：两套希沃外观照原版数值重做 ====== */
  ['v2.7.0-beta3-2: 管家助手 = 希沃管家 desktopAssistant 原文数值（0,0,0,.3 + 4px + 48px 栏 + 90×104 裸磁贴）',
    css.includes('body.theme-seewoassistant .widget { border-radius: 4px !important; }') &&
    /body\.theme-seewoassistant \.glass-veil \{[\s\S]{0,120}?background: rgba\(0, 0, 0, 0\.3\);/.test(css) &&
    /body\.theme-seewoassistant \.titlebar \{[\s\S]{0,200}?height: 48px;/.test(css) &&
    /body\.theme-seewoassistant \.titlebar \{[\s\S]{0,300}?border-bottom: 1px solid rgba\(255, 255, 255, 0\.3\);/.test(css) &&
    /body\.theme-seewoassistant \.title-input \{[\s\S]{0,200}?font-size: 16px;/.test(css) &&
    /body\.theme-seewoassistant \.content \{ padding: 24px 15px/.test(css) &&
    /body\.theme-seewoassistant \.group-title \{[\s\S]{0,300}?font-size: 16px;/.test(css) &&
    css.includes('minmax(90px, 1fr)') &&
    css.includes('minmax(78px, 1fr)') &&
    /body\.theme-seewoassistant #content \.item,[\s\S]{0,200}?min-height: calc\(104px \* var\(--item-scale, 1\)\);/.test(css) &&
    /body\.theme-seewoassistant #content \.item:active \{ background: rgba\(0, 0, 0, 0\.6\);/.test(css) &&
    /body\.theme-seewoassistant #content \.item-icon\.item-icon \{[\s\S]{0,200}?width: calc\(64px \* var\(--item-scale, 1\)\);/.test(css) &&
    /* 磁贴不能有卡片底 / 描边 / 阴影（原版就是裸图标 + 白字） */
    (function () {
      const i = css.indexOf('body.theme-seewoassistant #content .item,');
      const seg = css.slice(i, i + 700);
      return i > 0 && /background: transparent;/.test(seg) && /border: 0;/.test(seg) && /box-shadow: none;/.test(seg);
    })()],
  ['v2.7.0-beta3-3: 希沃桌面助手 = 黑色半透明面板（rgba(0,0,0,.42) 黑纱 + 16px 圆角）+ 白字 + #1d70f2',
    css.includes('html body.theme-seewowidgets .widget { border-radius: 16px !important; }') &&
    css.includes('html body.theme-seewowidgets .glass-veil {') &&
    /html body\.theme-seewowidgets \.glass-veil \{[\s\S]{0,160}?background: rgba\(0, 0, 0, 0\.42\);/.test(css) &&
    /html body\.theme-seewowidgets \.glass-veil \{[\s\S]{0,200}?border: 0;[\s\S]{0,60}?box-shadow: none;/.test(css) &&
    /html body\.theme-seewowidgets \{[\s\S]{0,600}?--text: #ffffff;/.test(css) &&
    /html body\.theme-seewowidgets \.titlebar \{[\s\S]{0,200}?height: 48px;/.test(css) &&
    /html body\.theme-seewowidgets \.title-input \{[\s\S]{0,180}?color: #fff;/.test(css) &&
    /html body\.theme-seewowidgets \.group-title \{[\s\S]{0,300}?font-size: 12px;/.test(css) &&
    /html body\.theme-seewowidgets #content \.item,[\s\S]{0,220}?min-height: calc\(88px \* var\(--item-scale, 1\)\);/.test(css) &&
    /html body\.theme-seewowidgets #content \.item-icon\.item-icon \{[\s\S]{0,260}?width: calc\(52px \* var\(--item-scale, 1\)\);/.test(css) &&
    css.includes('html body.theme-seewowidgets #content .item-icon.item-icon:not(:has(img))') &&
    /html body\.theme-seewowidgets #content \.item-icon\.item-icon:not\(:has\(img\)\) \{[\s\S]{0,160}?background: rgba\(255, 255, 255, 0\.16\);/.test(css) &&
    /html body\.theme-seewowidgets #content \.item-name \{[\s\S]{0,200}?font-size: calc\(12px \* var\(--item-scale, 1\)\);/.test(css) &&
    /* 上一版的白底/白面板补丁必须清干净（否则浅色模式下又白回去） */
    !css.includes('background: rgba(255, 255, 255, 0.95);') &&
    !css.includes('body.dark.theme-seewowidgets .glass-veil') &&
    !css.includes('body.theme-seewowidgets .panel {') &&
    app.includes("seewowidgets: '#1D70F2'") &&
    /id: 'seewowidgets', name: '希沃桌面助手', accent: '#1D70F2'/.test(fs.readFileSync('themes.js', 'utf8'))],
  ['v2.7.0-beta4: U 盘弹出五层合并进一次 PowerShell（省掉 4 次冷启动 + Add-Type 编译）',
    main.includes('function buildQuickEjectScript(') &&
    main.includes('function buildVolEjectFn(') &&
    /* 五层都还在这一个脚本里，顺序不乱 */
    /buildQuickEjectScript[\s\S]{0,1400}?InvokeCmEject \$l/.test(main) &&
    /buildQuickEjectScript[\s\S]{0,2600}?VolEject\]::Run\(\$l\)/.test(main) &&
    main.includes("DONE SHELL") && main.includes("DONE WMI") && main.includes("DONE MOUNTVOL") &&
    main.includes("Write-Output 'DONE NONE'") &&
    /* 主流程只起这一个进程；失败原因仍从 CM= / VOL= 两行解析（码表沿用） */
    main.includes("buildQuickEjectScript(l)), 45000") &&
    main.includes("const cmLine =") && main.includes("VETO_HINTS[vt]") &&
    /if \(occupiedBusy\) \{/.test(main) && main.includes('buildOccupantsScript(l)')],
  ['v2.7.0-beta4: 触摸拖动不再"暂停即收尾"（软结束只停位移，会话留着等真松手）',
    app.includes('const DRAG_RESUME_WINDOW = 900;') &&
    app.includes('const pauseDrag = () => {') && app.includes('const resumeDrag = (e) => {') &&
    /softEndDrag[\s\S]{0,400}?pauseDrag\(\)/.test(app) &&
    app.includes('if (!dragPausedId || e.pointerId !== dragPausedId) return;') &&
    app.includes('if (dragSession <= 0) beginMoveSession(null);')],
  ['v2.7.0-beta4 热修: 壁纸层不提升合成层，模糊全部保留（.env-layer 无 will-change/transform，走 background-position）',
    (() => {
      /* 只取 .env-layer 声明块本身（去注释），避免与断言代码/注释里的字面量互相匹配 */
      const s = css.replace(/\/\*[\s\S]*?\*\//g, '');
      const i = s.indexOf('.env-layer ' + '{');
      const j = s.indexOf('}', i);
      const block = i < 0 ? '' : s.slice(i, j < 0 ? s.length : j + 1);
      return block.length > 0 &&
        !block.includes('will-change:' + ' transform') &&
        !block.includes('translate3d(');
    })() &&
    !app.includes("env.style.transform = 'translate3d(") &&
    app.includes('env.style.backgroundPosition =') &&
    /\(wallInfo\.ax - bounds\.x\)\.toFixed\(1\)/.test(app) &&
    css.includes('v2.7.0-beta4 热修：这里**绝不能**写 will-change: transform / transform。')],
  ['v2.7.0-beta4: 设置界面展开/换页都有动画（折叠 grid 过渡 + 左栏换页淡入滑动 + 尊重减少动效）',
    /* 折叠：grid-template-rows 0fr→1fr（上面那条同源断言也核了），body 必须有 .set-group-inner 单子项 */
    app.includes("body.querySelectorAll('.set-group > .set-group-body')") &&
    css.includes('.set-group-arrow {') && /transition: transform 0\.2s/.test(css) &&
    /* 左栏换页：按 rail 位置定方向（往下切从下面滑上来，往上切反过来） */
    css.includes('@keyframes psecInDown') && css.includes('@keyframes psecInUp') &&
    css.includes('.psec.psec-enter-down { animation: psecInDown') &&
    css.includes('.psec.psec-enter-up { animation: psecInUp') &&
    app.includes("s.classList.add(to >= from ? 'psec-enter-down' : 'psec-enter-up')") &&
    app.includes("showTab(b.dataset.sec, true)") && app.includes('void s.offsetWidth;') &&
    /* 减少动效时全部关掉（无障碍兜底，和透明度兜底同一个口径） */
    /@media \(prefers-reduced-motion: reduce\) \{[\s\S]{0,400}?\.set-group-body[\s\S]{0,120}?transition: none;/.test(css)],
  ['v2.7.0-beta4: CI 联动搬进「局域网与联动」分组（不再独立成组，控件 id 一个没改）',
    !html.includes('data-group="func-ci"') &&
    /data-group="func-lan"[\s\S]{0,6000}?id="rowCiLink"[\s\S]{0,300}?id="setCiLink"[\s\S]{0,600}?id="ciLinkHint"/.test(html) &&
    /* 关于页的指路文案跟着改；老 id 全在，app.js 按 id 绑定的那几处不用动 */
    html.includes('「功能 → 局域网与联动 → CI 联动」') &&
    html.includes('id="rowCiLink"') && html.includes('id="ciLinkHint"')],
  ['v2.7.0-beta3-3: 一键下课在面板右下角（.widget 直属 + flex 尾行 flex-end，不塞标题栏）',
    /* DOM：按钮必须已搬出 #titlebar（出现在 </header> 之后、缩放手柄之前） */
    html.indexOf('id="btnFinishClass"') > html.indexOf('</header>') &&
    html.indexOf('id="btnFinishClass"') < html.indexOf('id="resizeHandle"') &&
    /\.finish-class-btn \{[\s\S]{0,600}?align-self: flex-end;[\s\S]{0,220}?margin: 0 18px 12px 0;/.test(css) &&
    /* 旧的绝对定位/标题栏行内写法必须清掉（否则会压在磁贴上） */
    !/\.finish-class-btn \{[\s\S]{0,600}?position: absolute;/.test(css) &&
    !/\.finish-class-btn \{[\s\S]{0,600}?margin-left: 8px;/.test(css) &&
    app.includes('function syncSeewoFinishClass()')],
  ['v2.7.0-beta3-2: 两套仿制外观默认钉死原版蓝（不被壁纸取色串色），手动选色仍可覆盖',
    app.includes('const SEEWO_BRAND_THEMES') &&
    app.includes("SEEWO_BRAND_THEMES.indexOf(currentTheme) >= 0 && !(config && config.colorMode === 'manual')") &&
    html.includes('id="themeSeewoHint"')],
];
let bad = 0;
checks.forEach((c) => {
  const ok = !!c[c.length - 1];
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + c[0]);
  if (!ok) bad++;
});
process.exit(bad ? 1 : 0);

// ── 本文件由 _mksrccheck.js 从 _check.js 自动生成，请勿手工编辑 ──

// ── 本文件由 _mksrccheck.js 从 _check.js 自动生成，请勿手工编辑 ──
