import { isAgentView } from '../src/lib/agent-view.ts';
import { startPerformance } from './performance-client.ts';
declare const __PERFORMANCE_BUILD__: string;
// An agent checking the screen is not the person whose operations the recording is for.
if (!isAgentView()) startPerformance({ buildId: __PERFORMANCE_BUILD__, componentNames: false });
// The dynamic edge makes installing the hook a prerequisite of evaluating React.
void import('../src/main.tsx');
