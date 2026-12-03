export const DEFAULTS = Object.freeze({
    enabled: true,

    // Fish Audio TTS (aligned 1:1 with official Fish Audio console defaults)
    baseUrl: 'https://api.fish.audio',
    model: 's2.1-pro-free',
    ttsUseProxy: true,
    ttsFormat: 'mp3',
    ttsBitrate: 192,
    ttsLatency: 'balanced',
    ttsNormalize: false,
    ttsAdvancedOverride: false,
    ttsSpeed: 1.0,
    ttsChunkLength: 200,
    ttsTemperature: 0.7,
    ttsTopP: 0.7,
    defaultVoice: '',
    voices: {},
    voiceFavorites: [],
    voiceMetaCache: {},
    blockEnabled: false,
    blockedNames: '',

    // Sidecar LLM (Independent OpenAI-compatible API)
    llmBaseUrl: 'https://api.openai.com/v1',
    llmModel: 'gpt-4o-mini',
    llmUseProxy: true,
    llmTemperature: 0.3,
    llmContextCount: 2,
    llmCustomPrompt: '',
    llmSystemPromptOverride: '',
    llmStripPatterns: '',

    // Workflow & behavior
    language: 'ja',
    ignoreUser: true,
    autoAnalyze: true,
    autoSynthesize: false,
    fallback: false,
});

export const SUGGESTED_ENGINES = Object.freeze([
    's2.1-pro-free',
    's2.1-pro',
    's2-pro',
    's1',
    'drama-3',
    'drama-3-preview',
    's3-drama',
]);

export const SUPPORTED_LANGUAGES = Object.freeze({
    ja: '日语 (ja)',
    zh: '中文 (zh)',
    en: '英语 (en)',
});

export function stripExcluded(text) {
    const mask = value => value.replace(/[^\r\n]/g, ' ');
    return String(text ?? '')
        .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, mask)
        .replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, mask)
        .replace(/<(script|style|pre|code|iframe|html)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, mask);
}

export function cleanTextForAnalysis(text, customStripPatterns = '') {
    let out = String(text ?? '')
        // Strip standard and custom thinking/reasoning tags (e.g. <think>, <acg_think>, <thinking>, <reasoning>).
        .replace(/<([a-z0-9_-]*(?:think|thinking|reasoning)[a-z0-9_-]*)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        // Strip fenced code blocks.
        .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '')
        // Strip inline image generation blocks such as image###{...}###.
        .replace(/image###[\s\S]*?###/gi, '')
        // Strip HTML comments (e.g. <!-- SDC-start ... -->).
        .replace(/<!--[\s\S]*?-->/g, '')
        // Strip non-dialogue HTML blocks and legacy Talk-Emo tags.
        .replace(/<(script|style|iframe|details)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        .replace(/<talk-emo\s*>[\s\S]*?<\/talk-emo\s*>/gi, '');

    if (customStripPatterns) {
        for (const rawLine of String(customStripPatterns).split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            try {
                const m = /^\/([\s\S]+)\/([gimsuy]*)$/.exec(line);
                const rx = m ? new RegExp(m[1], m[2].includes('g') ? m[2] : m[2] + 'g') : new RegExp(line, 'g');
                out = out.replace(rx, '');
            } catch {
                // Ignore invalid user regex lines safely.
            }
        }
    }

    return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function isBlocked(speaker, settings, userName = '') {
    const cleanSpeaker = String(speaker || '').trim();
    if (!cleanSpeaker) return false;
    if (settings.ignoreUser) {
        const userAliases = new Set(['user', '用户', '主角', '你', '我']);
        const cleanUser = String(userName || '').trim();
        if (cleanUser) userAliases.add(cleanUser.toLowerCase());
        if (userAliases.has(cleanSpeaker.toLowerCase())) return true;
    }
    if (!settings.blockEnabled) return false;
    const names = String(settings.blockedNames || '')
        .split(/[\n,，]/)
        .map(x => x.trim())
        .filter(Boolean);
    return names.includes(cleanSpeaker);
}

export function quotes(text) {
    const out = [];
    const pattern = /"((?:\\.|[^"\\])*)"|“([^”]*)”|「([^」]*)」|『([^』]*)』/g;
    for (const m of String(text ?? '').matchAll(pattern)) {
        const raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
        const value = raw.replace(/\\(["\\])/g, '$1').trim();
        if (value) out.push({ text: value, raw: m[0] });
    }
    return out;
}

// Legacy <Talk-Emo> parser kept for backwards compatibility with older chat messages.
export function legacyTalkEmoBlocks(text) {
    const source = stripExcluded(text);
    const result = [];
    for (const m of source.matchAll(/<talk-emo\s*>([\s\S]*?)<\/talk-emo\s*>/gi)) {
        const parts = /^\s*([^|<>\r\n]+)\|(orig|zh|en|ja)\|([\s\S]*)$/.exec(m[1]);
        const body = parts?.[3]?.trim() || '';
        const values = quotes(body);
        const valid = Boolean(
            parts
            && /^(?:"(?:\\.|[^"\\])*"|“[^”]*”)$/.test(body)
            && values.length === 1
            && !/<\/?talk-emo\b/i.test(body),
        );
        if (valid) {
            result.push({
                block: result.length,
                speaker: parts[1].trim(),
                language: parts[2] === 'orig' ? 'zh' : parts[2],
                text: values[0].text,
                anchor: '',
                raw: m[0],
                protocol: 'talk-emo',
                valid: true,
            });
        }
    }
    return result;
}

export function normalizeSegments(rawSegments, defaultLanguage = 'ja') {
    if (!Array.isArray(rawSegments)) return [];
    const out = [];
    for (const item of rawSegments) {
        if (!item || typeof item !== 'object') continue;
        const speaker = String(item.speaker ?? item.character ?? item.name ?? '').trim();
        const text = String(item.text ?? item.tts_text ?? item.dialogue ?? item.voice ?? '').trim();
        const anchor = String(item.anchor ?? item.source ?? item.quote ?? item.original ?? '').trim();
        const lang = String(item.language ?? item.lang ?? defaultLanguage).trim().toLowerCase();
        const language = ['zh', 'en', 'ja'].includes(lang) ? lang : defaultLanguage;
        if (!text) continue;
        if (Array.from(text).length > 2000) continue;
        out.push({
            block: out.length,
            speaker: speaker || '未知角色',
            language,
            text,
            anchor,
            protocol: 'sidecar',
            valid: true,
        });
        if (out.length >= 100) break;
    }
    return out;
}

export function storedDialogueFor(message) {
    if (!message) return null;
    const currentRev = quickDigest(message.mes);
    const byRev = message.extra?.fish_dialogue_by_rev;
    if (byRev && typeof byRev === 'object' && Object.hasOwn(byRev, currentRev)) {
        const hit = byRev[currentRev];
        if (hit?.version === 2) return hit;
    }
    const stored = message.extra?.fish_dialogue;
    if (stored?.version === 2 && (!stored.revision || stored.revision === currentRev)) {
        return stored;
    }
    return null;
}

export function dialogueRecords(message, settings, fallbackSpeaker = '') {
    if (!message) return [];
    const stored = storedDialogueFor(message);
    if (stored?.version === 2 && Array.isArray(stored.segments) && stored.segments.length > 0) {
        return stored.segments.map((s, idx) => ({
            ...s,
            block: idx,
            language: s.language || stored.language || settings.language || 'ja',
            protocol: 'sidecar',
            valid: Boolean(s.text?.trim()),
        })).filter(s => s.valid);
    }

    const text = String(message.mes ?? '');
    const legacy = legacyTalkEmoBlocks(text);
    if (legacy.length) return legacy;

    if (settings.fallback) {
        const source = stripExcluded(text);
        const speaker = message.name || fallbackSpeaker || '';
        const lang = settings.language || 'zh';
        return quotes(source).slice(0, 100).map((q, idx) => ({
            block: idx,
            speaker,
            language: lang,
            text: q.text,
            anchor: q.raw,
            protocol: 'plain',
            valid: true,
        }));
    }

    return [];
}

export function voiceFor(segment, settings) {
    const row = Object.hasOwn(settings.voices || {}, segment.speaker) ? settings.voices[segment.speaker] : null;
    return (typeof row === 'string' ? row : row?.[segment.language] || row?.default) || settings.defaultVoice;
}

export function quickDigest(text) {
    let a = 2166136261;
    let b = 5381;
    const str = String(text ?? '');
    for (let i = 0; i < str.length; i++) {
        const cp = str.charCodeAt(i);
        a = Math.imul(a ^ cp, 16777619);
        b = Math.imul(b, 33) ^ cp;
    }
    return `r-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${str.length}`;
}
