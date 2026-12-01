// Q9 (supporting Q7): what does settingSources actually control? Compare the init payload
// with no settingSources (SDK default) and with settingSources: [] - slash commands, skills
// and hooks are the owner's config, and M2 must know which ones an Agent Session inherits.
import { query } from "@anthropic-ai/claude-agent-sdk";

async function probe(label: string, options: Record<string, unknown>) {
  let init: any = null;
  const systemSubtypes: Record<string, number> = {};
  for await (const m of query({ prompt: "Say: ok", options: { maxTurns: 1, ...options } as any })) {
    if (m.type === "system") systemSubtypes[(m as any).subtype] = (systemSubtypes[(m as any).subtype] ?? 0) + 1;
    if (m.type === "system" && m.subtype === "init") init = m;
  }
  console.log(label, JSON.stringify({
    slash_commands: init?.slash_commands?.length,
    skills: init?.skills?.length ?? null,
    tools: init?.tools?.length,
    plugins: init?.plugins?.length ?? null,
    agents: init?.agents?.length ?? null,
    has_handoff_skill: (init?.slash_commands ?? []).includes("handoff"),
    system_subtypes: systemSubtypes,
  }));
}

await probe("DEFAULT(no settingSources):", {});
await probe("settingSources: []      :", { settingSources: [] });
