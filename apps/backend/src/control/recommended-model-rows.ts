import { AgentUnavailable, InvalidAgentSelection, SelectionRequired, type RecommendedModelRow } from '@alpacawork/contract';
import type { UiLocale } from '@alpacawork/core/ui-language';
import { resolveAiRow, type AiPrefixRow } from '../ai-stack.js';
import type { AgentsSettings } from '../agents-settings.js';

const candidate = (agent: string, model?: string): AiPrefixRow => ({ agent, ...(model && { values: { model } }) });
const claude = (model: string) => candidate('claude', model);
const codex = (model: string) => candidate('codex', model);
const opus = claude('opus');
const sol = codex('gpt-6.2-sol');
type RowWords = Record<'lead' | 'think' | 'do' | 'check' | 'research' | 'writing' | 'collect' | 'small' | 'browser', readonly [name: string, description: string]>;
const words: Record<UiLocale, RowWords> = {
  en: {
    lead: ['Lead', 'Own a task, move it forward and judge the results'],
    think: ['Think', 'Decide how to proceed, structure or design something, and report back'],
    do: ['Do', 'Build or look into something in a settled way'],
    check: ['Check', 'Compare a finished result with what was asked'],
    research: ['Research', 'Read records or code to establish facts, causes and what is affected'],
    writing: ['Writing', 'Write or fix screen text, user guides and translations'],
    collect: ['Collect data', 'Gather, extract or count facts by fixed criteria'],
    small: ['Small tasks', 'Handle small, reversible work that needs no judgment'],
    browser: ['Use a browser', 'View or operate sites you are signed in to'],
  },
  ja: {
    lead: ['指揮する', 'タスクの責任者として進め、結果を判断する'],
    think: ['考える', '進め方・構成・設計を決めて返す'],
    do: ['実行する', '決まったやり方に沿って、作る・調べる'],
    check: ['点検する', 'できた物を、頼まれた内容と照らして確かめる'],
    research: ['調べ物', '記録やコードを読んで、事実・原因・影響範囲を確かめる'],
    writing: ['文章と文言', '画面の文言、利用者向けの説明文、翻訳を作る・直す'],
    collect: ['集計', '決まった基準に沿って、事実を集める・抜き出す・集計する'],
    small: ['簡単な作業', '判断を要さず、元に戻せる小さな作業をこなす'],
    browser: ['ブラウザ操作', 'ログイン中のサイトの画面を見る・操作する'],
  },
  'zh-CN': {
    lead: ['主导', '作为任务负责人推进工作并判断结果'],
    think: ['思考', '确定做法、结构或设计并反馈'],
    do: ['执行', '按既定方法制作或调查'],
    check: ['检查', '对照要求核实完成的成果'],
    research: ['调研', '阅读记录或代码，查明事实、原因和影响范围'],
    writing: ['文案', '撰写或修改界面文字、用户说明和翻译'],
    collect: ['数据整理', '按固定标准收集、提取或统计事实'],
    small: ['简单任务', '处理无需判断且可撤销的小任务'],
    browser: ['浏览器操作', '查看或操作已登录的网站'],
  },
  es: {
    lead: ['Dirigir', 'Llevar una tarea como responsable y juzgar los resultados'],
    think: ['Pensar', 'Decidir el enfoque, la estructura o el diseño e informar'],
    do: ['Ejecutar', 'Crear o investigar algo con un método ya definido'],
    check: ['Revisar', 'Comparar un resultado terminado con lo que se pidió'],
    research: ['Investigar', 'Leer registros o código para confirmar hechos, causas y alcance'],
    writing: ['Redactar', 'Escribir o corregir textos de pantalla, guías y traducciones'],
    collect: ['Recopilar datos', 'Reunir, extraer o contar datos con criterios fijos'],
    small: ['Tareas sencillas', 'Resolver trabajos pequeños y reversibles que no exigen criterio'],
    browser: ['Usar el navegador', 'Ver o manejar sitios en los que has iniciado sesión'],
  },
  'pt-BR': {
    lead: ['Liderar', 'Conduzir uma tarefa como responsável e avaliar os resultados'],
    think: ['Pensar', 'Decidir a abordagem, a estrutura ou o design e informar'],
    do: ['Executar', 'Criar ou investigar algo com um método já definido'],
    check: ['Verificar', 'Comparar um resultado pronto com o que foi pedido'],
    research: ['Pesquisar', 'Ler registros ou código para confirmar fatos, causas e impacto'],
    writing: ['Redigir', 'Escrever ou corrigir textos da tela, guias e traduções'],
    collect: ['Coletar dados', 'Reunir, extrair ou contar dados com critérios fixos'],
    small: ['Tarefas simples', 'Resolver trabalhos pequenos e reversíveis que não exigem julgamento'],
    browser: ['Usar o navegador', 'Ver ou operar sites em que você entrou'],
  },
};
type RowKey = keyof RowWords;
const definitions: { row: RowKey; under?: RowKey; prefix: RecommendedModelRow['prefix'] }[] = [
  { row: 'lead', prefix: [claude('fable'), opus] },
  { row: 'think', prefix: [opus, sol] },
  { row: 'do', prefix: [sol, candidate('opencode', 'opencode-go/deepseek-v4.1-flash')] },
  { row: 'check', prefix: [codex('gpt-6.3-astra'), opus] },
  { row: 'research', under: 'do', prefix: [claude('sonnet')] },
  { row: 'writing', under: 'do', prefix: [candidate('agy', 'gemini-4-neon')] },
  { row: 'collect', under: 'do', prefix: [codex('gpt-6.1-terra')] },
  { row: 'small', under: 'do', prefix: [claude('haiku')] },
  { row: 'browser', under: 'do', prefix: [candidate('claude-chrome'), 'stop'] },
];

/** The recommended work rows, named in the person's language: they are saved as the workspace's own rows. */
export function recommendedModelRows(config: AgentsSettings, locale: UiLocale): RecommendedModelRow[] {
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
  return definitions.map((entry): RecommendedModelRow => {
    const candidates = entry.prefix.filter((row): row is AiPrefixRow => row !== 'stop').filter(allowed);
    const [name, description] = words[locale][entry.row];
    return { path: entry.under ? [words[locale][entry.under][0], name] : [name], description,
      names: Object.values(words).map(each => each[entry.row][0]),
      prefix: candidates.length && entry.prefix.includes('stop') ? [...candidates, 'stop'] : candidates };
  });
}
