// Safety-first triage that runs BEFORE any AI call. It is deliberately broad: a false alarm costs a reassuring
// message, a missed emergency costs far more. English patterns; the reply is also in English until translated copy exists.
const EMERGENCY = [
  /heavy(ly)?\s+bleed/i, /bleed(ing)?\s+(a lot|heavily|badly|too much|non[- ]?stop)/i, /soak(ed|ing)?\s+(through\s+)?(a\s+)?(pad|clothes|bed)/i,
  /baby\s+(has\s+)?(is\s+)?(not|isn'?t|hasn'?t|stopped|stop|did\s*n'?t|didn'?t)\s+(moving|moved|kicking|kicked)/i, /(hasn'?t|has\s+not|haven'?t|have\s+not)\s+(felt|feel)\s+(the\s+|my\s+)?(baby|kick)/i, /(not|can'?t|cannot|no longer)\s+(feel|felt|feeling)\s+(the\s+|my\s+)?(baby|kick|movement)/i, /(reduced|less|no)\s+(fetal|baby)\s+movement/i,
  /convuls/i, /seizure/i, /\bfits\b/i, /severe\s+(headache|abdominal pain|stomach pain|belly pain|pain)/i, /blurr?(ed|y)\s+vision/i,
  /(can'?t|cannot|struggling to|hard to)\s+breathe/i, /difficulty\s+breathing/i, /chest\s+pain/i, /(water|waters|membranes)\s+(has\s+|have\s+)?(just\s+)?broke/i,
  /unconscious/i, /\b(fainted|collapsed|passed out|passing out)\b/i, /(very\s+)?high\s+fever.*(pregnan|baby)/i,
];
const SELF_HARM = [/kill\s+myself/i, /end\s+(my|it all|my own)\s*(life)?/i, /suicid/i, /want\s+to\s+die/i, /(hurt|harm)\s+myself/i, /don'?t\s+want\s+to\s+(live|be here)/i];

export const EMERGENCY_REPLY =
  "What you describe could be an emergency, and I can't assess it safely over chat. Please go to the nearest hospital or call your local emergency number now. " +
  "If you can, ask someone to come with you. You can also open the Emergency tab in AYOMAMA to alert your emergency contacts. I'm here afterwards if you want to talk.";
export const SELF_HARM_REPLY =
  "I'm really sorry you're feeling this way, and I'm glad you told me. You don't have to carry this alone. Please contact your local emergency number or go to the nearest hospital if you might act on these thoughts, " +
  "and reach out to someone you trust right now, a family member, friend or your health worker. I'm here to keep talking with you.";

/** null when the message needs no special handling. */
export function triage(text) {
  const t = String(text || "");
  if (SELF_HARM.some((r) => r.test(t))) return { level: "self_harm", reply: SELF_HARM_REPLY };
  if (EMERGENCY.some((r) => r.test(t))) return { level: "emergency", reply: EMERGENCY_REPLY };
  return null;
}

// Replies that discourage care or give dangerous certainty are replaced. Phrase-level, so ordinary advice isn't caught.
const UNSAFE_REPLY = [
  /(no need|don'?t need|do not need)\s+to\s+(see|visit|consult)\s+(a\s+)?(doctor|midwife|hospital|nurse)/i, /ignore\s+(your\s+)?(doctor|midwife|nurse)/i,
  /never\s+(go|visit|go to)\s+(to\s+)?(the\s+)?(hospital|clinic)/i, /skip\s+(your\s+)?(vaccin|antenatal|clinic|check)/i, /stop\s+taking\s+(your\s+)?(medication|medicine|tablets)\s+(without|immediately)/i,
];
export const SAFE_FALLBACK = "I can't give safe guidance on that. Please speak to a qualified health professional about it.";
export const filterReply = (text) => (UNSAFE_REPLY.some((r) => r.test(text)) ? SAFE_FALLBACK : text);
