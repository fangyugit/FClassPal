const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widgetAPI', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  openTarget: (item) => ipcRenderer.invoke('open-target', item),
  selectFile: () => ipcRenderer.invoke('select-file'),
  selectApp: () => ipcRenderer.invoke('select-app'),
  // 选择文件夹（目录）。Windows 的 openFile 对话框选不到目录，必须独立通道
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  // 自定义图标：选择本地图片，返回 { path, url }
  selectImage: () => ipcRenderer.invoke('select-image'),  // 从 exe / 文件提取系统图标，返回 { path, url } 或 { error }
  getFileIcon: (filePath) => ipcRenderer.invoke('get-file-icon', filePath),
  // 图标主色（v2.4.2）：传图标路径数组（file:// URL 或本地路径），
  // 回 { [path]: '#rrggbb' | null }。给图标边框「自动取色」用。
  getIconColors: (paths) => ipcRenderer.invoke('get-icon-colors', paths),
  // 自定义背景图（v2.4.0）：选图返回 { url, path, luminance }，启动时按配置回读
  pickBackground: () => ipcRenderer.invoke('pick-background'),
  loadBackground: () => ipcRenderer.invoke('load-background'),
  // 运行环境信息（是否支持 mica 毛玻璃等）
  getEnv: () => ipcRenderer.invoke('get-env'),
  // 桌面壁纸基底（渲染层折射用）：{ url, w, h, x, y, palette } 或 null
  getWallpaper: () => ipcRenderer.invoke('get-wallpaper'),
  // 换壁纸时主进程推来的新壁纸信息（含 palette），渲染层据此重画基底与配色
  onWallpaperChanged: (callback) => {
    const handler = (_e, info) => callback(info);
    ipcRenderer.on('wallpaper-changed', handler);
    return () => ipcRenderer.removeListener('wallpaper-changed', handler);
  },
  // 系统明暗（v2.4.5）：「跟随系统」档下渲染层要先取一次当前值，再订阅后续变化
  getSystemAppearance: () => ipcRenderer.invoke('get-system-appearance'),
  onSystemAppearanceChanged: (callback) => {
    const handler = (_e, info) => callback(info);
    ipcRenderer.on('system-appearance-changed', handler);
    return () => ipcRenderer.removeListener('system-appearance-changed', handler);
  },

  // 实时玻璃底材：让主进程放行屏幕采集并把本窗口从采集中排除，
  // 返回窗口所在显示器的几何信息 { x, y, w, h, scaleFactor, id }（失败返回 null）。
  // 真正的 getDisplayMedia 必须在渲染进程里调，所以这两个是"准备/收尾"。
  startRealtime: () => ipcRenderer.invoke('realtime-start'),
  stopRealtime: () => ipcRenderer.invoke('realtime-stop'),
  getDisplayInfo: () => ipcRenderer.invoke('get-display-info'),

  // U 盘
  getUsbDrives: () => ipcRenderer.invoke('get-usb-drives'),
  openDrive: (letter) => ipcRenderer.invoke('open-drive', letter),
  ejectDrive: (letter) => ipcRenderer.invoke('eject-drive', letter),  // 普通用户态弹不出来时的一次性提权重试（会弹 UAC）
  ejectDriveElevated: (letter) => ipcRenderer.invoke('eject-drive-elevated', letter),
  // v2.4.6：关掉占用 U 盘的窗口/进程（占用弹窗里"关闭占用并重试"用）
  closeDriveOccupants: (list) => ipcRenderer.invoke('close-drive-occupants', list),
  // v2.4.6：配置包 .fcpc / 主题方案 .fcps 导入导出（v2.5.0 起主题方案从 .fcpt 改名 .fcps）
  exportConfig: () => ipcRenderer.invoke('export-config'),
  importConfig: () => ipcRenderer.invoke('import-config'),
  exportTheme: () => ipcRenderer.invoke('export-theme'),
  importTheme: () => ipcRenderer.invoke('import-theme'),
  /* v2.7.0-beta2：.fcpc 配置方案 / .fcps 主题方案库（与布局方案同构的管理界面） */
  packList: (kind) => ipcRenderer.invoke('pack-list', kind),
  packSave: (kind, name) => ipcRenderer.invoke('pack-save', kind, name),
  packApply: (kind, id) => ipcRenderer.invoke('pack-apply', kind, id),
  packRename: (kind, id, name) => ipcRenderer.invoke('pack-rename', kind, id, name),
  packDelete: (kind, id) => ipcRenderer.invoke('pack-delete', kind, id),
  packImport: (kind) => ipcRenderer.invoke('pack-import', kind),
  packExport: (kind, id) => ipcRenderer.invoke('pack-export', kind, id),
  /* v2.5.0：主题包（.fcpt）管理 —— 主题与应用本体分离后，角色主题靠这套接口增删排序 */
  themesList: () => ipcRenderer.invoke('themes-list'),
  themesCss: (id) => ipcRenderer.invoke('themes-css', id),
  themesInstall: () => ipcRenderer.invoke('themes-install'),
  themesInstallBundled: (file) => ipcRenderer.invoke('themes-install-bundled', file),
  themesRemove: (id) => ipcRenderer.invoke('themes-remove', id),
  themesReorder: (ids) => ipcRenderer.invoke('themes-reorder', ids),
  themesOpenFolder: () => ipcRenderer.invoke('themes-open-folder'),
  /* v2.6.9：主题包应用内检查更新（包 manifest.repo → GitHub release 资产） */
  themesCheckUpdate: (id) => ipcRenderer.invoke('themes-check-update', id),
  /* v2.6.8f：主题包批量检查更新（轻量：只比时间戳，不下载包） */
  themesCheckUpdates: () => ipcRenderer.invoke('themes-check-updates'),
  /* v2.6.9：F12 开 DevTools（仅调试模式，主进程还会核 config.debugMode） */
  toggleDevTools: () => ipcRenderer.invoke('toggle-devtools'),
  /* v2.5.0：检测更新 + 恢复出厂（关于界面） */
  // v2.6.2：可传 { apiBase } 指定自定义更新服务器（调试模式）
  checkUpdate: (opts) => ipcRenderer.invoke('check-update', opts),
  /* v2.6.9-fix1：应用内下载、校验、退出替换并重启 */
  downloadUpdate: (opts) => ipcRenderer.invoke('update-download', opts),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  openUpdateDownload: () => ipcRenderer.invoke('update-open-download'),
  onUpdateProgress: (callback) => {
    const handler = (_e, progress) => callback(progress);
    ipcRenderer.on('update-progress', handler);
    return () => ipcRenderer.removeListener('update-progress', handler);
  },
  factoryReset: () => ipcRenderer.invoke('factory-reset'),
  // v2.6.2：调试台用 —— 在文件管理器里打开配置目录
  openConfigDir: () => ipcRenderer.invoke('open-config-dir'),
  /* v2.6.4：WearOS 局域网配对。
   * pushState 由渲染层在每次保存配置后调用（渲染层是 config 的唯一拥有者），
   * 主进程把它缓存起来供手表轮询；手表的动作则通过 onWearAction 回到渲染层执行，
   * 执行结果用 wearActionResult 回传（主进程拿它当 HTTP 响应体）。 */
  wearStatus: () => ipcRenderer.invoke('wear-status'),
  wearSetEnabled: (on) => ipcRenderer.invoke('wear-set-enabled', !!on),
  wearNewCode: () => ipcRenderer.invoke('wear-new-code'),
  wearUnpair: (id) => ipcRenderer.invoke('wear-unpair', id),
  wearPushState: (state) => ipcRenderer.send('wear-push-state', state),
  wearActionResult: (payload) => ipcRenderer.send('wear-action-result', payload),
  /* v2.6.8：全局字体枚举 + 电脑当客户端的局域网设备（发现/配对/动作） */
  fontsList: () => ipcRenderer.invoke('fonts-list'),
  lanDiscover: (timeoutMs) => ipcRenderer.invoke('lan-discover', timeoutMs),
  lanPair: (p2) => ipcRenderer.invoke('lan-pair', p2),
  lanPeers: () => ipcRenderer.invoke('lan-peers'),
  lanState: (p2) => ipcRenderer.invoke('lan-state', p2),
  lanUnpair: (id) => ipcRenderer.invoke('lan-unpair', id),
  lanSend: (p2) => ipcRenderer.invoke('lan-send', p2),
  onWearAction: (callback) => {
    const handler = (_e, action) => callback(action);
    ipcRenderer.on('wear-action', handler);
    return () => ipcRenderer.removeListener('wear-action', handler);
  },
  // U 盘列表变化（插入/拔出）时回调，参数为驱动数组
  onUsbChange: (callback) => {
    const handler = (_e, drives) => callback(drives);
    ipcRenderer.on('usb-changed', handler);
    return () => ipcRenderer.removeListener('usb-changed', handler);
  },
  // 窗口被系统原生拖拽移动后，主进程回推真实 bounds
  onBoundsChanged: (callback) => {
    const handler = (_e, bounds) => callback(bounds);
    ipcRenderer.on('bounds-changed', handler);
    return () => ipcRenderer.removeListener('bounds-changed', handler);
  },

  // 窗口控制
  hideWindow: () => ipcRenderer.send('window-hide'),
  close: () => ipcRenderer.send('window-close'),
  // 置底开关（true = 始终位于其他窗口之下）
  setKeepBottom: (v) => ipcRenderer.send('set-keep-bottom', v),
  setBounds: (bounds) => ipcRenderer.invoke('set-bounds', bounds),
  // 触摸/鼠标统一拖动：fire-and-forget，主进程直接 setPosition
  moveWindow: (x, y) => ipcRenderer.send('move-window', { x, y }),
  // 拖拽状态：true 期间主进程不回推 bounds、不重排 Z 序（防拖动闪跳）
  setDragging: (v) => ipcRenderer.send('set-dragging', !!v),
  // MD3 配色（手动选主色时不必重算整套壁纸坐标）
  getPalette: (patch) => ipcRenderer.invoke('get-palette', patch),
  // 开机自启动开关，返回 { success, enabled? , error? }
  setAutoLaunch: (v) => ipcRenderer.invoke('set-auto-launch', v),
  // 锁定位置（禁止拖动/缩放）
  setLocked: (v) => ipcRenderer.invoke('set-locked', v),
  // 托盘菜单动作（'add' | 'settings'）
  onTrayAction: (callback) => {
    const handler = (_e, action) => callback(action);
    ipcRenderer.on('tray-action', handler);
    return () => ipcRenderer.removeListener('tray-action', handler);
  },

  // 关于界面：应用版本号 + 打开 GitHub 仓库（主进程有域名白名单）
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  /* v2.7.0-beta1：接管希沃管家原生桌面助手（UAC 提权写 HKLM 定制开关） */
  takeoverStatus: () => ipcRenderer.invoke('takeover-status'),
  setTakeoverSeewo: (on) => ipcRenderer.invoke('takeover-set', !!on),
  /* v2.7.0-beta3：希沃桌面助手一键下课 / CI 联动插件接口 */
  seewoFinishClass: () => ipcRenderer.invoke('seewo-finish-class'),
  importSeewoWidgets: (opts) => ipcRenderer.invoke('import-seewo-widgets', opts),
  ciStatus: () => ipcRenderer.invoke('ci-status'),
  ciToken: () => ipcRenderer.invoke('ci-token'),
  ciSetEnabled: (on) => ipcRenderer.invoke('ci-set-enabled', !!on),
  /* v2.7.0-beta3：窗口模式（全屏 / 悬浮窗，设置 → 功能 → 窗口与界面布局 唯一入口） */
  setWindowMode: (mode) => ipcRenderer.invoke('set-window-mode', mode),
  getWindowMode: () => ipcRenderer.invoke('get-window-mode'),
  onWindowModeChanged: (callback) => {
    const handler = (_e, mode) => callback(mode);
    ipcRenderer.on('window-mode-changed', handler);
    return () => ipcRenderer.removeListener('window-mode-changed', handler);
  },
  /* v2.7.0-beta3：CI 联动（ClassIsland 插件）指令下发与回执 */
  onCiCommand: (callback) => {
    const handler = (_e, msg) => callback(msg);
    ipcRenderer.on('ci-command', handler);
    return () => ipcRenderer.removeListener('ci-command', handler);
  },
  ciReply: (id, ok, payload) => ipcRenderer.send('ci-command-result',
    Object.assign({ id: id, ok: !!ok }, payload || {})),
  /* v2.7.0-beta2：主进程让网页在组件窗口内打开（标题栏带返回） */
  onWebViewOpen: (callback) => {
    const handler = (_e, url) => callback(url);
    ipcRenderer.on('web-open-widget', handler);
    return () => ipcRenderer.removeListener('web-open-widget', handler);
  },
  setWebViewOverlayActive: (on) => ipcRenderer.send('web-overlay-active', !!on)
});
