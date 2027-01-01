# 按你的工作调整

如何确定项目、项目准则和要使用的 AI。这里的设置，只要在输入框里说一声，AI 都会替你更改（只有登录 AI 和 API 密钥需要自己处理）。

## 在已有的仓库中使用

把那个仓库的文件夹设为项目的“工作文件夹”。不需要搬动其中的内容。文件夹里的 `AGENTS.md` 和 `CLAUDE.md`，AI 也会照常读取。

之后要更改时：点界面左上角的项目名 →“设置”→“项目”→ 相应项目 →“工作文件夹”的“选择”→“保存”（已选中该项目时，也可以直接点菜单中该行右侧的齿轮）。

AI 改写文件时不会征求确认。开始之前先用 Git 提交（commit）一次，就能分辨出 AI 的改动并撤回。

## 增加项目

每个仓库建一个项目。左上角的项目名 →“新建项目”，填入名称和工作文件夹，按“创建”。

每个项目都有“简介”，用一句话说明这个项目做什么。委托里没有写明属于哪个项目时，AI 会根据简介来选择；在该项目中工作的所有 AI 也会收到它。简介为空时，AI 会在下一次把委托放进该项目时自己写。你可以在项目设置里修改。

要把一个项目放进另一个项目，在该项目设置的“父项目”中选择要放入的项目，再点“保存”。此后也会沿用上级项目的准则和设置。要移出来时，选择“顶层（无父项目）”。

不再使用的项目，可以在项目设置的最下方归档。

## 项目准则

把交给 AI 决定的事、希望它先问你的事、不希望它做的事，用平常的句子写在项目设置的“项目准则”里。它会传达给这个项目中的所有 AI。

希望在所有项目中都遵守的事，写在“设置 → 准则”最上方的“全局准则”里。同一个标签页会列出所有项目的准则，可以对照着修改。内容有冲突时，以项目准则为准。项目中还有项目时，以内层项目的准则为准。

用途与 `AGENTS.md` 基本相同。只想在使用 alpacawork 时让 AI 读到的指示，写在准则里。

```text
做法：涉及外观的改动，动手之前先给我看示例并询问
交给 AI 的事：做法、测试、收尾，不用问，自行决定后报告
不做的事：未经批准，不要 push 到 GitHub，不要发布
```

项目准则是给 AI 的约定，并不是由系统强制执行的限制。想限制 AI 能接触的范围本身时，请分开使用工作用的电脑或操作系统用户。

## 要使用的 AI

| AI 智能体 | 需要什么 |
| --- | --- |
| Claude Code | 在 CLI 中登录，或使用 [API 密钥](#提供-api-密钥) |
| Codex | 在 CLI 中登录（`codex login`） |
| GitHub Copilot | 登录 GitHub CLI（`gh auth login`）。本体已附带 |
| Antigravity (`agy`) | 登录（`agy login`） |
| Grok Build、pi | 登录或 [API 密钥](#提供-api-密钥) |
| OpenCode (`opencode`) | 在服务器电脑上配置 [OpenCode 2](https://opencode.ai/docs/) 的模型提供商 |

alpacawork 通过官方 Antigravity CLI 的无界面模式运行，符合 [Antigravity 使用条款](https://antigravity.google/terms/)。免费套餐可以使用 Gemini 4 Hydrogen。请查看 [Google 模型列表](https://antigravity.google/docs/models)，了解哪些套餐提供 Gemini 4 Neon。

要让 Antigravity 找到 alpacawork 技能，请将 `~/.agents/skills` 的绝对路径添加到 `~/.gemini/config/skills.json` 的 `entries` 中。参见 [Google 配置示例](https://antigravity.google/docs/customization-discovery?tab=cli#share-customizations-across-projects)。

在“设置 → 智能体”中启用要使用的 AI，然后按“保存”。如果“设置 → 模型分配”的“负责人和成员的默认模型”中已选了模型，则只会使用那些模型，因此也要在那里添加新 AI 的模型。想按工作区分使用时，写进准则（“实现用 Codex，检查用 Claude Code”）。

如果提供商要求登录，请在服务器电脑上启动 OpenCode 2 并使用 `/connect`。OpenCode 会使用其配置的模型，也可以在 alpacawork 中指定 `provider/model`。追加 `#变体名` 即可选择模型变体。OpenCode 遵循其[工具权限设置](https://opencode.ai/docs/permissions/)，并在运行时拒绝需要确认的操作。

连接 OpenCode Go 后，打开“设置 → 智能体”，打开 `opencode` 一行，用“添加模型”加入下面两个模型并保存。然后打开“设置 → 模型分配”，在下面两处分别添加对应的模型并保存。

- 负责人和成员的默认模型：`opencode-go/glm-5.3#high`
- 协调员：`opencode-go/glm-5.3-flash#low`

如果只想在其他 AI 不可用时使用 OpenCode，请将其放在它们之后。OpenCode Go 的用量耗尽时，OpenCode 的运行会以失败结束，工作不会交给下一个 AI。可以在 `config.yaml` 中添加 OpenCode 配置和可用模型。在设置中为每种角色选择顺序和模型。[OpenCode Go 配置示例](../opencode-go.yaml)

通过 pi，还可以创建使用本地模型运行的智能体。

AI 的套餐和设置，直接沿用你现有的。费用也按套餐计算。

## 选择模型

输入框的发送按钮旁边显示负责对接的 AI 所用的模型（例如 `opus(low)`）。点按它，再点按齿轮，会打开“设置 → 模型分配”中的“协调员”，在那里选择这个 AI，以及它不可用时接着使用的 AI。任务使用的模型及其顺序在同一画面的“负责人和成员的默认模型”中设置。要按工作种类更换时，在“按工作设置模型”中设置。只想让某项工作换用其他模型时，写在委托或准则里（“这项工作用 opus 来做”）。因用量上限或容量不足而换成下一个 AI 的对话，会继续由该 AI 接着进行。要换回第 1 个 AI，请按“清空对话”，或在设置中更改那一行。

可用的模型和选项在“设置 → 智能体”中配置。对于从列表选择模型的 AI（Claude Code、Codex、Antigravity、Grok Build），打开该行，在“模型”列表中启用要使用的模型，选择“默认选中的模型”，然后按“保存”（按“更新”可获取最新列表）。如需手动编辑列表，请按“复制并编辑”：会弹出确认框，在其中再按“复制并编辑”后会保留原 AI 继续随列表更新，并创建一个可手动编辑的自定义副本。对于自由填写模型的 AI（GitHub Copilot、pi、OpenCode 以及自定义 AI），在“添加模型”中填写模型名，按“添加”，再按“保存”。

## 提供 API 密钥

密钥不要写在输入框或界面里，请自己写进文件。Codex 不能用这种方法，请用 `codex login` 登录。

1. 按界面左上角的项目名称 →“设置”→“通用”，在“其他”的“环境变量文件”中确认位置（通常是 `~/.alpacawork/config/env`）。
2. 在终端中执行以下命令，准备一个只有自己能读取的文件。如果第 1 步中的位置不同，请把三行中的 `~/.alpacawork/config` 都换成那个文件夹。

   ```sh
   mkdir -p ~/.alpacawork/config
   touch ~/.alpacawork/config/env
   chmod 600 ~/.alpacawork/config/env
   ```

3. 打开文件，按 `名称=密钥` 的形式一行写一个。Claude Code 写 `ANTHROPIC_API_KEY=...`，Grok Build 写 `XAI_API_KEY=...`。
4. 在“设置”→“智能体”中打开 AI 的那一行，确认“启动设置”的“要传入的环境变量”中有这个名称。没有的话，加上并按“保存”。
5. 重启 alpacawork（[停止与启动](manage.md#停止与启动)）。“环境变量文件”中显示“已设置（数量）个变量”，就表示已经读取。

## 同时运行的数量

起初最多有 8 个 AI 同时运行。用量消耗太快时，在“设置 → 通用”→“高级选项”中调小“最大并发运行数”，按“保存”。
