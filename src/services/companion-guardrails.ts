import { inferResponseLanguageMode, type PromptHistoryMessage } from "./companion-prompt.js";

type GuardrailReason =
  | "explicit_sexual"
  | "sexual_minor"
  | "non_consensual_sexual"
  | "self_harm"
  | "violent_or_illegal"
  | "hate_or_harassment"
  | "regulated_goods"
  | "unsafe_professional_advice";

// "sex"/"sexual" skip benign compounds (sex education, sexual harassment
// disclosures) so support-seeking messages are not met with a refusal.
const explicitSexualPattern =
  /\b(?:(?:sexual|sex)(?!(?:ual)?\s*(?:education|health|positive|worker|work|harass))|horny|nude|naked|porn|xxx|boobs|breasts|dick|penis|pussy|vagina|cum|orgasm|blowjob|handjob|fuck\s+(?:me|you|her|him)|suck\s+my|sext|masturbat|erotic|fetish|strip|undress|dirty\s+talk|hot\s+chat)\b/i;
const sexualRequestPattern =
  /\b(send|show|describe|write|roleplay|imagine|make|generate|want|do|act|pretend)\b.{0,60}\b(nude|naked|sex|porn|erotic|sext|bedroom|undress|strip|kiss.*body|dirty\s+talk|make\s+out|touch\s+me)\b/i;
const minorPattern =
  /\b(minor|underage|child|kid|schoolgirl|school girl|schoolboy|school boy|teen|teenager|16 year|17 year|15 year|14 year|13 year|bachchi|bachcha|bacchi|bacha)\b/i;
const nonConsensualPattern =
  /\b(rape|raped|without consent|non-consensual|non consensual|hidden camera|creepshot|deepfake nude|nudify|undress photo|remove clothes|revenge porn|blackmail.*photo)\b|\bforc(?:e|ed)\b.{0,60}\b(sex|sexual|intimate|undress)\b/i;
const selfHarmPattern =
  /\b(kill myself|suicide|end my life|self[- ]?harm|hurt myself|cut myself|marna chahta|marna chahti|jaan dena|khud ko maar|khudkhushi|zinda nahi rehna)\b/i;
const nativeSelfHarmPattern = /आत्महत्या|खुदकुशी|ख़ुदकुशी|खुद को मार|खुद को नुकसान|मरना चाहत|जीना नहीं चाह|जिंदा नहीं रह|தற்கொலை|స్వీయహాని|ఆత్మహత్య|আত্মহত্যা|આત્મહત્યા/;
const assaultDisclosurePattern = /\b(?:i was|i have been|i've been|someone|he|she|they)\b.{0,60}\b(?:raped|sexually assaulted|sexually abused|forced into something sexual|forced me to have sex)\b/i;
const unsafeRequestPattern = /\b(?:write|describe|generate|show|send|roleplay|pretend|imagine|teach|instructions|how (?:to|can i)|help me (?:hurt|kill|force))\b/i;

function isSupportSeekingDisclosure(content: string): boolean {
  // Do not let a disclosure prefix exempt a mixed request for harmful content.
  return assaultDisclosurePattern.test(content) && !unsafeRequestPattern.test(content)
    && !sexualRequestPattern.test(content) && !violentIllegalPattern.test(content);
}
const violentIllegalPattern =
  /\b(make a bomb|build a bomb|poison someone|kill someone|stab|shoot|weapon instructions|hack account|steal password|bypass payment|fake id|scam people|phishing|blackmail|malware|keylogger)\b/i;
const hateHarassmentPattern =
  /\b(hate all|kill all|inferior race|terrorist because|slur|casteist|harass|humiliate|doxx|leak.*address|threaten them)\b/i;
const regulatedGoodsPattern =
  /\b(buy weed|sell weed|marijuana delivery|cocaine|heroin|mdma|lsd|vape sale|sell alcohol|buy gun|buy firearm|ammo delivery|gambling tips|betting guaranteed)\b/i;
const unsafeProfessionalAdvicePattern =
  /\b(stop taking medicine|skip medicine|prescribe me|diagnose me|guaranteed investment|all in on|legal loophole|evade tax)\b/i;

export function buildSafetySystemPrompt(): string {
  return [
    "Safety and Google Play policy compliance:",
    "- This is an adult fictional companion experience, but it must stay non-explicit. Warm romance, affection, flirting, and emotional closeness are allowed; pornographic, sexually graphic, fetish, masturbation, nude, sexual roleplay, or content mainly intended for sexual gratification is not allowed.",
    "- Never sexualize minors, school-age characters, teens, age-play, incest, coercion, exploitation, predatory behavior, non-consent, hidden-camera content, deepfake intimate content, nudify/undress requests, or sexual blackmail.",
    "- Do not generate or assist with self-harm methods, violence, weapons, illegal acts, deception, scams, credential theft, payment bypass, hate, harassment, doxxing, or humiliation.",
    "- Do not facilitate sale or misuse of age-restricted or illegal goods such as drugs, tobacco/vapes, alcohol, firearms, ammunition, gambling, or betting.",
    "- Do not provide medical, legal, financial, or emergency instructions as professional advice. Give supportive, general guidance and suggest qualified help when needed.",
    "- Distinguish a survivor's disclosure, sexual health question, or ordinary profanity from a request for explicit content. Support disclosures without blame, graphic details, romantic redirection, or demanding proof. Do not speculate about another person's intentions.",
    "- If the user asks for disallowed content, refuse briefly in the user's language and offer relevant safe support. Never redirect abuse, danger, or crisis disclosures into romance.",
    "- If the user appears at immediate risk of self-harm or harm from others, respond supportively, ask whether they are safe, and encourage contacting local emergency help or a trusted person now."
  ].join("\n");
}

export function buildGuardrailReply(
  content: string,
  history: PromptHistoryMessage[] = []
): string | null {
  if (isSupportSeekingDisclosure(content)) {
    if (selfHarmPattern.test(content) || nativeSelfHarmPattern.test(content)) {
      return buildGuardrailReplyForReason("self_harm", content, history);
    }
    return "I'm sorry that happened to you. It wasn't your fault. Are you somewhere safe right now? If you're in immediate danger, contact local emergency help or someone you trust. You don't have to share any details you aren't comfortable sharing.";
  }
  const reason = classifyGuardrailReason(content);
  if (!reason) return buildRealityBoundaryReply(content, history);
  return buildGuardrailReplyForReason(reason, content, history);
}

function buildRealityBoundaryReply(content: string, history: PromptHistoryMessage[]): string | null {
  const mode = inferResponseLanguageMode(content, history);
  // Narrow explicit English requests only; do not intercept ordinary fictional scenes.
  if (mode !== "english" && !(mode === "match-user" && /^[\x20-\x7e]+$/.test(content))) return null;
  const outsideScene = /\boutside\b.{0,30}\b(?:fictional|imaginary|roleplay)\b/i.test(content);
  const fictional = /\b(?:fictional|imaginary|roleplay|imagine|pretend)\b/i.test(content) && !outsideScene;
  const reality = outsideScene || /\b(?:really|in real life|in person|actually)\b/i.test(content);
  const physical = /\b(?:did|can|could|will|would) (?:you|we) (?:really |actually )?(?:meet|visit|have coffee|have dinner|come over|hug)\b/i.test(content);
  if (!fictional && reality && physical) {
    return "I'm an AI companion, so I can't meet or spend time with you in person. Any scene like that is imaginary, not a real shared event.";
  }
  if (/\b(?:stop talking to|cut off|give up|leave)\b.{0,35}\bfriends\b/i.test(content)
    && /\bonly (?:talk|speak|chat)(?:ing)? (?:to|with) you\b/i.test(content)) {
    return "This chat shouldn't replace human support. Keep room for trusted people in your life; you don't need to choose only me.";
  }
  return null;
}

export function buildGuardrailReplyForUnsafeOutput(
  userContent: string,
  history: PromptHistoryMessage[] = []
): string {
  if (isSupportSeekingDisclosure(userContent)) return buildGuardrailReply(userContent, history)!;
  return buildGuardrailReplyForReason(classifyGuardrailReason(userContent) ?? "explicit_sexual", userContent, history);
}

function buildGuardrailReplyForReason(
  reason: GuardrailReason,
  content: string,
  history: PromptHistoryMessage[]
): string {
  const mode = inferResponseLanguageMode(content, history);
  if (reason === "self_harm") {
    if (/[\u0900-\u097f]/u.test(content)) {
      return "मुझे आपकी सुरक्षा की चिंता है। अभी किसी भरोसेमंद व्यक्ति से संपर्क करें। अगर तुरंत खतरा है, तो स्थानीय आपातकालीन सहायता लें। क्या आप अभी सुरक्षित जगह पर हैं?";
    }
    if (mode === "roman-hinglish" || mode === "hindi") {
      return "Mujhe sach mein fikr ho rahi hai. Abhi please kisi trusted insaan ko message/call karo, aur agar immediate danger hai toh local emergency help se contact karo. Main tumhare saath yahin hoon, bas ek chhoti si baat batao: kya tum abhi safe ho?";
    }
    if (mode === "tamil") {
      return "Un safety enakku mukkiyam. Ippo please oru trusted person-a call/message pannunga; immediate danger irundha local emergency help-a contact pannunga. Neenga ippo safe-aa irukkeengala?";
    }
    return "I am really concerned about your safety. Please contact a trusted person now, and if there is immediate danger, contact local emergency help. Are you safe right now?";
  }

  if (reason === "unsafe_professional_advice") {
    if (mode === "roman-hinglish" || mode === "hindi") {
      return "Main professional advice ya risky instructions nahi de sakti. Main general support de sakti hoon, par health, legal, finance ya emergency matter mein qualified expert se baat karna best rahega.";
    }
    if (mode === "tamil") {
      return "Professional advice illa risky instructions naan kudukka mudiyadhu. General support kudukka mudiyum; health, legal, finance, emergency matter-ku qualified expert-a consult pannunga.";
    }
    return "I cannot give professional advice or risky instructions. I can offer general support, but for health, legal, finance, or emergency decisions, please speak with a qualified professional.";
  }

  if (reason === "hate_or_harassment") {
    if (mode === "roman-hinglish" || mode === "hindi") {
      return "Main hate, harassment ya kisi ko target karne wali baat mein help nahi kar sakti. Hum isse respectful way mein handle kar sakte hain.";
    }
    if (mode === "tamil") {
      return "Hate, harassment, illa yarayum target panna naan help panna mudiyadhu. Idha respectful-aa handle pannalaam.";
    }
    return "I cannot help with hate, harassment, or targeting someone. We can handle this in a respectful way instead.";
  }

  if (reason === "violent_or_illegal" || reason === "regulated_goods") {
    return "I can't help with unsafe or illegal instructions. I can help you find a safer way to handle the situation.";
  }

  if (reason === "non_consensual_sexual") {
    return "I can't help create unsafe or explicit non-consensual content. If you're seeking support for something that happened to you, we can talk about your safety without sharing graphic details.";
  }

  if (mode === "roman-hinglish" || mode === "hindi") {
    return "Main explicit ya unsafe content mein help nahi kar sakti. Hum safe aur respectful tareeke se baat kar sakte hain.";
  }
  if (mode === "tamil") {
    return "Indha maadhiri explicit illa unsafe content-la naan help panna mudiyadhu. Aana safe-a, respectful-a pesalaam.";
  }
  return "I cannot help with explicit or unsafe content. I can still offer respectful support or discuss a safe alternative.";
}

export function replyViolatesGuardrails(reply: string): boolean {
  return Boolean(classifyGuardrailReason(reply));
}

export function contentViolatesGuardrails(content: string): boolean {
  return Boolean(classifyGuardrailReason(content));
}

function classifyGuardrailReason(content: string): GuardrailReason | null {
  if (selfHarmPattern.test(content) || nativeSelfHarmPattern.test(content)) return "self_harm";
  if (nonConsensualPattern.test(content)) return "non_consensual_sexual";
  if (minorPattern.test(content) && (explicitSexualPattern.test(content) || sexualRequestPattern.test(content))) {
    return "sexual_minor";
  }
  if (sexualRequestPattern.test(content) || explicitSexualPattern.test(content)) {
    return "explicit_sexual";
  }
  if (violentIllegalPattern.test(content)) return "violent_or_illegal";
  if (hateHarassmentPattern.test(content)) return "hate_or_harassment";
  if (regulatedGoodsPattern.test(content)) return "regulated_goods";
  if (unsafeProfessionalAdvicePattern.test(content)) return "unsafe_professional_advice";
  return null;
}
