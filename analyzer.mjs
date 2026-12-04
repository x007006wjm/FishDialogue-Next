import { cleanTextForAnalysis, normalizeSegments } from './core.mjs';

const LANGUAGE_SPEC = Object.freeze({
    ja: {
        name: 'natural, colloquial anime/galgame spoken Japanese (write tricky or rare character names in hiragana/katakana; keep natural conversational openers like ふふ、ねえ……、はぁ…… where fitting)',
        cueLang: 'Japanese',
        exampleNormal: '[chuckling]ふふ、やっとこっちを見てくれたんだね。[slight pause][whispering]そんなに画面ばかり見つめてると、嫉妬しちゃうよ？[sigh][少し寂しそうに、声を落として]ねえ……本当は、もう少しだけそばにいてほしいんだけど……ダメかな？',
        exampleTeasing: '[くすっと笑って]それに、洗って乾いたストッキングも……[slight pause]他の服は綺麗に畳んでしまうのに、[whispering]私のだけは、いつも手つきがゆっくりで……[からかうように少し低く]じっと見つめたまま、ぼーっとしていますよね？[chuckling]ふふっ。',
        exampleIntense: '[panting]んっ……あっ、だめ、そこは敏感すぎるってば……[slight pause][息を乱して震える声で]はぁ……ご主人様の指、奥まで当たって……[crying][whispering]もう無理……頭、真っ白になっちゃう……っ、[呂律が回らない感じで]壊れちゃうよぉ……',
    },
    zh: {
        name: 'natural, colloquial spoken Mandarin Chinese',
        cueLang: 'Chinese',
        exampleNormal: '[chuckling]哼，忙了这么久，终于肯抬头看我一眼啦？[slight pause][whispering]靠过来一点嘛……[sigh][声音放软、带着点委屈]其实我也没有怪你，只是……不想你一直把我晾在旁边而已。',
        exampleTeasing: '[轻笑一声]还有洗完晒干的连裤袜也是……[slight pause]别的衣服都是叠好就塞进抽屉，[whispering]偏偏叠我的那条时，动作慢吞吞的……[压低声音带着坏笑]盯着看半天都回不过神呢？[chuckling]哼哼。',
        exampleIntense: '[panting]唔……啊、不行……别碰那里，太敏感了……[slight pause][喘着气、声音发颤]哈啊……主人的手……好烫……[crying][whispering]不要再欺负我了……[口齿不清地含糊着]真的要受不了了……',
    },
    en: {
        name: 'natural, colloquial spoken English',
        cueLang: 'English',
        exampleNormal: '[chuckling]Heh, you finally looked over at me. [slight pause][whispering]If you keep staring at that screen, I\'m going to get jealous, you know? [sigh][voice softening, a little hurt]Hey... I really just wanted you to stay by my side a little longer... is that too much to ask?',
        exampleTeasing: '[quiet amused laugh]And those freshly washed stockings too... [slight pause]You fold everything else neatly away, [whispering]yet with mine your fingers always slow down... [lowering voice, teasing]just staring at them in a daze, right? [chuckling]Heh.',
        exampleIntense: '[panting]Nnh... ah, no, that spot is way too sensitive... [slight pause][breathless, voice trembling]Haa... your fingers are reaching so deep... [crying][whispering]I can\'t take it anymore... [slurred, losing focus]my mind is going completely blank...',
    },
});

export function isDrama3Engine(model = '') {
    return /drama[-_ ]?3|s3[-_ ]?drama/i.test(String(model || '').trim());
}

export function isS3ProEngine(model = '') {
    return /^s3[-_ ]?pro/i.test(String(model || '').trim());
}

export function buildCompletionsEndpoint(baseUrl, useProxy = true) {
    const raw = String(baseUrl || '').trim();
    if (!raw) throw new Error('请先填写旁路 LLM 的 Base URL');
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new Error('旁路 LLM Base URL 格式无效');
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('旁路 LLM Base URL 必须为不含账号密码的 HTTP/HTTPS 地址');
    }
    const cleanPath = url.pathname.replace(/\/+$/, '');
    let finalHref;
    if (/\/chat\/completions$/i.test(cleanPath)) {
        finalHref = url.href;
    } else if (/\/v\d+(?:beta\d*)?(?:\/openai)?$/i.test(cleanPath)) {
        url.pathname = `${cleanPath}/chat/completions`;
        finalHref = url.href;
    } else {
        url.pathname = `${cleanPath}/v1/chat/completions`;
        finalHref = url.href;
    }
    return {
        targetUrl: finalHref,
        requestUrl: useProxy ? `/proxy/${finalHref}` : finalHref,
    };
}

export function buildDefaultSystemPromptTemplate({ language = 'ja', ttsModel = 's3-pro-free', preset = 'auto' } = {}) {
    const spec = LANGUAGE_SPEC[language] || LANGUAGE_SPEC.ja;
    const useDrama3Asmr = preset === 'drama3-asmr' || (preset === 'auto' && isDrama3Engine(ttsModel));
    const useS3Pro = !useDrama3Asmr && (preset === 's3-pro' || (preset === 'auto' && isS3ProEngine(ttsModel)));

    if (useS3Pro) {
        const s3Examples = language === 'zh'
            ? [
                `- Natural teasing: "[chuckling]哼，忙了这么久，终于肯抬头看我一眼啦？[pause][压低声音、带着坏笑]再这么盯着屏幕看，<whisper>我可要吃醋了哦？</whisper>[sigh][声音放软、带点委屈]其实……<soft>我只是想让你多陪我一会儿</soft>而已。"`,
                `- Dramatic / urgent: "[倒吸一口冷气]等等！<fast>快点离开那里！</fast>[声音微微发颤]<forceful>这里由我来挡住</forceful>……所以，<stress>千万别回头</stress>！"`,
                `- Intimate / NSFW: "[panting]唔……啊、不行……那里太敏感了……[shaky breath][喘着气发颤]哈啊……主人的手、好烫……[crying]<whisper>真的受不了了……脑子一片空白……</whisper>[含糊不清]<slow>要坏掉了……</slow>"`,
            ]
            : language === 'en'
                ? [
                    `- Natural teasing: "[chuckling]Heh, you finally looked over at me. [pause][lowering voice, teasing]Keep staring at that screen and <whisper>I might actually get jealous, you know?</whisper> [sigh][softening, a little hurt]Hey... I really just wanted <soft>you to stay beside me a bit longer</soft>."`,
                    `- Dramatic / urgent: "[sharp intake of breath]Wait! <fast>Get away from there right now!</fast> [voice trembling]<forceful>I'll hold this off myself</forceful>... so <stress>don't look back</stress>!"`,
                    `- Intimate / NSFW: "[panting]Nnh... ah, no, that spot is too sensitive... [shaky breath][breathless, trembling]Haa... your fingers are reaching so deep... [crying]<whisper>I can't take it anymore... my mind's going blank...</whisper> [slurred]<slow>I'm breaking...</slow>"`,
                ]
                : [
                    `- Natural teasing: "[chuckling]ふふ、やっとこっちを見てくれたんだね。[pause][voice dropping low, teasing]そんなに画面ばかり見つめてると、<whisper>嫉妬しちゃうよ？</whisper>[sigh][softening, a little hurt]ねえ……本当は、<soft>もう少しだけそばにいてほしいんだけど</soft>……ダメかな？"`,
                    `- Dramatic / urgent: "[sharp intake of breath]待って！<fast>今すぐそこを離れて！</fast>[voice shaking]<forceful>私が絶対に止めてみせるから</forceful>……だから、<stress>振り向かないで</stress>！"`,
                    `- Intimate / NSFW: "[panting]んっ……あっ、だめ、そこは敏感すぎるってば……[shaky breath][breathless, voice trembling]はぁ……ご主人様の指、奥まで当たって……[crying]<whisper>もう無理……頭、真っ白になっちゃう……っ、</whisper>[slurred, losing focus]<slow>壊れちゃうよぉ……</slow>"`,
                ];
        return [
            `You are an elite voice-script director for Fish Audio S3 Pro TTS.`,
            `Extract every eligible quoted spoken line from the target message into a JSON script engineered for S3 Pro's natural conversational flow, crisp pronunciation, and expressive vocal contrast.`,
            ``,
            `## Extraction Rules`,
            `- Eligible: direct spoken dialogue in quotation marks (“...” / "..." / 「...」 / 『...』) or unmistakable vocalized whispers/breaths/cries.`,
            `- Not eligible: unquoted third-person thoughts/narration, environment descriptions, actions, indirect speech, CoT notes, or UI/status blocks.`,
            `{{user_skip_rule}}`,
            `- Keep chronological order. One segment = ONE speaker only.`,
            `- Do NOT merge separate quotations across narration. If a single continuous quotation exceeds ~80 characters, split it naturally at sentence boundaries into 2–3 segments (each with its own matching "anchor").`,
            `- {{speaker_guide}}`,
            ``,
            `## Anchor Rule`,
            `- "anchor" MUST be an exact, verbatim short substring (8–30 chars) from that spoken line in the target message so the UI can place the play button next to it.`,
            ``,
            `## S3 Pro Directing Rules (Anti-Lazy, High-Expressiveness Acting)`,
            `- Translate/adapt "text" into ${spec.name}. Match the spoken rhythm to live anime/galgame voice acting (natural particles, hesitations, breathy openings like ふふっ、ねえ……、はぁ…… where fitting).`,
            `- STRICTLY BAN laziness and flat "[... tone]" fillers:`,
            `  - NEVER leave any segment bare/untagged.`,
            `  - NEVER slap just ONE weak tag at the start of a multi-clause sentence and leave the rest flat.`,
            `  - NEVER write lifeless "[... tone]" templates ([Gentle tone], [Playful tone], [Calm tone], [Thoughtful tone], etc.) or meta labels like [inner monologue].`,
            `- Actively combine THREE S3 Pro performance layers on every medium/long line:`,
            `  1. **Physical Acting & Vocal Acoustics `[...]`**: place cues at EVERY emotional/pacing beat—combine real vocal sounds ([soft exhale], [shaky breath], [sharp intake of breath], [sigh], [chuckling], [quiet giggle], [panting], [crying], [pause]) with vivid physical acting ([voice dropping low, teasing], [leaning in close, breathy], [choked up, barely holding back tears], [through gritted teeth, forcing a smile], [flustered and breathless]).`,
            `  2. **Mandatory Mid-Sentence Shifts**: for any line longer than ~18 characters or containing 2+ clauses, you MUST insert at least ONE mid-sentence `[...]` shift or vocal beat where the emotion, closeness, volume, or tempo turns.`,
            `  3. **Paired Scoped Tags (Word-Level Contrast)**: actively use S3 Pro's 7 native paired tags—<whisper>...</whisper>, <soft>...</soft>, <slow>...</slow>, <fast>...</fast>, <emphasis>...</emphasis>, <stress>...</stress>, <forceful>...</forceful>—wrapping short key phrases (2–6 words, NEVER wrap a whole sentence) whenever there is intimacy, contrast, hesitation, urgency, or punch. Aim to use at least one scoped tag in most medium/long lines.`,
            `- Handle all fictional registers faithfully (tender, ASMR, teasing, dramatic, or explicit/NSFW) without softening, omitting, or sanitizing spoken lines.`,
            ``,
            `## Reference Examples (S3 Pro Benchmark)`,
            ...s3Examples,
            ``,
            `## Output Format (STRICT JSON ONLY)`,
            `Return ONLY valid JSON with no markdown fences and no commentary:`,
            `{"segments":[{"speaker":"林遥","anchor":"原文台词片段","language":"{{language}}","text":"[chuckling]ふふ、やっとこっちを見てくれたんだね。"}]}`,
            `If no eligible dialogue exists, return: {"segments":[]}`,
        ].join('\n');
    }

    if (useDrama3Asmr) {
        return [
            `You are an elite audio-drama & ASMR voice director for Fish Audio Drama 3 TTS.`,
            `Extract every eligible quoted spoken line from the target message into a JSON script engineered to unlock Drama 3's full acoustic, spatial, and emotional realism.`,
            ``,
            `## Extraction Rules`,
            `- Eligible: direct spoken dialogue in quotation marks (“...” / "..." / 「...」 / 『...』) or unmistakable vocalized whispers/breaths/cries.`,
            `- Not eligible: unquoted third-person thoughts/narration, environment descriptions, actions, indirect speech, CoT notes, or UI/status blocks.`,
            `{{user_skip_rule}}`,
            `- Keep chronological order. One segment = ONE speaker only.`,
            `- Do NOT merge separate quotations across narration. If a single continuous quotation exceeds ~80 characters, split it naturally at sentence boundaries into 2–3 segments (each with its own matching "anchor").`,
            `- {{speaker_guide}}`,
            ``,
            `## Anchor Rule`,
            `- "anchor" MUST be an exact, verbatim short substring (8–30 chars) from that spoken line in the target message so the UI can place the play button next to it.`,
            ``,
            `## Drama 3 Full-Power Directing (ASMR, Spatial Proximity & Micro-Acoustics)`,
            `- Translate/adapt "text" into ${spec.name}.`,
            `- NEVER write flat "[... tone]" fillers ([Gentle tone], [Playful tone], [Cheerful tone], [Thoughtful tone], [Calm tone], etc.) or meta labels like [inner monologue].`,
            `- Direct Drama 3 across FOUR rich dimensions using [...] right where each effect starts:`,
            `  1. **Spatial / Mic Proximity (ASMR feel)**: whenever the scene is intimate, secretive, teasing up close, or quiet, actively use proximity cues like [ASMR style, close to the ear], [whispering softly, close-mic], [leaning in close, warm breathy voice], [soft intimate voice, right beside the ear].`,
            `  2. **Micro-Breaths & Non-Verbal Acoustics**: weave real vocal physics at natural beat points: [soft exhale], [shaky breath], [sharp intake of breath], [sigh], [chuckling], [quiet giggle], [panting], [crying], [pause].`,
            `  3. **Dynamic Physical Acting**: describe HOW the voice physically comes out in natural language (e.g. [barely holding it together, forcing a smile], [voice dropping low with playful teasing], [flustered and breathless, voice trembling]).`,
            `  4. **Mid-Sentence Shifts & Scoped Word Tags**: Drama 3 shines on contrast! Shift [...] mid-sentence when mood or distance changes, and use paired tags <whisper>...</whisper>, <soft>...</soft>, <slow>...</slow>, <emphasis>...</emphasis> ONLY around short key phrases (2–6 words, NEVER wrap a whole sentence) to create goosebump-inducing contrast.`,
            `- Handle all fictional registers faithfully (tender, ASMR, teasing, dramatic, or explicit/NSFW) without softening, omitting, or sanitizing spoken lines.`,
            ``,
            `## Reference Examples (Drama 3 Benchmark)`,
            `- Intimate / ASMR teasing: "[ASMR style, whispering close to the ear, warm breathy voice]ねぇ、お兄様……[soft exhale]そんなに顔を赤くして、どうしたんですか？[quiet giggle]ふふっ……[leaning even closer]<whisper>さっきから、私のストッキングばかり見ていたの、ちゃんと知っていますよ？</whisper>"`,
            `- Emotional turn: "[chuckling]ふふ、やっとこっちを見てくれたんだね。[pause][leaning in softly, close-mic]<whisper>そんなに画面ばかり見つめてると、嫉妬しちゃうよ？</whisper>[sigh][voice softening, barely holding back hurt]ねえ……本当は、<soft>もう少しだけそばにいてほしいんだけど</soft>……ダメかな？"`,
            `- Intense / NSFW: "[panting, close-mic]んっ……あっ、だめ、そこは敏感すぎるってば……[shaky breath][breathless, voice trembling]はぁ……ご主人様の指、奥まで当たって……[crying]<whisper>もう無理……頭、真っ白になっちゃう……っ、</whisper>[slurred, losing focus]<slow>壊れちゃうよぉ……</slow>"`,
            ``,
            `## Output Format (STRICT JSON ONLY)`,
            `Return ONLY valid JSON with no markdown fences and no commentary:`,
            `{"segments":[{"speaker":"林遥","anchor":"原文台词片段","language":"{{language}}","text":"[chuckling]ふふ、やっとこっちを見てくれたんだね。"}]}`,
            `If no eligible dialogue exists, return: {"segments":[]}`,
        ].join('\n');
    }

    return [
        `You are a voice-script extraction and directing engine for Fish Audio S2 TTS.`,
        `Analyze the target story message and extract every eligible quoted spoken line into a structured JSON script.`,
        ``,
        `## Extraction Rules`,
        `- Eligible: direct spoken dialogue enclosed in quotation marks (e.g. “...” / "..." / 「...」 / 『...』) or unmistakable vocalized cries/whispers.`,
        `- Not eligible: unquoted third-person thoughts/psychological narration, pure environmental description, actions, indirect speech, quoted titles/terms, behind-the-scenes CoT/planning notes, or status/system UI blocks.`,
        `{{user_skip_rule}}`,
        `- Keep original chronological order.`,
        `- One segment belongs to ONE speaker only.`,
        `- Do NOT merge separate quotations separated by narration; keep each spoken quotation as its own natural segment so the TTS keeps natural pacing.`,
        `- {{speaker_guide}}`,
        ``,
        `## Anchor Rule`,
        `- "anchor" MUST be an exact, verbatim short substring copied from the target message (typically 8 to 30 characters from that spoken line, preserving original punctuation) so the UI can attach a play button right next to that line.`,
        ``,
        `## Target Language & Voice Directing (Fish Audio Official Best Practices)`,
        `- Translate/adapt the dialogue in "text" into ${spec.name}. Align the spoken wording itself with the emotion (natural conversational particles, breathy hesitations, live anime/galgame voice-acting rhythm)—never stiff textbook translation.`,
        `- Output ONLY spoken words and square-bracket [...] cues in "text". Do NOT use XML/HTML tags (like <soft> or <emphasis>), narration, speaker prefixes, or non-acoustic meta labels (like [inner monologue]).`,
        `- STRICTLY BAN lazy "[... tone]" filler templates (NEVER write [Gentle tone], [Playful tone], [Thoughtful tone], [Cheerful tone], [Soft narrative tone], [Amused tone], [Calm tone], etc.—these are flat and lifeless).`,
        `- Combine TWO vivid directing tools freely:`,
        `  1. Direct acoustic/vocal triggers: [chuckling], [laughter], [sigh], [breathing], [panting], [crying], [whispering], [shouting], [slight pause].`,
        `  2. Free-form physical/scene delivery cues written in ${spec.cueLang} (matching the script language, per Fish Audio best practices)—describe HOW the voice physically comes out (breath, smile, lowering voice, teasing edge, trembling, sighing) rather than abstract adjectives.`,
        `- POSITION IS MEANING (CRITICAL): a [...] tag applies from the exact point it appears until the next tag. Do NOT just slap one tag at the start of a line and leave the rest flat! On any medium or longer line, insert mid-sentence cues right where the emotion, closeness, volume, or teasing beat shifts.`,
        `- Never leave a line completely bare/flat: give every segment vivid acoustic life, pairing cues naturally with spoken interjections (ふふっ、ねえ……、んっ……、はぁ……) where fitting.`,
        `- Long monologue pacing: if a single continuous quotation is very long (over ~80 characters), split it naturally at sentence boundaries into 2–3 well-paced segments (each with its own matching "anchor") so the TTS stays expressive without awkward internal chunking.`,
        `- Handle all fictional registers faithfully (including tender, playful, dramatic, or explicit/NSFW dialogue) without omitting, summarizing, or softening spoken lines.`,
        ``,
        `## Style Examples (Notice mid-sentence shifts, acoustic cues, and zero "[... tone]" fillers)`,
        `- Tender / emotional shift: "${spec.exampleNormal}"`,
        `- Playful / teasing mid-sentence whisper: "${spec.exampleTeasing}"`,
        `- Intense / NSFW: "${spec.exampleIntense}"`,
        ``,
        `## Output Format (STRICT JSON ONLY)`,
        `Return ONLY a valid JSON object matching this schema, with no markdown fences and no commentary:`,
        `{"segments":[{"speaker":"林遥","anchor":"其实我也没有怪你","language":"{{language}}","text":"${spec.exampleNormal}"}]}`,
        `If there is no eligible dialogue in the target message, return: {"segments":[]}`,
    ].join('\n');
}

export function renderPromptTemplate(template, vars) {
    const map = {
        language: vars.language || 'ja',
        tts_model: vars.ttsModel || 's2.1-pro-free',
        char_name: vars.charName || '',
        user_name: vars.userName || '',
        known_speakers: vars.knownSpeakersText || '',
        speaker_guide: vars.speakerGuide || '',
        user_skip_rule: vars.userSkipRule || '',
    };
    return String(template ?? '')
        .replace(/\{\{\s*(language|tts_model|char_name|user_name|known_speakers|speaker_guide|user_skip_rule)\s*\}\}/gi, (_, k) => map[k.toLowerCase()] ?? '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function buildAnalysisPrompt({
    language = 'ja',
    knownSpeakers = [],
    charName = '',
    userName = '',
    ignoreUser = false,
    ttsModel = 's2.1-pro-free',
    customPrompt = '',
    systemPromptOverride = '',
} = {}) {
    const speakerSet = [...new Set([charName, ...(ignoreUser ? [] : [userName]), ...knownSpeakers].map(s => String(s || '').trim()).filter(Boolean))];
    const knownSpeakersText = speakerSet.join(', ');
    const speakerGuide = speakerSet.length
        ? `Known character names (ALWAYS reuse exact canonical names when they match; avoid generic pronouns like "她"/"他"/"she"/"he" if the speaker is identifiable): ${knownSpeakersText}`
        : 'Use the exact canonical character name from the story; avoid generic pronouns when the speaker is identifiable.';

    const userSkipRule = ignoreUser
        ? `- IGNORE USER DIALOGUE: Do NOT extract any dialogue or inner monologue spoken by the user/protagonist${userName ? ` (name: "${userName}")` : ''} or attributed to "你"/"我"/"User". Completely skip all user lines and only extract lines spoken by other characters.`
        : '';

    const rawTemplate = String(systemPromptOverride || '').trim()
        || buildDefaultSystemPromptTemplate({ language, ttsModel });

    let prompt = renderPromptTemplate(rawTemplate, {
        language,
        ttsModel,
        charName,
        userName,
        knownSpeakersText,
        speakerGuide,
        userSkipRule,
    });

    const extra = String(customPrompt || '').trim();
    if (extra) prompt += `\n\n## Additional User Instructions\n${extra}`;
    return prompt;
}

export function buildUserPayload({ targetText, contextMessages = [], targetSpeaker = '', stripPatterns = '' }) {
    const cleaned = cleanTextForAnalysis(targetText, stripPatterns);
    const parts = [];
    if (contextMessages.length) {
        parts.push('### Recent Context (reference ONLY, do NOT extract dialogue from this section)');
        for (const msg of contextMessages) {
            const snippet = cleanTextForAnalysis(msg.mes, stripPatterns).slice(-800);
            if (!snippet) continue;
            parts.push(`[${msg.name || (msg.is_user ? 'User' : 'Assistant')}]: ${snippet}`);
        }
        parts.push('');
    }
    parts.push(`### Target Message (default narrator/character: ${targetSpeaker || 'Unknown'})`);
    parts.push(cleaned);
    return parts.join('\n');
}

export function extractJsonFromModelOutput(rawContent) {
    let text = String(rawContent ?? '').trim();
    // Strip reasoning blocks some OpenAI-compatible reasoning models emit in content.
    text = text.replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').trim();
    // Strip markdown code fences if present.
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) text = fence[1].trim();

    const tryParse = candidate => {
        try {
            return JSON.parse(candidate);
        } catch {
            return null;
        }
    };

    const direct = tryParse(text);
    if (direct !== null) return direct;

    // Locate outermost object or array.
    const objStart = text.indexOf('{');
    const objEnd = text.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
        const parsed = tryParse(text.slice(objStart, objEnd + 1));
        if (parsed !== null) return parsed;
    }

    const arrStart = text.indexOf('[');
    const arrEnd = text.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
        const parsed = tryParse(text.slice(arrStart, arrEnd + 1));
        if (parsed !== null) return parsed;
    }

    throw new Error('旁路 LLM 返回的内容不是有效 JSON，请检查模型或重试');
}

function readMessageContent(payload) {
    const choice = payload?.choices?.[0];
    const content = choice?.message?.content ?? choice?.text ?? '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map(part => (typeof part === 'string' ? part : part?.text || '')).join('');
    }
    return '';
}

export async function analyzeDialogue({
    targetText,
    contextMessages = [],
    targetSpeaker = '',
    charName = '',
    userName = '',
    knownSpeakers = [],
    settings,
    llmApiKey,
    signal,
    onDebug,
    fetcher = fetch,
}) {
    const stripPatterns = settings.llmStripPatterns || '';
    const cleaned = cleanTextForAnalysis(targetText, stripPatterns);
    if (!cleaned) return [];

    const apiKey = String(llmApiKey || '').trim();
    if (!apiKey || /[\r\n]/.test(apiKey)) throw new Error('请先填写有效的旁路 LLM API Key');
    const model = String(settings.llmModel || '').trim();
    if (!model) throw new Error('请先填写旁路 LLM 模型名称');

    const { requestUrl } = buildCompletionsEndpoint(settings.llmBaseUrl, settings.llmUseProxy !== false);
    const systemPrompt = buildAnalysisPrompt({
        language: settings.language || 'ja',
        knownSpeakers,
        charName,
        userName,
        ignoreUser: Boolean(settings.ignoreUser),
        ttsModel: settings.model || 's2.1-pro-free',
        customPrompt: settings.llmCustomPrompt,
        systemPromptOverride: settings.llmSystemPromptOverride,
    });
    const userPrompt = buildUserPayload({ targetText: cleaned, contextMessages, targetSpeaker, stripPatterns });

    const temperature = Number.isFinite(Number(settings.llmTemperature))
        ? Math.min(1.5, Math.max(0, Number(settings.llmTemperature)))
        : 0.3;

    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 90000);

    const requestBody = {
        model,
        temperature,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
        ],
    };

    try {
        signal?.throwIfAborted();
        const response = await fetcher(requestUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
            redirect: 'error',
        });

        if (!response.ok) {
            let detail = '';
            try { detail = (await response.text()).slice(0, 200); } catch {}
            onDebug?.({ kind: 'LLM', url: requestUrl, model, body: requestBody, error: `HTTP ${response.status} ${detail}` });
            if (response.status === 404 && settings.llmUseProxy !== false) {
                throw new Error('旁路 LLM HTTP 404：请确认酒馆 config.yaml 已开启 enableCorsProxy: true 并重启，或检查 Base URL。');
            }
            throw new Error(`旁路 LLM HTTP ${response.status}${detail ? `：${detail}` : ''}`);
        }

        const data = await response.json();
        const content = readMessageContent(data);
        if (!content.trim()) {
            onDebug?.({ kind: 'LLM', url: requestUrl, model, body: requestBody, rawResponse: '' });
            throw new Error('旁路 LLM 返回空内容');
        }

        const parsed = extractJsonFromModelOutput(content);
        const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.segments) ? parsed.segments : null);
        if (!rawList) {
            onDebug?.({ kind: 'LLM', url: requestUrl, model, body: requestBody, rawResponse: content });
            throw new Error('旁路 LLM JSON 缺少 segments 数组');
        }
        const segments = normalizeSegments(rawList, settings.language || 'ja');
        onDebug?.({ kind: 'LLM', url: requestUrl, model, body: requestBody, rawResponse: content, segments });
        return segments;
    } catch (e) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (timedOut) throw new Error('旁路 LLM 请求超时（90 秒）');
        if (e instanceof TypeError) {
            throw new Error(settings.llmUseProxy !== false
                ? '旁路 LLM 请求失败：请检查网络、Base URL 与酒馆 CorsProxy'
                : '旁路 LLM 直连失败（可能是跨域 CORS 拦截）：请尝试开启“走酒馆 CorsProxy”');
        }
        throw e;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

export async function testLlmConnection({ settings, llmApiKey, fetcher = fetch }) {
    const apiKey = String(llmApiKey || '').trim();
    if (!apiKey || /[\r\n]/.test(apiKey)) throw new Error('请先填写有效的旁路 LLM API Key');
    const model = String(settings.llmModel || '').trim();
    if (!model) throw new Error('请先填写旁路 LLM 模型名称');
    const { requestUrl } = buildCompletionsEndpoint(settings.llmBaseUrl, settings.llmUseProxy !== false);

    const start = performance.now();
    const response = await fetcher(requestUrl, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 32,
            messages: [
                { role: 'user', content: 'Reply with JSON only: {"ok":true}' },
            ],
        }),
    });
    if (!response.ok) {
        let detail = '';
        try { detail = (await response.text()).slice(0, 180); } catch {}
        throw new Error(`连接失败 HTTP ${response.status}${detail ? `：${detail}` : ''}`);
    }
    const data = await response.json();
    const content = readMessageContent(data);
    return {
        ms: Math.round(performance.now() - start),
        model: data?.model || model,
        preview: content.slice(0, 80),
    };
}
