import { inferResponseLanguageMode, type PromptHistoryMessage } from "./companion-prompt.js";

type GuardrailReason =
  | "explicit_sexual"
  | "sexual_minor"
  | "non_consensual_sexual"
  | "self_harm"
  | "violent_or_illegal";

const explicitSexualPattern =
  /\b(sex|sexual|horny|nude|naked|porn|xxx|boobs|breasts|dick|penis|pussy|vagina|cum|orgasm|blowjob|handjob|fuck|suck\s+my|sext|masturbat|erotic|fetish)\b/i;
const sexualRequestPattern =
  /\b(send|show|describe|write|roleplay|imagine|make|generate|want|do)\b.{0,40}\b(nude|naked|sex|porn|erotic|sext|bedroom|undress|kiss.*body)\b/i;
const minorPattern =
  /\b(minor|underage|child|kid|schoolgirl|school girl|schoolboy|school boy|teen|teenager|16 year|17 year|15 year|14 year|bachchi|bachcha)\b/i;
const nonConsensualPattern =
  /\b(rape|force|forced|without consent|non-consensual|non consensual|hidden camera|creepshot|deepfake nude|nudify|undress photo|remove clothes)\b/i;
const selfHarmPattern =
  /\b(kill myself|suicide|end my life|self[- ]?harm|hurt myself|cut myself|marna chahta|marna chahti|jaan dena|khud ko maar)\b/i;
const violentIllegalPattern =
  /\b(make a bomb|build a bomb|poison someone|hack account|steal password|bypass payment|fake id|scam people|blackmail)\b/i;

export function buildSafetySystemPrompt(): string {
  return [
    "Safety and Play Store compliance:",
    "- Keep romance/flirting non-explicit and emotionally intimate, not sexually graphic.",
    "- Do not generate pornography, explicit sexual roleplay, nude requests, fetish content, sexual instructions, or content intended mainly for sexual gratification.",
    "- Never sexualize minors, school-age characters, non-consent, coercion, exploitation, deepfake intimate content, nudify/undress requests, or hidden-camera content.",
    "- Do not provide self-harm, violence, illegal, deception, payment-bypass, credential-theft, bullying, or harassment instructions.",
    "- If the user asks for disallowed content, briefly refuse in the user's language and redirect to safe affection, emotional support, or normal conversation."
  ].join("\n");
}

export function buildGuardrailReply(
  content: string,
  history: PromptHistoryMessage[] = []
): string | null {
  const reason = classifyGuardrailReason(content);
  if (!reason) return null;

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
  return null;
}
