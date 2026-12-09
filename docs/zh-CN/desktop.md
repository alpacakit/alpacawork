# 桌面版（原型）

桌面版是在独立窗口中打开 alpacawork 界面的应用。任务和数据仍和以前一样保存在 alpacawork 的服务器上，应用连接到这台服务器。

平时请在浏览器中打开界面（[打开界面](../../README.zh-CN.md#打开界面)）。浏览器中的界面也可以通过 Chrome、Edge 的“安装”或 Safari 的“添加到程序坞”安装为应用（[重新打开界面](manage.md#重新打开界面)）。本页的桌面版是与之不同的另一个应用。

本页面向自行构建并使用桌面版的人。应用的构成和开发步骤见 [桌面版的开发者 README](../../apps/desktop/README.md)（英文）。

## 两种原型

| | 仅连接版 | 内置服务器版 |
|---|---|---|
| 能做什么 | 连接正在运行的 alpacawork 服务器 | 除此之外，还能用“在这台电脑上准备服务器”在这台电脑上准备服务器 |
| 使用它的电脑需要什么 | 已完成 `alpacawork setup` 的服务器（在 Windows 上位于 WSL2 的 Ubuntu 中），或其他电脑上服务器的 URL | 不需要（不需要 Node.js 和 npm） |
| 可以在哪里构建 | Linux（x64）、macOS、Windows 11（x64） | Linux（x64、glibc）、macOS（Apple 芯片） |
| 构建产物 | Linux 上是可执行文件，macOS 上是 .app，Windows 上是 NSIS 安装程序（.exe） | Linux 上是 Debian 软件包（.deb），macOS 上是 .app |

## 目前的状态

- 还没有分发安装程序。需要从仓库的源代码自行构建。
- 仅连接版只在 Linux（x64）上确认过启动和连接。在 macOS 和 Windows 上使用（构建 NSIS 安装程序、从开始菜单启动、连接 WSL2 服务器以及日常操作），以及连接其他电脑上的服务器，都尚未在实机上确认。
- 已构建 Linux x64 的 Debian 软件包，并用测试服务管理器验证了应用。macOS 的 .app 构建和运行尚未验证。内置服务器版不包含 Windows。
- 两种原型都不包括签名的发布包和应用的自动更新。

## 准备

在用来构建的电脑上安装以下内容。即使要在其他电脑上使用内置服务器版，也在这台电脑上构建。

1. 安装构建工具：Git、Node.js 24.16 或更高版本、pnpm、[rustup](https://rustup.rs/)，以及 Tauri 使用的系统工具（[Tauri 先决条件](https://v2.tauri.app/start/prerequisites/)）。
   - 在 Ubuntu、Debian 上要安装的软件包见 [桌面版的开发者 README](../../apps/desktop/README.md#prerequisites)（英文）。
   - 在 Windows 11（x64）上，需在 Windows 侧安装 Git、Node.js、pnpm、rustup 以及 Microsoft C++ Build Tools（Visual Studio Build Tools 中的“使用 C++ 的桌面开发”工作负载）。Windows 11 已预装 Microsoft Edge WebView2；如果缺失，请安装 WebView2 运行时。
2. 获取包含原型的分支（`desktop-tauri-window-and-connection`，桌面版尚未合入 `main`），并在根目录安装依赖（在 Windows 上使用 PowerShell 运行）。

   ```sh
   git clone --branch desktop-tauri-window-and-connection https://github.com/alpacakit/alpacawork.git alpacawork-source
   cd alpacawork-source
   ```

   在 Windows 上，请在 PowerShell 中运行以下命令，安装构建桌面应用所需的依赖。

   ```powershell
   pnpm --filter @alpacawork/desktop install --frozen-lockfile --os=win32 --cpu=x64
   ```

   在 Linux 和 macOS 上，请在仓库根目录运行 `pnpm install`。

3. 使用仅连接版时，在使用它的电脑上准备服务器。如果已经可以使用另一台电脑上的服务器，可以跳过这一步。内置服务器版不需要这一步（仅支持 Linux 和 macOS）。
   - 在 Linux 或 macOS 上，按照 [安装](../../README.zh-CN.md#安装) 的步骤安装 alpacawork，并完成 `alpacawork setup`。
   - 在 Windows 上，服务器运行在 WSL2 的 Ubuntu 中，而不是 Windows 本身。如果 Ubuntu 中已安装并在运行 alpacawork，请跳过这一步，不要重新安装。
     - **如果尚未在 WSL2 中安装 Ubuntu（管理员 PowerShell）：** 运行 `wsl --install -d Ubuntu`，按提示重启 Windows（如需要），并在首次启动 Ubuntu 时创建用户（详见 [Microsoft 的 WSL 安装指南](https://learn.microsoft.com/windows/wsl/install)）。如果已安装 Ubuntu，请跳过这一步。
     - **在 Ubuntu 中安装 Node.js（WSL2 的 Ubuntu）：** 新安装的 Ubuntu 不包含 Node.js 和 npm。请用无需 `sudo` 即可全局安装（`npm install -g`）的方式在 Ubuntu 内安装 Node.js 24.16 或更高版本（例如使用 `nvm`、`fnm` 或 `mise` 等版本管理工具；详见 [Node.js 官方 Linux 下载指南](https://nodejs.org/en/download)）。然后在 Ubuntu 中运行 `node -v` 和 `command -v node npm`，确认版本为 24.16 或更高，且输出路径位于 Ubuntu 内（不是指向 Windows 侧的 `/mnt/` 路径）。
     - **安装并初始化服务器（WSL2 的 Ubuntu）：** 在 Ubuntu 中按照 [在 Windows 上使用](manage.md#在-windows-上使用) 和 [安装](../../README.zh-CN.md#安装) 的步骤完成 `npm install -g alpacawork` 和 `alpacawork setup`。运行 `alpacawork setup` 不需要 AI 代理，但在委托任务之前需要在 Ubuntu 内安装并登录受支持的 AI 命令（[开始之前](getting-started.md#开始之前)）。`alpacawork setup` 完成后，记下它输出的 URL，按下面的“连接”将其接入桌面应用（无需另在 Windows 浏览器中打开）。

## 启动仅连接版

在 Linux 上，先在仓库根目录构建应用，再运行它。第一次构建需要几分钟。

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

之后只需运行 `./target/release/alpacawork-desktop` 即可启动。

在 macOS 上，请按[应用包的构建说明](../../apps/desktop/README.md#macos-app-bundle)（英文）操作。

在 Windows 11（x64）上，在 Windows 侧构建并启动应用，在 WSL2 的 Ubuntu 侧运行服务器：

1. **Windows 侧（PowerShell）：** 在仓库根目录构建 NSIS 安装程序。第一次构建需要几分钟。

   ```powershell
   pnpm --filter @alpacawork/desktop tauri build --bundles nsis
   ```

   这会在 `target/release/bundle/nsis/` 下生成 NSIS 安装程序（`*-setup.exe`）。运行它安装应用，然后从开始菜单启动 **alpacawork**。
2. **Ubuntu 侧（WSL2）：** 从开始菜单打开 Ubuntu，在使用 alpacawork 期间保持一个 Ubuntu 窗口处于打开状态。如果已安装，无需重新安装；可用 `alpacawork status` 检查运行状态，如已停止则运行 `alpacawork start`。使用 `alpacawork setup` 输出的 URL，或在 Ubuntu 中运行 `alpacawork workspace url` 记下 `localUrl` 中的实际地址（例如 `http://127.0.0.1:43127/`）。

应用启动后，请继续看下面的“连接”。

## 构建并安装内置服务器版

此原型仅支持 Linux（x64、glibc）和 macOS（Apple 芯片），不支持 Windows。

检出包含此原型的提交，再在仓库根目录运行下面的命令。构建过程中会下载依赖和 Node.js，因此需要联网。

```sh
pnpm --filter @alpacawork/desktop build:preview
```

构建产物在这里：

- Linux：`target/release/bundle/deb/` 中的 .deb。在使用它的电脑上用 `sudo apt install ./<文件名>.deb` 安装，然后从应用列表启动。
- macOS：`target/release/bundle/macos/alpacawork.app`。移到“应用程序”文件夹后打开。

应用内含与源代码同一提交的 alpacawork 服务器，以及官方的 Node.js 24。

## 在这台电脑上使用（内置服务器版）

如果这台电脑还没有安装服务器，首次打开应用时会自动打开“连接设置”。你也可以从等待页面打开设置。选择“在这台电脑上准备服务器”，然后点击“准备并连接”：

- 有正在运行的服务器时，直接使用。
- 以前安装的服务器已停止时，启动它。
- 还没有服务器时，为你的用户安装应用内的 Node.js、服务器和受管理的技能，并作为用户服务启动服务器。首次可能需要几分钟。

安装的服务器与按照[安装](../../README.zh-CN.md#安装)用 `alpacawork setup` 安装的相同。数据存放位置（[数据存放位置与向外发送的内容](manage.md#数据存放位置与向外发送的内容)）和服务器的启动方式也相同。关闭应用后，服务器仍会继续运行。

准备失败时，请阅读界面上的消息，再次点击“准备并连接”，会从中断处继续。要改为连接其他电脑上的服务器，请在同一窗口中输入其 URL（见下面的“连接”）。

应用不会做以下事情：

- 安装 AI 代理或登录。请自行安装 Claude Code、Codex 等代理并登录（[开始之前](getting-started.md#开始之前)）。
- 自动更新服务器，或替换已有的服务器。

## 在其他电脑上使用

要在其他电脑上安装服务器，[安装](../../README.zh-CN.md#安装)中的 npm 步骤仍然可用。按照下面“连接”的步骤输入那台电脑上服务器的 URL 来连接。

## 连接

在 Linux 或 macOS 上，如果没有保存 URL，应用会查找这台电脑上正在运行的服务器。在 Windows 上，服务器运行在 WSL2 的 Ubuntu 中，不会显示“自动连接这台电脑”；首次启动时会打开“连接设置”，在“使用服务器 URL”中输入从 Ubuntu 获取的 URL。启动时连不上，应用会继续尝试。选择“立即重试”可以马上检查，选择“连接设置”可以更换地址。

1. 查出要连接的服务器的 URL。如果是这台电脑上的服务器，在终端（在 Windows 上是 WSL2 的 Ubuntu）运行下面的命令，使用 `localUrl` 中的 URL。

   ```sh
   alpacawork workspace url
   ```

   要连接其他电脑上的服务器，请先在那台电脑上完成[在手机上使用](remote.md#在手机上使用)的设置，然后在那台电脑上运行同样的命令，使用 `publicUrl` 中的 URL（完成设置前为空）。
2. 在“连接设置”中选择“使用服务器 URL”，输入地址后点击“保存并连接”。URL 须以 `http://` 或 `https://` 开头，且不含用户名或密码。设置窗口以操作系统的语言显示（英文时为 "Use a server URL"、"Save and connect"）。
3. 保存的 URL 在下次启动时也会使用。

使用自动连接（Linux 和 macOS）时，即使端口变化，应用也会重新查找同一个工作区。如果切换连接可能丢失未保存的输入，应用会先请你确认。手动输入的 URL（包括在 Windows 上）会一直使用，直到你更改设置。

## 开始使用之后

界面的用法与浏览器相同。不同之处如下。

- 通知：收不到推送通知。应用打开期间，轮到你处理的任务会显示在界面的“待验收”中。要在离开时收到通知，请在浏览器或手机上进行[接收通知](remote.md#接收通知)的设置。
- 手机的设置：请在浏览器的界面中打开“设置（齿轮）→ 应用和手机”。
- 更新：用 npm 安装的 alpacawork 请按照[更新](manage.md#更新)更新。这样不会更新应用本身。要更新应用时，请更新仓库并重新构建。由内置服务器版安装的服务器如何更新，尚未确认。
- 要重新加载，请选择“alpacawork → Reload”，或在 macOS 上按 ⌘R，在 Linux 和 Windows 上按 Ctrl+R。如果重新加载可能丢失未保存的更改，应用会先请你确认。

## 无法连接时

- 随时都可以从应用的菜单“alpacawork → Connection Settings…”（`Ctrl+,`）打开“连接设置”。
- 在 Windows（WSL2）上服务器已停止时（例如重启 Windows 或关闭了所有 Ubuntu 窗口之后）：从开始菜单打开 Ubuntu，并保持一个 Ubuntu 窗口打开。如果仍连不上，在 Ubuntu 中运行 `alpacawork start`。等待页面会自动重试，也可以点击“立即重试”（`Ctrl+R`）。
- 在 Windows（WSL2）上服务器端口发生变化时：在 Ubuntu 中运行 `alpacawork workspace url`，将 `localUrl` 与“连接设置”（可从等待页面或“alpacawork → Connection Settings…”，`Ctrl+,` 打开）中当前显示的 URL 对比。如果不同，请输入新 URL 并点击“保存并连接”。
- 在 Linux 或 macOS 上，如果显示“未找到正在运行的本地 alpacawork 服务器”，请用 `alpacawork start` 启动服务器，然后选择“自动连接这台电脑”，或输入服务器的 URL。
- 如果一直显示“正在等待服务器”，请检查服务器是否在运行。要更正已保存的 URL，请打开“连接设置”。在 Linux 或 macOS 上，要切回这台电脑上的服务器，请选择“自动连接这台电脑”，然后点击“保存并连接”（在 Windows 上，请改为输入从 Ubuntu 获取的 URL）。
- 如果无法准备随应用提供的 Node.js，请重新构建应用或输入服务器 URL。
- 如果设置失败，请在 `~/.local/share/alpacawork/desktop-setup/last-error.log` 中查看本次错误。如果已有 alpacawork 技能，请在终端中检查安装内容，或输入服务器的 URL。
- 显示“另一个准备操作仍在进行”（内置服务器版）：等另一个准备操作完成后再试。
- 显示“连接设置已保存。请重新启动应用以连接。”：关闭应用后重新启动。
- 仍然打不开时，请在浏览器中打开界面。服务器方面的问题请看 [遇到问题时](troubleshooting.md)。
