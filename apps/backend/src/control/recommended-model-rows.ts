import { AgentUnavailable, InvalidAgentSelection, SelectionRequired, type RecommendedModelRow } from '@alpacawork/contract';
import { resolveAiRow, type AiPrefixRow } from '../ai-stack.js';
import type { AgentsSettings } from '../agents-settings.js';

const candidate = (agent: string, model?: string): AiPrefixRow => ({ agent, ...(model && { values: { model } }) });
const claude = (model: string) => candidate('claude', model);
const codex = (model: string) => candidate('codex', model);
const opus = claude('opus');
const sol = codex('gpt-6.2-sol');
const execution = '実行する';
const definitions: RecommendedModelRow[] = [
  { path: ['指揮する'], description: 'タスクの責任者として進め、結果を判断する', prefix: [claude('fable'), opus] },
  { path: ['考える'], description: '進め方・構成・設計を決めて返す', prefix: [opus, sol] },
  { path: [execution], description: '決まったやり方に沿って、作る・調べる',
    prefix: [sol, candidate('opencode', 'opencode-go/deepseek-v4.1-flash')] },
  { path: ['点検する'], description: 'できた物を、頼まれた内容と照らして確かめる', prefix: [codex('gpt-6.3-astra'), opus] },
  { path: [execution, '調べ物'], description: '記録やコードを読んで、事実・原因・影響範囲を確かめる',
    prefix: [claude('sonnet')] },
  { path: [execution, '文章と文言'], description: '画面の文言、利用者向けの説明文、翻訳を作る・直す',
    prefix: [candidate('agy', 'gemini-4-neon')] },
  { path: [execution, '集計'], description: '決まった基準に沿って、事実を集める・抜き出す・集計する',
    prefix: [codex('gpt-6.1-terra')] },
  { path: [execution, '簡単な作業'], description: '判断を要さず、元に戻せる小さな作業をこなす',
    prefix: [claude('haiku')] },
  { path: [execution, 'ブラウザ操作'], description: 'ログイン中のサイトの画面を見る・操作する',
    prefix: [candidate('claude-chrome'), 'stop'] },
];

export function recommendedModelRows(config: AgentsSettings): RecommendedModelRow[] {
  const allowed = (row: AiPrefixRow) => {
    if (!Object.hasOwn(config.agents, row.agent) || config.agents[row.agent]?.enabled === false) return false;
    try {
      resolveAiRow(config, row, { rows: [] });
      return true;
    } catch (error) {
      if (error instanceof InvalidAgentSelection || error instanceof SelectionRequired || error instanceof AgentUnavailable) return false;
      throw error;
    }
  };
  return definitions.map(entry => {
    const candidates = entry.prefix.filter((row): row is AiPrefixRow => row !== 'stop').filter(allowed);
    return { ...entry, prefix: candidates.length && entry.prefix.includes('stop') ? [...candidates, 'stop'] : candidates };
  });
}
