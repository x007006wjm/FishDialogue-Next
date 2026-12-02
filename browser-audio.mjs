export function ttsRequest(input, apiKey) {
    const base = new URL(input.baseUrl || 'https://api.fish.audio');
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
        throw Error('Fish Base URL 必须为不含账号、查询参数的 HTTP/HTTPS 地址');
    }
    base.pathname = base.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/';
    if (!apiKey?.trim() || /[\r\n]/.test(apiKey)) throw Error('请填写有效 Fish Audio API Key');
    if (!input.voice?.trim()) throw Error('请填写音色 ID');
    if (!input.text?.trim() || Array.from(input.text).length > 2000) throw Error('语音文本须为 1–2000 字符');
    const model = input.model?.trim() || 's2.1-pro-free';
    if (/[\r\n]/.test(model)) throw Error('语音模型名称无效');
    const targetUrl = new URL('v1/tts', base).href;
    const useProxy = input.useProxy !== false;
    const format = ['mp3', 'wav', 'opus'].includes(input.format) ? input.format : 'mp3';
    const mp3Bitrate = [64, 128, 192].includes(Number(input.mp3Bitrate)) ? Number(input.mp3Bitrate) : 192;
    const latency = input.latency === 'normal' ? 'normal' : 'balanced';
    const normalize = Boolean(input.normalize);
    const advancedOverride = Boolean(input.advancedOverride);
    const speed = Math.min(2.0, Math.max(0.5, Number(input.speed) || 1.0));
    const chunkLength = Math.min(300, Math.max(100, Math.round(Number(input.chunkLength) || 200)));
    const temperature = Math.min(1.0, Math.max(0.1, Number(input.temperature) || 0.7));
    const topP = Math.min(1.0, Math.max(0.1, Number(input.topP) || 0.7));

    // Align 1:1 with official Fish Audio web console payload:
    // keep body clean so Drama 3 / S2 uses Fish Audio's tuned server defaults unless explicitly overridden.
    const bodyObj = {
        text: input.text,
        reference_id: input.voice.trim(),
        format,
        latency,
        normalize,
    };
    if (format === 'mp3') bodyObj.mp3_bitrate = mp3Bitrate;
    if (Math.abs(speed - 1.0) > 0.001) {
        bodyObj.prosody = { speed, volume: 0 };
    }
    if (advancedOverride) {
        bodyObj.chunk_length = chunkLength;
        bodyObj.temperature = temperature;
        bodyObj.top_p = topP;
    }

    return {
        url: useProxy ? `/proxy/${targetUrl}` : targetUrl,
        baseUrl: base.href,
        model,
        format,
        mp3Bitrate,
        latency,
        normalize,
        advancedOverride,
        chunkLength,
        speed,
        temperature,
        topP,
        options: {
            method: 'POST',
            headers: {
                Authorization: 'Bearer ' + apiKey.trim(),
                model,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(bodyObj),
        },
    };
}

export async function audioKey(input) {
    const data = JSON.stringify([
        input.baseUrl,
        input.model,
        input.voice,
        input.language,
        input.speaker,
        input.text,
        input.format || 'mp3',
        input.mp3Bitrate || 192,
        input.latency || 'balanced',
        Boolean(input.normalize),
        Boolean(input.advancedOverride),
        input.speed ?? 1.0,
        input.advancedOverride ? (input.chunkLength ?? 200) : null,
        input.advancedOverride ? (input.temperature ?? 0.7) : null,
        input.advancedOverride ? (input.topP ?? 0.7) : null,
        input.link || null,
    ]);
    if (globalThis.crypto?.subtle) {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
        return [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, '0')).join('');
    }
    let a = 2166136261;
    let b = 5381;
    for (let i = 0; i < data.length; i++) {
        const cp = data.charCodeAt(i);
        a = Math.imul(a ^ cp, 16777619);
        b = Math.imul(b, 33) ^ cp;
    }
    return `fallback-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${data.length}`;
}

export class BrowserAudioStore {
    constructor(scope) {
        this.name = 'fish-dialogue-next-audio-' + scope;
    }
    open() {
        return this.ready ||= new Promise((resolve, reject) => {
            const r = indexedDB.open(this.name, 1);
            r.onupgradeneeded = () => {
                for (const name of ['meta', 'audio', 'settings']) r.result.createObjectStore(name);
            };
            r.onsuccess = () => {
                r.result.onversionchange = () => r.result.close();
                resolve(r.result);
            };
            r.onerror = () => {
                this.ready = null;
                reject(Error('浏览器音频库无法打开：' + r.error?.name));
            };
        });
    }
    async transaction(mode, fn, signal) {
        signal?.throwIfAborted();
        const db = await this.open();
        signal?.throwIfAborted();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(['meta', 'audio', 'settings'], mode);
            let value;
            const abort = () => { try { tx.abort(); } catch {} };
            signal?.addEventListener('abort', abort, { once: true });
            const done = () => signal?.removeEventListener('abort', abort);
            tx.oncomplete = () => { done(); resolve(value); };
            tx.onerror = () => {};
            tx.onabort = () => {
                done();
                reject(signal?.aborted
                    ? new DOMException('Aborted', 'AbortError')
                    : Error('音频库操作失败：' + (tx.error?.name || '事务取消')));
            };
            try { fn(tx, x => { value = x; }); } catch (e) { abort(); done(); reject(e); }
        });
    }
    read(id) {
        return this.transaction('readonly', (tx, set) => {
            tx.objectStore('audio').get(id).onsuccess = e => set(e.target.result);
        });
    }
    list() {
        return this.transaction('readonly', (tx, set) => {
            const all = tx.objectStore('meta').getAll();
            const limit = tx.objectStore('settings').get('limit');
            limit.onsuccess = () => set({
                entries: all.result.sort((a, b) => b.createdAt - a.createdAt),
                maxFiles: limit.result || 200,
                path: '当前浏览器 IndexedDB 音频库',
            });
        });
    }
    async write(input, blob, id, signal) {
        return this.mutate({ input, blob, id }, signal);
    }
    async setLimit(limit) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw Error('保留数量须为 1–10000 的整数');
        return this.mutate({ limit });
    }
    mutate({ input, blob, id, limit }, signal) {
        return this.transaction('readwrite', (tx, set) => {
            const meta = tx.objectStore('meta');
            const audio = tx.objectStore('audio');
            const settings = tx.objectStore('settings');
            if (limit !== undefined) settings.put(limit, 'limit');
            if (blob) {
                audio.put(blob, id);
                meta.put({
                    id,
                    speaker: input.speaker || '',
                    language: input.language,
                    link: input.link || null,
                    createdAt: Date.now(),
                    bytes: blob.size,
                }, id);
            }
            const all = meta.getAll();
            const cap = settings.get('limit');
            cap.onsuccess = () => {
                const entries = all.result.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
                const remove = entries.slice(0, Math.max(0, entries.length - (cap.result || 200)));
                for (const row of remove) {
                    meta.delete(row.id);
                    audio.delete(row.id);
                }
                set({ removed: remove.length });
            };
        }, signal);
    }
}

export function detectAudioType(bytes) {
    const text = (start, end) => String.fromCharCode(...bytes.slice(start, end));
    if (bytes.length >= 10 && text(0, 3) === 'ID3' && bytes[3] >= 2 && bytes[3] <= 4 && bytes.slice(6, 10).every(x => x < 128)) return 'audio/mpeg';
    if (bytes.length >= 4 && bytes[0] === 255 && (bytes[1] & 224) === 224 && (bytes[1] & 24) !== 8 && (bytes[1] & 6) !== 0 && (bytes[2] & 240) !== 0 && (bytes[2] & 240) !== 240 && (bytes[2] & 12) !== 12) return 'audio/mpeg';
    if (bytes.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'audio/wav';
    if (bytes.length >= 27 && text(0, 4) === 'OggS' && bytes[4] === 0) return 'audio/ogg';
    if (bytes.length >= 8 && text(0, 4) === 'fLaC') return 'audio/flac';
    return null;
}

export async function synthesizeBrowser(input, key, store, signal, update = () => {}, fetcher = fetch, onDebug = null) {
    const request = ttsRequest(input, key);
    const normalized = {
        ...input,
        baseUrl: request.baseUrl,
        model: request.model,
        voice: input.voice.trim(),
        format: request.format,
        mp3Bitrate: request.mp3Bitrate,
        latency: request.latency,
        normalize: request.normalize,
        advancedOverride: request.advancedOverride,
        chunkLength: request.chunkLength,
        speed: request.speed,
        temperature: request.temperature,
        topP: request.topP,
    };
    const debugBody = JSON.parse(request.options.body);
    const debugHeaders = { ...request.options.headers, Authorization: 'Bearer [REDACTED]' };
    const id = await audioKey(normalized);
    signal?.throwIfAborted();
    const cached = await store.read(id);
    signal?.throwIfAborted();
    input.assetId = id;
    if (cached) {
        input.cacheSource = 'disk';
        onDebug?.({
            kind: 'TTS',
            url: request.url,
            speaker: input.speaker || '默认',
            model: request.model,
            headers: debugHeaders,
            body: debugBody,
            cacheHit: true,
        });
        return cached;
    }
    onDebug?.({
        kind: 'TTS',
        url: request.url,
        speaker: input.speaker || '默认',
        model: request.model,
        headers: debugHeaders,
        body: debugBody,
        cacheHit: false,
    });
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 120000);
    let reader;
    try {
        signal?.throwIfAborted();
        update({ status: 'requesting' });
        const response = await fetcher(request.url, { ...request.options, signal: controller.signal, redirect: 'error' });
        if (!response.ok) {
            throw Error(response.status === 404
                ? 'HTTP 404：请启用 enableCorsProxy: true 并重启酒馆；若已开启，请检查 Fish Base URL 和模型名称。'
                : `Fish / CorsProxy HTTP ${response.status}；未自动重试，请检查 Key、额度和网络。`);
        }
        const type = response.headers.get('content-type') || '';
        reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        const total = Number(response.headers.get('content-length')) || null;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 25 * 1024 * 1024) throw Error('音频超过 25 MB 限制');
            chunks.push(value);
            update({ status: 'receiving', receivedBytes: size, totalBytes: total });
        }
        if (!size) throw Error('API 返回空音频');
        signal?.throwIfAborted();
        const received = new Blob(chunks);
        const signature = detectAudioType(new Uint8Array(await received.slice(0, 32).arrayBuffer()));
        const mime = signature || (/^audio\//i.test(type) ? type : null);
        if (!mime) throw Error('返回内容无法识别为音频（可能是错误文本或登录页）；请检查 Key、Base URL 和模型。');
        update({ status: 'saving' });
        const blob = new Blob([received], { type: mime });
        await store.write(normalized, blob, id, signal);
        signal?.throwIfAborted();
        input.cacheSource = 'generated';
        return blob;
    } catch (e) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (timedOut) throw Error('Fish 请求超时（120 秒）');
        if (e instanceof TypeError) throw Error('请求失败：请检查网络、VPN 或酒馆 CorsProxy');
        throw e;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        try { await reader?.cancel(); } catch {}
    }
}
