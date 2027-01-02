# 重新打开、停止、更新、卸载

安装之后如何管理 alpacawork：打开界面、停止、更新、卸载和备份数据。

## 重新打开界面

界面的 URL（形如 `http://127.0.0.1:43127/`）在关闭浏览器或重启电脑后都不会变。请把它加入书签。

忘记 URL 时，在终端执行 `alpacawork open`，浏览器就会打开界面。在通过 SSH 连接的电脑这类无法打开浏览器的地方，会显示 URL 和打开的方法。

## 在 Windows 上使用

Windows 需要 alpacawork 0.2.0 或更高版本。alpacawork、Node.js 和 AI 智能体都直接安装在 Windows 上，不使用 WSL。

- 打开终端时，不要以管理员身份运行。
- 数据存放位置要选在本机的 NTFS 磁盘上，并且不在 OneDrive 等同步文件夹内。可以直接使用初始位置（用户文件夹中的 `alpacawork`）。
- 如果电脑同步整个用户文件夹，即使更改数据存放位置，也无法安装 alpacawork。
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

卸载方法取决于 alpacawork 的安装方式。

- 如果是从应用开始使用的，请[从应用卸载](#从应用卸载)。
- 如果是通过 Claude Code、Codex 或终端安装的，请[从终端卸载](#在通过终端安装的电脑上卸载)。

### 从应用卸载

1. 在应用的“设置 → 通用”→“其他”中点击“卸载…”。在 Windows 上，也可以从“设置 → 应用 → 安装的应用”开始。
2. 如果任务和对话也不再需要，请勾选“同时删除任务、对话和 AI 创建的文件”。删除后无法恢复。
3. 点击“卸载”。如果 AI 正在工作，请选择停止工作并继续，或者取消。

| 内容 | 卸载之后 |
|---|---|
| 应用、应用设置、alpacawork 的后台程序（服务器） | 会删除 |
| 任务、对话和 AI 创建的文件（数据文件夹） | 只有勾选后才会删除。保留的话，重新安装后可以继续使用。以后不再需要时，把这个文件夹移到废纸篓或回收站即可。位置会显示在确认画面上；如果没有更改过，就是用户文件夹中的 `alpacawork` 文件夹 |
| 数据文件夹以外的文件（例如让 AI 处理过的你自己的文件夹） | 会保留 |
| Claude Code 等 AI 智能体，以及操作浏览器和电脑应用的工具 | 会保留。如果安装过这些工具，可以[单独卸载](browser-and-desktop.md#卸载) |

- 如果确认画面提示 alpacawork 的后台程序会保留，说明这个程序不是由应用安装的。删除应用后，请[从终端卸载它](#在通过终端安装的电脑上卸载)。
- 如果应用只用来连接另一台电脑，那台电脑不受影响。

### 先只删除了应用时

在 Mac 上把应用移到废纸篓，或在 Linux 上用 `apt` 删除应用后，alpacawork 的后台程序、设置，以及任务、对话和 AI 创建的文件会保留。大约一分钟内浏览器会打开，询问是否同时卸载其余部分。

**出现询问时**

1. 如果任务和对话也不再需要，请勾选“同时删除任务、对话和 AI 创建的文件”。不勾选则会保留。
2. 点击“卸载”。如果 AI 正在工作，请选择停止工作并继续，或者返回。
3. 显示“alpacawork 已停止”后，其余部分会自动删除，通常只需几秒。用户文件夹中没有 `.alpacawork` 文件夹，就表示已完成。这个文件夹是隐藏的：在 Mac 上按 Command + Shift + 句点，在 Linux 上通常按 Ctrl + H 即可看到。
4. 如果一分钟后 `.alpacawork` 仍然存在，请[重新安装应用](../../README.zh-CN.md#桌面应用)，再从应用卸载。

**没有出现询问，或者没有回答就关闭了页面时**

1. 重启电脑。浏览器会打开并再次询问。
2. 如果仍然没有询问，请重新安装应用，再从应用卸载。

**选择“不卸载”后又想卸载时**

请重新安装应用，再从应用卸载。

### 显示“未能完成卸载”时

如果应用窗口中显示这段文字，请按顺序执行以下步骤。如果已经点击了“只删除应用”，只需执行步骤 3。

1. 在该窗口中点击“重试”。
2. 如果再次显示同样的文字，请重启电脑，再次从应用卸载。
3. 如果仍然无法卸载，请退出应用，在终端执行以下两行。第一行让终端可以使用应用安装的 `alpacawork` 命令，第二行执行卸载。Mac 的“终端”位于“应用程序”文件夹的“实用工具”中。要同时删除任务、对话和 AI 创建的文件时，在第二行末尾加上 `--delete-data`。

   ```sh
   export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
   alpacawork uninstall --delete-app-leftovers
   ```

   在 Windows 上，从“开始”菜单打开 PowerShell，改为执行以下两行。

   ```powershell
   $env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
   alpacawork.cmd uninstall --delete-app-leftovers
   ```

   - 显示要删除的内容后，按 Enter 删除，按 `Ctrl-C` 取消。
   - AI 正在工作时，会直接停止，不删除任何内容。请等它结束，或在第二行末尾加上 `--stop-agents`，停止工作并卸载。
   - 如果提示找不到或无法识别 `alpacawork`，说明服务器没有安装。请继续执行下一步，最后删除用户文件夹中的 `.alpacawork` 文件夹。名称开头没有点的 `alpacawork` 文件夹是数据文件夹。
4. 看到“已从这台电脑移除 alpacawork”（同时删除数据时为“已从这台电脑移除 alpacawork 及其数据”）后，删除应用。如果已经用“只删除应用”删除了应用，到此即完成。
   - Mac：把“应用程序”文件夹中的 `alpacawork.app` 移到废纸篓。
   - Linux：执行 `sudo apt remove alpacawork-desktop`。
   - Windows：从“设置 → 应用 → 安装的应用”中删除。

如果在删除数据文件夹时停止，请不勾选删除数据或不加 `--delete-data` 进行卸载，之后再自行把该文件夹移到废纸篓或回收站。

如果仍然无法卸载，请附上显示的文字，在 [Issues](https://github.com/alpacakit/alpacawork/issues) 中告诉我们。如果是应用窗口中的问题，请附上用“查看错误日志”打开的日志的末尾部分。

### 在通过终端安装的电脑上卸载

如果服务器是通过 Claude Code、Codex 或终端安装的，请从终端卸载。

1. 如果 AI 正在工作，请等它结束，或[中止](guide.md#搁置与中止)它。AI 工作期间，下一步会直接停止，不删除任何内容。
2. 在终端执行以下命令。要同时删除任务、对话和 AI 创建的文件（数据文件夹）时，在末尾加上 `--delete-data`。

   ```sh
   alpacawork uninstall
   ```

   会显示要删除的内容和保留的内容，以及各自的位置。按 Enter 删除，按 `Ctrl-C` 取消。
3. 看到“已从这台电脑移除 alpacawork”（同时删除数据时为“已从这台电脑移除 alpacawork 及其数据”）后，执行以下命令。如果在看到这段文字之前执行，可能无法重新执行步骤 2。

   ```sh
   npm uninstall -g alpacawork
   ```

也可以委托在终端启动的 Claude Code 或 Codex“卸载 alpacawork”。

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
