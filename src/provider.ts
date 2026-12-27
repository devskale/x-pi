/** uniinfer/Edge-Provider — pi Custom Provider auf dem OpenAI-kompatiblen
 * uniinfer-Gateway (hab-Route → DGX vLLM). ALLE Parameter aus der Konfig
 * (src/konfig.ts — ENV > x-pi.config.json > Defaults). Fallback = harter
 * Fehler (nie still).
 *
 * Form: "Register a compatible endpoint" (pi docs/custom-provider.md) —
 * api: openai-completions, kein Custom-Stream. Registrierung DIREKT auf dem
 * ModelRuntime (SDK-Pfad, kein Extension-Umweg). */

import { spawnSync } from "node:child_process";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { FbPiKonfig } from "./konfig.js";

/** Gateway-Token: env zuerst (Deploy-Standard), sonst credgoo (konfigurierbares
 * Kommando). Hard fail ohne Token — Plan §5, nie stiller Fallback. */
export function resolveGatewayToken(tokenEnv: string, tokenCommand: string[]): string {
  const fromEnv = process.env[tokenEnv]?.trim();
  if (fromEnv) return fromEnv;
  const r = spawnSync(tokenCommand[0] ?? "credgoo", tokenCommand.slice(1) ?? [], {
    encoding: "utf8",
    timeout: 15_000,
  });
  const fromCredgoo = (r.stdout ?? "").trim();
  if (r.status === 0 && fromCredgoo) return fromCredgoo;
  throw new Error(
    `kein Token via ${tokenEnv} (env leer, ${tokenCommand.join(" ")} fehlgeschlagen: ` +
      `${r.error ?? r.stderr ?? "?"}) — harter Fehler statt stiller Fallback`,
  );
}

/**
 * ProviderConfig aus der Konfig (auch für Tests/Ausleihe). `weitereModelle` = Job-Overrides
 * (A/B-Läufe): das Gateway kennt jedes `provider@model`, die SDK braucht aber einen
 * Modelleintrag — dieselben Fähigkeiten und Limits wie das Konfig-Modell (das ist der
 * Betriebsrahmen, nicht die Upstream-Spezifikation).
 */
export function edgeProviderConfig(
  cfg: Pick<FbPiKonfig, "provider">,
  weitereModelle: string[] = [],
) {
  const modellEintrag = (id: string) => ({
    type: "chat" as const,
    id,
    name: id,
    reasoning: true,
    input: ["text"] as ("image" | "text")[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: cfg.provider.contextWindow,
    maxTokens: cfg.provider.maxTokens,
    ...(cfg.provider.denkschalter[id]
      ? { compat: { supportsReasoningEffort: false, thinkingFormat: "chat-template" as const, chatTemplateKwargs: { [cfg.provider.denkschalter[id]!]: { $var: "thinking.enabled" as const }, reasoning_effort: { $var: "thinking.effort" as const, omitWhenOff: true } } } }
      : {}),
  });
  const ids = [...new Set([cfg.provider.model, ...weitereModelle.map((m) => m.trim()).filter(Boolean)])];
  return {
    name: `${cfg.provider.id} (${cfg.provider.model})`,
    baseUrl: cfg.provider.baseUrl,
    apiKey: `$${cfg.provider.tokenEnv}`,
    api: "openai-completions" as const,
    models: ids.map(modellEintrag),
  };
}

export function registerEdgeProvider(modelRuntime: ModelRuntime, cfg: FbPiKonfig): void {
  modelRuntime.registerProvider(cfg.provider.id, edgeProviderConfig(cfg));
}
