export function mountApp({ version = '2.0.4', keepOpen = false, reload = () => {}, modules }) {
    const {
        analyzer: { analyzeDialogue, buildDefaultSystemPromptTemplate, isDrama3Engine, testLlmConnection },
        browserAudio: { BrowserAudioStore, synthesizeBrowser },
        core: { DEFAULTS, SUGGESTED_ENGINES, dialogueRecords, isBlocked, quickDigest, voiceFor },
        inlineMod: { installInline },
        player: { SpeechQueue },
        preview: { defaultVoicePreview },
        synthesis: { SynthesisQueue },
    } = modules;

    const ctx = () => SillyTavern.getContext();
    const KEY = 'fish_dialogue_next_v2';
    const settings = ctx().extensionSettings[KEY] = { ...structuredClone(DEFAULTS), ...ctx().extensionSettings[KEY] };
    settings.browserLibraryId ||= crypto.randomUUID();
    ctx().saveSettingsDebounced();

    const browserStore = new BrowserAudioStore(settings.browserLibraryId);
    let ttsApiKey = settings.savedApiKey || '';
    let llmApiKey = settings.savedLlmApiKey || '';

    const audio = new Audio();
    audio.preload = 'auto';
    const logs = [];
    const debugRecords = [];
    const seenAuto = new Map();
    const activeAnalyses = new Map();
    const eventBindings = [];
    let inline;

    const engineOptionsHtml = SUGGESTED_ENGINES.map(m => `<option value="${m}">`).join('');

    const root = document.createElement('section');
    root.id = 'fish-dialogue';
    root.innerHTML = `
<div class="inline-drawer">
  <div class="inline-drawer-toggle inline-drawer-header" role="button" tabindex="0">
    <b>Fish 对话音声 Next</b>
    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
  </div>
  <div class="inline-drawer-content">
    <div class="fa-row fa-header-meta">
      <small>版本 ${version} · 自动适配 S2 / Drama 3</small>
      <button id="fa-hot-reload" type="button" title="在酒馆点完扩展更新后，点此无需刷新页面即可热重载新版代码">🔄 热重载插件</button>
    </div>
    <div class="fa-status" id="fa-status">就绪</div>

    <label class="checkbox_label"><input id="fa-auto-analyze" type="checkbox"> 新回复自动旁路解析台词</label>
    <label class="checkbox_label"><input id="fa-auto-synth" type="checkbox"> 解析完成后自动后台合成音频</label>
    <small>后台合成仅缓存到浏览器本地，不自动播放；点击消息中的按钮播放。</small>

    <div class="fa-row">
      <button id="fa-analyze-latest" type="button">解析指定/最新楼层</button>
      <button id="fa-synth-latest" type="button">后台合成指定/最新楼层</button>
    </div>
    <label>聊天文本序号（留空为最新 AI 回复）<input id="fa-message" type="number" min="0" class="text_pole"></label>

    <details open>
      <summary>旁路解析 LLM（独立 OpenAI 兼容接口）</summary>
      <label>LLM Base URL（支持根地址、/v1 或完整 /chat/completions）
        <input id="fa-llm-base" class="text_pole" placeholder="https://api.openai.com/v1">
      </label>
      <label>LLM API Key
        <input id="fa-llm-key" class="text_pole" type="password" autocomplete="off">
      </label>
      <div class="fa-row">
        <button id="fa-llm-key-save" type="button">保存 LLM Key</button>
        <button id="fa-llm-test" type="button">测试旁路接口</button>
      </div>
      <label>解析模型名称（推荐快速便宜的小模型，如 gemini-2.5-flash / deepseek-chat / gpt-4o-mini）
        <input id="fa-llm-model" class="text_pole" placeholder="gpt-4o-mini">
      </label>
      <label class="checkbox_label"><input id="fa-llm-proxy" type="checkbox"> 旁路 LLM 请求走酒馆 CorsProxy（防跨域拦截）</label>
      <label>输出语音语言
        <select id="fa-language">
          <option value="ja">日语 (ja) · 推荐</option>
          <option value="zh">中文 (zh)</option>
          <option value="en">英语 (en)</option>
        </select>
      </label>
      <div class="fa-row">
        <label class="fa-flex-1">附带上下文条数（0–6）
          <input id="fa-llm-ctx" type="number" min="0" max="6" class="text_pole">
        </label>
        <label class="fa-flex-1">Temperature（推荐 0.2–0.4）
          <input id="fa-llm-temp" type="number" min="0" max="1.5" step="0.1" class="text_pole">
        </label>
      </div>
      <div class="fa-row fa-prompt-bar">
        <button id="fa-prompt-toggle" type="button">📝 编辑 LLM 系统提示词</button>
        <small id="fa-prompt-badge" class="fa-prompt-badge"></small>
      </div>
      <div id="fa-prompt-editor" class="fa-prompt-editor" hidden>
        <small>直接修改发给旁路 LLM 的完整 System Prompt，无需更新源码。可用变量：<code>{{language}}</code> <code>{{speaker_guide}}</code> <code>{{known_speakers}}</code> <code>{{user_skip_rule}}</code> <code>{{user_name}}</code> <code>{{char_name}}</code> <code>{{tts_model}}</code></small>
        <textarea id="fa-llm-sysprompt" class="text_pole fa-sysprompt-area" rows="14" spellcheck="false"></textarea>
        <div class="fa-row">
          <button id="fa-prompt-save" type="button">💾 保存为自定义模板</button>
          <button id="fa-prompt-load-default" type="button">载入当前默认模板</button>
          <button id="fa-prompt-reset" type="button">恢复使用内置默认</button>
          <button id="fa-prompt-close" type="button">收起</button>
        </div>
      </div>
      <label>自定义补充提示词（可选，追加在系统提示词末尾）
        <textarea id="fa-llm-prompt" class="text_pole" rows="2" placeholder="可选：补充给旁路模型的角色称呼、读音或特殊规则（如 Always write 小夜 as さや）"></textarea>
      </label>
      <label>正文预处理清洗正则（可选，每行一条 /pattern/flags，省 token）
        <textarea id="fa-llm-strip" class="text_pole" rows="2" placeholder="已内置清洗 &lt;acg_think&gt;、&lt;think&gt;、image###...###；可额外填如 /【Step[\s\S]*?』/g"></textarea>
      </label>
      <label class="checkbox_label"><input id="fa-ignore-user" type="checkbox"> 自动跳过当前 User 台词（抢话流专用，自动读取 Persona 名）</label>
      <label class="checkbox_label"><input id="fa-fallback" type="checkbox"> 未解析时兼容提取普通双引号（无情绪标签）</label>
    </details>

    <details open>
      <summary>Fish Audio TTS 设置</summary>
      <label>Fish Base URL（末尾带不带 /v1 均可）
        <input id="fa-base" class="text_pole" placeholder="https://api.fish.audio">
      </label>
      <label>Fish API Key
        <input id="fa-key" class="text_pole" type="password" autocomplete="off">
      </label>
      <button id="fa-key-save" type="button">保存 Fish Key</button>
      <label>语音引擎（支持自由输入新模型名）
        <input id="fa-model" class="text_pole" type="text" list="fa-engine-list" placeholder="s2.1-pro-free">
        <datalist id="fa-engine-list">${engineOptionsHtml}</datalist>
      </label>
      <label class="checkbox_label"><input id="fa-tts-proxy" type="checkbox"> Fish 请求走酒馆 CorsProxy（需 config.yaml 开启 enableCorsProxy: true）</label>
      <label class="checkbox_label"><input id="fa-tts-normalize" type="checkbox"> 开启文本归一化（normalize，推荐开启以改善断句节奏）</label>
      <div class="fa-row">
        <label class="fa-flex-1">语速（0.5–2.0）
          <input id="fa-tts-speed" type="number" min="0.5" max="2.0" step="0.05" class="text_pole">
        </label>
        <label class="fa-flex-1">切块长度（100–300）
          <input id="fa-tts-chunk" type="number" min="100" max="300" step="10" class="text_pole">
        </label>
        <label class="fa-flex-1">韵律温度（0.1–1.0）
          <input id="fa-tts-temp" type="number" min="0.1" max="1.0" step="0.05" class="text_pole">
        </label>
      </div>
    </details>

    <details open>
      <summary>角色音色与屏蔽</summary>
      <div class="fa-default-heading">
        <label for="fa-default">默认音色 ID</label>
        <button id="fa-preview-default" type="button">试听默认音色</button>
      </div>
      <input id="fa-default" class="text_pole" placeholder="例如：6b7731e5c9814f40862f88ac889db3c7">
      <label class="checkbox_label"><input id="fa-block-enabled" type="checkbox"> 启用角色屏蔽</label>
      <label>屏蔽角色名字（每行一个，精确匹配）
        <textarea id="fa-block-names" class="text_pole" rows="2" placeholder="例如：旁白"></textarea>
      </label>
      <small>已绑定的角色名会自动喂给旁路 LLM 做角色名归一化，减少音色漂移。</small>
      <div id="fa-voices"></div>
      <div class="fa-row">
        <button id="fa-add" type="button">添加角色</button>
        <button id="fa-import-speakers" type="button">从当前聊天导入角色名</button>
        <button id="fa-save-voices" type="button">保存角色绑定</button>
      </div>
    </details>

    <details>
      <summary>合成进度 / 本地语音库 <span class="fa-version">IndexedDB</span></summary>
      <div id="fa-progress-summary" role="status">尚无合成任务</div>
      <progress id="fa-progress-bar" max="1" value="0"></progress>
      <div class="fa-row"><button id="fa-cancel-generation" type="button">取消合成队列</button></div>
      <div id="fa-progress-list"></div>
      <div class="fa-row"><button id="fa-library-refresh" type="button">刷新语音列表</button></div>
      <small id="fa-library-path">保存在当前浏览器 IndexedDB 中；清除网站数据会删除音频。</small>
      <label>最大保留数量（1–10000）<input id="fa-limit" type="number" min="1" max="10000" value="200" class="text_pole"></label>
      <button id="fa-limit-save" type="button">保存数量并清理超出的最旧音频</button>
      <div id="fa-library-list"></div>
    </details>

    <details>
      <summary>请求调试检视（完整 TTS / LLM 请求体）</summary>
      <div class="fa-row">
        <button id="fa-debug-copy-tts" type="button">复制最新 TTS 请求体</button>
        <button id="fa-debug-copy-llm" type="button">复制最新 LLM 请求体</button>
        <button id="fa-debug-clear" type="button">清空记录</button>
      </div>
      <small>保留最近 20 次请求（API Key 已自动脱敏），点开条目查看完整 JSON 请求体与返回内容。</small>
      <div id="fa-debug-list"></div>
    </details>

    <details>
      <summary>日志</summary>
      <div class="fa-row">
        <button id="fa-log-export" type="button">导出日志</button>
        <button id="fa-log-clear" type="button">清空日志</button>
      </div>
      <pre id="fa-logs"></pre>
    </details>
  </div>
</div>`;

    (document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings') || document.body).append(root);
    for (const button of root.querySelectorAll('button')) button.classList.add('menu_button');
    root.querySelector('.inline-drawer-header').addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.currentTarget.click();
        }
    });

    if (keepOpen) {
        const content = root.querySelector('.inline-drawer-content');
        const icon = root.querySelector('.inline-drawer-icon');
        if (content) content.style.display = 'block';
        if (icon) {
            icon.classList.remove('down', 'fa-circle-chevron-down');
            icon.classList.add('up', 'fa-circle-chevron-up');
        }
    }

    const $ = id => (id === 'audio' ? audio : root.querySelector('#fa-' + id));
    function save() { ctx().saveSettingsDebounced(); }

    function redact(text) {
        let safe = String(text);
        for (const key of [ttsApiKey, settings.savedApiKey, llmApiKey, settings.savedLlmApiKey]) {
            if (key && key.length >= 4) safe = safe.replaceAll(key, '[REDACTED]');
        }
        safe = safe.replace(/(?:sk-fish-|sk-|AIza)[A-Za-z0-9_-]{8,}/g, '[REDACTED]');
        return safe;
    }

    function log(level, text) {
        const safe = redact(text);
        logs.push(`${new Date().toISOString()} ${level} ${safe}`);
        if (logs.length > 300) logs.shift();
        $('logs').textContent = logs.join('\n');
        if (level === 'ERROR' || level === 'WARN' || level === 'INFO') {
            const statusEl = $('status');
            statusEl.textContent = safe;
            statusEl.classList.toggle('fa-status-error', level === 'ERROR');
            statusEl.classList.toggle('fa-status-warn', level === 'WARN');
        }
        if (level === 'ERROR') showError(safe);
    }

    let lastError = '';
    let lastErrorAt = 0;
    function showError(message) {
        if (message === lastError && Date.now() - lastErrorAt < 4000) return;
        lastError = message;
        lastErrorAt = Date.now();
        if (typeof globalThis.toastr?.error === 'function') {
            globalThis.toastr.error(message, 'Fish 对话音声 Next', { timeOut: 6000 });
            return;
        }
        let container = document.getElementById('fa-toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'fa-toast-container';
            document.body.append(container);
        }
        const toast = document.createElement('div');
        toast.className = 'fa-toast';
        toast.setAttribute('role', 'alert');
        const text = document.createElement('span');
        text.textContent = `Fish 对话音声 Next：${message}`;
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'fa-toast-close';
        close.textContent = '×';
        close.setAttribute('aria-label', '关闭提示');
        const remove = () => toast.remove();
        close.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            remove();
        });
        toast.append(text, close);
        container.append(toast);
        setTimeout(remove, 6000);
    }

    function click(id, fn) {
        $(id).addEventListener('click', async () => {
            $(id).disabled = true;
            try { await fn(); } catch (e) { log('ERROR', e.message); }
            finally { if ($(id)) $(id).disabled = false; }
        });
    }

    click('hot-reload', async () => {
        log('INFO', '正在热重载插件…');
        await reload();
    });

    function recordDebug(entry) {
        debugRecords.unshift({ ...entry, at: new Date().toLocaleTimeString() });
        if (debugRecords.length > 20) debugRecords.length = 20;
        renderDebugList();
    }

    function renderDebugList() {
        const list = $('debug-list');
        if (!list) return;
        if (!debugRecords.length) {
            list.textContent = '尚无请求记录';
            return;
        }
        const frag = document.createDocumentFragment();
        for (const rec of debugRecords) {
            const box = document.createElement('details');
            box.className = 'fa-debug-item';
            const sum = document.createElement('summary');
            const previewText = rec.kind === 'TTS'
                ? String(rec.body?.text || '').slice(0, 32)
                : `提取 ${rec.segments?.length ?? 0} 段`;
            const badge = rec.kind === 'TTS'
                ? `[TTS${rec.cacheHit ? '·缓存' : ''}] ${rec.speaker || '默认'}`
                : '[LLM]';
            sum.textContent = `${rec.at} ${badge} · ${rec.model} · ${previewText}`;
            const pre = document.createElement('pre');
            const payloadObj = rec.kind === 'TTS'
                ? { url: rec.url, cacheHit: rec.cacheHit, headers: rec.headers, body: rec.body }
                : { url: rec.url, body: rec.body, rawResponse: rec.rawResponse, error: rec.error };
            pre.textContent = redact(JSON.stringify(payloadObj, null, 2));
            box.append(sum, pre);
            frag.append(box);
        }
        list.replaceChildren(frag);
    }

    async function copyLatestDebug(kind) {
        const rec = debugRecords.find(r => r.kind === kind);
        if (!rec) throw new Error(`还没有 ${kind} 请求记录`);
        const text = redact(JSON.stringify(rec.body, null, 2));
        await navigator.clipboard.writeText(text);
        log('INFO', `已复制最新 ${kind} 请求体到剪贴板`);
    }

    click('debug-copy-tts', () => copyLatestDebug('TTS'));
    click('debug-copy-llm', () => copyLatestDebug('LLM'));
    click('debug-clear', () => { debugRecords.length = 0; renderDebugList(); });
    renderDebugList();

    async function api(action, input = {}, signal, update) {
        if (action === 'tts') return synthesizeBrowser(input, ttsApiKey, browserStore, signal, update, fetch, recordDebug);
        if (action === 'library') return browserStore.list();
        if (action === 'library/limit') return browserStore.setLimit(input.maxFiles);
        if (action === 'audio') {
            const blob = await browserStore.read(input.id);
            if (!blob) throw Error('音频已清理；请点击对应对白重新生成');
            return blob;
        }
        throw Error('不支持的本地操作');
    }

    const generator = new SynthesisQueue({ synthesize: synthesizeRaw, changed: renderProgress });

    function renderProgress() {
        const tasks = generator.tasks;
        for (const task of tasks) {
            if (task.status === 'failed' && !task.errorReported) {
                task.errorReported = true;
                log('ERROR', task.error);
            }
        }
        const counts = { ready: 0, failed: 0, canceled: 0 };
        for (const t of tasks) if (t.status in counts) counts[t.status]++;
        $('progress-summary').textContent = tasks.length
            ? `已就绪 ${counts.ready} / ${tasks.length} · 失败 ${counts.failed} · 取消 ${counts.canceled}${generator.memoryPaused ? ' · 缓冲已满，播放后继续' : ''}`
            : '尚无合成任务';
        $('progress-bar').max = Math.max(1, tasks.length);
        $('progress-bar').value = counts.ready + counts.failed + counts.canceled;
        const labels = { queued: '等待请求', requesting: '等待 API', receiving: '接收音频', saving: '保存中', failed: '失败', canceled: '已取消' };
        const rows = tasks.slice(-100).map(t => {
            const row = document.createElement('div');
            row.className = 'fa-job';
            const title = document.createElement('span');
            title.textContent = `${t.item.speaker || '默认'} · 第 ${(t.item.block || 0) + 1} 段`;
            const state = document.createElement('small');
            const statusLabel = t.status === 'ready' ? (t.cacheSource === 'disk' ? '本地命中' : '音频就绪') : (labels[t.status] || t.status);
            const elapsed = t.startedAt ? Math.max(0, Math.round(((t.finishedAt || Date.now()) - t.startedAt) / 1000)) : 0;
            const bytes = t.receivedBytes ? ` · ${(t.receivedBytes / 1024).toFixed(1)} KB` : '';
            state.textContent = `${statusLabel} · ${elapsed} 秒${bytes}${t.error ? ' · ' + t.error : ''}`;
            row.append(title, state);
            return row;
        });
        $('progress-list').replaceChildren(...rows);
        inline?.schedule();
    }

    function stopAll() {
        generator.cancel();
        queue.stop();
    }

    function cancelAllAnalyses() {
        for (const controller of activeAnalyses.values()) controller.abort();
        activeAnalyses.clear();
    }

    click('cancel-generation', () => generator.cancel());
    const progressTimer = setInterval(() => { if (generator.running) renderProgress(); }, 1000);

    const queue = new SpeechQueue({
        audio: $('audio'),
        log,
        changed(q) {
            $('status').textContent = q.error || (q.running
                ? `播放中：${q.current?.speaker || '默认'} · 剩余 ${q.items.length} 句${q.paused ? ' · 已暂停' : ''}`
                : '就绪');
            $('preview-default').textContent = q.running && q.current?.preview ? '停止试听' : '试听默认音色';
            inline?.schedule();
        },
        async synthesize(item, signal) {
            if (isBlocked(item.speaker, settings, ctx().name1)) throw new Error('该角色已屏蔽');
            if (item.libraryId) return api('audio', { id: item.libraryId }, signal);
            item.task ||= generator.submit(item);
            return generator.take(item.task, signal);
        },
    });

    click('preview-default', () => {
        if (queue.running && queue.current?.preview) {
            queue.stop();
            return;
        }
        const item = defaultVoicePreview(settings);
        queue.stop();
        queue.enqueue([item]);
    });

    async function synthesizeRaw(item, signal, update) {
        if (isBlocked(item.speaker, settings, ctx().name1)) throw new Error('该角色已屏蔽，不会向 API 发送对白');
        if (item.messageRef) {
            const c = ctx();
            if (!c.chat.includes(item.messageRef)) throw new Error('消息已切换，取消生成');
            const needsSave = !c.chatMetadata.fish_dialogue_chat_id || !item.messageRef.extra?.fish_dialogue?.id;
            c.chatMetadata.fish_dialogue_chat_id ||= (globalThis.crypto?.randomUUID?.() || c.uuidv4());
            item.messageRef.extra ||= {};
            item.messageRef.extra.fish_dialogue ||= {};
            item.messageRef.extra.fish_dialogue.id ||= (globalThis.crypto?.randomUUID?.() || c.uuidv4());
            item.link = {
                chat: c.chatMetadata.fish_dialogue_chat_id,
                message: item.messageRef.extra.fish_dialogue.id,
                revision: quickDigest(item.messageRef.mes),
                block: item.block,
            };
            if (needsSave) await c.saveChat();
            if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        }

        const payload = {
            text: item.text,
            speaker: item.speaker,
            language: item.language,
            voice: item.voice,
            model: item.model,
            baseUrl: item.baseUrl,
            useProxy: settings.ttsUseProxy !== false,
            normalize: settings.ttsNormalize !== false,
            chunkLength: settings.ttsChunkLength,
            speed: settings.ttsSpeed,
            temperature: settings.ttsTemperature,
            link: item.link,
            jobId: globalThis.crypto?.randomUUID?.() || ctx().uuidv4(),
        };
        const start = performance.now();
        log('INFO', `TTS 读取/合成：${item.speaker || '默认'} · ${item.model} · ${Array.from(item.text).length} 字`);
        const blob = await api('tts', payload, signal, update);
        update({ cacheSource: payload.cacheSource });
        item.assetId = payload.assetId;
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        log('INFO', `${payload.cacheSource === 'disk' ? '本地音频命中' : '合成并保存完成'}：${Math.round(performance.now() - start)} ms，${blob.size} 字节`);
        return blob;
    }

    function resolveTargetMessage() {
        const chat = ctx().chat || [];
        const val = $('message').value.trim();
        const id = val === '' ? chat.findLastIndex(m => !m.is_user && !m.is_system) : Number(val);
        const message = chat[id];
        if (!Number.isInteger(id) || !message || message.is_user || message.is_system) {
            throw new Error('没有可处理的 AI 消息');
        }
        return { id, message };
    }

    function collectKnownSpeakers() {
        const set = new Set(Object.keys(settings.voices || {}));
        const c = ctx();
        if (c.name2) set.add(c.name2);
        for (const msg of (c.chat || []).slice(-12)) {
            const segs = msg?.extra?.fish_dialogue?.segments;
            if (Array.isArray(segs)) {
                for (const s of segs) if (s?.speaker) set.add(s.speaker);
            }
        }
        return [...set];
    }

    async function analyzeMessageById(id, { force = false, autoSynthAfter = false } = {}) {
        const c = ctx();
        const message = c.chat?.[id];
        if (!message || message.is_user || message.is_system) throw new Error('指定楼层不是有效的 AI 消息');

        const rev = quickDigest(message.mes);
        const existing = message.extra?.fish_dialogue;
        if (!force && existing?.version === 2 && existing.revision === rev && existing.status === 'ready') {
            log('INFO', `第 ${id} 楼已有最新解析结果（${existing.segments?.length || 0} 段）`);
            if (autoSynthAfter) synthesizeMessageById(id);
            return existing.segments || [];
        }

        if (activeAnalyses.has(id)) {
            if (!force) return [];
            activeAnalyses.get(id).abort();
        }

        const controller = new AbortController();
        activeAnalyses.set(id, controller);
        inline?.schedule();

        const ctxCount = Math.min(6, Math.max(0, Number(settings.llmContextCount) || 0));
        const contextMessages = ctxCount > 0
            ? c.chat.slice(Math.max(0, id - ctxCount), id).filter(m => m && !m.is_system)
            : [];

        const start = performance.now();
        const promptMode = isDrama3Engine(settings.model) ? 'Drama 3 导演模式' : 'S2 简洁标签模式';
        log('INFO', `开始旁路解析第 ${id} 楼（模型：${settings.llmModel}，语言：${settings.language}，${promptMode}）`);

        try {
            const segments = await analyzeDialogue({
                targetText: message.mes,
                contextMessages,
                targetSpeaker: message.name || c.name2 || '',
                charName: c.name2 || '',
                userName: c.name1 || '',
                knownSpeakers: collectKnownSpeakers(),
                settings,
                llmApiKey,
                signal: controller.signal,
                onDebug: recordDebug,
            });

            if (controller.signal.aborted || !c.chat.includes(message)) return [];

            message.extra ||= {};
            message.extra.fish_dialogue = {
                ...(message.extra.fish_dialogue || {}),
                version: 2,
                id: message.extra.fish_dialogue?.id || (globalThis.crypto?.randomUUID?.() || c.uuidv4()),
                revision: rev,
                language: settings.language,
                status: 'ready',
                error: '',
                analyzedAt: Date.now(),
                segments,
            };
            try { await c.saveChat(); } catch { log('WARN', '解析结果已生成，但保存到聊天记录失败'); }

            log('INFO', `第 ${id} 楼解析完成：提取 ${segments.length} 段对白（耗时 ${Math.round(performance.now() - start)} ms）`);
            inline?.schedule();

            if (autoSynthAfter && segments.length > 0) {
                synthesizeMessageById(id);
            }
            return segments;
        } catch (e) {
            if (e.name === 'AbortError' || controller.signal.aborted) {
                log('INFO', `第 ${id} 楼解析已取消`);
                return [];
            }
            message.extra ||= {};
            message.extra.fish_dialogue = {
                ...(message.extra.fish_dialogue || {}),
                version: 2,
                revision: rev,
                language: settings.language,
                status: 'error',
                error: e.message,
                segments: message.extra.fish_dialogue?.segments || [],
            };
            log('ERROR', `第 ${id} 楼解析失败：${e.message}`);
            throw e;
        } finally {
            if (activeAnalyses.get(id) === controller) activeAnalyses.delete(id);
            inline?.schedule();
        }
    }

    function cancelAnalyzeById(id) {
        const controller = activeAnalyses.get(id);
        if (controller) {
            controller.abort();
            activeAnalyses.delete(id);
            inline?.schedule();
        }
    }

    function buildItemsForMessage(id, message) {
        const records = dialogueRecords(message, settings, ctx().name2);
        const allowed = records.filter(s => !isBlocked(s.speaker, settings, ctx().name1));
        if (allowed.length !== records.length) {
            log('INFO', `角色屏蔽：跳过 ${records.length - allowed.length} 段`);
        }
        const items = allowed.map(s => ({
            ...s,
            messageRef: message,
            uiKey: `${id}:${s.block}`,
            voice: voiceFor(s, settings),
            model: settings.model,
            baseUrl: settings.baseUrl,
            useProxy: settings.ttsUseProxy !== false,
        }));
        if (items.some(x => !x.voice)) {
            throw new Error('有角色未绑定音色且未设置默认音色 ID，请先填写默认音色 ID');
        }
        return items;
    }

    function synthesizeMessageById(id) {
        const message = ctx().chat?.[id];
        if (!message || message.is_user || message.is_system) throw new Error('指定楼层不是有效的 AI 消息');
        const items = buildItemsForMessage(id, message);
        if (!items.length) {
            log('WARN', `第 ${id} 楼没有可合成的对白，请先点击“解析语音”`);
            return;
        }
        for (const item of items) generator.submit(item, { retainAudio: false });
        log('INFO', `已将第 ${id} 楼的 ${items.length} 段对白加入后台合成队列`);
    }

    function enqueueSegments(items, { replace = true, eager = true } = {}) {
        if (!items.length) return;
        if (queue.items.length + items.length > 100 && !replace) throw new Error('等待队列超过 100 句，请先停止');
        if (replace) queue.stop();
        if (eager) for (const item of items) item.task = generator.submit(item);
        queue.enqueue(items);
    }

    function bind(id, name, type = 'text') {
        const el = $(id);
        if (type === 'checkbox') el.checked = Boolean(settings[name]);
        else el.value = settings[name] ?? '';

        el.addEventListener(type === 'checkbox' || type === 'select' ? 'change' : 'input', () => {
            const value = type === 'checkbox'
                ? el.checked
                : type === 'number'
                    ? Number(el.value)
                    : el.value.trim();
            settings[name] = value;
            save();
            if (['baseUrl', 'model', 'defaultVoice', 'ttsUseProxy', 'ttsNormalize', 'ttsSpeed', 'ttsChunkLength', 'ttsTemperature'].includes(name)) stopAll();
            if (['blockEnabled', 'blockedNames', 'fallback', 'ignoreUser'].includes(name)) {
                stopAll();
                inline?.schedule();
            }
        });
    }

    bind('auto-analyze', 'autoAnalyze', 'checkbox');
    bind('auto-synth', 'autoSynthesize', 'checkbox');
    bind('llm-base', 'llmBaseUrl');
    bind('llm-model', 'llmModel');
    bind('llm-proxy', 'llmUseProxy', 'checkbox');
    bind('language', 'language', 'select');
    bind('llm-ctx', 'llmContextCount', 'number');
    bind('llm-temp', 'llmTemperature', 'number');
    bind('llm-prompt', 'llmCustomPrompt');
    bind('llm-strip', 'llmStripPatterns');
    bind('ignore-user', 'ignoreUser', 'checkbox');
    bind('fallback', 'fallback', 'checkbox');

    bind('base', 'baseUrl');
    bind('model', 'model');
    bind('tts-proxy', 'ttsUseProxy', 'checkbox');
    bind('tts-normalize', 'ttsNormalize', 'checkbox');
    bind('tts-speed', 'ttsSpeed', 'number');
    bind('tts-chunk', 'ttsChunkLength', 'number');
    bind('tts-temp', 'ttsTemperature', 'number');
    bind('default', 'defaultVoice');
    bind('block-enabled', 'blockEnabled', 'checkbox');
    bind('block-names', 'blockedNames');

    $('key').value = ttsApiKey;
    $('key').addEventListener('input', () => { stopAll(); ttsApiKey = $('key').value.trim(); });
    click('key-save', () => {
        settings.savedApiKey = ttsApiKey;
        save();
        log('INFO', ttsApiKey ? 'Fish API Key 已保存到账户设置' : '已清除保存的 Fish API Key');
    });

    $('llm-key').value = llmApiKey;
    $('llm-key').addEventListener('input', () => { llmApiKey = $('llm-key').value.trim(); });
    click('llm-key-save', () => {
        settings.savedLlmApiKey = llmApiKey;
        save();
        log('INFO', llmApiKey ? '旁路 LLM API Key 已保存到账户设置' : '已清除保存的旁路 LLM API Key');
    });

    click('llm-test', async () => {
        log('INFO', '正在测试旁路 LLM 接口…');
        const res = await testLlmConnection({ settings, llmApiKey });
        log('INFO', `旁路接口连通成功：模型 ${res.model} · ${res.ms} ms`);
    });

    function updatePromptBadge() {
        const isCustom = Boolean(String(settings.llmSystemPromptOverride || '').trim());
        const badge = $('prompt-badge');
        if (!badge) return;
        badge.textContent = isCustom ? '当前：自定义模板（已接管）' : '当前：内置默认模板';
        badge.classList.toggle('fa-badge-custom', isCustom);
    }
    updatePromptBadge();

    click('prompt-toggle', () => {
        const editor = $('prompt-editor');
        const opening = editor.hidden;
        if (opening) {
            $('llm-sysprompt').value = String(settings.llmSystemPromptOverride || '').trim()
                || buildDefaultSystemPromptTemplate({ language: settings.language || 'ja', ttsModel: settings.model || 's2.1-pro-free' });
        }
        editor.hidden = !opening;
    });

    click('prompt-load-default', () => {
        $('llm-sysprompt').value = buildDefaultSystemPromptTemplate({
            language: settings.language || 'ja',
            ttsModel: settings.model || 's2.1-pro-free',
        });
        log('INFO', '已载入当前语言/引擎的默认模板到编辑框（点击“保存为自定义模板”后生效）');
    });

    click('prompt-save', () => {
        const text = $('llm-sysprompt').value.trim();
        settings.llmSystemPromptOverride = text;
        save();
        updatePromptBadge();
        log('INFO', text ? '自定义 LLM 系统提示词已保存并立即生效（重新解析楼层即可看到效果）' : '内容为空，已切回内置默认模板');
    });

    click('prompt-reset', () => {
        settings.llmSystemPromptOverride = '';
        save();
        $('llm-sysprompt').value = buildDefaultSystemPromptTemplate({
            language: settings.language || 'ja',
            ttsModel: settings.model || 's2.1-pro-free',
        });
        updatePromptBadge();
        log('INFO', '已恢复使用内置默认 LLM 系统提示词');
    });

    click('prompt-close', () => {
        $('prompt-editor').hidden = true;
    });

    click('analyze-latest', async () => {
        const { id } = resolveTargetMessage();
        await analyzeMessageById(id, { force: true, autoSynthAfter: settings.autoSynthesize });
    });

    click('synth-latest', () => {
        const { id } = resolveTargetMessage();
        synthesizeMessageById(id);
    });

    function addVoiceRow(name = '', voice = '') {
        const row = document.createElement('div');
        row.className = 'fa-voice';
        const nameInput = document.createElement('input');
        nameInput.placeholder = '角色名';
        nameInput.value = name;
        const voiceInput = document.createElement('input');
        voiceInput.placeholder = '音色 ID';
        voiceInput.value = voice;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'menu_button';
        remove.textContent = '删除';
        remove.onclick = () => row.remove();
        row.append(nameInput, voiceInput, remove);
        $('voices').append(row);
    }

    Object.entries(settings.voices || {}).forEach(([name, voice]) => {
        addVoiceRow(name, typeof voice === 'string' ? voice : voice?.default || '');
    });

    click('add', () => addVoiceRow());

    click('import-speakers', () => {
        const existingNames = new Set(
            [...$('voices').children].map(r => r.querySelector('input')?.value.trim()).filter(Boolean),
        );
        const candidates = collectKnownSpeakers().filter(name => !existingNames.has(name));
        if (!candidates.length) {
            log('INFO', '当前聊天没有发现新的未添加角色名');
            return;
        }
        for (const name of candidates) addVoiceRow(name, '');
        log('INFO', `已导入 ${candidates.length} 个角色名：${candidates.join('、')}，填好音色后请点“保存角色绑定”`);
    });

    click('save-voices', () => {
        const voices = Object.create(null);
        for (const row of $('voices').children) {
            const [name, voice] = [...row.querySelectorAll('input')].map(x => x.value.trim());
            if (!name && !voice) continue;
            if (!name || Object.hasOwn(voices, name)) throw new Error('角色名不能为空或重复');
            voices[name] = voice;
        }
        stopAll();
        settings.voices = voices;
        save();
        log('INFO', '角色音色绑定已保存');
    });

    function download(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    click('log-export', () => download(new Blob([logs.join('\n')], { type: 'text/plain;charset=utf-8' }), 'fish-dialogue-next-log.txt'));
    click('log-clear', () => { logs.length = 0; $('logs').textContent = ''; });

    async function refreshLibrary() {
        const data = await api('library');
        $('library-path').textContent = `${data.path} · ${data.entries.length} / ${data.maxFiles} 个音频`;
        $('limit').value = data.maxFiles;
        const list = $('library-list');
        list.replaceChildren();
        for (const entry of data.entries) {
            const row = document.createElement('div');
            row.className = 'fa-library-item';
            const info = document.createElement('span');
            info.textContent = `${entry.speaker || '默认'} · 第 ${(entry.link?.block || 0) + 1} 段 · ${entry.language} · ${new Date(entry.createdAt).toLocaleString()} · ${Math.round(entry.bytes / 1024)} KB`;
            const down = document.createElement('button');
            down.type = 'button';
            down.className = 'menu_button';
            down.textContent = '下载';
            down.onclick = async () => {
                try { download(await api('audio', { id: entry.id }), `${entry.id}.mp3`); }
                catch (e) { log('ERROR', e.message); }
            };
            row.append(info, down);
            list.append(row);
        }
        log('INFO', `语音库：${data.entries.length} 个音频，上限 ${data.maxFiles}`);
    }

    click('library-refresh', refreshLibrary);
    click('limit-save', async () => {
        stopAll();
        const result = await api('library/limit', { maxFiles: Number($('limit').value) });
        await refreshLibrary();
        log('INFO', `保留上限已保存，清理 ${result.removed} 个最旧音频`);
    });

    inline = installInline({
        context: ctx,
        settings,
        log,
        progress: key => generator.tasks.findLast(t => t.item.uiKey === key),
        pause: () => queue.pause(),
        resume: () => queue.resume(),
        stop: () => stopAll(),
        isAnalyzing: id => activeAnalyses.has(id),
        analyze: (id, opts) => analyzeMessageById(id, { ...opts, autoSynthAfter: settings.autoSynthesize }),
        cancelAnalyze: id => cancelAnalyzeById(id),
        current: () => ({
            uiKey: queue.current?.uiKey,
            running: queue.running,
            paused: queue.paused,
            phase: queue.phase,
        }),
        async play(id, ordinal) {
            const message = ctx().chat?.[id];
            if (!message) return;
            const records = dialogueRecords(message, settings, ctx().name2);
            const segment = records[ordinal];
            if (!segment || isBlocked(segment.speaker, settings, ctx().name1)) return;
            const voice = voiceFor(segment, settings);
            if (!voice) throw new Error('请先填写默认音色或绑定角色音色 ID');
            enqueueSegments([{
                ...segment,
                messageRef: message,
                uiKey: `${id}:${ordinal}`,
                voice,
                model: settings.model,
                baseUrl: settings.baseUrl,
                useProxy: settings.ttsUseProxy !== false,
            }], { replace: true, eager: true });
        },
        async playAll(id) {
            const message = ctx().chat?.[id];
            if (!message) return;
            const items = buildItemsForMessage(id, message);
            if (!items.length) throw new Error('本楼没有可播放的对白');
            enqueueSegments(items, { replace: true, eager: true });
        },
    });

    const c = ctx();
    const bindEvent = (eventName, handler) => {
        if (!eventName || !c.eventSource?.on) return;
        c.eventSource.on(eventName, handler);
        eventBindings.push([eventName, handler]);
    };

    bindEvent(c.eventTypes.CHARACTER_MESSAGE_RENDERED, async (id, type) => {
        const message = ctx().chat?.[id];
        if (!message || message.is_user || message.is_system) return;
        inline.schedule();

        if (!settings.autoAnalyze || type === 'first_message' || type === 'quiet') return;
        if (!llmApiKey) return;

        const fingerprint = JSON.stringify([message.swipe_id, quickDigest(message.mes), settings.language]);
        if (seenAuto.get(id) === fingerprint) return;
        seenAuto.set(id, fingerprint);
        if (seenAuto.size > 100) seenAuto.delete(seenAuto.keys().next().value);

        try {
            await analyzeMessageById(id, { force: false, autoSynthAfter: settings.autoSynthesize });
        } catch {}
    });

    for (const event of ['CHAT_CHANGED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED']) {
        if (c.eventTypes[event]) {
            bindEvent(c.eventTypes[event], () => {
                if (event === 'CHAT_CHANGED') cancelAllAnalyses();
                stopAll();
                seenAuto.clear();
                inline.schedule();
            });
        }
    }
    for (const event of ['MORE_MESSAGES_LOADED', 'CHAT_LOADED', 'APP_READY']) {
        if (c.eventTypes[event]) bindEvent(c.eventTypes[event], inline.schedule);
    }

    const onAudioPlay = () => { queue.paused = false; };
    const onAudioPause = () => inline.schedule();
    audio.addEventListener('play', onAudioPlay);
    audio.addEventListener('pause', onAudioPause);

    function dispose() {
        cancelAllAnalyses();
        stopAll();
        clearInterval(progressTimer);
        inline?.disconnect();
        for (const [eventName, handler] of eventBindings) {
            try {
                c.eventSource?.removeListener?.(eventName, handler);
                c.eventSource?.off?.(eventName, handler);
            } catch {}
        }
        eventBindings.length = 0;
        audio.removeEventListener('play', onAudioPlay);
        audio.removeEventListener('pause', onAudioPause);
        window.removeEventListener('pagehide', dispose);
        root.remove();
        ttsApiKey = '';
        llmApiKey = '';
    }

    window.addEventListener('pagehide', dispose);
    log('INFO', `Fish 对话音声 Next ${version} 已加载${keepOpen ? '（热重载完成）' : ''}。`);
    return dispose;
}
