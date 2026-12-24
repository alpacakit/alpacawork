/** Create a fresh workspace once, then return the identity owned by its control database. */
import { buildControlDatabaseImage, controlDatabasePath, openControlDatabase } from '@alpacawork/db';
import { CONFIG_FILE, initialControlDocument } from '@alpacawork/raw';
import { initialFirstRun, canonicalLanguageTag, newProjectColor } from '@alpacawork/contract';
import { defaultUiLocale, matchUiLocale } from '@alpacawork/core/ui-language';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { initialAgentsTemplate, parseAgentsSettings } from '../agents-settings.js';
import { ModelRules } from './model-rules.js';
import type { DetectedSetupAgent } from '../installation/setup-ai.js';
import { FileWriter } from '../raw/storage.js';
import { TaskRepository } from './task-store.js';
import { FIRST_RUN_FILE } from '../receiver/person-state.js';

export const SAMPLE_PROJECT_NAME = 'Sample Project';
export async function initializeWorkspace(root: string, detected: readonly DetectedSetupAgent[] = [], options: { firstRun?: boolean; language?: string } = {}) {
  const language = options.language === undefined ? null : canonicalLanguageTag(options.language);
  if (options.language !== undefined && !language) throw new Problem(PROBLEM_CODE.invalidInput, '--lang must be a BCP 47 language tag');
  const screenLanguage = (language ? matchUiLocale([language]) : undefined) ?? defaultUiLocale;
  const writer = FileWriter.createFresh(root);
  try {
    return await writer.exclusive(async () => {
      const configText = initialAgentsTemplate(detected);
      const { image, value: id } = buildControlDatabaseImage(db => {
        const actor = { kind: 'human' } as const;
        const project = new TaskRepository(writer.root, db).create('project', id => ({
          values: {}, settings: { color: newProjectColor([]) },
          meta: initialControlDocument(id, null, SAMPLE_PROJECT_NAME, { kind: 'project', userRequested: false, actor }),
        }));
        if (options.firstRun === false) new ModelRules(db, parseAgentsSettings(configText)).seedRecommended(screenLanguage);
        return project;
      });
      writer.createFile(writer.root, CONFIG_FILE, Buffer.from(configText));
      writer.createFile(writer.meta, basename(controlDatabasePath(writer.root)), image);
      if (options.firstRun !== false) writer.createFile(writer.meta, FIRST_RUN_FILE, Buffer.from(JSON.stringify({
        version: 1, revision: randomUUID(), value: initialFirstRun(id),
      })));
      if (language) writer.createFile(writer.meta, 'personal-settings.json', Buffer.from(JSON.stringify({
        version: 1, revision: randomUUID(), value: { language: screenLanguage, 'ai.language': language },
      })));
      const db = openControlDatabase(writer.root, { busyTimeoutMs: 1000 }, true);
      try {
        const workspaceIdentity = String(db.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id);
        return { root: writer.root, initializedProject: { id, title: SAMPLE_PROJECT_NAME }, workspaceIdentity };
      } finally { db.close(); }
    });
  } finally { writer.close(); }
}
