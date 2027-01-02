import { AgentUnavailable, InvalidAgentSelection, SelectionRequired, type ModelSample } from '@alpacawork/contract';
import type { UiLocale } from '@alpacawork/core/ui-language';
import { resolveAiRow, type AiPrefixRow } from '../ai-stack.js';
import type { AgentsSettings } from '../agents-settings.js';

const claude = (model: string): AiPrefixRow => ({ agent: 'claude', values: { model } });
const codex = (model: string): AiPrefixRow => ({ agent: 'codex', values: { model } });
type SampleWords = Record<'check' | 'research' | 'small', readonly [name: string, description: string]>;
const words: Record<UiLocale, SampleWords> = {
  en: {
    check: ['Check', 'Compare a finished result with what was asked'],
    research: ['Research', 'Read records or code to establish facts, causes and what is affected'],
    small: ['Small tasks', 'Handle small, reversible work that needs no judgment'],
  },
  ja: {
    check: ['点検する', 'できた物を、頼まれた内容と照らして確かめる'],
    research: ['調べ物', '記録やコードを読んで、事実・原因・影響範囲を確かめる'],
    small: ['簡単な作業', '判断を要さず、元に戻せる小さな作業をこなす'],
  },
  'zh-CN': {
    check: ['检查', '对照要求核实完成的成果'],
    research: ['调研', '阅读记录或代码，查明事实、原因和影响范围'],
    small: ['简单任务', '处理无需判断且可撤销的小任务'],
  },
  es: {
    check: ['Revisar', 'Comparar un resultado terminado con lo que se pidió'],
    research: ['Investigar', 'Leer registros o código para confirmar hechos, causas y alcance'],
    small: ['Tareas sencillas', 'Resolver trabajos pequeños y reversibles que no exigen criterio'],
  },
  'pt-BR': {
    check: ['Verificar', 'Comparar um resultado pronto com o que foi pedido'],
    research: ['Pesquisar', 'Ler registros ou código para confirmar fatos, causas e impacto'],
    small: ['Tarefas simples', 'Resolver trabalhos pequenos e reversíveis que não exigem julgamento'],
  },
};
const orders: Record<keyof SampleWords, AiPrefixRow[]> = {
  research: [claude('sonnet'), codex('gpt-6.1-terra')],
  check: [codex('gpt-6.3-astra'), claude('opus')],
  small: [claude('haiku'), codex('gpt-6.1-terra')],
};

/** The work rows offered where none is registered, in the person's language, with the models this workspace can launch. */
export function modelSamples(config: AgentsSettings, locale: UiLocale): ModelSample[] {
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
  return (Object.keys(orders) as (keyof SampleWords)[]).flatMap(sample => {
    const [name, description] = words[locale][sample], prefix = orders[sample].filter(allowed);
    // A row without a model of its own would only repeat the default.
    return prefix.length ? [{ name, description, prefix }] : [];
  });
}
