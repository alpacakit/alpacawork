---
name: alpacawork-modelpickoptimizer
description: An alpacawork add-on that optimizes the choice of model and effort over time. Owners and coordinators use it when requesting work under a rule with a trial mark, when the user asks to survey past turns for settings that cost more than they need and to check a hypothesis by replaying them, and when proposing a model rule. Skip it when the user named the model or effort for this work.
---

# alpacawork-modelpickoptimizer (optimize the choice of model and effort)

These rules are added on top of the alpacawork skill. The project policy may list model rules: bullets that map a kind of work to an agent, a model and an effort, read from the top with the first fitting bullet used. This skill is how those rules get cheaper, in model and in effort, without growing. It does not change the alpacawork skill's guardrails, and the scope of approval follows "Approval defaults" there.

For work under an applicable rule with a trial mark, follow [Requesting work under a marked rule (印の行で頼むとき)](references/marked-rule.md). After observation ends, use the approved rule as written.

For other work, follow [alpacawork's request procedure](../alpacawork/references/request.md). The server can choose the model for a new conversation when no AI is named. Use `alpacawork analysis models` to inspect its choices and the results behind them.

## Optimization run

When the user asks to survey past work for settings that cost more than they need, follow [references/run.md](references/run.md): it reads the project's ledger first, surveys turns with `analysis turns`, writes hypotheses and the turns each needs, replays them in isolation, reports, and updates the ledger.

## Rewrite the model rules

- **Propose, do not write.** The project policy is the only place that says which model does what; trial records and reports are grounds. After an optimization run, the report shows the current and proposed wording and asks the user. When the user agrees, the coordinator [writes and marks the rule](references/marked-rule.md#record-an-agreed-change). A failed trial leaves the rules as they are.
- **Describe the work by its nature.** Write a rule by the work's scope, the weight of its judgment and how much it reads, not by a task's title or topic, so it fits the next task of the same kind. Widen an existing rule before adding a new one.
- **Keep the first match right.** Place a rule above any broader rule it overlaps.
- **Stay within the limit.** Keep the rules within the limit the policy states (15 bullets and 1500 characters if it states none). When an addition would exceed it, merge rules of similar nature into one, then drop supporting notes such as why a rule was chosen.
