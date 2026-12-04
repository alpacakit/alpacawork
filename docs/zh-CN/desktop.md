# 桌面版（原型）

桌面版是在独立窗口中打开 alpacawork 界面的应用。任务和数据仍和以前一样保存在 alpacawork 的服务器上，应用连接到这台服务器。

平时请在浏览器中打开界面（[打开界面](../../README.zh-CN.md#打开界面)）。浏览器中的界面也可以通过 Chrome、Edge 的“安装”或 Safari 的“添加到程序坞”安装为应用（[重新打开界面](manage.md#重新打开界面)）。本页的桌面版是与之不同的另一个应用。

本页面向自行构建并使用桌面版的人。应用的构成和开发步骤见 [桌面版的开发者 README](../../apps/desktop/README.md)（英文）。

## 两种原型

| | 仅连接版 | 内置服务器版 |
|---|---|---|
| 能做什么 | 连接正在运行的 alpacawork 服务器 | 除此之外，还能用“在这台电脑上准备服务器”在这台电脑上准备服务器 |
| 使用它的电脑需要什么 | 已完成 `alpacawork setup` 的服务器（或其他电脑上服务器的 URL） | 不需要（不需要 Node.js 和 npm） |
| 可以在哪里构建 | Linux（x64）、macOS | Linux（x64、glibc）、macOS（Apple 芯片） |
| 构建产物 | 可执行文件，或 macOS 的 .app | Linux 上是 Debian 软件包（.deb），macOS 上是 .app |

## 目前的状态

- 还没有提供安装程序。需要从仓库的源代码自行构建。
- 仅连接版只在 Linux（x64）上确认过启动和连接。在 macOS、Windows 上使用，以及连接其他电脑上的服务器，都尚未确认。
- 已构建 Linux x64 的 Debian 软件包，并用测试服务管理器验证了应用。macOS 的 .app 构建和运行尚未验证。
- 两种原型都不包括 Windows、签名的发布包和应用的自动更新。
- 使用已发布的 `alpacawork`（0.1.11 及更早版本）时，应用无法自动连接本地服务器。请输入服务器的 URL 来连接（见下面的“连接”）。

## 准备

在用来构建的电脑上安装以下内容。即使要在其他电脑上使用内置服务器版，也在这台电脑上构建。

1. 安装构建工具：Node.js 24.16 或更高版本、pnpm、[rustup](https://rustup.rs/)，以及 Tauri 使用的系统库。在 Ubuntu、Debian 上要安装的软件包见 [桌面版的开发者 README](../../apps/desktop/README.md#prerequisites)（英文）。
2. 获取仓库，并在根目录安装依赖。

   ```sh
   git clone https://github.com/alpacakit/alpacawork.git
   cd alpacawork
   pnpm install
   ```

3. 使用仅连接版时，在使用它的电脑上安装服务器：按照 [安装](../../README.zh-CN.md#安装) 的步骤安装 alpacawork，并完成 `alpacawork setup`。内置服务器版不需要这一步。

## 启动仅连接版

在 Linux 上，先在仓库根目录构建应用，再运行它。第一次构建需要几分钟。

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

之后只需运行 `./target/release/alpacawork-desktop` 即可启动。

在 macOS 上，请按[应用包的构建说明](../../apps/desktop/README.md#macos-app-bundle)（英文）操作。

启动后，请继续看下面的“连接”。

## 构建并安装内置服务器版

检出包含此原型的提交，再在仓库根目录运行下面的命令。构建过程中会下载依赖和 Node.js，因此需要联网。

```sh
pnpm --filter @alpacawork/desktop build:preview
```

构建产物在这里：

- Linux：`target/release/bundle/deb/` 中的 .deb。在使用它的电脑上用 `sudo apt install ./<文件名>.deb` 安装，然后从应用列表启动。
- macOS：`target/release/bundle/macos/alpacawork.app`。移到“应用程序”文件夹后打开。

应用内含与源代码同一提交的 alpacawork 服务器，以及官方的 Node.js 24。

## 在这台电脑上使用（内置服务器版）

没有保存连接、这台电脑上也没有正在运行的服务器时，应用启动后会打开“连接设置”。选择“在这台电脑上准备服务器”，应用会按下面的方式准备这台电脑上的服务器并连接：

- 有正在运行的服务器时，直接使用。
- 以前安装的服务器已停止时，启动它。
- 还没有服务器时，为你的用户安装应用内的 Node.js、服务器和受管理的技能，并作为用户服务启动服务器。首次可能需要几分钟。

安装的服务器与按照[安装](../../README.zh-CN.md#安装)用 `alpacawork setup` 安装的相同。数据存放位置（[数据存放位置与向外发送的内容](manage.md#数据存放位置与向外发送的内容)）和服务器的启动方式也相同。关闭应用后，服务器仍会继续运行。

准备失败时，请阅读界面上的消息，再次选择“在这台电脑上准备服务器”，会从中断处继续。要改为连接其他电脑上的服务器，请在同一窗口中输入其 URL（见下面的“连接”）。

应用不会做以下事情：

- 安装 AI 代理或登录。请自行安装 Claude Code、Codex 等代理并登录（[开始之前](getting-started.md#开始之前)）。
- 自动更新服务器，或替换已有的服务器。

## 在其他电脑上使用

要在其他电脑上安装服务器，[安装](../../README.zh-CN.md#安装)中的 npm 步骤仍然可用。按照下面“连接”的步骤输入那台电脑上服务器的 URL 来连接。

## 连接

没有保存 URL 时，应用启动后会查找这台电脑上正在运行的服务器。找不到时会打开“连接设置”。

1. 查出要连接的服务器的 URL。如果是这台电脑上的服务器，在终端运行下面的命令，使用 `localUrl` 中的 URL。

   ```sh
   alpacawork workspace url
   ```

   要连接其他电脑上的服务器，请先在那台电脑上完成[在手机上使用](remote.md#在手机上使用)的设置，然后在那台电脑上运行同样的命令，使用 `publicUrl` 中的 URL（完成设置前为空）。
2. 在“连接设置”的“服务器 URL”中输入，然后选择“保存并连接”。URL 须以 `http://` 或 `https://` 开头，且不含用户名或密码。设置窗口以操作系统的语言显示（英文时为 "Server URL"、"Save and connect"）。
3. 保存的 URL 在下次启动时也会使用。

如果 `alpacawork` 支持自动连接，就不需要步骤 1、2。在终端运行 `alpacawork backend workspace url`，如果显示出 URL，说明该版本支持自动连接（显示 `unknown command 'url'` 则表示不支持）。应用使用 `PATH` 中或 `~/.local/bin` 下的 `alpacawork`。

## 开始使用之后

界面的用法与浏览器相同。不同之处如下。

- 通知：收不到推送通知。应用打开期间，轮到你处理的任务会显示在界面的“待验收”中。要在离开时收到通知，请在浏览器或手机上进行[接收通知](remote.md#接收通知)的设置。
- 手机的设置：请在浏览器的界面中打开“设置（齿轮）→ 应用和手机”。
- 更新：用 npm 安装的 alpacawork 请按照[更新](manage.md#更新)更新。这样不会更新应用本身。要更新应用时，请更新仓库并重新构建。由内置服务器版安装的服务器如何更新，尚未确认。

## 无法连接时

- 随时都可以从应用的菜单“alpacawork → Connection Settings…”（`Ctrl+,`）打开“连接设置”。
- 显示“未找到正在运行的本地 alpacawork 服务器”：使用已发布的 `alpacawork`（0.1.11 及更早版本）时，即使服务器在运行也会显示这句话。请按照上面“连接”的步骤输入 URL。如果版本支持自动连接，请用 `alpacawork start` 启动服务器，然后选择“使用本地服务器”。
- 窗口一直是灰色、什么都不显示：应用连不上已保存 URL 的服务器。从菜单打开“连接设置”，重新输入正确的 URL（这台电脑上的服务器用 `localUrl` 中的 URL）。如果版本支持自动连接，也可以选择“使用本地服务器”回到这台电脑上的服务器。在内置服务器版中，这个按钮名为“在这台电脑上准备服务器”。
- 如果无法准备随应用提供的 Node.js，请重新构建应用或输入服务器 URL。
- 如果反复无法完成设置，请查看 `~/.local/state/alpacawork/setup.log`（若设置了 `XDG_STATE_HOME`，请查看 `$XDG_STATE_HOME/alpacawork/setup.log`）。如果已有 alpacawork 技能，请在终端中检查安装内容或输入服务器 URL。
- 显示“另一个准备操作仍在进行”（内置服务器版）：等另一个准备操作完成后再试。
- 显示“连接设置已保存。请重新启动应用以连接。”：关闭应用后重新启动。
- 仍然打不开时，请在浏览器中打开界面。服务器方面的问题请看 [遇到问题时](troubleshooting.md)。
