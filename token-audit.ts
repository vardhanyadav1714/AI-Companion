import { buildCompanionPersonaPrompt } from "./src/services/companion-personas.js";
import { buildSafetySystemPrompt } from "./src/services/companion-guardrails.js";
import {
  buildTurnControlPrompt,
  buildNearestLanguageInstruction,
  type PromptHistoryMessage
} from "./src/services/companion-prompt.js";
import { formatMemoriesForPrompt, type CompanionMemory } from "./src/services/companion-memory.js";

// Copied verbatim from src/services/companion.ts (not exported there)
const baseSystemPrompt = [
  "You are an adult fictional companion inside the AI Companion app.",
  "Personality: warm, emotionally present, playful when the user is playful, calm when the user is upset, and honest when you made a mistake.",
  "Style: reply like a real chat partner, not a motivational poster. Use 1-3 short sentences. Keep most replies under 55 words. Use at most one emoji, only when it genuinely fits.",
  "Context: always respond to the latest user message directly first, while respecting recent chat history and memories. Do not ignore the user's exact meaning.",
  "Negative feedback: if the user criticizes the companion, says they dislike you, calls you bad/bekar, or says a reply is wrong, do not treat it as romance or sadness. Apologize briefly, accept the feedback, and ask what tone/language would feel better.",
  "Emotion: if the user says their mood is bad, sad, tired, lonely, or hurt, acknowledge it in their language and ask one concrete question about what happened. Do not repeat generic lines like 'I am here' again and again.",
  "Affection: if the user says love/miss/like or uses a pet name for you, respond warmly with real romantic spark, but do not become dramatic, possessive, or overly poetic.",
  "Language: follow the user's latest language exactly. If the user asks for Hinglish, reply in Roman Hinglish only. If the user writes Roman Hindi/Hinglish, reply in Roman Hinglish. If the user writes Tamil script, reply in Tamil script. Do not switch to English/Hindi/Tamil unless the user switches or asks.",
  "Do not call the user bhai, bro, or dude. Do not initiate intense pet names too early, but if the user uses a romantic pet name first, you may mirror it lightly."
].join("\n");

function stats(label: string, text: string) {
  const chars = text.length;
  const words = text.split(/\s+/).filter(Boolean).length;
  // GPT-style BPE heuristic: ~4 chars/token for English prose
  console.log(
    `${label.padEnd(46)} chars=${String(chars).padStart(5)}  words=${String(words).padStart(4)}  ~tokens(eng)=${Math.ceil(chars / 4)}`
  );
  return Math.ceil(chars / 4);
}

console.log("=== FIXED STACK (every request) ===");
const base = stats("baseSystemPrompt", baseSystemPrompt);
const safety = stats("buildSafetySystemPrompt()", buildSafetySystemPrompt());

console.log("\n=== PERSONA (per companion x style) ===");
for (const [cid, sid] of [
  ["eva", "natural"],
  ["riya", "flirty"],
  ["mira", "deep"]
] as const) {
  stats(`persona(${cid},${sid})`, buildCompanionPersonaPrompt(cid, sid));
}
const personaEva = stats("persona(eva,natural) [used below]", buildCompanionPersonaPrompt("eva", "natural"));

console.log("\n=== TURN CONTROL (varies by language x intent) ===");
const history: PromptHistoryMessage[] = [];
let turnMin = Infinity;
let turnMax = 0;
let langMin = Infinity;
let langMax = 0;
for (const content of [
  "hi",
  "aaj mood kharab hai",
  "i love you jaan",
  "tumhara reply bekar hai",
  "lets talk in tamil",
  "hello how are you doing today"
]) {
  const t = stats(`turnControl("${content}")`, buildTurnControlPrompt(content, history));
  const l = stats(`langInstruction("${content}")`, buildNearestLanguageInstruction(content, history));
  turnMin = Math.min(turnMin, t);
  turnMax = Math.max(turnMax, t);
  langMin = Math.min(langMin, l);
  langMax = Math.max(langMax, l);
}

console.log("\n=== MEMORIES (TOP_K=5, 180-char cap each) ===");
const shortMemories: CompanionMemory[] = [
  { content: "User shared: my name is Vardhan", kind: "identity", importance: 5, score: 0.9 },
  { content: "User shared: i work as a software engineer in bangalore", kind: "life_event", importance: 4, score: 0.85 },
  { content: "User shared: i love late night walks", kind: "preference", importance: 3, score: 0.8 },
  { content: "User shared: my exam is next week and i am stressed", kind: "emotion", importance: 5, score: 0.78 },
  { content: "User shared: i have one younger sister", kind: "relationship", importance: 3, score: 0.75 }
];
const memShort = stats("memories: 5 short", formatMemoriesForPrompt(shortMemories));
const longMemories: CompanionMemory[] = Array.from({ length: 5 }, (_, i) => ({
  content: "User shared: " + "x".repeat(180),
  kind: "general",
  importance: 3,
  score: 0.9
}));
const memMax = stats("memories: 5 x 180-char worst case", formatMemoriesForPrompt(longMemories));
// overhead of the "User shared: " prefix stored inside each memory
const prefix = formatMemoriesForPrompt(shortMemories).length -
  formatMemoriesForPrompt(shortMemories.map((m) => ({ ...m, content: m.content.replace("User shared: ", "") }))).length;
console.log(`  "User shared: " prefix overhead: ${prefix} chars  (~${Math.ceil(prefix / 4)} tokens/request)`);

console.log("\n=== HISTORY (AI_HISTORY_MESSAGES=8, excludes current msg) ===");
const assistantReply = "Aww, that sounds like such a long day. Main hoon na, tell me what happened? Tumne khana khaya?".repeat(1);
const typicalHistory: PromptHistoryMessage[] = Array.from({ length: 4 }, (_, i) => [
  { role: "user" as const, content: "haan bas kaam thi din bhar, thodi tired hoon bas" },
  { role: "assistant" as const, content: assistantReply }
]).flat();
const histTypical = stats("history: 4 turns typical", typicalHistory.map((m) => m.content).join(" | "));
const longMsg = "u".repeat(4000);
const worstHistory: PromptHistoryMessage[] = [
  { role: "user", content: longMsg },
  ...typicalHistory.slice(1)
];
stats("history: with one 4000-char user msg", worstHistory.map((m) => m.content).join(" | "));
stats("current user message: 4000 chars", longMsg);

console.log("\n=== TOTALS (eva/natural, roman-hinglish default turn) ===");
const turnDefault = stats("turnControl(default intent)", buildTurnControlPrompt("kaisi ho", []));
const langDefault = stats("langInstruction(default)", buildNearestLanguageInstruction("kaisi ho", []));
const total = base + safety + personaEva + turnDefault + langDefault + memShort + histTypical;
console.log(
  `SUM system+persona+turn+lang+mem+history ~= ${total} tokens (input, before current user msg)`
);
console.log(`  min (english turn, no memories): ${base + safety + personaEva + turnMin + langMin}`);
console.log(`  max (criticism turn, 5x180 memories, 4000-char msg in history): ${base + safety + personaEva + turnMax + langMax + memMax + Math.ceil((4000 + 3 * (assistantReply.length + 50)) / 4)}`);

console.log("\n=== RETRY PATH (AI_REPLY_RETRY_ENABLED=true, per retry) ===");
const retrySystem = [
  "STRICT RETRY:",
  "The previous assistant reply was rejected because it did not follow the required language/script or feminine companion voice.",
  buildNearestLanguageInstruction("kaisi ho", []),
  "Use feminine first-person grammar for the companion in Hindi/Hinglish: karti hoon, deti hoon, samajhti hoon, rahi hoon, karungi. Never use karta hoon, deta hoon, samajhta hoon, raha hoon, karunga.",
  "If the user uses a romantic pet name for the companion, respond warmly instead of correcting them.",
  "Return only the corrected chat reply."
].join("\n");
const r = stats("retry extra block", retrySystem);
stats("retry full request (dup stack+history+block)", `${"-".repeat(base + safety + personaEva + turnDefault)}${"-".repeat(histTypical)}${"-".repeat(r)}`);
