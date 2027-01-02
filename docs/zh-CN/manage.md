# 重新打开、停止、更新

## 重新打开界面

界面的 URL（形如 `http://127.0.0.1:43127/`）在关闭浏览器或重启电脑后都不会变。请把它加入书签。

忘记 URL 时，在终端执行 `alpacawork open`，浏览器就会打开界面。在通过 SSH 连接的电脑这类无法打开浏览器的地方，会显示 URL 和打开的方法。

## 在 Windows 上使用

Windows 需要 alpacawork 0.2.0 或更高版本。alpacawork、Node.js 和 AI 智能体都直接安装在 Windows 上，不使用 WSL。

- 打开终端时，不要以管理员身份运行。
- 数据存放位置要选在本机的 NTFS 磁盘上，并且不在 OneDrive 等同步文件夹内。只要没有同步整个用户文件夹，就可以使用初始位置（用户文件夹中的 `alpacawork`）。
- 如果 PowerShell 提示禁止运行脚本，请把 `npm` 输成 `npm.cmd`，把 `alpacawork` 输成 `alpacawork.cmd`。
- alpacawork 只在你登录 Windows 期间运行。锁定屏幕时会继续运行，注销后停止。

本文档中的 `~` 指你的用户文件夹（`%USERPROFILE%`）。

## 安装在通过 SSH 连接的电脑上时

那台电脑的 URL，用手边的浏览器打不开。请委托那台电脑上的 AI“让 alpacawork 可以从其他设备使用”，然后打开它告诉你的 `https://` URL。

## 停止与启动

alpacawork 会在你登录电脑时自动启动。要自己操作时，在终端执行下面的命令。

| 要做的事 | 命令 |
| --- | --- |
| 停止 | `alpacawork stop` |
| 停止后再启动 | `alpacawork start` |
| 重启 | `alpacawork restart` |
| 查看是否在运行 | `alpacawork status` |

如果是用桌面应用的“在这台电脑上运行 AI”安装的，请先在同一个终端执行下面的命令。否则会找不到 `alpacawork`。

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
```

在 Windows 上，在 PowerShell 中执行下面的命令，并把 `alpacawork` 输成 `alpacawork.cmd`。

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
```

停止服务器，正在进行的 AI 工作也不会停。要停止工作，请[中止](guide.md#搁置与中止)那个任务。

## 更新

有新版本时，界面左上角项目名称旁的菜单图标以及打开的菜单中的“设置”上会出现标记。打开“设置”按“更新”，在确认界面上再按一次“更新”。完成后出现“重新加载”时，按它。

- 正在工作的 AI 不会停下，会继续工作。无法退回旧版本。
- 出现“复制停止指示”而不是“更新”的版本，要等正在工作的 AI 停下后再安装。把复制的指示在输入框里发送，等 AI 停下后更新，然后委托“恢复之前暂停的工作”。
- 没有进展时，按设置上方显示的消息里的按钮（“重试”“继续”等）。仍然没有进展的话，找 AI 商量。

不用界面时，执行 `alpacawork deploy npm:alpacawork`。只执行 `npm install -g alpacawork`，正在运行的 alpacawork 不会变成新版本。

## 卸载

卸载方法取决于当初如何把 alpacawork 安装到这台电脑上。

### 使用桌面应用的情况

1. 在应用的“设置 → 通用”→“其他”中点击“卸载…”。应用的菜单中也有。在 Windows 上，也可以从“设置 → 应用 → 安装的应用”开始。
2. 选择是否同时删除任务、对话和 AI 创建的文件，然后点击“卸载”。不选择时会保留，重新安装后会看到之前的任务。删除后无法恢复。

会删除应用、应用设置以及应用安装的服务器。应用只用来连接另一台电脑时，那台电脑不受影响。

- AI 正在工作时，可以选择停止工作并卸载，或取消。
- 在 Mac 上把应用移到废纸篓，或在 Linux 上用 `apt` 删除后，大约一分钟内浏览器会打开，询问是否同时卸载服务器。
- 服务器是通过 Claude Code、Codex 或终端安装的话，服务器会保留。请按下面的步骤删除。

### 通过 Claude Code、Codex 或终端安装的情况

1. 在终端执行以下命令。显示要删除的内容后，按 Enter。要同时删除任务和对话数据时，加上 `--delete-data`。

   ```sh
   alpacawork uninstall
   ```

2. 看到“已从这台电脑移除 alpacawork”（加上 `--delete-data` 时为“已从这台电脑移除 alpacawork 及其数据”）后，执行以下命令。提前执行的话，可能无法再执行 `alpacawork uninstall`。

   ```sh
   npm uninstall -g alpacawork
   ```

AI 正在工作时，`alpacawork uninstall` 会直接停止，不删除任何内容。请等它结束，或[中止](guide.md#搁置与中止)它。也可以委托在终端启动的 Claude Code 或 Codex“卸载 alpacawork”。

### 无法从应用卸载时

应用已删除但服务器仍在时，请重新安装应用，再从应用卸载。多次卸载都失败时，请从终端删除。应用还在的话，先删除应用：Mac 把“应用程序”文件夹中的 `alpacawork.app` 移到废纸篓；Linux 执行 `sudo apt remove alpacawork-desktop`；Windows 从“安装的应用”中删除。

然后执行以下命令。显示要删除的内容后，按 Enter。要同时删除任务和对话数据时，加上 `--delete-data`。

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
alpacawork uninstall --desktop-app
```

在 Windows 上，改为在 PowerShell 中执行以下命令。

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
alpacawork.cmd uninstall --desktop-app
```

如果提示找不到或无法识别 `alpacawork`，说明安装在装好 alpacawork 之前就停止了。改为执行以下命令。

```sh
rm -r ~/.alpacawork/desktop-node ~/.alpacawork/desktop
```

在 Windows 上，改为在 PowerShell 中执行以下命令。

```powershell
Remove-Item -Recurse "$env:USERPROFILE\.alpacawork\desktop-node", "$env:USERPROFILE\.alpacawork\desktop"
```

### 操作浏览器和电脑应用的工具

如果在初始设置或“设置”中勾选过“让 AI 操作浏览器”或“让 AI 操作电脑上的应用”，并且也不再需要，请按照[卸载方法](browser-and-desktop.md#卸载)删除。alpacawork 之外的 AI 智能体也能使用它们，所以不会一并删除。如果某一行提示找不到或无法识别 `npm`，可以跳过。

## 备份数据

1. 确认任务列表的“进行中”里没有任务。
2. 在终端执行 `alpacawork stop`（[停止与启动](#停止与启动)）。
3. 把整个数据存放位置复制到一个新文件夹。如果在初始设置时选了其他位置，请替换命令中的位置。

   - Mac、Linux：`cp -a ~/alpacawork "<复制目标>"`
   - Windows (PowerShell)：`robocopy "$env:USERPROFILE\alpacawork" "<复制目标>" /E`

4. 确认复制目标中有同样的文件，再执行 `alpacawork start`。

## 数据存放位置与向外发送的内容

任务、往来的对话和 AI 生成的文件，都在电脑上的数据存放位置（起初是 `~/alpacawork`）。其中可能留有 AI 读到的机密信息，所以不要把这个文件夹交给别人。任务的值（目标、结论、备注等）被改写或清空后，之前的值也会留在那里，以便读取任务在过去某个时刻的样子。不要在值里写密码或密钥：清空一个值并不会删除它之前的版本。

任务和对话的内容不会发送给开发者。向外发送的是以下内容。

- 给 AI 的指示和 AI 读取的内容：发送给你使用的 AI 的提供商（与平时使用 Claude Code 等时相同）
- 检查和获取新版本：发送给 npm
- 通知（任务编号和标题）：加密后经过浏览器的通知服务
- 使用数据：只在你选择发送时（[使用数据](telemetry.md)）
