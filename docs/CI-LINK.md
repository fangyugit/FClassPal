# CI 联动接口（ClassIsland 插件对接说明）

FClassPal 2.7.0-beta3 起，设置 → 功能 → 局域网与联动 → **CI 联动** 打开后，会在
本机回环地址上起一个带令牌的 HTTP 控制接口，供 [ClassIsland](https://docs.classisland.tech/)
插件（[插件开发文档](https://docs.classisland.tech/dev/plugins/create-project.html#插件清单文件)）
在自动化里调用。

- 只监听 `127.0.0.1`，不监听局域网、不对外开放，关掉开关即停。
- 端口优先用 `47820`（**就是 ClassIsland 插件里默认填的那个地址**，局域网服务没开时
  插件不用改设置即可连上），被占用就顺延 `47821…` / `23114…`；实际值以设置页显示为准。
- 令牌（32 位十六进制）随开关生成，存在配置文件里，**设置页开关下面那行小字里能看到**：
  `接口 http://127.0.0.1:47820/fcp　令牌 xxxx`。插件设置里填这个地址 + 这串令牌即可。

## 两套协议都支持

| 协议 | 端点 | 谁在用 |
|---|---|---|
| **FClassPal 联动协议**（`fcp.apply`，顶层平铺 + `args` 嵌套） | `POST /fcp/action` | `FClassPal-ClassIsland-Plugin` 的默认协议（协议 0） |
| 通用指令协议（`action` = `layout.use` / `theme.set` / …） | `POST /fcp/command` | 手工 curl / 自定义脚本 |
| 旧版逐项 `set`（`{action:"set", key, value}`） | `POST /fcp/action` | 插件「兼容旧版」协议（协议 1） |

`GET /fcp/ping` 返回里带 `port`，插件「测试连接」会直接显示出来。

## 鉴权

三种带法任选其一，其余接口除 `/fcp/ping` 外都要令牌：

| 位置 | 写法 |
|---|---|
| 请求头 | `X-FCP-Token: <token>` |
| Authorization | `Authorization: Bearer <token>` |
| 查询串 / 请求体 | `?token=<token>` 或 JSON 里 `"token": "<token>"` |

## 接口

| 方法 | 路径 | 作用 | 返回 |
|---|---|---|---|
| GET | `/fcp/ping` | 免令牌存活探测 | `{ "ok": true, "app": "FClassPal", "version": "2.7.0-beta3", "ci": true }` |
| GET | `/fcp/actions` | 列出全部动作与参数（做插件设置界面时读它） | `{ "ok": true, "actions": [ … ] }` |
| GET | `/fcp/state` | 当前状态快照 | 见下 |
| POST | `/fcp/command` | 执行一条指令，body = `{ "action": "...", 其它参数 }` | `{ "ok": true, "result": … }` 或 `{ "ok": false, "error": "…" }` |

`/fcp/state` 返回（顶层即 result，另带 `ok: true`）：

```json
{
  "theme": "seewowidgets",
  "themeName": "希沃桌面助手",
  "layoutScheme": { "id": "scheme-1", "name": "方案1" },
  "layoutSchemes": [ { "id": "scheme-1", "name": "方案1" }, { "id": "scheme-2", "name": "方案2" } ],
  "fcpc": "id-of-active-fcpc-pack",
  "fcps": "id-of-active-fcps-pack",
  "opacity": 0.55,
  "blur": 1,
  "itemBlur": 1,
  "bgBlur": 1,
  "appearance": "light",
  "windowMode": "float",
  "font": "HarmonyOS Sans SC"
}
```

## 动作一览

| action | 参数 | 说明 |
|---|---|---|
| `layout.use` | `id` 或 `name` | 切换**快捷方式布局方案**（分组 / 快捷方式 / 坐标 / 窗口尺寸） |
| `fcpc.use` | `id` 或 `name` | 切换**功能配置方案**（`.fcpc`），应用后会重载界面 |
| `fcps.use` | `id` 或 `name` | 切换**主题方案**（`.fcps`），只动外观参数，应用后会重载界面 |
| `theme.set` | `id` 或 `name` | 切换**主题 / 主题包**（`.fcpt`，含内置 8 套与已装的主题包） |
| `opacity.set` | `value` 0~1 | 主界面透明度 |
| `blur.set` | `value` 0~2、`target` = `all`（默认）/ `item` / `bg` | 模糊度：总体 / 快捷方式周围 / 主界面背景 |
| `window.show` | — | 显示组件窗口 |
| `window.hide` | — | 隐藏组件窗口 |
| `window.toggle` | — | 显示 / 隐藏切换 |
| `window.mode` | `mode` = `float` / `full` | 悬浮窗 / 全屏 |
| `state.get` | — | 取状态快照 |
| `config.get` | `key`（留空取全部） | 读配置 |
| `config.set` | `key` + `value` | 写单个配置项并立即生效 |
| `config.patch` | 直接给键值对 | 批量写配置项并立即生效 |
| `action.run` | `name` = `finishClass` / `settings` / `tidy` / `resetSize` / `themeModal` / `cfgModal` | 触发界面动作（一键下课 / 打开设置 / 一键整理布局 / 还原图标尺寸 / 主题弹窗 / `.fcpc` 弹窗） |

窗口显隐与窗口模式由**主进程**直接执行（界面正在刷新也能用）；其余动作转发给界面执行，
超时 8 秒。`fcpc.use` / `fcps.use` 应用成功后会重载界面，指令本身会先回执再刷新。

## FClassPal 联动协议（插件默认用这套）

`POST /fcp/action`，body：

```json
{
  "source": "classisland-plugin",
  "action": "fcp.apply",
  "scheme": "方案1",
  "theme": "glass",
  "themePack": "",
  "configPack": "",
  "darkMode": "system",
  "opacity": 0.75,
  "visibility": "show",
  "layout": "grid",
  "locked": false,
  "width": 480,
  "height": 420,
  "args": { "……同上，顶层平铺与 args 嵌套都认……": "" }
}
```

- **只处理出现过的字段**，没出现的保持原状；`action` 也可以是 `fcp.visibility`（只切显隐）。
- 字段换算：`scheme`→快捷方式布局方案；`theme`→主题/主题包；`themePack`→`.fcps`；
  `configPack`→`.fcpc`；`darkMode`（`system`/`light`/`dark`）→ 明暗模式；
  `opacity`→透明度；`visibility`（`show`/`hide`/`toggle`）→ 窗口显隐；
  `layout`（`grid`/`free`）→ 图标排列方式；`locked`→锁定位置；`width`/`height`→窗口尺寸
  （全屏模式下改尺寸会被拒并给出原因，先 `window.mode=float`）。
- 回执：`{ "ok": true, "result": { "applied": [...], "failed": [] } }`；有任何一项失败时
  `ok=false`，`error` 里写明是哪项、为什么，插件会把它当成执行失败提示出来。

## 调用示例（C#）

```csharp
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;

var http = new HttpClient { BaseAddress = new Uri("http://127.0.0.1:47820") };
http.DefaultRequestHeaders.Add("X-FCP-Token", "<设置页里那串令牌>");

// 上课 → 方案2 + 希沃桌面助手主题 + 透明度 0.75
await http.PostAsJsonAsync("/fcp/command", new { action = "layout.use", name = "方案2" });
await http.PostAsJsonAsync("/fcp/command", new { action = "theme.set", name = "希沃桌面助手" });
await http.PostAsJsonAsync("/fcp/command", new { action = "opacity.set", value = 0.75 });

// 下课 → 隐藏组件窗口
await http.PostAsJsonAsync("/fcp/command", new { action = "window.hide" });

// 读回执（判断是否成功）
var res = await http.PostAsJsonAsync("/fcp/command", new { action = "state.get" });
var json = await res.Content.ReadFromJsonAsync<JsonElement>();
bool ok = json.GetProperty("ok").GetBoolean();
```

## 命令行自测

```bash
curl http://127.0.0.1:47820/fcp/ping
curl -H "X-FCP-Token: <token>" http://127.0.0.1:47820/fcp/state
curl -H "X-FCP-Token: <token>" -H "Content-Type: application/json" \
     -d '{"action":"opacity.set","value":0.8}' http://127.0.0.1:47820/fcp/command
```

## 可选：用 `config.patch` 改其它设置项

主进程与渲染层的配置键同名（见 `main.js` 的 `DEFAULT_CONFIG`），常用的有
`appearance`（`light`/`dark`/`auto`）、`keepBottom`、`locked`、`itemSize`、
`iconShape`、`iconBorder`、`iconMono`、`cornerRadius`、`background.enabled`、
`realtime`、`font.family` 等。写入后渲染层会同步刷新界面。
