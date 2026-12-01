/** Missions-Lauf isoliert von der pi-Konfiguration: keine Extensions/Skills/Vorlagen/AGENTS.md
 *  der aufrufenden Person, Missionsprompt = System-Prompt, inline Werkzeuge bleiben. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";

import { MISSIONS_LOADER_FLAGS, missionsLoaderOptionen } from "../src/missionen/loader.js";

const CWD = mkdtempSync(path.join(os.tmpdir(), "xpi-loader-cwd-"));
const AGENT = mkdtempSync(path.join(os.tmpdir(), "xpi-loader-agent-"));
writeFileSync(path.join(CWD, "AGENTS.md"), "# Betreiber-Kontext — darf NICHT im Missionsprompt stehen");
mkdirSync(path.join(AGENT, "skills", "demo"), { recursive: true });
writeFileSync(path.join(AGENT, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: x\n---\nSkill der Person");

test.after(() => { rmSync(CWD, { recursive: true, force: true }); rmSync(AGENT, { recursive: true, force: true }); });

test("Optionen: alle Isolations-Flags an, Missionsprompt überschreibt, inline Werkzeuge bleiben", () => {
  const factory = (pi: ExtensionAPI): void => { void pi; };
  const o = missionsLoaderOptionen({ cwd: CWD, agentDir: AGENT, systemPrompt: "MISSION", extensionFactories: [factory] });
  assert.deepEqual({ noExtensions: o.noExtensions, noSkills: o.noSkills, noPromptTemplates: o.noPromptTemplates, noThemes: o.noThemes, noContextFiles: o.noContextFiles }, { ...MISSIONS_LOADER_FLAGS });
  assert.equal(o.systemPromptOverride?.("egal"), "MISSION");
  assert.deepEqual(o.appendSystemPromptOverride?.(["x"]), []);
  assert.deepEqual(o.extensionFactories, [factory]);
});

test("Echter Loader: AGENTS.md und Skills der Person geladen = nein; inline Werkzeug = ja", async () => {
  const loader = new DefaultResourceLoader(
    missionsLoaderOptionen({
      cwd: CWD,
      agentDir: AGENT,
      systemPrompt: "Du bist eine Mission.",
      extensionFactories: [
        (pi: ExtensionAPI): void => {
          pi.registerTool({
            name: "missions_tool",
            label: "Missions-Tool",
            description: "test",
            parameters: { type: "object", properties: {} } as any,
            execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
          });
        },
      ],
    }),
  );
  await loader.reload();
  assert.deepEqual(loader.getAgentsFiles(), { agentsFiles: [] }, "kein AGENTS.md-Kontext");
  assert.equal(loader.getSkills().skills.length, 0, "keine Skills der Person");
  assert.equal(loader.getSystemPrompt(), "Du bist eine Mission.");
  assert.deepEqual(loader.getAppendSystemPrompt(), []);
  const ext = loader.getExtensions();
  assert.equal(ext.extensions.length, 1, "genau die inline Factory, keine Extensions der Person");
  assert.deepEqual(ext.errors, []);
  assert.deepEqual(ext.warnings ?? [], []);
});
