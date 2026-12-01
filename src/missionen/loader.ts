/** Ressourcen-Optionen eines Missions-Laufs — die Mission ist die ganze Anweisung.
 *
 * Ein One-shot-Lauf darf nicht von der pi-Konfiguration der aufrufenden Person abhängen:
 * deren Extensions (mcp-Gateway, codemode, …), Skills, Prompt-Vorlagen und AGENTS.md-Kontext
 * wandern sonst in jeden Missions-Prompt (2026-12-01: das `mcp`-Werkzeug mit seinem Schema
 * ließ gemini-3.5-flash-lite an der FunctionDeclaration-Validierung scheitern; die
 * globale AGENTS.md stand im System-Prompt). Missionswerkzeuge kommen inline.
 */

import type { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";

type DefaultResourceLoaderOptions = ConstructorParameters<typeof DefaultResourceLoader>[0];

export type MissionsLoaderEingabe = {
  cwd: string;
  agentDir: string;
  systemPrompt: string;
  extensionFactories: NonNullable<DefaultResourceLoaderOptions["extensionFactories"]>;
};

export const MISSIONS_LOADER_FLAGS = {
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
} as const;

export function missionsLoaderOptionen(eingabe: MissionsLoaderEingabe): DefaultResourceLoaderOptions {
  return {
    cwd: eingabe.cwd,
    agentDir: eingabe.agentDir,
    systemPromptOverride: () => eingabe.systemPrompt,
    appendSystemPromptOverride: () => [],
    extensionFactories: eingabe.extensionFactories,
    ...MISSIONS_LOADER_FLAGS,
  };
}
