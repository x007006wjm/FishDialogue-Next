const R2_PUBLIC_BASE = 'https://public-platform.r2.fish.audio/';

export function resolveFishAssetUrl(raw) {
    const str = String(raw || '').trim();
    if (!str) return '';
    if (/^https?:\/\//i.test(str)) return str;
    return R2_PUBLIC_BASE + str.replace(/^\/+/, '');
}

export function buildModelApiUrl(baseUrl, pathAndQuery, useProxy = true) {
    const base = new URL(baseUrl || 'https://api.fish.audio');
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
        throw new Error('Fish Base URL 格式无效');
    }
    base.pathname = base.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/';
    const target = new URL(pathAndQuery.replace(/^\/+/, ''), base).href;
    return useProxy ? `/proxy/${target}` : target;
}

export function normalizeVoiceMeta(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw._id || raw.id || '').trim();
    if (!id) return null;
    const title = String(raw.title || raw.name || id.slice(0, 8)).trim();
    const coverImage = resolveFishAssetUrl(raw.cover_image || raw.coverImage || '');
    const languages = Array.isArray(raw.languages)
        ? raw.languages.map(x => String(x || '').trim()).filter(Boolean)
        : (raw.language ? [String(raw.language).trim()] : []);
    const samples = Array.isArray(raw.samples) ? raw.samples : [];
    const firstAudio = samples.find(s => s?.audio)?.audio || '';
    const sampleUrl = resolveFishAssetUrl(firstAudio);
    const author = String(raw.author?.nickname || raw.author?.name || raw.author || '').trim();
    return {
        id,
        title,
        coverImage,
        languages,
        author,
        visibility: String(raw.visibility || 'public'),
        taskCount: Number(raw.task_count ?? raw.taskCount ?? 0) || 0,
        sampleUrl,
        fetchedAt: Date.now(),
    };
}

function authHeaders(apiKey) {
    const key = String(apiKey || '').trim();
    if (!key || /[\r\n]/.test(key)) throw new Error('请先填写有效的 Fish Audio API Key');
    return { Authorization: `Bearer ${key}` };
}

export async function fetchVoiceById(id, { baseUrl, apiKey, useProxy = true, fetcher = fetch }) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('请输入有效的音色 ID');
    const url = buildModelApiUrl(baseUrl, `model/${encodeURIComponent(cleanId)}`, useProxy);
    const res = await fetcher(url, { method: 'GET', headers: authHeaders(apiKey), redirect: 'error' });
    if (!res.ok) {
        if (res.status === 404) throw new Error(`未找到音色 ID：${cleanId}（或未开启 enableCorsProxy）`);
        throw new Error(`拉取音色详情失败：HTTP ${res.status}`);
    }
    const data = await res.json();
    const meta = normalizeVoiceMeta(data);
    if (!meta) throw new Error('返回数据不包含有效的音色信息');
    return meta;
}

export async function listVoices({
    baseUrl,
    apiKey,
    useProxy = true,
    selfOnly = false,
    title = '',
    language = '',
    sortBy = 'task_count',
    pageSize = 24,
    pageNumber = 1,
    fetcher = fetch,
}) {
    const params = new URLSearchParams();
    params.set('page_size', String(Math.min(100, Math.max(1, Number(pageSize) || 24))));
    params.set('page_number', String(Math.max(1, Number(pageNumber) || 1)));
    if (selfOnly) {
        params.set('self', 'true');
    } else {
        if (sortBy) params.set('sort_by', sortBy);
        if (language) params.set('language', language);
    }
    if (String(title || '').trim()) params.set('title', String(title).trim());

    const url = buildModelApiUrl(baseUrl, `model?${params.toString()}`, useProxy);
    const res = await fetcher(url, { method: 'GET', headers: authHeaders(apiKey), redirect: 'error' });
    if (!res.ok) {
        if (res.status === 404) throw new Error('音色列表请求 404：请确认已开启 enableCorsProxy 且使用官方 Fish Base URL');
        throw new Error(`拉取音色列表失败：HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawItems = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
    return {
        total: Number(data?.total ?? rawItems.length) || rawItems.length,
        items: rawItems.map(normalizeVoiceMeta).filter(Boolean),
    };
}

export async function fetchCurrentUser({ baseUrl, apiKey, useProxy = true, fetcher = fetch }) {
    const url = buildModelApiUrl(baseUrl, 'user/self', useProxy);
    const res = await fetcher(url, { method: 'GET', headers: authHeaders(apiKey), redirect: 'error' });
    if (!res.ok) {
        const err = new Error(`获取 Fish 账号信息失败：HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    const data = await res.json();
    return {
        id: String(data?._id || data?.id || '').trim(),
        nickname: String(data?.nickname || data?.name || data?.email || '').trim(),
    };
}

async function listUserCollection(kind, {
    baseUrl,
    apiKey,
    useProxy = true,
    pageSize = 30,
    maxPages = 5,
    fetcher = fetch,
}) {
    const headers = authHeaders(apiKey);
    const safeSize = Math.min(100, Math.max(1, Number(pageSize) || 30));
    const safePages = Math.min(20, Math.max(1, Number(maxPages) || 5));
    const label = kind === 'likes' ? '官网点赞' : '官网收藏';

    let userSegment = 'self';
    if (kind === 'likes') {
        try {
            const me = await fetchCurrentUser({ baseUrl, apiKey, useProxy, fetcher });
            if (me.id) userSegment = encodeURIComponent(me.id);
        } catch (err) {
            if (err?.status === 401 || err?.status === 403) {
                const wrapped = new Error(`同步${label}失败（HTTP ${err.status}）：Fish Audio 可能限制该接口仅支持网页登录态。可展开下方「批量 / JSON 导入」直接粘贴官网 marks/likes 的 Response JSON 一键导入。`);
                wrapped.status = err.status;
                throw wrapped;
            }
        }
    }

    const collected = [];
    const seen = new Set();
    let total = 0;

    for (let page = 1; page <= safePages; page++) {
        const params = new URLSearchParams({
            page_size: String(safeSize),
            page_number: String(page),
        });
        let url = buildModelApiUrl(baseUrl, `user/${userSegment}/${kind}?${params.toString()}`, useProxy);
        let res = await fetcher(url, { method: 'GET', headers, redirect: 'error' });

        // Fallback: if /user/self/marks returned 400/404, resolve actual user id via /user/self once.
        if (!res.ok && (res.status === 400 || res.status === 404) && userSegment === 'self') {
            try {
                const me = await fetchCurrentUser({ baseUrl, apiKey, useProxy, fetcher });
                if (me.id) {
                    userSegment = encodeURIComponent(me.id);
                    url = buildModelApiUrl(baseUrl, `user/${userSegment}/${kind}?${params.toString()}`, useProxy);
                    res = await fetcher(url, { method: 'GET', headers, redirect: 'error' });
                }
            } catch {}
        }

        if (!res.ok) {
            let err;
            if (res.status === 401 || res.status === 403) {
                err = new Error(`同步${label}失败（HTTP ${res.status}）：Fish API Key 可能无权访问 /user/self/${kind}（仅网页端登录态可用）。可展开下方「批量 / JSON 导入」粘贴官网 Response JSON 一键导入。`);
            } else if (res.status === 404) {
                err = new Error(`同步${label} 404：请确认已开启酒馆 enableCorsProxy 且使用官方 Fish Base URL`);
            } else {
                err = new Error(`同步${label}失败：HTTP ${res.status}`);
            }
            err.status = res.status;
            throw err;
        }

        const data = await res.json();
        const rawItems = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
        total = Number(data?.total ?? rawItems.length) || rawItems.length;
        for (const raw of rawItems) {
            const meta = normalizeVoiceMeta(raw);
            if (!meta || seen.has(meta.id)) continue;
            seen.add(meta.id);
            collected.push(meta);
        }
        if (rawItems.length < safeSize || collected.length >= total || data?.has_more === false) break;
    }

    return { total: total || collected.length, items: collected };
}

export function listMarkedVoices(opts) {
    return listUserCollection('marks', opts);
}

export function listLikedVoices(opts) {
    return listUserCollection('likes', opts);
}

export function extractVoiceId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    const hexMatch = raw.match(/\b([a-f0-9]{32})\b/i);
    return hexMatch ? hexMatch[1].toLowerCase() : raw;
}

export function parseImportedVoices(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return { metas: [], idsOnly: [] };

    if (text.startsWith('{') || text.startsWith('[')) {
        try {
            const parsed = JSON.parse(text);
            const list = Array.isArray(parsed)
                ? parsed
                : (Array.isArray(parsed?.items) ? parsed.items : (parsed && typeof parsed === 'object' ? [parsed] : []));
            const metas = [];
            const seen = new Set();
            for (const item of list) {
                const meta = normalizeVoiceMeta(item);
                if (meta && !seen.has(meta.id)) {
                    seen.add(meta.id);
                    metas.push(meta);
                }
            }
            if (metas.length) return { metas, idsOnly: [] };
        } catch {}
    }

    const idsOnly = [];
    const seen = new Set();
    for (const match of text.matchAll(/\b([a-f0-9]{32})\b/gi)) {
        const id = match[1].toLowerCase();
        if (!seen.has(id)) {
            seen.add(id);
            idsOnly.push(id);
        }
    }
    return { metas: [], idsOnly };
}
