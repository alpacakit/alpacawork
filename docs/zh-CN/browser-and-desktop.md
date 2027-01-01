# 让 AI 操作浏览器和电脑上的应用

alpacawork 的 AI 本身不会操作浏览器或电脑上的应用。装上下面两个技能后，AI 就能读取网页和应用的界面，并点击、输入。想让 AI 自己检查做好的界面，或替你在网站、应用中完成工作时使用。

| 技能 | 能做什么 | 来源 |
|---|---|---|
| agent-browser | 在浏览器中打开网页、阅读、点击、输入并截图 | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser)（npm：[agent-browser](https://www.npmjs.com/package/agent-browser)） |
| agent-desktop | 读取电脑上应用的界面，点击并输入 | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)（npm：[agent-desktop](https://www.npmjs.com/package/agent-desktop)） |

两者都由 Vercel Labs 以 Apache-2.0 许可发布，不属于 alpacawork。

## 安装

在初始设置画面的第 3 步勾选后按“安装（数量）个技能”，或之后在“设置 → 推荐技能”中按“安装”。在初始设置中，两者一开始都没有勾选。

安装所做的，与在终端中依次执行下面的命令相同。技能放在 `~/.agents/skills`，有 Claude Code 时从 `~/.claude/skills` 建立链接。

```sh
npm install --global agent-browser
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

技能和它的命令都齐全时，才算安装完成。“设置 → 推荐技能”中的“更新”也会把命令更新到最新。设置中显示的最新日期是技能的日期；只有命令出了新版本时，请在终端中执行 `npm install --global agent-browser`（或 `agent-desktop`）。

## 使用之前

- **agent-browser 使用的浏览器：** 使用电脑上已有的 Chrome。没有时请安装 Chrome。除 Ubuntu 23.10 及以后的版本外，也可以在终端中执行 `agent-browser install`，把专用浏览器（Chrome for Testing）下载到 `~/.agent-browser/browsers`。下载的浏览器会先于电脑上的 Chrome 被使用，在 Ubuntu 23.10 及以后的版本中可能因系统限制而无法启动。浏览器无法启动时，`agent-browser doctor` 会显示原因。
- **在 Mac 上使用 agent-desktop：** 需要“系统设置 → 隐私与安全性”中的“辅助功能”权限，截图还需要“录屏”权限。权限授予启动 agent-desktop 的应用，所以不要在终端中操作，而是在 alpacawork 的输入栏中请 AI“显示 agent-desktop 的权限指引”，按打开的指引授予。
- **在 Linux 上使用 agent-desktop：** 只有登录桌面期间才能使用。如果 `agent-desktop status` 的 `supported_surfaces` 为空，就无法读取应用界面。
- 尚未在 Windows 上试过。

## 怎样委托

安装后，照常委托即可。工作需要操作浏览器或应用时，AI 会使用技能。想确保它使用时，在委托中写明，例如“在浏览器中打开并检查”。

## 注意事项

- alpacawork 的 AI 在运行中不会请求许可就进行操作。不希望它在浏览器或应用中做的事（购物、发送、删除等），请写在[项目准则](projects.md#项目准则)中。
- agent-browser 用一个单独的空配置文件打开电脑上的 Chrome，所以不使用你平常的登录状态。但如果请 AI 使用某个 Chrome 配置文件（`--profile`），AI 就能进入该配置文件已登录的所有网站。
- agent-desktop 会读取已打开的应用显示的内容。
- 截图和读取的内容会发送给 AI 提供方，并留在任务的文件和对话记录中，私人内容也包括在内。

## 卸载

卸载 alpacawork 不会删除这两个。只移除技能时，在“设置 → 推荐技能”中打开该技能的详情并点击“移除”。如果还要删除命令，就在终端中执行对应的几行命令。

```sh
# agent-browser
npm uninstall --global agent-browser
rm -rf ~/.agents/skills/agent-browser
rm -f ~/.claude/skills/agent-browser

# agent-desktop
npm uninstall --global agent-desktop
rm -rf ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-desktop
```

在 Windows 上，改为在 PowerShell 中执行对应的几行。如果是用桌面应用安装的 alpacawork，请先执行[停止与启动](manage.md#停止与启动)中的 PowerShell 命令。提示找不到或无法识别的命令可以跳过。

```powershell
# agent-browser
npm.cmd uninstall --global agent-browser
(Get-Item "$env:USERPROFILE\.claude\skills\agent-browser").Delete()
Remove-Item -Recurse -Force "$env:USERPROFILE\.agents\skills\agent-browser"

# agent-desktop
npm.cmd uninstall --global agent-desktop
(Get-Item "$env:USERPROFILE\.claude\skills\agent-desktop").Delete()
Remove-Item -Recurse -Force "$env:USERPROFILE\.agents\skills\agent-desktop"
```

如果还要删除下载的浏览器，以及命令留下的设置和状态，请执行 `rm -rf ~/.agent-browser` 或 `rm -rf ~/.agent-desktop`。在 Windows 上，执行 `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-browser"` 或 `Remove-Item -Recurse -Force "$env:USERPROFILE\.agent-desktop"`。

如果在 Mac 上授予过“辅助功能”或“录屏”权限，请在系统设置的各个列表中移除。
