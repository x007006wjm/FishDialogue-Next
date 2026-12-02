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
