import { scriptCommandLabel } from '$features/scripts/types';
/**
 * Provider Registry and Additional Providers
 */

import type { Provider, MentionCandidate, SearchContext, MentionType } from '../types';
import { SPECIAL_MENTIONS } from '../types';
import { FileProvider } from './file-provider';
import { MemberProvider } from './member-provider';
import { logger } from '$lib/utils/client-logger';
import { fuzzyMatch } from '$lib/services/mentions/fuzzy-matcher';
import {
  selectSpecialists,
  selectSpecialistById,
} from '$store/renderer/slices/specialists/specialists-selectors';
import { formatRelativeTimeCompact } from '$lib/utils/date';
import type { Workspace } from '$shared/types';
import { store as appStore } from '$store/renderer/store';
import { m } from '$shared/paraglide/messages.js';
import { isScriptLive } from '$features/scripts/utils/script-location';

// Folder Provider — daemon-backed via search.fileNames (PROTOCOL §5.15);
// folders are derived from the workspace-relative file paths the daemon returns.
export class FolderProvider implements Provider {
  id = 'folder';
  triggers = ['@folder', '@dir'];

  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    const workspaceId = context.workspaceId;
    if (!workspaceId) {
      return [];
    }

    try {
      const { backendRequest } = await import('$lib/client/live/backend-transport');
      const result = await backendRequest<{ files?: string[] }>('search.fileNames', {
        workspaceId,
        pattern: query || '',
        limit: 200,
      });

      const files = Array.isArray(result?.files) ? result.files : [];
      const folderPaths = new Set<string>();
      for (const file of files) {
        const segments = file.split('/');
        for (let i = 1; i < segments.length; i++) {
          folderPaths.add(segments.slice(0, i).join('/'));
        }
      }

      return [...folderPaths]
        .filter((path) => {
          if (!query) return true;
          return fuzzyMatch(query, path.split('/').pop() || path) !== null;
        })
        .slice(0, 10)
        .map((path) => ({
          id: `folder-${path}`,
          type: 'folder' as MentionType,
          label: path.split('/').pop() || path,
          description: path,
          icon: '📁',
          uri: `devspace://folder/${encodeURIComponent(path)}`,
          meta: {
            path,
            fullPath: path,
            relativePath: path,
          },
        }));
    } catch (error) {
      logger.debug('[FolderProvider] Failed to get folders:', error);
      return [];
    }
  }
}

const NOTE_RESULT_LIMIT = 10;
// Below any title match (1 + fuzzy score), above zero so SearchService keeps
// body-only matches even when its own label/description rescoring finds none.
const NOTE_BODY_MATCH_SCORE = 0.3;

/**
 * Builds a scorer for one (trimmed, non-empty) mention query. The scorer
 * returns a note's relevance; 0 means no match. Titles match
 * fuzzily (short, so "mtg tr" finding "Meeting Transcript" is useful). Bodies
 * must contain every word of the query, in any order: a subsequence match on a
 * long body passes for nearly any query and buried the notes users were
 * actually looking for.
 */
function noteMatcher(query: string): (title?: string, body?: string) => number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (title, body) => {
    const titleMatch = title ? fuzzyMatch(query, title) : null;
    if (titleMatch) return 1 + titleMatch.score;
    if (body) {
      const bodyLower = body.toLowerCase();
      if (words.every((word) => bodyLower.includes(word))) return NOTE_BODY_MATCH_SCORE;
    }
    return 0;
  };
}

// Note Provider
export class NoteProvider implements Provider {
  id = 'note';
  triggers = ['@note', '@n'];
  supportsRanges = true;

  // Cache for synchronous access
  private cachedNotes: MentionCandidate[] = [];
  private lastCacheUpdate: number = 0;
  private cacheTimeout: number = 5000; // 5 seconds

  /**
   * Get sibling workspaces (workspaces in the same repository) via the appClient
   */
  private async getSiblingWorkspaces(currentWorkspaceId: string | undefined): Promise<Workspace[]> {
    // Guard: return empty if workspaceId is undefined
    if (!currentWorkspaceId) {
      return [];
    }

    try {
      const [{ store: appStore }, { selectWorkspaceItems }] = await Promise.all([
        import('$store/renderer/store'),
        import('$store/renderer/slices/workspace/workspace-selectors'),
      ]);
      const allWorkspaces = selectWorkspaceItems.select(appStore.state);
      const currentWorkspace = allWorkspaces.find((w) => w.id === currentWorkspaceId);

      if (!currentWorkspace || !currentWorkspace.repositoryPath) {
        return [];
      }

      // Filter to only workspaces with the same repository path (excluding current)
      return allWorkspaces.filter(
        (w: Workspace) =>
          w.id !== currentWorkspaceId && w.repositoryPath === currentWorkspace.repositoryPath,
      );
    } catch (error) {
      logger.debug('[NoteProvider] Failed to get sibling workspaces:', error);
      return [];
    }
  }

  /**
   * Fetch notes from a specific workspace through the root-owned note read saga.
   */
  private async fetchNotesFromWorkspace(
    workspaceId: string,
    workspaceTitle?: string,
  ): Promise<Array<{ note: any; workspaceId: string; workspaceTitle?: string }>> {
    try {
      const [{ store: appStore }, { listSlimNotesRequested }] = await Promise.all([
        import('$store/renderer/store'),
        import('$store/renderer/slices/workspace-notes/workspace-notes-slice'),
      ]);
      // Slim projection (§5.2): mention search matches/previews against the
      // first ~500 chars (contentPreview) instead of pulling full bodies.
      const notes = await appStore.dispatch(listSlimNotesRequested(workspaceId));
      return notes.map((note) => ({
        note,
        workspaceId,
        workspaceTitle,
      }));
    } catch (error) {
      logger.debug(`[NoteProvider] Failed to fetch notes from workspace ${workspaceId}:`, error);
    }
    return [];
  }

  async search(rawQuery: string, context: SearchContext): Promise<MentionCandidate[]> {
    // Guard: return empty if workspaceId is undefined
    if (!context.workspaceId) {
      return [];
    }
    // MentionSystem.search trims, but searchSync's background cache update
    // does not; a trailing space would otherwise defeat title/body matching.
    const query = rawQuery.trim();
    const scoreNote = query ? noteMatcher(query) : null;

    try {
      // Fetch notes from current workspace
      const currentWorkspaceNotes = await this.fetchNotesFromWorkspace(context.workspaceId);

      // Fetch notes from sibling workspaces
      const siblingWorkspaces = await this.getSiblingWorkspaces(context.workspaceId);
      const siblingNotesPromises = siblingWorkspaces.map((ws) =>
        this.fetchNotesFromWorkspace(ws.id, ws.title),
      );
      const siblingNotesResults = await Promise.all(siblingNotesPromises);
      const siblingNotes = siblingNotesResults.flat();

      // Combine all notes
      const allNotesWithContext = [...currentWorkspaceNotes, ...siblingNotes];

      // Score, rank, then cap. Slim rows carry content in `contentPreview`
      // (first ~500 chars) — matching and previews use it in place of the
      // full body, so a match deep inside a very long note may be missed
      // (accepted degradation). Ranking before the cap keeps a title match
      // from being cut by notes that only matched on body text.
      const ranked = scoreNote
        ? allNotesWithContext
            .map((entry) => ({
              entry,
              score: scoreNote(entry.note.title, entry.note.content || entry.note.contentPreview),
            }))
            .filter(({ score }) => score > 0)
            .sort((a, b) => b.score - a.score)
        : allNotesWithContext.map((entry) => ({ entry, score: undefined }));

      const candidates = ranked
        .slice(0, NOTE_RESULT_LIMIT)
        .map(({ entry: { note, workspaceId, workspaceTitle }, score }) => {
          const isCurrentWorkspace = workspaceId === context.workspaceId;
          const subtitle = isCurrentWorkspace
            ? undefined
            : m.chat_mentions_fromWorkspace_subtitle({ workspace: workspaceTitle || workspaceId });
          const body = note.content || note.contentPreview;

          const candidate = {
            id: note.id,
            type: 'note' as MentionType,
            label: note.title || note.id || m.chat_mentions_untitledNote_label(),
            subtitle,
            description: body ? `${body.substring(0, 100)}...` : '',
            icon: '📝',
            uri: `devspace://note/${note.id}`,
            meta: {
              preview: body?.substring(0, 200) || '',
              workspaceId,
              ...(isCurrentWorkspace ? {} : { isExternalLink: true }),
            },
          } satisfies MentionCandidate;
          return { candidate, score };
        });

      // Cache unscored candidates: MentionSystem.searchSync ranks cached notes
      // against its common-file defaults, and a previous query's scores must
      // not leak into that ordering.
      this.cachedNotes = candidates.map(({ candidate }) => candidate);
      this.lastCacheUpdate = Date.now();

      // If we got notes, return them; otherwise fall through to fallback
      if (candidates.length > 0) {
        return candidates.map(({ candidate, score }) =>
          score !== undefined ? { ...candidate, score } : candidate,
        );
      }
    } catch (error) {
      logger.debug('[NoteProvider] Failed to fetch notes:', error);
    }

    // Return cached notes if available (real data from a previous fetch);
    // never fabricate default notes.
    if (this.cachedNotes.length > 0) {
      if (!scoreNote) return this.cachedNotes;
      return this.cachedNotes
        .map((n) => ({
          ...n,
          score: scoreNote(n.label, n.meta?.preview as string | undefined),
        }))
        .filter((n) => n.score > 0)
        .sort((a, b) => b.score - a.score);
    }

    return [];
  }

  // Method for synchronous access
  getCachedNotes(): MentionCandidate[] {
    const now = Date.now();
    if (now - this.lastCacheUpdate > this.cacheTimeout) {
      // Cache expired — no fabricated defaults
      return [];
    }
    return this.cachedNotes;
  }
}

// External Source Provider
class ExternalSourceProvider implements Provider {
  id = 'external';
  triggers = ['@docs', '@external'];

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    // Placeholder stub data, not real catalog content.
    const sources = [
      {
        id: 'react-docs',
        label: 'React Documentation', // i18n-ignore (stub data)
        url: 'https://react.dev',
        description: 'Official React documentation', // i18n-ignore (stub data)
      },
      {
        id: 'mdn',
        label: 'MDN Web Docs', // i18n-ignore (stub data)
        url: 'https://developer.mozilla.org',
        description: 'Web technology documentation', // i18n-ignore (stub data)
      },
      {
        id: 'typescript',
        label: 'TypeScript Handbook', // i18n-ignore (stub data)
        url: 'https://www.typescriptlang.org/docs/',
        description: 'TypeScript documentation', // i18n-ignore (stub data)
      },
    ];

    return sources
      .filter((s) => !query || fuzzyMatch(query, s.label) !== null)
      .map((source) => ({
        id: `external-${source.id}`,
        type: 'external-source' as MentionType,
        label: source.label,
        description: source.description,
        icon: '📚',
        uri: `devspace://external/${source.id}`,
        meta: {
          url: source.url,
        },
      }));
  }
}

// Rule Provider
export class RuleProvider implements Provider {
  id = 'rule';
  triggers = ['@rule', '@intent'];

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    // Placeholder stub data, not real catalog content.
    const rules = [
      { path: '.intent/rules/cli.md', label: 'CLI Rules' }, // i18n-ignore (stub data)
      { path: '.intent/rules/frontend.md', label: 'Frontend Rules' }, // i18n-ignore (stub data)
      { path: '.intent/rules/python.md', label: 'Python Rules' }, // i18n-ignore (stub data)
      { path: '.intent/rules/sidecar.md', label: 'Sidecar Rules' }, // i18n-ignore (stub data)
      { path: '.intent/rules/systems.md', label: 'Systems Rules' }, // i18n-ignore (stub data)
    ];

    return rules
      .filter((r) => !query || fuzzyMatch(query, r.label) !== null)
      .map((rule) => ({
        id: rule.path,
        type: 'rule' as MentionType,
        label: rule.label,
        subtitle: rule.path,
        icon: '📚',
        uri: `devspace://rule/${encodeURIComponent(rule.path)}`,
        meta: {
          path: rule.path,
        },
      }));
  }
}

// Task Provider
export class TaskProvider implements Provider {
  id = 'task';
  triggers = ['@task', '@todo'];

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    // Placeholder stub data, not real catalog content.
    const tasks = [
      {
        id: 'task-1',
        label: 'Implement authentication', // i18n-ignore (stub data)
        status: 'in_progress' as const,
        assignee: 'John Doe', // i18n-ignore (stub data)
      },
      {
        id: 'task-2',
        label: 'Write tests', // i18n-ignore (stub data)
        status: 'not_started' as const,
        assignee: 'Jane Smith', // i18n-ignore (stub data)
      },
      {
        id: 'task-3',
        label: 'Deploy to production', // i18n-ignore (stub data)
        status: 'completed' as const,
        assignee: 'Bob Johnson', // i18n-ignore (stub data)
      },
    ];

    return tasks
      .filter((t) => !query || fuzzyMatch(query, t.label) !== null)
      .map((task) => ({
        id: `task-${task.id}`,
        type: 'task' as MentionType,
        label: task.label,
        subtitle: `${task.status} • ${task.assignee}`,
        icon: '📋',
        uri: `devspace://task/${task.id}`,
        meta: {
          taskStatus: task.status,
          assignee: task.assignee,
        },
      }));
  }
}

// Personality Provider
export class PersonalityProvider implements Provider {
  id = 'personality';
  triggers = ['@personality', '@persona'];

  // Persona names are brand/product names; descriptions are stub data.
  private personalities = [
    {
      id: 'auggie-personality-agent-default',
      name: 'Agent Auggie', // i18n-ignore (persona brand name)
      description: 'Default helpful AI assistant', // i18n-ignore (stub data)
      icon: '🤖',
      temperature: 0.7,
      model: 'default',
      promptToken: 'auggie-personality-agent-default',
    },
    {
      id: 'auggie-personality-prototyper',
      name: 'Prototyper Auggie', // i18n-ignore (persona brand name)
      description: 'Specialized in rapid prototyping', // i18n-ignore (stub data)
      icon: '⚡',
      temperature: 0.7,
      model: 'default',
      promptToken: 'auggie-personality-prototyper',
    },
    {
      id: 'auggie-personality-brainstorm',
      name: 'Brainstorm Auggie', // i18n-ignore (persona brand name)
      description: 'Creative ideation and exploration', // i18n-ignore (stub data)
      icon: '💡',
      temperature: 0.7,
      model: 'default',
      promptToken: 'auggie-personality-brainstorm',
    },
    {
      id: 'auggie-personality-reviewer',
      name: 'Reviewer Auggie', // i18n-ignore (persona brand name)
      description: 'Code review and feedback', // i18n-ignore (stub data)
      icon: '🔍',
      temperature: 0.7,
      model: 'default',
      promptToken: 'auggie-personality-reviewer',
    },
  ];

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    return this.personalities
      .filter((p) => !query || fuzzyMatch(query, p.name) !== null)
      .map((personality) => ({
        id: personality.id,
        type: 'personality' as MentionType,
        label: personality.name,
        subtitle: `${personality.model}`,
        description: personality.description,
        icon: personality.icon,
        uri: `devspace://personality/${personality.id}`,
        meta: { promptToken: personality.promptToken },
      }));
  }
}

// Command Provider (for special commands)
export class CommandProvider implements Provider {
  id = 'command';
  triggers = ['@cmd', '@command'];

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    const commands = [SPECIAL_MENTIONS.USE_DEFAULT_CONTEXT, SPECIAL_MENTIONS.CLEAR_CONTEXT];

    return commands.filter(
      (cmd) => !query || cmd.label.toLowerCase().includes(query.toLowerCase()),
    );
  }
}

// Terminal Provider
class TerminalProvider implements Provider {
  id = 'terminal';
  triggers = ['@terminal', '@term'];

  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    try {
      const { terminalManager } = await import('$features/terminal/terminal-manager.svelte');
      const { selectTerminals, selectTerminalDisplayName } =
        await import('$store/renderer/slices/terminals/terminals-selectors');
      const store = appStore;
      const state = store.state;

      if (!context.workspaceId) {
        return [];
      }

      // Get terminals from the overlay store (these are the visible terminal tabs)
      const terminalTabs = selectTerminals.select(state, context.workspaceId);

      // Also load metadata for terminals that might not be in tabs yet
      const storedMetadata = terminalManager.loadTerminalMetadata(context.workspaceId);

      // Merge: use tabs as primary, fill in from metadata
      const seen = new Set<string>();
      const allTerminals: Array<{ id: string; name: string }> = [];

      for (const tab of terminalTabs) {
        seen.add(tab.id);
        allTerminals.push({
          id: tab.id,
          name: selectTerminalDisplayName.select(state, context.workspaceId, tab.id),
        });
      }

      for (const meta of storedMetadata) {
        if (!seen.has(meta.terminalId)) {
          seen.add(meta.terminalId);
          allTerminals.push({
            id: meta.terminalId,
            name: meta.title || m.terminal_quakeOverlay_terminal_fallback(),
          });
        }
      }

      if (allTerminals.length === 0) {
        return [];
      }

      // Filter by query using fuzzy matching
      // If the query matches the trigger words (terminal, term), show all terminals
      const triggerWords = ['terminal', 'term'];
      const isTypingTrigger = query
        ? triggerWords.some(
            (t) => t.startsWith(query.toLowerCase()) || query.toLowerCase().startsWith(t),
          )
        : false;
      const filtered =
        query && !isTypingTrigger
          ? allTerminals.filter((t) => fuzzyMatch(query, t.name) !== null)
          : allTerminals;

      return filtered.slice(0, 10).map((terminal, index) => ({
        id: terminal.id,
        type: 'terminal' as MentionType,
        label: terminal.name,
        subtitle: m.chat_mentions_terminalIndex_subtitle({ index: index + 1 }),
        description: m.chat_mentions_terminalOutput_description(),
        icon: '💻',
        uri: `devspace://terminal/${encodeURIComponent(terminal.id)}`,
        meta: {
          workspaceId: context.workspaceId,
        },
      }));
    } catch (error) {
      logger.debug('[TerminalProvider] Failed to get terminals:', error);
      return [];
    }
  }
}

// Script Provider
class ScriptProvider implements Provider {
  id = 'script';
  triggers = ['@script', '@scripts'];

  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    try {
      const { selectRemoteScriptsSupported, selectScriptEntries } =
        await import('$store/renderer/slices/scripts/scripts-selectors');

      if (!context.workspaceId) {
        return [];
      }

      const scripts = selectScriptEntries.select(appStore.state, context.workspaceId);
      if (scripts.length === 0) {
        return [];
      }
      const remoteSupported = selectRemoteScriptsSupported.select(appStore.state);

      const triggerWords = ['script', 'scripts'];
      const isTypingTrigger = query
        ? triggerWords.some(
            (t) => t.startsWith(query.toLowerCase()) || query.toLowerCase().startsWith(t),
          )
        : false;
      const filtered =
        query && !isTypingTrigger
          ? scripts.filter(
              (s) =>
                fuzzyMatch(query, s.name) !== null ||
                fuzzyMatch(query, scriptCommandLabel(s)) !== null,
            )
          : scripts;

      return filtered.slice(0, 10).map((script) => {
        const status = script.runtime.status;
        const live = isScriptLive(script, remoteSupported);
        // Live statuses (running/restarting, backend or remote machine) reuse the running treatment.
        const statusLabel = live
          ? m.chat_mentions_scriptRunning_label()
          : status === 'exited'
            ? m.chat_mentions_scriptExited_label()
            : m.chat_mentions_scriptIdle_label();
        return {
          id: script.id,
          type: 'script' as MentionType,
          label: script.name,
          subtitle: `${statusLabel} · ${scriptCommandLabel(script)}`,
          description: m.chat_mentions_scriptOutput_description(),
          icon: '▶️',
          uri: `devspace://script/${encodeURIComponent(script.id)}`,
          meta: {
            workspaceId: context.workspaceId,
            command: script.command,
            status: live ? ('ok' as const) : status === 'exited' ? ('warning' as const) : undefined,
          },
        };
      });
    } catch (error) {
      logger.debug('[ScriptProvider] Failed to get scripts:', error);
      return [];
    }
  }
}

// Specialist Provider - lists available specialist types
class SpecialistProvider implements Provider {
  id = 'specialist';
  triggers = ['@specialist', '@spec'];

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    try {
      const specialists = selectSpecialists.select(appStore.state);
      if (!specialists || specialists.length === 0) {
        return [];
      }

      return specialists
        .filter((s) => {
          if (!query) return true;
          return (
            fuzzyMatch(query, s.name) !== null ||
            fuzzyMatch(query, s.id) !== null ||
            fuzzyMatch(query, s.description) !== null ||
            fuzzyMatch(query, 'specialist') !== null
          );
        })
        .map((specialist) => ({
          id: `specialist-${specialist.id}`,
          type: 'specialist' as MentionType,
          label: specialist.name,
          subtitle: specialist.description,
          description: specialist.description,
          icon: '👤',
          uri: `devspace://specialist/${encodeURIComponent(specialist.id)}`,
          group: 'Specialists',
          score: 0.8, // Baseline score so results survive SearchService applyFuzzyMatching filter
          meta: {
            promptToken: `specialist/${specialist.id}`,
          },
        }))
        .slice(0, 10);
    } catch (error) {
      logger.debug('[SpecialistProvider] Failed to get specialists:', error);
      return [];
    }
  }
}

// Agent Provider - lists other agents in the workspace
class AgentProvider implements Provider {
  id = 'agent';
  triggers = ['@agent'];

  async search(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    try {
      const { selectAllWorkspaceAgents } =
        await import('$store/renderer/slices/workspace-agents/workspace-agents-selectors');
      const workspaceId = context.workspaceId;
      if (!workspaceId) {
        return [];
      }

      const allAgents = selectAllWorkspaceAgents.select(appStore.state, workspaceId);
      if (allAgents.length === 0) {
        return [];
      }

      const agents: MentionCandidate[] = [];
      for (const session of allAgents) {
        const agentId = session.id;

        const name = session.name || agentId;
        // Check session.metadata for specialist info
        const specialistId = (session.metadata as any)?.specialist || '';
        // Look up specialist name: try session metadata first, then resolve from store
        let specialistName = (session.metadata as any)?.specialistName || '';
        if (specialistId && !specialistName) {
          const info = selectSpecialistById.select(appStore.state, specialistId);
          if (info) {
            specialistName = info.name;
          }
        }

        // Filter by query using fuzzy matching against name, the keyword "agent", and specialist type
        if (query) {
          const matchesName = fuzzyMatch(query, name) !== null;
          const matchesAgent = fuzzyMatch(query, 'agent') !== null;
          const matchesSpecialist = specialistName && fuzzyMatch(query, specialistName) !== null;
          const matchesSpecialistId = specialistId && fuzzyMatch(query, specialistId) !== null;
          if (!matchesName && !matchesAgent && !matchesSpecialist && !matchesSpecialistId) {
            continue;
          }
        }

        const statusLabel = session.isStreaming ? 'responding' : session.status || 'active';

        // Build subtitle with specialist, status, message count, and recency
        const subtitleParts: string[] = [];
        if (specialistName) {
          subtitleParts.push(specialistName);
        } else {
          subtitleParts.push('Agent');
        }
        subtitleParts.push(statusLabel);

        const messageCount = session.messages?.length || 0;
        if (messageCount > 0) {
          subtitleParts.push(`${messageCount} msg${messageCount !== 1 ? 's' : ''}`);
        }

        const lastActive = (session as any).lastActivity || (session as any).lastModified;
        if (lastActive && !session.isStreaming) {
          subtitleParts.push(formatRelativeTimeCompact(new Date(lastActive)));
        }

        agents.push({
          id: agentId,
          type: 'agent' as MentionType,
          label: name,
          subtitle: subtitleParts.join(' · '),
          description: specialistName
            ? m.chat_mentions_specialistAgentInWorkspace_description({ specialist: specialistName })
            : m.chat_mentions_agentInWorkspace_description(),
          icon: '🤖',
          uri: `devspace://agent/${encodeURIComponent(agentId)}`,
          group: m.chat_mentions_agents_group(),
          score: 0.7,
          meta: {
            workspaceId,
          },
        } as MentionCandidate);
      }

      return agents.slice(0, 10);
    } catch (error) {
      logger.debug('[AgentProvider] Failed to get agents:', error);
      return [];
    }
  }
}

// Provider Registry
class ProviderRegistry {
  private providers = new Map<string, Provider>();
  private defaultProviders: string[] = [];

  constructor() {
    // Register default providers
    this.register(new FileProvider());
    this.register(new FolderProvider());
    this.register(new NoteProvider());
    this.register(new ExternalSourceProvider());
    this.register(new RuleProvider());
    this.register(new TaskProvider());
    this.register(new PersonalityProvider());
    this.register(new CommandProvider());
    this.register(new TerminalProvider());
    this.register(new ScriptProvider());
    this.register(new AgentProvider());
    this.register(new SpecialistProvider());
    this.register(new MemberProvider());

    // Set default providers
    this.defaultProviders = [
      'file',
      'folder',
      'note',
      'terminal',
      'script',
      'agent',
      'specialist',
      'member',
    ];
  }

  register(provider: Provider) {
    this.providers.set(provider.id, provider);
    logger.debug('[ProviderRegistry] Registered provider:', provider.id);
  }

  unregister(id: string) {
    this.providers.delete(id);
  }

  get(id: string): Provider | undefined {
    return this.providers.get(id);
  }

  getAll(): Provider[] {
    return Array.from(this.providers.values());
  }

  getDefault(): Provider[] {
    return this.defaultProviders.map((id) => this.providers.get(id)).filter(Boolean) as Provider[];
  }

  getByTrigger(trigger: string): Provider[] {
    return Array.from(this.providers.values()).filter((p) => p.triggers?.includes(trigger));
  }

  async searchAll(query: string, context: SearchContext): Promise<MentionCandidate[]> {
    const providers = query.startsWith('@')
      ? this.getByTrigger(query.split(' ')[0])
      : this.getDefault();

    const results = await Promise.all(providers.map((p) => p.search(query, context)));

    return results.flat();
  }
}

// Export singleton instance
export const providerRegistry = new ProviderRegistry();
