# 在另一台电脑上运行 AI

把运行 AI 的 alpacawork 装在平时用的电脑之外的另一台电脑上（例如没有屏幕的 Linux 电脑）。在平时用的电脑上，通过应用连接到它。用手机也可以打开同一个 alpacawork。

## 1. 在两台电脑上安装 Tailscale

在运行 AI 的电脑和平时用的电脑上都安装 [Tailscale](https://tailscale.com/)（个人使用免费），并用同一个账号登录。这样即使不在身边，也能只通过自己的设备连接。

## 2. 安装到运行 AI 的电脑上

把下面这段文字粘贴到那台电脑上的 Claude Code 或 Codex 中。AI 会安装 alpacawork，做好从其他设备连接的准备，最后告诉你用于连接的地址。

```text
请阅读下面的手册，在这台电脑上安装 alpacawork，并做好从另一台电脑的 alpacawork 桌面应用连接的准备。最后请告诉我用于连接的地址。
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

如果要自己安装，请先安装 Node.js 24.16 或更高版本，运行 `npm install -g alpacawork` 和 `alpacawork setup`，然后按照[安装手册的“Connect”一节](../../skills/alpacawork/references/setup.md#connect)完成从其他设备连接的准备。

## 3. 在应用中连接

在平时用的电脑上打开应用，选择“连接到另一台电脑上运行的 AI”，输入得到的地址（形如 `https://my-pc.example.ts.net`）。首次设置会在应用中继续进行。

## 无法连接时

确认运行 AI 的电脑处于开机且未休眠状态，并且两台电脑都用同一个账号登录了 Tailscale。如果还是连不上，请查看[遇到问题时](troubleshooting.md)。
