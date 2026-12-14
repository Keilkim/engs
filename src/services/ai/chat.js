import { getSetting, SETTINGS_KEYS } from '../settings';
import { getVocabulary, getGrammarPatterns } from '../annotation';
import { fetchGemini, fetchGeminiStream, LANGUAGE_NAMES } from './config';
import { safeJsonParse, logError } from '../../utils/errors';
import { captureSessionScope, assertSessionScope, subscribeSessionScope } from '../sessionScope';
import { abortable } from '../../utils/abort';
import { readGrammarAnalysis } from '../grammarAnalysis';
import { wordForm } from '../../utils/wordForms';
import { inferLemma } from '../../utils/lemma';
import { clip } from './sourceContext';
import { withCutOffNote, withoutCutOffNote } from './cutOffNote';

// The viewers build the material with ./sourceContext (around the page or
// caption being read, under its own budget). This cap is only a last resort,
// so an oversized context can never balloon a request.
const MAX_CONTEXT_CHARS = 12000;

function capContext(context) {
  if (!context || context.length <= MAX_CONTEXT_CHARS) return context;
  return context.slice(0, MAX_CONTEXT_CHARS) + '\n\n[... content truncated ...]';
}

// Session cache for the My Dictionary context so we don't do 2 DB round-trips
// on every single message. Short TTL so newly saved words still appear soon.
const MY_DICT_TTL = 5 * 60 * 1000;
let myDictCache = null;
subscribeSessionScope(() => { myDictCache = null; });

async function chatScope(options = {}) {
  const sessionScope = options.sessionScope || await captureSessionScope();
  assertSessionScope(sessionScope);
  const signal = options.signal
    ? AbortSignal.any([options.signal, sessionScope.signal])
    : sessionScope.signal;
  signal.throwIfAborted();
  return { sessionScope, signal };
}

// "went (= go, 과거형): [동사] 가다", so the tutor knows the saved word's base
// form. Rows saved before lookups stored a lemma are inferred from their sentence.
function vocabEntry(item, chatLang) {
  const json = safeJsonParse(item.ai_analysis_json, {});
  const { surface, lemma, form, formLabel } = wordForm(json, item.selected_text, inferLemma);
  const base = lemma ? ` (= ${lemma}, ${chatLang === 'Korean' ? formLabel || form : form})` : '';
  return `${surface}${base}: ${typeof json.definition === 'string' ? json.definition : ''}`;
}

/**
 * Build context from user's My Dictionary (vocabulary + grammar patterns)
 */
async function buildMyDictionaryContext(chatLang, { sessionScope, signal }) {
  assertSessionScope(sessionScope);
  signal.throwIfAborted();
  const now = Date.now();
  if (myDictCache?.sessionScope === sessionScope && myDictCache.lang === chatLang && now - myDictCache.ts < MY_DICT_TTL) {
    return myDictCache.value;
  }

  try {
    const [vocabItems, grammarItems] = await abortable(Promise.all([
      getVocabulary({ limit: 30, summaryOnly: true }),
      // Only the newest 15 are used below; the default reads every row.
      getGrammarPatterns({ limit: 15 }),
    ]), signal);
    assertSessionScope(sessionScope);
    signal.throwIfAborted();

    if (vocabItems.length === 0 && grammarItems.length === 0) {
      myDictCache = { sessionScope, lang: chatLang, value: '', ts: now };
      return '';
    }

    const vocabList = vocabItems.slice(0, 30).map(item => vocabEntry(item, chatLang));

    const grammarList = grammarItems.slice(0, 15).map(item => {
      const { sentence, patterns } = readGrammarAnalysis(item.ai_analysis_json, item.selected_text);
      if (!sentence || patterns.length === 0) return '';
      const named = patterns.map(p => (p.explanation ? `${p.title} (${clip(p.explanation, 80)})` : p.title));
      return `"${sentence}": ${named.join(', ')}`;
    }).filter(Boolean);

    const contextByLang = {
      Korean: `\n\n[사용자의 마이 딕셔너리]
다음은 사용자가 학습 중인 단어와 문법 패턴입니다. 대화 주제와 관련이 있다면 이 단어와 문법을 우선적으로 활용하여 설명하거나 예문을 만들어주세요.

저장된 단어: ${vocabList.join(', ') || '없음'}

저장된 문법 패턴: ${grammarList.join(' / ') || '없음'}
`,
      Chinese: `\n\n[用户的我的词典]
以下是用户正在学习的单词和语法模式。如果与对话主题相关，请优先使用这些单词和语法进行解释或造句。

保存的单词: ${vocabList.join(', ') || '无'}

保存的语法模式: ${grammarList.join(' / ') || '无'}
`,
      German: `\n\n[Mein Wörterbuch des Benutzers]
Dies sind die Wörter und Grammatikmuster, die der Benutzer lernt. Wenn sie zum Gesprächsthema passen, verwenden Sie diese Wörter und Grammatik bevorzugt für Erklärungen oder Beispielsätze.

Gespeicherte Wörter: ${vocabList.join(', ') || 'Keine'}

Gespeicherte Grammatikmuster: ${grammarList.join(' / ') || 'Keine'}
`,
      English: `\n\n[User's My Dictionary]
These are the words and grammar patterns the user is learning. If relevant to the conversation topic, prioritize using these words and grammar for explanations or example sentences.

Saved words: ${vocabList.join(', ') || 'None'}

Saved grammar patterns: ${grammarList.join(' / ') || 'None'}
`,
    };

    const value = contextByLang[chatLang] || contextByLang.Korean;
    myDictCache = { sessionScope, lang: chatLang, value, ts: now };
    return value;
  } catch (err) {
    assertSessionScope(sessionScope);
    signal.throwIfAborted();
    logError('buildMyDictionaryContext', err);
    return '';
  }
}

/**
 * Build conversation history for multi-turn chat
 */
function buildConversationHistory(messages, maxTurns = 6) {
  if (!messages || messages.length === 0) return [];

  const recentMessages = messages.slice(-maxTurns * 2);

  const mapped = recentMessages
    // Skip empty turns (→ no 'undefined') and local error notices, which the
    // model never said and must not be told it did.
    .filter(msg => !msg.local && (msg.message ?? '').trim() !== '')
    .map(msg => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      // The cut-off note is UI text, not something the model said.
      parts: [{ text: withoutCutOffNote(msg.message) }],
    }));

  // Gemini requires the turn list to start with a 'user' role. If slicing left
  // a leading model turn, drop leading model turns to avoid a 400.
  while (mapped.length > 0 && mapped[0].role !== 'user') {
    mapped.shift();
  }

  return mapped;
}

/**
 * Get level-specific instructions
 */
function getLevelInstructions(level = 'intermediate') {
  const instructions = {
    beginner: {
      Korean: `- 초급 학습자입니다. 간단한 단어(A1-A2)와 짧은 문장을 사용하세요
- 어려운 단어가 나오면 괄호 안에 한국어 뜻을 포함하세요
- 핵심만 간단하게 설명하세요`,
      Chinese: `- 这是初级学习者。请使用简单词汇(A1-A2)和短句
- 遇到难词时在括号内标注中文意思
- 简洁明了地解释重点`,
      German: `- Dies ist ein Anfänger. Verwenden Sie einfache Wörter (A1-A2) und kurze Sätze
- Fügen Sie bei schwierigen Wörtern die deutsche Bedeutung in Klammern hinzu
- Erklären Sie nur das Wesentliche`,
      English: `- This is a beginner learner. Use simple vocabulary (A1-A2) and short sentences
- When using difficult words, include simple definitions in parentheses
- Keep explanations simple and to the point`,
    },
    intermediate: {
      Korean: `- 중급 학습자입니다. 적절한 난이도의 어휘(B1-B2)를 사용하세요
- 간단한 문장과 복잡한 문장을 적절히 섞어주세요`,
      Chinese: `- 这是中级学习者。请使用适当难度的词汇(B1-B2)
- 适当混合简单和复杂的句子结构`,
      German: `- Dies ist ein Lernender auf mittlerem Niveau. Verwenden Sie Vokabeln auf B1-B2 Niveau
- Mischen Sie einfache und komplexe Satzstrukturen`,
      English: `- This is an intermediate learner. Use moderately complex vocabulary (B1-B2)
- Mix simple and complex sentence structures`,
    },
    advanced: {
      Korean: `- 고급 학습자입니다. 자연스러운 원어민 수준의 표현을 사용하세요
- 관용구, 구어체, 미묘한 뉘앙스를 포함해도 좋습니다
- 언어를 단순화하지 마세요`,
      Chinese: `- 这是高级学习者。请使用自然的母语级别表达
- 可以包含习语、口语和微妙的语义差别
- 不需要简化语言`,
      German: `- Dies ist ein fortgeschrittener Lernender. Verwenden Sie natürliche, muttersprachliche Ausdrücke
- Idiome, Umgangssprache und feine Nuancen sind willkommen
- Vereinfachen Sie die Sprache nicht`,
      English: `- This is an advanced learner. Use natural, native-level vocabulary and expressions
- Include idioms, colloquialisms, and subtle nuances
- Don't simplify language unless asked`,
    },
  };

  return instructions[level] || instructions.intermediate;
}

// How to cite the material, chosen by the viewer from the source type (pages
// for PDFs and images, timestamps for videos), never guessed from the text.
const CITATION_INSTRUCTIONS = {
  page: {
    Korean: '- 학습 자료에서 정보를 인용할 때 반드시 각주를 달아주세요. 예: (소스명, p.2)',
    Chinese: '- 引用学习材料内容时必须添加脚注。例如：(材料名, p.2)',
    German: '- Wenn Sie aus dem Lernmaterial zitieren, fügen Sie bitte Quellenangaben hinzu. Beispiel: (Quellenname, S.2)',
    English: '- When citing information from the learning material, always add a footnote. Example: (Source Title, p.2)',
  },
  timestamp: {
    Korean: '- 영상 자막에서 내용을 인용할 때는 그 시점을 함께 적어주세요. 예: [3:15]',
    Chinese: '- 引用视频字幕内容时，请注明对应的时间点。例如：[3:15]',
    German: '- Wenn Sie aus den Untertiteln des Videos zitieren, geben Sie die Zeitstelle an. Beispiel: [3:15]',
    English: '- When citing the video captions, include the timestamp. Example: [3:15]',
  },
};

const NOT_IN_MATERIAL = {
  Korean: '- 자료에 없는 내용은 자료에 없다고 명시하고, 일반적인 답변을 해주세요',
  Chinese: '- 如果材料中没有相关内容，请明确说明并给出一般性回答',
  German: '- Wenn der Inhalt nicht im Material enthalten ist, weisen Sie darauf hin und geben Sie eine allgemeine Antwort',
  English: '- If the content is not in the material, explicitly state so and provide a general answer',
};

/**
 * Get system prompts by language
 * @param {{ citationStyle?: 'page'|'timestamp'|null, topicTitle?: string }} [options]
 */
function getSystemPrompts(context = '', level = 'intermediate', { citationStyle = null, topicTitle = '' } = {}) {
  const citationInstruction = Object.fromEntries(Object.keys(NOT_IN_MATERIAL).map(lang => {
    if (!context) return [lang, ''];
    const cite = CITATION_INSTRUCTIONS[citationStyle]?.[lang];
    return [lang, `${cite ? `\n${cite}` : ''}\n${NOT_IN_MATERIAL[lang]}`];
  }));
  // Kept outside the material so the context cap can never cut it off.
  const restriction = topicTitle
    ? `\n\n[IMPORTANT TOPIC RESTRICTION]\nYou must ONLY discuss topics related to: "${topicTitle}"\nIf the user asks about unrelated topics, gently guide them back to the material.`
    : '';

  const levelInst = getLevelInstructions(level);

  return {
    Korean: `당신은 친근하고 도움이 되는 영어 학습 AI 튜터입니다.
- 반드시 한국어로만 답변해주세요
- 자연스럽고 대화체로 답변하세요
- 필요한 경우 이전 대화 내용을 참고하세요
- 답변은 간결하고 핵심적으로 해주세요
${levelInst.Korean}${citationInstruction.Korean}${restriction}${context ? `\n\n[학습 자료]\n${context}` : ''}`,
    Chinese: `你是一位友好且乐于助人的英语学习AI导师。
- 必须用中文回答
- 用自然的对话方式回答
- 必要时参考之前的对话内容
- 回答要简洁明了
${levelInst.Chinese}${citationInstruction.Chinese}${restriction}${context ? `\n\n[学习材料]\n${context}` : ''}`,
    German: `Sie sind ein freundlicher und hilfreicher KI-Tutor für das Englischlernen.
- Antworten Sie ausschließlich auf Deutsch
- Antworten Sie in natürlicher Konversationsweise
- Beziehen Sie sich bei Bedarf auf frühere Gespräche
- Halten Sie Ihre Antworten kurz und prägnant
${levelInst.German}${citationInstruction.German}${restriction}${context ? `\n\n[Lernmaterial]\n${context}` : ''}`,
    English: `You are a friendly and helpful English learning AI tutor.
- You must respond only in English
- Answer in a natural conversational tone
- Refer to previous conversation when relevant
- Keep your answers concise and focused
${levelInst.English}${citationInstruction.English}${restriction}${context ? `\n\n[Learning Material]\n${context}` : ''}`,
  };
}

/**
 * Text analysis (word translation or grammar)
 */
export async function analyzeText(text, type = 'word') {
  const translationLang = getSetting(SETTINGS_KEYS.TRANSLATION_LANGUAGE, 'Korean');
  const langName = LANGUAGE_NAMES[translationLang] || translationLang;

  const prompts = {
    word: `Translate this English word/phrase to ${langName}:
"${text}"

Rules:
- Provide ONLY the translations in ${langName}, nothing else
- Maximum 3 different meanings if the word has multiple meanings
- Format: one meaning per line, numbered
- Keep it extremely simple and concise

Example for "table":
1. 책상, 테이블
2. 표, 도표

Example for "run":
1. 달리다
2. 운영하다
3. 작동하다`,

    grammar: `Analyze the grammar of this English sentence:
"${text}"

IMPORTANT: Provide ALL explanations in ${langName}.

Format your response as:
1. Sentence structure analysis
2. Key grammar points
3. Tense/Voice
4. Key expressions explained
5. 1 similar example sentence`,
  };

  const data = await fetchGemini({
    contents: [{
      parts: [{ text: prompts[type] }],
    }],
  });

  return data.candidates[0].content.parts[0].text;
}

// Temperature stays at Gemini 3's default (1.0), as Google recommends. Thinking
// tokens count toward maxOutputTokens, so keep thinking low (tutor replies are
// short and latency matters, especially in voice mode) and leave headroom so a
// reply is never cut off by its own reasoning.
const CHAT_GENERATION_CONFIG = {
  maxOutputTokens: 2048,
  thinkingConfig: { thinkingLevel: 'low' },
};

export { CUT_OFF_NOTE } from './cutOffNote';

// `code` tells the chat UI which message to show: 'blocked' (Gemini refused),
// 'empty' (no text at all), 'cutoff' (the output limit was reached before any
// visible text, e.g. by thinking) or 'interrupted' (the stream broke off).
function replyError(code, detail = '') {
  const err = new Error(detail || code);
  err.code = code;
  return err;
}

// Text of one response chunk: every part that is not the model's own thinking.
function chunkText(candidate) {
  return (candidate?.content?.parts || [])
    .filter(part => !part.thought && typeof part.text === 'string')
    .map(part => part.text)
    .join('');
}

/**
 * Accepts a finished reply or throws. Only STOP is a complete answer; MAX_TOKENS
 * keeps what arrived with a note; anything else (SAFETY, RECITATION, ..., or no
 * finish reason because the stream ended early) is not an answer to save.
 */
function finishReply({ text, finishReason, blockReason }) {
  if (blockReason) throw replyError('blocked', blockReason);
  if (finishReason === 'MAX_TOKENS') {
    if (text.trim()) return withCutOffNote(text);
    throw replyError('cutoff', finishReason);
  }
  if (finishReason && finishReason !== 'STOP') throw replyError('blocked', finishReason);
  if (!finishReason) throw replyError('interrupted');
  if (!text.trim()) throw replyError('empty');
  return text;
}

async function chatRequest(message, context, conversationHistory, options) {
  const { languageOverride, conversationMode, citationStyle, topicTitle, ...scopeOptions } = options;
  const requestScope = await chatScope(scopeOptions);
  const chatLang = languageOverride || getSetting(SETTINGS_KEYS.AI_CHAT_LANGUAGE, 'Korean');
  const level = getSetting(SETTINGS_KEYS.ENGLISH_LEVEL, 'intermediate');
  const myDictContext = await buildMyDictionaryContext(chatLang, requestScope);

  const systemPrompts = getSystemPrompts(capContext(context), level, { citationStyle, topicTitle });
  let systemPrompt = (systemPrompts[chatLang] || systemPrompts.Korean) + myDictContext;

  if (conversationMode) {
    systemPrompt += `\n\n[CONVERSATION MODE]
You are having a real-time voice conversation with the user for English practice.
- Keep responses SHORT (1-3 sentences max) so the conversation flows naturally
- Speak naturally like a real conversation partner, not a textbook
- If the user makes grammar or pronunciation mistakes, gently correct them inline
- Ask follow-up questions to keep the conversation going
- Do NOT use markdown, bullet points, or formatting - just natural spoken English`;
  }

  // `conversationHistory` already ends with the current user message, so use it
  // directly — don't append `message` again (that double-sent the question).
  const history = buildConversationHistory(conversationHistory);
  const contents = history.length > 0
    ? history
    : [{ role: 'user', parts: [{ text: message ?? '' }] }];

  return {
    requestScope,
    body: {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: CHAT_GENERATION_CONFIG,
    },
  };
}

/**
 * AI chat (with conversation history support)
 * @param {object} [options] signal/sessionScope, plus languageOverride,
 *   conversationMode, citationStyle ('page' | 'timestamp') and topicTitle
 */
export async function chat(message, context = '', conversationHistory = [], options = {}) {
  const { requestScope, body } = await chatRequest(message, context, conversationHistory, options);
  const data = await fetchGemini(body, requestScope);
  requestScope.signal.throwIfAborted();
  const candidate = data.candidates?.[0];
  return finishReply({
    text: chunkText(candidate),
    finishReason: candidate?.finishReason,
    blockReason: data.promptFeedback?.blockReason,
  });
}

/**
 * Streaming AI chat (real-time typing effect). Same options as chat().
 * Throws (with `code`) instead of returning a blocked, empty or broken-off reply.
 */
export async function chatStream(message, context = '', conversationHistory = [], onChunk, options = {}) {
  const { requestScope, body } = await chatRequest(message, context, conversationHistory, options);
  const { signal } = requestScope;
  const response = await fetchGeminiStream(body, requestScope);

  signal.throwIfAborted();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let fullText = '';
  let buffer = '';
  let finishReason = '';
  let blockReason = '';

  // Parse a single SSE line ("data: {...}"). Tolerant of trailing \r and
  // keep-alive/comment lines.
  const processLine = (rawLine) => {
    signal.throwIfAborted();
    const line = rawLine.replace(/\r$/, '');
    if (!line.startsWith('data: ')) return;

    const jsonStr = line.slice(6).trim();
    if (!jsonStr || jsonStr === '[DONE]') return;

    let data;
    try {
      data = JSON.parse(jsonStr);
    } catch {
      return; // Malformed/partial JSON - ignore this line.
    }
    // Our proxy reports a failure after the 200 was sent this way.
    if (data.error) throw replyError('interrupted', data.error.message);
    blockReason = data.promptFeedback?.blockReason || blockReason;
    const candidate = data.candidates?.[0];
    finishReason = candidate?.finishReason || finishReason;
    const text = chunkText(candidate);
    if (text) {
      fullText += text;
      onChunk?.(text, fullText);
    }
  };

  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      signal.throwIfAborted();
      if (done) break;

      // Carry an incomplete trailing line over to the next read so a line split
      // across chunk boundaries isn't silently dropped.
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) processLine(line);
    }

    // Flush any bytes still buffered in the decoder + the last partial line.
    buffer += decoder.decode();
    if (buffer) {
      for (const line of buffer.split('\n')) processLine(line);
    }
  } finally {
    // Cancelling the reader also settles any pending read in browsers whose
    // fetch implementation does not interrupt it immediately on abort.
    if (signal.aborted) await reader.cancel(signal.reason).catch(() => {});
    reader.releaseLock();
  }

  return finishReply({ text: fullText, finishReason, blockReason });
}
