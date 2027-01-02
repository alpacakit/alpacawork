<p align="center">
  <a href="README.md">English</a> · <a href="README.ja.md">日本語</a> · <b>简体中文</b> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a>
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.png">
    <img src="docs/images/wordmark.png" alt="alpacawork" width="380">
  </picture>
</h1>

<h3 align="center">在一个聊天中使用 Claude Code、Codex 和其他受支持的智能体。</h3>

<p align="center">
  写下想做的事，你电脑上的 Claude Code、Codex 等 AI 智能体就会拆成多个任务，同时推进。<br/>
  你来回答 AI 的提问、验收结果。在手机上也能使用。
</p>

<p align="center">
  <a href="#安装"><b>安装</b></a> ·
  <a href="#桌面应用"><b>桌面应用</b></a> ·
  <a href="docs/zh-CN/getting-started.md">入门指南</a> ·
  <a href="docs/zh-CN/concept.md">设计理念</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/alpacawork"><img alt="npm" src="https://img.shields.io/npm/v/alpacawork?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark-zh-CN.gif">
    <img src="docs/images/hero-zh-CN.gif" alt="在一个输入框写下的请求交给协调员，它在三个项目（公司网站、应用开发、市场营销）中创建任务，并为每个任务分配 opus · high、gpt-5 · high 等 AI；其中一个任务提出问题，回答后所有任务完成" width="640">
  </picture>
</p>

## 什么是 alpacawork？

alpacawork 是一个以任务为单位的 AI 编排工具，让多个 AI 协作完成工作。你可以用一个聊天框操作常用的 Claude Code 和 Codex。

把请求交给聊天框里的 AI 协调员即可。它会查看工作进展，把指令转达给担任任务负责人的 AI。拆分任务和交代细节都可以由它代劳。

<p align="center">
  <img src="docs/images/demo-dark-zh-CN.gif" alt="左侧流程图与右侧真实界面展示同一个请求如何变成三个方案，由 Claude 和 Codex 并行处理。中途的变更也从同一个聊天框送达担任负责人的 AI。一个 AI 达到用量上限时，另一个 AI 根据任务记录接手。对话变长时会自动压缩，继续变长时则在新对话中接着做。用户选择一个方案来回答问题，最后在手机上验收结果，向右滑动即可完成。" width="800">
</p>

### 交办

- 新请求和中途变更都写在同一个输入框里，也可以跨[多个项目](docs/zh-CN/projects.md#增加项目)交办。
- [用文字交代怎么做](docs/zh-CN/concept.md#用文字告诉-ai-怎么做)，比如“用不同的模型各做一个方案，一共做三个”。
- 可以沿用现有登录、`CLAUDE.md`、技能和 MCP，[也支持 Copilot 和 pi](docs/zh-CN/projects.md#要使用的-ai)。
- 再加装两个技能，AI 就能[操作浏览器和电脑上的应用](docs/zh-CN/browser-and-desktop.md)，例如自己检查做好的界面。

### 推进

- 工作按[任务](docs/zh-CN/concept.md#工作以任务为单位推进而不是以对话为单位)组织。更换 AI 或对话后，过程记录和结果仍保留在任务中。
- 因出错或达到用量上限而中断时，可以[换个 AI 接着做](docs/zh-CN/guide.md#停住的任务)。
- 随着对话轮次增加，[准确性会下降](https://arxiv.org/abs/2505.06120)。AI 可以自行压缩对话或开启新对话。

### 确认

- 需要你决定时，AI 会[发来附有选项和建议的提问](docs/zh-CN/guide.md#回答提问)。
- AI 可以在提问或[报告](docs/zh-CN/guide.md#确认报告)里附上修改后的截图或操作视频，方便你判断。
- 可以用[手机](docs/zh-CN/remote.md#在手机上使用)交办任务、回答提问和验收结果。[滑动](docs/zh-CN/guide.md#在手机上)即可回答或完成验收。

## 安装

要安装桌面应用时，请看[桌面应用](#桌面应用)。

把下面这段文字粘贴给你电脑上的 Claude Code 或 Codex。AI 会安装 alpacawork，并告诉你初始设置界面的 URL，通常它也会在浏览器中打开。

```text
请下载下面的指南，完整阅读后，按其中的步骤在这台电脑上安装 alpacawork。
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

如需用命令安装，请先安装 [Node.js](https://nodejs.org/zh-cn/download) 24.24 或更高版本，再在终端依次执行以下两行。初始设置会列出要设置的内容，按 Enter 后开始。在 Windows 上，请先阅读[在 Windows 上使用](docs/zh-CN/manage.md#在-windows-上使用)。

```sh
npm install -g alpacawork
alpacawork setup
```

运行环境为 macOS（Apple 芯片）、Linux（x64）或 Windows（x64，需要 alpacawork 0.2.0 或更高版本）。安装之后，按照[入门指南](docs/zh-CN/getting-started.md)发出第一个委托。

### 桌面应用

桌面应用在专用窗口中打开 alpacawork。这台电脑上还没有 alpacawork 时，应用会为你安装。也可以连接到另一台电脑上的 alpacawork。

1. 要在这台电脑上运行 AI 时，先在这台电脑上安装 Claude Code、Codex 等 AI 智能体，并在其 CLI 中登录（[各 AI 所需的条件](docs/zh-CN/projects.md#要使用的-ai)）。alpacawork 所需的 Node.js 由应用安装。
   - Windows：请把 AI 智能体直接安装在 Windows 中，而不是 WSL 中。如果整个用户文件夹都在同步（例如通过 OneDrive），这台电脑无法安装 alpacawork。请用应用[在另一台电脑上运行 AI](docs/zh-CN/server.md)。
2. 下载适合你电脑的文件。这些链接始终提供最新版本。

   Ubuntu 或 Debian：如果下载文件夹中有同名的旧文件，请先删除。

   | 你的电脑 | 下载 |
   |---|---|
   | Mac（Apple 芯片） | [alpacawork-mac-arm64.dmg](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-mac-arm64.dmg) |
   | Windows（x64） | [alpacawork-win-x64.exe](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-win-x64.exe) |
   | Ubuntu 或 Debian（x64） | [alpacawork-linux-amd64.deb](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-linux-amd64.deb) |

3. 安装并打开应用。
   - Mac：打开下载的文件，在出现的窗口中把 alpacawork 拖到“Applications”（应用程序）文件夹。然后从该文件夹打开 alpacawork。
   - Windows：运行下载的文件。由于 Windows 版应用没有签名，可能会出现“Windows 已保护你的电脑”。出现时，请依次选择“更多信息”和“仍要运行”。然后从开始菜单打开 alpacawork。
   - Ubuntu 或 Debian：确认文件在下载文件夹中，在终端执行下面的命令。然后从应用列表打开 alpacawork。

     ```sh
     sudo apt install "$(xdg-user-dir DOWNLOAD)"/alpacawork-linux-amd64.deb
     ```

4. 如果这台电脑上还没有 alpacawork，应用打开后会显示界面，让你选择在哪台电脑上运行 AI。
   - 这台电脑：选择“在这台电脑上运行 AI”。初始设置界面打开后，从入门指南的[完成初始设置](docs/zh-CN/getting-started.md#3-完成初始设置)继续。
   - 另一台电脑：按照[在另一台电脑上运行 AI](docs/zh-CN/server.md)准备好那台电脑，然后连接。

alpacawork 本身、应用和应用设置的删除方法见[卸载](docs/zh-CN/manage.md#卸载)。

### 打开界面

要在浏览器中打开界面时，在 Claude Code 或 Codex 中这样请求（在 Codex 中用 `$alpacawork`）。

```text
/alpacawork 打开界面
```

在终端中，也可以用 `alpacawork open` 打开。

## 须知

- **免费（MIT License）。** AI 的使用按你现有的 Claude Code、Codex 等套餐计费。
- **在你的电脑上运行。** 使用 alpacawork 期间请保持电脑开机，并设置为不休眠。
- **AI 智能体在运行时不会停下来请求工具授权。** Claude Code 使用 `bypassPermissions`，Codex 使用 `danger-full-access`。OpenCode 遵循自身的工具权限设置。默认情况下，许多操作无需确认。运行时需要确认的操作会被拒绝。你可以在[项目准则](docs/zh-CN/projects.md#项目准则)中说明哪些事应当避免，哪些事应当先问你。
- **任务、对话和结果文件保存在你的电脑上。** alpacawork 不会把它们发送到开发者运营的任何外部服务器。给 AI 的指示，以及 AI 读取的内容，会发送给 AI 的提供商，与你直接使用各个 AI 智能体时相同（[数据处理的详细说明](docs/zh-CN/manage.md#数据存放位置与向外发送的内容)）。

## 文档

- [入门指南](docs/zh-CN/getting-started.md) — 从安装、发出一个委托到确认结果
- [文档首页](docs/zh-CN/README.md) — 使用方法、设置、遇到问题时等全部页面的一览
- 发现 bug 时，请在 [Issues](https://github.com/alpacakit/alpacawork/issues) 中报告
- 新版本公告发布在 X 的 [@codemafia0000](https://x.com/codemafia0000)

## 许可证

[MIT License](LICENSE)。alpacawork-betterreport 技能内附的 [@resvg/resvg-wasm](https://www.npmjs.com/package/@resvg/resvg-wasm) 采用 [Mozilla Public License 2.0](skills/alpacawork-betterreport/scripts/vendor/resvg-wasm/LICENSE)。
