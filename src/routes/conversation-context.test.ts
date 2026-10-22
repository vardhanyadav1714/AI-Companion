import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({metadata:{} as Record<string, Record<string, unknown>>, generate:vi.fn(), update:vi.fn(), remove:vi.fn(), transcript:"hello", conversationId:"507f1f77bcf86cd799439011"}));
vi.mock("../middleware/auth.js", () => ({requireAuth:async () => ({auth:{userId:"507f1f77bcf86cd799439012",user:{name:"Tester"}}})}));
vi.mock("../models/conversation.model.js", () => ({ConversationModel:{
  findOne:() => ({lean:async () => ({_id:state.conversationId, companionId:"eva",metadata:structuredClone(state.metadata)})}),
  updateOne:state.update,
  findByIdAndUpdate:async () => ({})
}}));
vi.mock("../models/message.model.js", () => ({MessageModel:{
  find:() => ({sort:() => ({limit:() => ({lean:async () => []})})}),
  create:async (value:Record<string, unknown>) => ({...value,toObject:() => ({...value,createdAt:new Date()})}),
  deleteOne:() => ({exec:state.remove})
}}));
vi.mock("../services/companion.js", () => ({generateEvaReply:state.generate}));
vi.mock("../services/companion-memory.js", () => ({getRelevantMemories:async () => [],rememberConversationTurn:async () => {}}));
vi.mock("../services/reply-notifications.js", () => ({notifyCompanionReply:async () => {}}));
vi.mock("../services/voice-policy.js", () => ({validateVoiceDuration:async () => 5,reserveVoiceAllowance:async () => {},releaseFreeVoiceAllowance:async () => {},acquireVoiceLease:async () => async () => {}}));
vi.mock("../services/speech.js", () => ({transcribeUserAudio:async () => ({transcript:state.transcript,languageCode:"en"}),synthesizeCompanionSpeech:async () => ({audioBase64:"YQ==",mimeType:"audio/wav"})}));
vi.mock("../services/fair-use.js", () => ({reserveSpeechCharacters:async () => {}}));
vi.mock("../services/media-storage.js", () => ({decodeMedia:() => Buffer.from("audio"),savePrivateMedia:async () => ({id:"test-media"}),deletePrivateMedia:async () => {}}));
vi.mock("../services/quota-turn.js", () => ({withMessageQuota:async (_id:unknown,_log:unknown,fn:(usage:unknown,rollback:(fn:()=>Promise<unknown>)=>void)=>Promise<Record<string,unknown>>) => {
  const cleanup:Array<()=>Promise<unknown>>=[];
  try {return await fn({premium:true},fn => cleanup.push(fn));}
  catch (error) {for (const undo of cleanup) await undo(); throw error;}
}}));

beforeAll(() => {
  process.env.JWT_SECRET="test-conversation-context-secret";
  process.env.MONGODB_URI="mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE="test";
});
beforeEach(() => {
  state.metadata={}; state.transcript="hello";
  state.generate.mockReset().mockResolvedValue("Test reply");
  state.remove.mockReset().mockResolvedValue({deletedCount:1});
  state.update.mockReset().mockImplementation(async (filter, update) => {
    expect(filter).toEqual({_id:state.conversationId,userId:"507f1f77bcf86cd799439012"});
    // Mongo pipeline behavior itself is covered by the real-database suite.
    for (const [path,expression] of Object.entries(update.at(-1).$set)) {
      const [,section,key] = path.split(".");
      (state.metadata[section!] ??= {})[key!] = (expression as {$literal: unknown}).$literal;
    }
    return {matchedCount:1};
  });
});
async function appForTest() {
  const app=Fastify();
  const {registerConversationRoutes}=await import("./conversations.route.js");
  const {registerVoiceRoutes}=await import("./voice.route.js");
  await app.register(registerConversationRoutes,{prefix:"/conversations"});
  await app.register(registerVoiceRoutes,{prefix:"/voice"});
  return app;
}
it("retains preferences and corrected names with no history, including voice revocation", async () => {
  const app=await appForTest();
  const send=(content:string) => app.inject({method:"POST",url:`/conversations/${state.conversationId}/messages`,payload:{content}});
  try {
    expect((await send("No advice, no emojis, no questions. Reply in Tamil. My dog's name is Momo")).statusCode).toBe(200);
    for (let i=0;i<10;i++) expect((await send("okay")).statusCode).toBe(200);
    expect(state.generate.mock.calls.at(-1)?.[8]).toMatchObject({noAdvice:true,noEmoji:true,noQuestions:true,language:"tamil"});
    expect((await send("My dog's name is Milo, not Momo")).statusCode).toBe(200);
    await send("okay");
    expect(state.generate.mock.calls.at(-1)?.[9]).toMatchObject({dogName:{value:"Milo"}});
    expect(state.metadata.namedFacts?.dogName).toHaveProperty("sourceMessageId");
    state.transcript="Give me advice. Emojis are okay, ask me a question. Reply in English";
    expect((await app.inject({method:"POST",url:"/voice/chat",payload:{conversationId:state.conversationId,audioBase64:"YQ==",mimeType:"audio/wav"}})).statusCode).toBe(200);
    await send("okay");
    expect(state.generate.mock.calls.at(-1)?.[8]).toMatchObject({noAdvice:false,noEmoji:false,noQuestions:false,language:"english"});
  } finally {await app.close();}
});
it("rolls back message writes when conversation context cannot be persisted", async () => {
  const app=await appForTest();
  state.update.mockRejectedValue(new Error("database unavailable"));
  try {
    const response=await app.inject({method:"POST",url:`/conversations/${state.conversationId}/messages`,payload:{content:"No advice"}});
    expect(response.statusCode).toBe(500);
    expect(state.remove).toHaveBeenCalledTimes(2);
    expect(state.metadata).toEqual({});
  } finally {await app.close();}
});
