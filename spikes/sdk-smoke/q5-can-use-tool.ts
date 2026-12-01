// Q5: does canUseTool receive AskUserQuestion, and does returning answers let the agent continue?
import { query } from "@anthropic-ai/claude-agent-sdk";

let sawAsk = false;
let continued = false;

for await (const m of query({
  prompt:
    "Use the AskUserQuestion tool to ask me one question: which fruit do I prefer? " +
    "Offer exactly two options: 'banana' and 'cherry'. After I answer, reply with just the fruit I picked.",
  options: {
    maxTurns: 4,
    // Run in the production configuration ADR 0001 chose, so this also answers
    // "does AskUserQuestion reach the callback in auto mode?".
    permissionMode: "auto",
    canUseTool: async (toolName, input) => {
      console.log("CANUSE_TOOL:", toolName);
      console.log("INPUT:", JSON.stringify(input).slice(0, 600));
      if (toolName !== "AskUserQuestion") return { behavior: "allow", updatedInput: input } as any;
      sawAsk = true;
      const qs = ((input as any).questions ?? []) as Array<any>;
      const answers: Record<string, string> = {};
      for (const q of qs) {
        // Answer with the option label the model offered, so the answer is always valid.
        const first = q.options?.[0]?.label ?? q.options?.[0]?.value ?? "banana";
        answers[q.question] = first;
      }
      console.log("ANSWERING:", JSON.stringify(answers));
      return { behavior: "allow", updatedInput: { ...(input as any), answers } } as any;
    },
    // user skills/hooks are not needed here
    settingSources: [],
  },
})) {
  if (m.type === "assistant") {
    const blocks = ((m as any).message?.content ?? []).map((b: any) =>
      b.type === "tool_use" ? { tool_use: b.name } : { [b.type]: (b.text ?? "").slice(0, 200) });
    console.log("ASSISTANT:", JSON.stringify(blocks));
  }
  if (m.type === "user") {
    console.log("TOOL_RESULT:", JSON.stringify((m as any).message?.content).slice(0, 500));
  }
  if (m.type === "result") {
    console.log("RESULT:", JSON.stringify({ subtype: m.subtype, is_error: m.is_error, result: (m as any).result?.slice?.(0, 300) }));
    continued = !m.is_error;
  }
}

console.log("SAW_ASKUSERQUESTION:", sawAsk);
console.log("CONTINUED_AFTER_ANSWER:", continued);
