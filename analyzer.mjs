import { cleanTextForAnalysis, normalizeSegments } from './core.mjs';

const LANGUAGE_SPEC = Object.freeze({
    ja: {
        name: 'natural, colloquial anime/galgame spoken Japanese (write tricky or rare character names in hiragana/katakana; keep natural conversational openers like ふふ、ねえ……、はぁ…… where fitting)',
        exampleNormal: '[chuckling]ふふ、やっとこっちを見てくれたんだね。[slight pause][whispering]そんなに画面ばかり見つめてると、嫉妬しちゃうよ？[sigh][A restrained and hurt tone]ねえ……本当は、もう少しだけそばにいてほしいんだけど……ダメかな？',
        exampleIntense: '[panting]んっ……あっ、だめ、そこは敏感すぎるってば……[slight pause][Trembling voice]はぁ……ご主人様の指、奥まで当たって……[crying][whispering]もう無理……頭、真っ白になっちゃう……っ、[Slurred speech]壊れちゃうよぉ……',
    },
    zh: {
        name: 'natural, colloquial spoken Mandarin Chinese',
        exampleNormal: '[chuckling]哼，忙了这么久，终于肯抬头看我一眼啦？[slight pause][whispering]靠过来一点嘛……[sigh][A restrained and hurt tone]其实我也没有怪你，只是……不想你一直把我晾在旁边而已。',
        exampleIntense: '[panting]唔……啊、不行……别碰那里，太敏感了……[slight pause][Trembling voice]哈啊……主人的手……好烫……[crying][whispering]不要再欺负我了……[Slurred speech]真的要受不了了……',
    },
    en: {
        name: 'natural, colloquial spoken English',
        exampleNormal: '[chuckling]Heh, you finally looked over at me. [slight pause][whispering]If you keep staring at that screen, I\'m going to get jealous, you know? [sigh][A restrained and hurt tone]Hey... I really just wanted you to stay by my side a little longer... is that too much to ask?',
        exampleIntense: '[panting]Nnh... ah, no, that spot is way too sensitive... [slight pause][Trembling voice]Haa... your fingers are reaching so deep... [crying][whispering]I can\'t take it anymore... [Slurred speech]my mind is going completely blank...',
    },
});

export function isDrama3Engine(model = '') {
    return /drama[-_ ]?3|s3[-_ ]?drama/i.test(String(model || '').trim());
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

export function buildAnalysisPrompt({ language = 'ja', knownSpeakers = [], charName = '', userName = '', ignoreUser = false, ttsModel = 's2.1-pro-free', customPrompt = '' } = {}) {
    const spec = LANGUAGE_SPEC[language] || LANGUAGE_SPEC.ja;
    const drama3 = isDrama3Engine(ttsModel);
    const speakerSet = [...new Set([charName, ...(ignoreUser ? [] : [userName]), ...knownSpeakers].map(s => String(s || '').trim()).filter(Boolean))];
    const speakerGuide = speakerSet.length
        ? `Known character names (ALWAYS reuse exact canonical names when they match; avoid generic pronouns like "她"/"他"/"she"/"he" if the speaker is identifiable): ${speakerSet.join(', ')}`
        : 'Use the exact canonical character name from the story; avoid generic pronouns when the speaker is identifiable.';

    const userSkipRule = ignoreUser
        ? `- IGNORE USER DIALOGUE: Do NOT extract any dialogue or inner monologue spoken by the user/protagonist${userName ? ` (name: "${userName}")` : ''} or attributed to "你"/"我"/"User". Completely skip all user lines and only extract lines spoken by other characters.`
        : '';

    const directionRules = [
        `## Target Language & Voice Directing (High-Expressiveness, Open-Ended)`,
        `- Translate/adapt the dialogue in "text" into ${spec.name}. Read the scene context deeply and direct every line like a top-tier anime/galgame voice director—authentic breath, natural cadence, subtle emotional progression, never stiff literal translation.`,
        `- Output ONLY spoken words and English square-bracket [...] acoustic/acting tags in "text". Do NOT use XML/HTML tags (like <soft> or <emphasis>), narration, speaker prefixes, or non-acoustic meta labels (like [inner monologue]).`,
        `- You have TWO open-ended directing tools—combine them freely based on your understanding of the character and subtext:`,
        `  1. Acoustic sound/delivery triggers (e.g. [chuckling], [laughter], [sigh], [breathing], [panting], [crying], [whispering], [shouting], [slight pause]) to create real breath, vocal texture, and emotional beat turns.`,
        `  2. Free-form concise acting directions (2–6 vivid English words you craft yourself for the exact mood, vocal warmth, tension, or smile—you are NOT restricted to any fixed list).`,
        `- Never leave a line completely bare/flat: give every segment a fitting opening vocal direction or acoustic cue, and add natural mid-line cues/shifts whenever the emotion, warmth, or intimacy evolves.`,
        `- Pair acoustic cues organically with natural spoken openers/interjections when fitting (e.g. [chuckling]ふふ、..., [sigh][A restrained and hurt tone]ねえ……, [panting]んっ……).`,
        `- Long monologue pacing: if a single continuous quotation is very long (over ~80 characters), you may split it naturally at sentence boundaries into 2–3 well-paced segments (each with its own matching "anchor") so the TTS stays expressive without awkward internal chunking.`,
        `- Handle all fictional registers faithfully (including tender, playful, dramatic, or explicit/NSFW dialogue) without omitting, summarizing, or softening spoken lines.`,
    ];

    const extra = String(customPrompt || '').trim();
    return [
        `You are a voice-script extraction and directing engine for Fish Audio (${drama3 ? 'Drama 3' : 'S2'}) TTS.`,
        `Analyze the target story message and extract every eligible quoted spoken line into a structured JSON script.`,
        ``,
        `## Extraction Rules`,
        `- Eligible: direct spoken dialogue enclosed in quotation marks (e.g. “...” / "..." / 「...」 / 『...』) or unmistakable vocalized cries/whispers.`,
        `- Not eligible: unquoted third-person thoughts/psychological narration, pure environmental description, actions, indirect speech, quoted titles/terms, behind-the-scenes CoT/planning notes, or status/system UI blocks.`,
        userSkipRule,
        `- Keep original chronological order.`,
        `- One segment belongs to ONE speaker only.`,
        `- Do NOT merge separate quotations separated by narration; keep each spoken quotation as its own natural segment so the TTS keeps natural pacing.`,
        `- ${speakerGuide}`,
        ``,
        `## Anchor Rule`,
        `- "anchor" MUST be an exact, verbatim short substring copied from the target message (typically 8 to 30 characters from that spoken line, preserving original punctuation) so the UI can attach a play button right next to that line.`,
        ``,
        ...directionRules,
        extra ? `\n## Additional User Instructions\n${extra}` : '',
        ``,
        `## Style Examples`,
        `- Emotional shift example: "${spec.exampleNormal}"`,
        `- Intense / NSFW example: "${spec.exampleIntense}"`,
        ``,
        `## Output Format (STRICT JSON ONLY)`,
        `Return ONLY a valid JSON object matching this schema, with no markdown fences and no commentary:`,
        `{"segments":[{"speaker":"林遥","anchor":"其实我也没有怪你","language":"${language}","text":"${spec.exampleNormal}"}]}`,
        `If there is no eligible dialogue in the target message, return: {"segments":[]}`,
    ].filter(Boolean).join('\n');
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
