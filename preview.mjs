export function defaultVoicePreview(settings) {
    if (!settings.defaultVoice?.trim()) throw new Error('请先填写默认音色 ID');
    const samples = {
        zh: '你好，这是默认音色试听。',
        en: 'Hello, this is a preview of the default voice.',
        ja: 'こんにちは。これはデフォルト音声の試聴です。',
    };
    const lang = samples[settings.language] ? settings.language : 'ja';
    return {
        text: samples[lang],
        speaker: '',
        language: lang,
        voice: settings.defaultVoice.trim(),
        model: settings.model,
        baseUrl: settings.baseUrl,
        useProxy: settings.ttsUseProxy !== false,
        format: settings.ttsFormat || 'mp3',
        mp3Bitrate: settings.ttsBitrate || 192,
        latency: settings.ttsLatency || 'balanced',
        normalize: Boolean(settings.ttsNormalize),
        advancedOverride: Boolean(settings.ttsAdvancedOverride),
        chunkLength: settings.ttsChunkLength,
        speed: settings.ttsSpeed,
        temperature: settings.ttsTemperature,
        topP: settings.ttsTopP,
        preview: true,
    };
}
