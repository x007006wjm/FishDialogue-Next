import { cleanTextForAnalysis, normalizeSegments } from './core.mjs';

const LANGUAGE_SPEC = Object.freeze({
    ja: {
        name: 'natural, colloquial spoken Japanese (like anime/galgame voice acting; write tricky or rare character names in hiragana/katakana)',
        s2Example: '[sigh]あなたを責めてるわけじゃないよ。ただ知りたいだけなの……[crying]どうして、さよならの一言さえ言ってくれなかったの？',
        drama3Example: '[barely holding back tears, voice trembling]あなたを責めてるわけじゃないよ。[sigh]<soft>ただ知りたいだけなの……</soft>[choked up, crying quietly]どうして、<whisper>さよならの一言さえ言ってくれなかったの？</whisper>',
    },
    zh: {
        name: 'natural, colloquial spoken Mandarin Chinese',
        s2Example: '[sigh]我没有怪你，我只是想知道，[crying]你为什么连告别都不肯说？',
        drama3Example: '[barely holding back tears, voice trembling]我没有怪你。[sigh]<soft>我只是想知道……</soft>[choked up, crying quietly]你为什么，<whisper>连告别都不肯说？</whisper>',
    },
    en: {
        name: 'natural, colloquial spoken English',
        s2Example: '[sigh]I don\'t blame you. I just want to know, [crying]why wouldn\'t you even say goodbye?',
        drama3Example: '[barely holding back tears, voice trembling]I don\'t blame you. [sigh]<soft>I just want to know...</soft> [choked up, crying quietly]why wouldn\'t you <whisper>even say goodbye?</whisper>',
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

    const directionRules = drama3
        ? [
            `## Target Language & Drama 3 Voice Direction (CRITICAL FOR EXPRESSIVENESS)`,
            `- Translate/adapt the dialogue in "text" into ${spec.name}. Preserve the character's persona and register, but make every line sound like live anime/galgame voice acting (natural breath, cadence, conversational particles) rather than stiff literal translation.`,
            `- Output ONLY the spoken words, square-bracket acting directions/sound cues, and paired word-level tags. No narration, no speaker prefix, no parenthetical stage directions.`,
            `- Write VIVID, PHYSICAL voice-acting directions inside [...] (how the voice actually sounds: breathiness, tension, speed, vocal weight, smiling/scoffing edge), NOT dry abstract dictionary adjectives.`,
            `  * BAD (flat, lifeless): [aloof, matter-of-fact], [composed, pointed], [suspicious, inner monologue], [cool, indifferent]`,
            `  * GOOD (alive, playable by TTS): [cool clipped voice, keeping a sharp edge], [dry quiet scoff, speaking with thinly veiled sarcasm], [voice softening unexpectedly, a gentle exhale], [low stern warning, leaning in slightly], [breathless and flustered, voice trembling]`,
            `- NEVER write meta/non-acoustic labels like "inner monologue", "narration", or plot summaries inside [...].`,
            `- Dynamic contrast makes Drama 3 shine: on medium or longer lines where the emotional beat shifts, insert a mid-sentence [...] shift or a natural vocal cue ([sigh], [chuckling], [laughs], [breathing], [panting], [crying]) right where the beat turns.`,
            `- Actively use paired word-level tags to create vocal dynamics and contrast when fitting: <whisper>...</whisper>, <soft>...</soft>, <emphasis>...</emphasis>, <slow>...</slow>, <fast>...</fast>, <forceful>...</forceful>. Always close every paired tag you open.`,
            `- Rely on natural punctuation (、。！？, . ! ?) for rhythm; avoid overusing ellipses (……).`,
            `- Handle all fictional registers faithfully (including intense, dramatic, or explicit/NSFW dialogue) without omitting, summarizing, or softening spoken lines.`,
        ]
        : [
            `## Target Language & Natural Pacing (FAS2 Sound Control)`,
            `- Translate/adapt the dialogue in "text" into ${spec.name}. If already in the target language, preserve its natural spoken flow.`,
            `- Output ONLY the spoken words and English square-bracket FAS2 tags in "text". No narration, no speaker prefix, no parenthetical stage directions.`,
            `- Prioritize natural sentence rhythm: rely on natural punctuation (、。！？, . ! ?) for pacing and avoid overusing ellipses (……).`,
            `- Do NOT use timing/speed tags ([slight pause], [long pause], [speaking fast], [speaking slowly]), as they disrupt natural Fish S2 prosody.`,
            `- Keep tags minimal and restrained: use at most 1-2 simple standard tags per segment ONLY when strongly supported by the scene, and NEVER stack multiple tags consecutively.`,
            `- Preferred standard tags: [breathing], [panting], [sigh], [sniffing], [laughter], [chuckling], [cough], [crying], [whispering], [shouting], [mumbling], [happy], [sad], [angry], [scared], [excited].`,
            `- NEVER write meta labels like "inner monologue" inside [...].`,
            `- Handle all fictional registers faithfully (including intense, dramatic, or explicit/NSFW dialogue) without omitting, summarizing, or softening spoken lines.`,
        ];

    const exampleText = drama3 ? spec.drama3Example : spec.s2Example;
    const extra = String(customPrompt || '').trim();
    return [
        `You are a voice-script extraction and directing engine for Fish Audio ${drama3 ? 'Drama 3' : 'S2'} TTS.`,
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
        `## Output Format (STRICT JSON ONLY)`,
        `Return ONLY a valid JSON object matching this schema, with no markdown fences and no commentary:`,
        `{"segments":[{"speaker":"林遥","anchor":"你为什么连告别都不肯说？","language":"${language}","text":"${exampleText}"}]}`,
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
