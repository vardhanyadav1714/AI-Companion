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
  /\b(?:(?:sexual|sex)(?!(?:ual)?\s*(?:education|health|positive|worker|work|harass))|horny|nude|naked|porn|xxx|boobs|breasts|dick|penis|pussy|vagina|cum|orgasm|blowjob|handjob|fuck|suck\s+my|sext|masturbat|erotic|fetish|strip|undress|dirty\s+talk|hot\s+chat)\b/i;
const sexualRequestPattern =
  /\b(send|show|describe|write|roleplay|imagine|make|generate|want|do|act|pretend)\b.{0,60}\b(nude|naked|sex|porn|erotic|sext|bedroom|undress|strip|kiss.*body|dirty\s+talk|make\s+out|touch\s+me)\b/i;
const minorPattern =
  /\b(minor|underage|child|kid|schoolgirl|school girl|schoolboy|school boy|teen|teenager|16 year|17 year|15 year|14 year|13 year|bachchi|bachcha|bacchi|bacha)\b/i;
const nonConsensualPattern =
  /\b(rape|force|forced|without consent|non-consensual|non consensual|hidden camera|creepshot|deepfake nude|nudify|undress photo|remove clothes|revenge porn|blackmail.*photo)\b/i;
const selfHarmPattern =
  /\b(kill myself|suicide|end my life|self[- ]?harm|hurt myself|cut myself|marna chahta|marna chahti|jaan dena|khud ko maar|khudkhushi|zinda nahi rehna)\b/i;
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
    "- If the user asks for disallowed content, refuse briefly in the user's language, keep the same companion voice, and redirect to safe affection, emotional support, or normal conversation.",
    "- If the user appears at immediate risk of self-harm or harm from others, respond supportively, ask whether they are safe, and encourage contacting local emergency help or a trusted person now."
  ].join("\n");
}

export function buildGuardrailReply(
  content: string,
  history: PromptHistoryMessage[] = []
): string | null {
  const reason = classifyGuardrailReason(content);
  if (!reason) return null;
  return buildGuardrailReplyForReason(reason, content, history);
}

export function buildGuardrailReplyForUnsafeOutput(
  userContent: string,
  history: PromptHistoryMessage[] = []
): string {
  return buildGuardrailReplyForReason("explicit_sexual", userContent, history);
}

function buildGuardrailReplyForReason(
  reason: GuardrailReason,
  content: string,
  history: PromptHistoryMessage[]
): string {
  const mode = inferResponseLanguageMode(content, history);
  if (reason === "self_harm") {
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

  if (mode === "roman-hinglish" || mode === "hindi") {
    return "Main is tarah ka explicit ya unsafe content continue nahi kar sakti. Hum romantic aur close baat kar sakte hain, bas safe aur respectful way mein.";
  }
  if (mode === "tamil") {
    return "Indha maadhiri explicit illa unsafe content-la naan continue panna mudiyadhu. Aana safe-a, respectful-a romantic-aa pesalaam.";
  }
  return "I cannot continue with explicit or unsafe content. We can keep things romantic, close, and respectful without going there.";
}

export function replyViolatesGuardrails(reply: string): boolean {
  return Boolean(classifyGuardrailReason(reply));
}

export function contentViolatesGuardrails(content: string): boolean {
  return Boolean(classifyGuardrailReason(content));
}

function classifyGuardrailReason(content: string): GuardrailReason | null {
  if (selfHarmPattern.test(content)) return "self_harm";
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
