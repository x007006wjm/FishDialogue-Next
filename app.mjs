export function mountApp({
    version = '2.3.4',
    openStudioOnMount = false,
    initialTab = 'dashboard',
    reload = () => {},
    modules,
}) {
    const {
        analyzer: { analyzeDialogue, buildDefaultSystemPromptTemplate, isDrama3Engine, isS3ProEngine, testLlmConnection },
        browserAudio: { BrowserAudioStore, synthesizeBrowser },
        core: { DEFAULTS, SUGGESTED_ENGINES, dialogueRecords, isBlocked, quickDigest, storedDialogueFor, voiceFor },
        inlineMod: { installInline },
        player: { SpeechQueue },
        preview: { defaultVoicePreview },
        synthesis: { SynthesisQueue },
        voiceCatalog: { extractVoiceId, fetchVoiceById, listLikedVoices, listMarkedVoices, listVoices, parseImportedVoices },
    } = modules;

    const ctx = () => SillyTavern.getContext();
    const KEY = 'fish_dialogue_next_v2';
    const storedRaw = ctx().extensionSettings[KEY] || {};
    const settings = ctx().extensionSettings[KEY] = { ...structuredClone(DEFAULTS), ...storedRaw };

    // One-time migration to v2.2.0 console-aligned defaults (normalize: false, latency: balanced, no forced advanced override).
    if ((settings.schemaVersion || 0) < 220) {
        settings.ttsNormalize = false;
        settings.ttsLatency = 'balanced';
        settings.ttsAdvancedOverride = false;
        settings.ttsBitrate ||= 192;
        settings.ttsFormat ||= 'mp3';
        settings.schemaVersion = 220;
    }
    settings.browserLibraryId ||= crypto.randomUUID();
    if (!Array.isArray(settings.voiceFavorites)) settings.voiceFavorites = [];
    if (!settings.voiceMetaCache || typeof settings.voiceMetaCache !== 'object') settings.voiceMetaCache = {};
    ctx().saveSettingsDebounced();

    const browserStore = new BrowserAudioStore(settings.browserLibraryId);
    let ttsApiKey = settings.savedApiKey || '';
    let llmApiKey = settings.savedLlmApiKey || '';

    const audio = new Audio();
    audio.preload = 'auto';
    const sampleAudio = new Audio();
    sampleAudio.preload = 'none';
    let playingSampleId = '';
    let currentCatalogView = 'favorites';
    let myCreatedVoices = [];
    let searchResultVoices = [];
    const inflightMeta = new Map();
    const logs = [];
    const debugRecords = [];
    const seenAuto = new Map();
    const activeAnalyses = new Map();
    const eventBindings = [];
    let inline;

    const engineOptionsHtml = SUGGESTED_ENGINES.map(m => `<option value="${m}">`).join('');

    // --- 1. Minimal launcher card in Extensions Settings (zero bloat) ---
    const extCard = document.createElement('section');
    extCard.id = 'fish-dialogue';
    extCard.innerHTML = `
<div class="fa-ext-mini">
  <div class="fa-ext-mini-head">
    <span class="fa-ext-title"><i class="fa-solid fa-headphones"></i> Fish 对话音声 Next</span>
    <span class="fa-pill">v${version}</span>
  </div>
  <label class="fa-ext-toggle"><input id="fa-ext-enabled" type="checkbox"><span>启用插件（关闭后隐藏所有语音按钮并停止自动解析）</span></label>
  <div class="fa-ext-mini-actions">
    <button id="fa-ext-open" type="button" class="menu_button">🎛 打开控制中心</button>
    <button id="fa-ext-reload" type="button" class="menu_button" title="拉取扩展更新后点此免刷新重载">🔄 热重载</button>
  </div>
  <small class="fa-ext-hint">也可从聊天框左下角「魔棒菜单」一键打开控制中心。</small>
</div>`;
    (document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings') || document.body).append(extCard);

    // --- 2. Glassmorphism 5-Tab Studio Overlay (non-modal div, safe in TauriTavern) ---
    const studio = document.createElement('div');
    studio.id = 'fa-studio-backdrop';
    studio.className = 'fa-studio-backdrop';
    studio.hidden = true;
    studio.innerHTML = `
<div class="fa-studio-modal" role="region" aria-label="Fish 对话音声 Next 控制中心">
  <header class="fa-studio-header">
    <div class="fa-studio-brand">
      <div class="fa-brand-icon"><i class="fa-solid fa-headphones"></i></div>
      <div class="fa-brand-title"><span>Fish 对话音声</span><span class="fa-pill">v${version}</span></div>
    </div>
    <div class="fa-studio-head-actions">
      <button id="fa-hot-reload" type="button" class="fa-btn fa-btn-ghost fa-btn-sm" title="在酒馆更新扩展后点此热重载">🔄 热重载</button>
      <button id="fa-studio-close" type="button" class="fa-btn fa-btn-icon" aria-label="关闭控制中心">✕</button>
    </div>
  </header>

  <div class="fa-status-strip">
    <span class="fa-status-dot"></span>
    <span id="fa-status" class="fa-studio-status">就绪</span>
  </div>

  <nav class="fa-studio-tabs" role="tablist">
    <button type="button" class="fa-tab-btn" data-tab="dashboard"><span class="fa-tab-ic">⚡</span><span class="fa-tab-tx">控制台</span></button>
    <button type="button" class="fa-tab-btn" data-tab="llm"><span class="fa-tab-ic">🧠</span><span class="fa-tab-tx">提示词</span></button>
    <button type="button" class="fa-tab-btn" data-tab="tts"><span class="fa-tab-ic">🎙</span><span class="fa-tab-tx">音色</span></button>
    <button type="button" class="fa-tab-btn" data-tab="debug"><span class="fa-tab-ic">🔍</span><span class="fa-tab-tx">检视</span></button>
    <button type="button" class="fa-tab-btn" data-tab="library"><span class="fa-tab-ic">💾</span><span class="fa-tab-tx">语音库</span></button>
  </nav>

  <div class="fa-studio-body">
    <!-- TAB 1: Dashboard -->
    <section class="fa-tab-pane" data-pane="dashboard">
      <div class="fa-grid-2">
        <div class="fa-card">
          <div class="fa-card-title">总开关与自动化</div>
          <label id="fa-master-wrap" class="fa-switch fa-master-switch"><input id="fa-enabled" type="checkbox"><span>🔌 启用 Fish 对话音声插件（总开关）</span></label>
          <label class="fa-switch"><input id="fa-auto-analyze" type="checkbox"><span>新回复自动旁路解析台词</span></label>
          <label class="fa-switch"><input id="fa-auto-synth" type="checkbox"><span>解析后自动后台合成并缓存</span></label>
          <label class="fa-switch"><input id="fa-ignore-user" type="checkbox"><span>自动跳过当前 User 台词（抢话流专用）</span></label>
          <label class="fa-switch"><input id="fa-fallback" type="checkbox"><span>未解析时兼容提取普通双引号（无情绪标签）</span></label>
        </div>
        <div class="fa-card">
          <div class="fa-card-title">楼层快捷操作</div>
          <label class="fa-field">
            <span>指定聊天楼层序号（留空默认最新 AI 回复）</span>
            <input id="fa-message" type="number" min="0" class="fa-input" placeholder="留空 = 最新 AI 回复">
          </label>
          <div class="fa-row">
            <button id="fa-analyze-latest" type="button" class="fa-btn fa-btn-primary">🧠 解析指定/最新楼层</button>
            <button id="fa-synth-latest" type="button" class="fa-btn">🎵 后台合成音频</button>
          </div>
          <div class="fa-row">
            <button id="fa-preview-default-dash" type="button" class="fa-btn fa-btn-ghost">▶ 试听默认音色</button>
            <button id="fa-stop-all" type="button" class="fa-btn fa-btn-danger-ghost">⏹ 停止播放与队列</button>
          </div>
        </div>
      </div>

      <div class="fa-card">
        <div class="fa-card-head">
          <div class="fa-card-title">实时合成进度</div>
          <button id="fa-cancel-generation" type="button" class="fa-btn fa-btn-sm">取消合成队列</button>
        </div>
        <div id="fa-progress-summary" class="fa-muted" role="status">尚无合成任务</div>
        <progress id="fa-progress-bar" class="fa-progress" max="1" value="0"></progress>
        <div id="fa-progress-list" class="fa-scroll-list"></div>
      </div>
    </section>

    <!-- TAB 2: Sidecar LLM & Prompt Studio -->
    <section class="fa-tab-pane" data-pane="llm" hidden>
      <div class="fa-card">
        <div class="fa-card-head fa-nowrap-head">
          <div class="fa-card-title">旁路 LLM 接口</div>
          <button id="fa-llm-test" type="button" class="fa-btn fa-btn-primary fa-btn-sm">⚡ 测试连通</button>
        </div>
        <div class="fa-grid-2">
          <label class="fa-field">
            <span>LLM Base URL（根地址 / /v1 / 完整端点均可）</span>
            <input id="fa-llm-base" class="fa-input" placeholder="https://api.openai.com/v1">
          </label>
          <label class="fa-field">
            <span>解析模型名称</span>
            <input id="fa-llm-model" class="fa-input" placeholder="gemini-2.5-flash / gpt-4o-mini">
          </label>
        </div>
        <div class="fa-row fa-field-inline">
          <label class="fa-field fa-flex-1">
            <span>LLM API Key</span>
            <input id="fa-llm-key" class="fa-input" type="password" autocomplete="off">
          </label>
          <button id="fa-llm-key-save" type="button" class="fa-btn">💾 保存 Key</button>
        </div>
        <label class="fa-field">
          <span>输出语音语言</span>
          <select id="fa-language" class="fa-input">
            <option value="ja">日语 (ja) · 推荐</option>
            <option value="zh">中文 (zh)</option>
            <option value="en">英语 (en)</option>
          </select>
        </label>
        <div class="fa-grid-2-tight">
          <label class="fa-field">
            <span>上下文条数（0–6）</span>
            <input id="fa-llm-ctx" type="number" min="0" max="6" class="fa-input">
          </label>
          <label class="fa-field">
            <span>Temperature（0.2–0.4）</span>
            <input id="fa-llm-temp" type="number" min="0" max="1.5" step="0.1" class="fa-input">
          </label>
        </div>
        <label class="fa-switch"><input id="fa-llm-proxy" type="checkbox"><span>旁路 LLM 请求走酒馆 CorsProxy（防浏览器跨域拦截）</span></label>
      </div>

      <div class="fa-card">
        <div class="fa-card-head">
          <div>
            <div class="fa-card-title">System Prompt 导演提示词工坊</div>
            <small id="fa-prompt-badge" class="fa-muted"></small>
          </div>
          <div class="fa-row">
            <button id="fa-preset-s3pro" type="button" class="fa-btn fa-btn-sm">🚀 载入 S3 Pro 模板</button>
            <button id="fa-preset-drama3" type="button" class="fa-btn fa-btn-sm">✨ 载入 Drama 3 ASMR 模板</button>
            <button id="fa-preset-s2" type="button" class="fa-btn fa-btn-sm">🎧 载入 S2 自然模板</button>
          </div>
        </div>
        <div class="fa-var-bar">
          <span class="fa-muted">点击插入变量：</span>
          <button type="button" class="fa-chip" data-var="{{language}}">{{language}}</button>
          <button type="button" class="fa-chip" data-var="{{speaker_guide}}">{{speaker_guide}}</button>
          <button type="button" class="fa-chip" data-var="{{user_skip_rule}}">{{user_skip_rule}}</button>
          <button type="button" class="fa-chip" data-var="{{known_speakers}}">{{known_speakers}}</button>
          <button type="button" class="fa-chip" data-var="{{char_name}}">{{char_name}}</button>
          <button type="button" class="fa-chip" data-var="{{user_name}}">{{user_name}}</button>
        </div>
        <textarea id="fa-llm-sysprompt" class="fa-textarea fa-code-area" rows="13" spellcheck="false"></textarea>
        <div class="fa-row">
          <button id="fa-prompt-save" type="button" class="fa-btn fa-btn-primary">💾 保存为自定义模板</button>
          <button id="fa-prompt-reset" type="button" class="fa-btn fa-btn-ghost">恢复内置自动适配</button>
        </div>
        <div class="fa-grid-2 fa-mt-10">
          <label class="fa-field">
            <span>追加补充提示词（可选，如角色读音锁定）</span>
            <textarea id="fa-llm-prompt" class="fa-textarea" rows="2" placeholder="例如：Always write 小夜 as さや in Japanese."></textarea>
          </label>
          <label class="fa-field">
            <span>正文预处理清洗正则（每行一条 /pattern/flags）</span>
            <textarea id="fa-llm-strip" class="fa-textarea" rows="2" placeholder="已内置清洗 &lt;acg_think&gt;、&lt;think&gt;、image###...###；可另填如 /^[\s\S]*?【Step 5[\s\S]*?』\s*/"></textarea>
          </label>
        </div>
      </div>
    </section>

    <!-- TAB 3: Fish Audio & Voices -->
    <section class="fa-tab-pane" data-pane="tts" hidden>
      <div class="fa-card">
        <div class="fa-card-title">Fish Audio API 与音质引擎</div>
        <div class="fa-grid-2">
          <label class="fa-field">
            <span>Fish Base URL（末尾带不带 /v1 均可）</span>
            <input id="fa-base" class="fa-input" placeholder="https://api.fish.audio">
          </label>
          <label class="fa-field">
            <span>语音引擎（支持自由输入新模型）</span>
            <input id="fa-model" class="fa-input" type="text" list="fa-engine-list" placeholder="s3-pro-free / s3-pro / drama-3">
            <datalist id="fa-engine-list">${engineOptionsHtml}</datalist>
          </label>
        </div>
        <div class="fa-row fa-mt-4">
          <span class="fa-muted">快捷切引擎：</span>
          <button type="button" class="fa-chip fa-engine-chip" data-engine="s3-pro-free">s3-pro-free（免费新旗舰）</button>
          <button type="button" class="fa-chip fa-engine-chip" data-engine="s3-pro">s3-pro（付费旗舰）</button>
          <button type="button" class="fa-chip fa-engine-chip" data-engine="drama-3">drama-3（ASMR/戏剧）</button>
          <button type="button" class="fa-chip fa-engine-chip" data-engine="s2.1-pro-free">s2.1-pro-free</button>
        </div>
        <div class="fa-row fa-field-inline fa-mt-8">
          <label class="fa-field fa-flex-1">
            <span>Fish API Key</span>
            <input id="fa-key" class="fa-input" type="password" autocomplete="off">
          </label>
          <button id="fa-key-save" type="button" class="fa-btn">💾 保存 Key</button>
        </div>
        <label class="fa-switch"><input id="fa-tts-proxy" type="checkbox"><span>Fish 请求走酒馆 CorsProxy（config.yaml 开启 enableCorsProxy: true）</span></label>
      </div>

      <div class="fa-card">
        <div class="fa-card-head fa-nowrap-head">
          <div class="fa-card-title">音质与采样参数</div>
          <span class="fa-pill">官网 Drama 3 对齐</span>
        </div>
        <div class="fa-grid-2-tight">
          <label class="fa-field">
            <span>音频格式</span>
            <select id="fa-tts-format" class="fa-input">
              <option value="mp3">MP3（推荐）</option>
              <option value="wav">WAV（无损）</option>
              <option value="opus">Opus（极小）</option>
            </select>
          </label>
          <label class="fa-field">
            <span>MP3 码率</span>
            <select id="fa-tts-bitrate" class="fa-input">
              <option value="192">192 kbps（高）</option>
              <option value="128">128 kbps（标准）</option>
              <option value="64">64 kbps（省流）</option>
            </select>
          </label>
        </div>
        <label class="fa-field">
          <span>延迟策略（latency）</span>
          <select id="fa-tts-latency" class="fa-input">
            <option value="balanced">balanced（官网默认）</option>
            <option value="normal">normal（稳态）</option>
          </select>
        </label>
        <label class="fa-field fa-mt-8">
          <div class="fa-range-head"><span>语速（1.00 = 官网原速，不发额外 prosody）</span><strong id="fa-tts-speed-val">1.00x</strong></div>
          <input id="fa-tts-speed" type="range" min="0.5" max="2.0" step="0.05" class="fa-range">
        </label>
        <label class="fa-switch"><input id="fa-tts-normalize" type="checkbox"><span>开启文本归一化 normalize（官网 Drama 3 默认关闭；开启可能影响日语拟声与标签）</span></label>
        <label class="fa-switch"><input id="fa-tts-adv" type="checkbox"><span>手动覆写高级采样参数（关闭时使用 Fish 官方服务端最优默认，强烈建议保持关闭）</span></label>
        <div id="fa-tts-adv-box" class="fa-grid-3 fa-adv-box" hidden>
          <label class="fa-field">
            <div class="fa-range-head"><span>Temperature</span><strong id="fa-tts-temp-val">0.70</strong></div>
            <input id="fa-tts-temp" type="range" min="0.1" max="1.0" step="0.05" class="fa-range">
          </label>
          <label class="fa-field">
            <div class="fa-range-head"><span>Top-P</span><strong id="fa-tts-topp-val">0.70</strong></div>
            <input id="fa-tts-topp" type="range" min="0.1" max="1.0" step="0.05" class="fa-range">
          </label>
          <label class="fa-field">
            <div class="fa-range-head"><span>切块长度</span><strong id="fa-tts-chunk-val">200</strong></div>
            <input id="fa-tts-chunk" type="range" min="100" max="300" step="10" class="fa-range">
          </label>
        </div>
      </div>

      <div class="fa-card">
        <div class="fa-card-head fa-nowrap-head">
          <div class="fa-card-title">默认音色与角色绑定</div>
          <div class="fa-row">
            <button id="fa-refresh-metas" type="button" class="fa-btn fa-btn-ghost fa-btn-sm" title="从 Fish 官网拉取所有已填 ID 的音色名称与头像">🔄 识别音色名</button>
            <button id="fa-preview-default" type="button" class="fa-btn fa-btn-primary fa-btn-sm">▶ 试听默认</button>
          </div>
        </div>
        <label class="fa-field">
          <span>默认音色 ID（未单独绑定音色的角色自动使用此音色）</span>
          <input id="fa-default" class="fa-input" placeholder="例如：4fc5826839014ca2acc77a408aa3260d">
        </label>
        <div id="fa-default-meta" class="fa-voice-meta-strip"></div>
        <div id="fa-voices" class="fa-voice-list"></div>
        <div class="fa-row">
          <button id="fa-add" type="button" class="fa-btn fa-btn-sm">＋ 添加角色</button>
          <button id="fa-import-speakers" type="button" class="fa-btn fa-btn-sm">从当前聊天导入角色名</button>
          <button id="fa-save-voices" type="button" class="fa-btn fa-btn-primary fa-btn-sm">💾 保存角色绑定</button>
        </div>
        <div class="fa-divider"></div>
        <label class="fa-switch"><input id="fa-block-enabled" type="checkbox"><span>启用额外角色屏蔽名单</span></label>
        <label class="fa-field">
          <span>屏蔽角色名（每行一个，精确匹配）</span>
          <textarea id="fa-block-names" class="fa-textarea" rows="2" placeholder="例如：旁白"></textarea>
        </label>
      </div>

      <div class="fa-card">
        <div class="fa-card-head fa-nowrap-head">
          <div class="fa-card-title">🎧 Fish Audio 音色库</div>
          <span class="fa-pill">免费原声试听</span>
        </div>
        <div class="fa-row fa-field-inline">
          <label class="fa-field fa-flex-1">
            <span>点卡片“🔗 绑定”时的目标角色</span>
            <select id="fa-bind-target" class="fa-input"></select>
          </label>
        </div>
        <div class="fa-subtabs">
          <button type="button" class="fa-subtab-btn is-active" data-cview="favorites">⭐ 我的收藏库</button>
          <button type="button" class="fa-subtab-btn" data-cview="mine">👤 我创建的</button>
          <button type="button" class="fa-subtab-btn" data-cview="discover">🌐 官网搜索</button>
        </div>

        <div id="fa-cat-ctrl-favorites" class="fa-cat-ctrl">
          <div class="fa-row">
            <button id="fa-sync-marks" type="button" class="fa-btn fa-btn-primary fa-btn-sm">☁️ 同步官网收藏</button>
            <button id="fa-sync-likes" type="button" class="fa-btn fa-btn-ghost fa-btn-sm">❤️ 同步官网点赞</button>
          </div>
          <div class="fa-row fa-field-inline">
            <input id="fa-fav-add-id" class="fa-input fa-flex-1" placeholder="粘贴 32 位音色 ID 或 fish.audio 链接">
            <button id="fa-fav-add-btn" type="button" class="fa-btn fa-btn-sm">＋ 拉取收藏</button>
          </div>
          <details id="fa-import-details" class="fa-import-box">
            <summary>📋 批量粘贴 ID / 官网 JSON 一键导入</summary>
            <textarea id="fa-import-text" class="fa-textarea fa-mt-4" rows="3" placeholder="支持粘贴：① 多个音色 ID 或 fish.audio 链接；② Fish 官网 DevTools 中 marks / likes 接口的完整 Response JSON"></textarea>
            <div class="fa-row fa-mt-4">
              <button id="fa-import-btn" type="button" class="fa-btn fa-btn-primary fa-btn-sm">📥 解析并导入收藏库</button>
              <small class="fa-muted">粘贴官网 JSON 时可直接还原全部名称、头像与试听链接</small>
            </div>
          </details>
        </div>

        <div id="fa-cat-ctrl-mine" class="fa-cat-ctrl" hidden>
          <div class="fa-row">
            <button id="fa-mine-sync" type="button" class="fa-btn fa-btn-primary fa-btn-sm">🔄 同步我创建的音色（含私密克隆）</button>
            <small class="fa-muted">直接使用已填 Fish API Key，无需重新登录</small>
          </div>
        </div>

        <div id="fa-cat-ctrl-discover" class="fa-cat-ctrl" hidden>
          <div class="fa-row fa-field-inline">
            <input id="fa-search-q" class="fa-input fa-flex-1" placeholder="输入角色/声优/风格关键词（留空看热门榜）">
            <select id="fa-search-lang" class="fa-input fa-lang-select">
              <option value="ja">日语 ja</option>
              <option value="zh">中文 zh</option>
              <option value="en">英语 en</option>
              <option value="">全部语言</option>
            </select>
            <button id="fa-search-btn" type="button" class="fa-btn fa-btn-primary fa-btn-sm">🔍 搜索</button>
          </div>
        </div>

        <div id="fa-catalog-grid" class="fa-catalog-grid"></div>
      </div>
    </section>

    <!-- TAB 4: Request Inspector -->
    <section class="fa-tab-pane" data-pane="debug" hidden>
      <div class="fa-card">
        <div class="fa-card-head">
          <div class="fa-card-title">完整请求体与响应检视（最近 20 条，Key 已脱敏）</div>
          <div class="fa-row">
            <button id="fa-debug-copy-tts" type="button" class="fa-btn fa-btn-sm">复制最新 TTS</button>
            <button id="fa-debug-copy-llm" type="button" class="fa-btn fa-btn-sm">复制最新 LLM</button>
            <button id="fa-debug-clear" type="button" class="fa-btn fa-btn-ghost fa-btn-sm">清空</button>
          </div>
        </div>
        <div id="fa-debug-list" class="fa-debug-list"></div>
      </div>
    </section>

    <!-- TAB 5: Audio Library & Logs -->
    <section class="fa-tab-pane" data-pane="library" hidden>
      <div class="fa-card">
        <div class="fa-card-head">
          <div>
            <div class="fa-card-title">本地语音库（浏览器 IndexedDB）</div>
            <small id="fa-library-path" class="fa-muted">点击刷新查看已缓存音频</small>
          </div>
          <button id="fa-library-refresh" type="button" class="fa-btn fa-btn-sm">🔄 刷新列表</button>
        </div>
        <div class="fa-row fa-field-inline">
          <label class="fa-field fa-flex-1">
            <span>最大保留数量（1–10000）</span>
            <input id="fa-limit" type="number" min="1" max="10000" value="200" class="fa-input">
          </label>
          <button id="fa-limit-save" type="button" class="fa-btn">保存并清理最旧音频</button>
        </div>
        <div id="fa-library-list" class="fa-scroll-list"></div>
      </div>

      <div class="fa-card">
        <div class="fa-card-head">
          <div class="fa-card-title">运行日志</div>
          <div class="fa-row">
            <button id="fa-log-export" type="button" class="fa-btn fa-btn-sm">导出日志</button>
            <button id="fa-log-clear" type="button" class="fa-btn fa-btn-ghost fa-btn-sm">清空</button>
          </div>
        </div>
        <pre id="fa-logs" class="fa-log-box"></pre>
      </div>
    </section>
  </div>
</div>`;
    document.body.append(studio);

    const $ = id => (id === 'audio' ? audio : studio.querySelector('#fa-' + id));
    function save() { ctx().saveSettingsDebounced(); }

    // --- Tab switching & Open/Close Studio ---
    function switchTab(tabName) {
        const target = studio.querySelector(`.fa-tab-btn[data-tab="${tabName}"]`) ? tabName : 'dashboard';
        for (const btn of studio.querySelectorAll('.fa-tab-btn')) {
            btn.classList.toggle('is-active', btn.dataset.tab === target);
        }
        for (const pane of studio.querySelectorAll('.fa-tab-pane')) {
            pane.hidden = pane.dataset.pane !== target;
        }
        if (target === 'llm') syncPromptTextarea();
        if (target === 'tts') {
            refreshBindTargetSelect();
            renderDefaultVoiceMeta();
            renderCatalogGrid();
            void resolveAllBoundVoiceMetas({ silent: true });
        }
        if (target === 'library') void refreshLibrary().catch(() => {});
    }

    function openStudio(tab) {
        studio.hidden = false;
        if (tab) switchTab(tab);
        else syncPromptTextarea();
    }

    function closeStudio() {
        studio.hidden = true;
    }

    for (const btn of studio.querySelectorAll('.fa-tab-btn')) {
        btn.addEventListener('click', event => {
            event.stopPropagation();
            switchTab(btn.dataset.tab);
        });
    }

    studio.querySelector('.fa-studio-modal').addEventListener('click', event => event.stopPropagation());
    studio.addEventListener('click', event => {
        if (event.target === studio) {
            event.stopPropagation();
            closeStudio();
        }
    });
    $('studio-close').addEventListener('click', event => {
        event.stopPropagation();
        closeStudio();
    });

    const onKeyDown = event => {
        if (event.key === 'Escape' && !studio.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closeStudio();
        }
    };
    document.addEventListener('keydown', onKeyDown);

    extCard.querySelector('#fa-ext-open').addEventListener('click', event => {
        event.stopPropagation();
        openStudio();
    });
    extCard.querySelector('#fa-ext-reload').addEventListener('click', async event => {
        event.stopPropagation();
        await reload({ keepOpen: !studio.hidden });
    });

    // --- 3. Mount Wand Menu Item (#extensionsMenu) ---
    let wandObserver = null;
    function ensureWandItem() {
        const menu = document.getElementById('extensionsMenu');
        if (!menu || document.getElementById('fa-wand-item')) return;
        const item = document.createElement('div');
        item.id = 'fa-wand-item';
        item.className = 'list-group-item flex-container flexGap5 interactable';
        item.setAttribute('role', 'button');
        item.tabIndex = 0;
        item.innerHTML = `<div class="fa-solid fa-headphones extensionsMenuExtensionButton"></div><span>Fish 对话音声 Next</span>`;
        const trigger = event => {
            event.preventDefault();
            event.stopPropagation();
            // Hide the wand popup menu cleanly if open.
            if (menu.style.display && menu.style.display !== 'none') {
                menu.style.display = 'none';
            }
            openStudio();
        };
        item.addEventListener('click', trigger);
        item.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') trigger(event);
        });
        menu.append(item);
    }
    ensureWandItem();
    if (!document.getElementById('fa-wand-item')) {
        wandObserver = new MutationObserver(() => {
            ensureWandItem();
            if (document.getElementById('fa-wand-item')) {
                wandObserver?.disconnect();
                wandObserver = null;
            }
        });
        wandObserver.observe(document.body, { childList: true, subtree: true });
    }

    // --- Logging & Non-modal Toast ---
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
        const logsEl = $('logs');
        if (logsEl) logsEl.textContent = logs.join('\n');
        if (level === 'ERROR' || level === 'WARN' || level === 'INFO') {
            const statusEl = $('status');
            if (statusEl) {
                statusEl.textContent = safe;
                statusEl.classList.toggle('fa-status-error', level === 'ERROR');
                statusEl.classList.toggle('fa-status-warn', level === 'WARN');
            }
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
        const el = $(id);
        if (!el) return;
        el.addEventListener('click', async event => {
            event.stopPropagation();
            el.disabled = true;
            try { await fn(event); } catch (e) { log('ERROR', e.message); }
            finally { if ($(id)) el.disabled = false; }
        });
    }

    click('hot-reload', async () => {
        log('INFO', '正在热重载插件…');
        await reload({ keepOpen: true });
    });

    // --- Debug Inspector ---
    function recordDebug(entry) {
        debugRecords.unshift({ ...entry, at: new Date().toLocaleTimeString() });
        if (debugRecords.length > 20) debugRecords.length = 20;
        renderDebugList();
    }

    function renderDebugList() {
        const list = $('debug-list');
        if (!list) return;
        if (!debugRecords.length) {
            list.innerHTML = '<div class="fa-muted">尚无请求记录，触发一次解析或播音后即可在此查看完整请求体。</div>';
            return;
        }
        const frag = document.createDocumentFragment();
        for (const rec of debugRecords) {
            const box = document.createElement('details');
            box.className = 'fa-debug-item';
            const sum = document.createElement('summary');
            const previewText = rec.kind === 'TTS'
                ? String(rec.body?.text || '').slice(0, 38)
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

    // --- Audio API & Queues ---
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
    click('stop-all', () => { stopAll(); log('INFO', '已停止播放与合成队列'); });
    const progressTimer = setInterval(() => { if (generator.running) renderProgress(); }, 1000);

    const queue = new SpeechQueue({
        audio: $('audio'),
        log,
        changed(q) {
            const statusEl = $('status');
            if (statusEl) {
                statusEl.textContent = q.error || (q.running
                    ? `播放中：${q.current?.speaker || '默认'} · 剩余 ${q.items.length} 句${q.paused ? ' · 已暂停' : ''}`
                    : '就绪');
            }
            const pvLabel = q.running && q.current?.preview ? '⏹ 停止试听' : '▶ 试听默认音色';
            if ($('preview-default')) $('preview-default').textContent = pvLabel;
            if ($('preview-default-dash')) $('preview-default-dash').textContent = pvLabel;
            inline?.schedule();
        },
        async synthesize(item, signal) {
            if (isBlocked(item.speaker, settings, ctx().name1)) throw new Error('该角色已屏蔽');
            if (item.libraryId) return api('audio', { id: item.libraryId }, signal);
            item.task ||= generator.submit(item);
            return generator.take(item.task, signal);
        },
    });

    const triggerPreview = () => {
        if (queue.running && queue.current?.preview) {
            queue.stop();
            return;
        }
        const item = defaultVoicePreview(settings);
        queue.stop();
        queue.enqueue([item]);
    };
    click('preview-default', triggerPreview);
    click('preview-default-dash', triggerPreview);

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
            format: settings.ttsFormat || 'mp3',
            mp3Bitrate: settings.ttsBitrate || 192,
            latency: settings.ttsLatency || 'balanced',
            normalize: Boolean(settings.ttsNormalize),
            advancedOverride: Boolean(settings.ttsAdvancedOverride),
            chunkLength: settings.ttsChunkLength,
            speed: settings.ttsSpeed,
            temperature: settings.ttsTemperature,
            topP: settings.ttsTopP,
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
        const existing = storedDialogueFor(message);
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
        const isCustom = Boolean(String(settings.llmSystemPromptOverride || '').trim());
        const promptMode = isCustom
            ? '自定义模板'
            : (isDrama3Engine(settings.model) ? 'Drama 3 ASMR 模板' : (isS3ProEngine(settings.model) ? 'S3 Pro 模板' : 'S2 自然模板'));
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

            if (controller.signal.aborted || !c.chat.includes(message) || quickDigest(message.mes) !== rev) return [];

            message.extra ||= {};
            const payload = {
                version: 2,
                id: globalThis.crypto?.randomUUID?.() || c.uuidv4(),
                revision: rev,
                swipeId: message.swipe_id,
                language: settings.language,
                status: 'ready',
                error: '',
                analyzedAt: Date.now(),
                segments,
            };
            message.extra.fish_dialogue = payload;
            const byRev = (message.extra.fish_dialogue_by_rev && typeof message.extra.fish_dialogue_by_rev === 'object')
                ? message.extra.fish_dialogue_by_rev
                : {};
            byRev[rev] = payload;
            const revKeys = Object.keys(byRev);
            if (revKeys.length > 8) {
                for (const oldKey of revKeys.slice(0, revKeys.length - 8)) delete byRev[oldKey];
            }
            message.extra.fish_dialogue_by_rev = byRev;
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

    // --- Form bindings ---
    function bind(id, name, type = 'text', onChange = null) {
        const el = $(id);
        if (!el) return;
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
            if (['baseUrl', 'model', 'defaultVoice', 'ttsUseProxy', 'ttsFormat', 'ttsBitrate', 'ttsLatency', 'ttsNormalize', 'ttsAdvancedOverride', 'ttsSpeed', 'ttsChunkLength', 'ttsTemperature', 'ttsTopP'].includes(name)) stopAll();
            if (['blockEnabled', 'blockedNames', 'fallback', 'ignoreUser'].includes(name)) {
                stopAll();
                inline?.schedule();
            }
            onChange?.(value);
        });
    }

    function updateRangeDisplays() {
        $('tts-speed-val').textContent = `${Number(settings.ttsSpeed || 1).toFixed(2)}x`;
        $('tts-temp-val').textContent = Number(settings.ttsTemperature || 0.7).toFixed(2);
        $('tts-topp-val').textContent = Number(settings.ttsTopP || 0.7).toFixed(2);
        $('tts-chunk-val').textContent = String(Math.round(Number(settings.ttsChunkLength || 200)));
        $('tts-adv-box').hidden = !settings.ttsAdvancedOverride;
    }

    const extEnabledEl = extCard.querySelector('#fa-ext-enabled');
    function syncEnabledUI() {
        const on = settings.enabled !== false;
        if ($('enabled')) $('enabled').checked = on;
        if (extEnabledEl) extEnabledEl.checked = on;
        $('master-wrap')?.classList.toggle('is-off', !on);
        studio.querySelector('.fa-status-dot')?.classList.toggle('is-off', !on);
    }
    function setEnabled(nextOn) {
        const on = Boolean(nextOn);
        settings.enabled = on;
        save();
        syncEnabledUI();
        if (!on) {
            cancelAllAnalyses();
            stopAll();
            inline?.schedule();
            log('INFO', '插件总开关已关闭（已隐藏聊天内语音按钮并停止自动解析）');
        } else {
            inline?.schedule();
            log('INFO', '插件总开关已开启');
        }
    }
    syncEnabledUI();
    $('enabled')?.addEventListener('change', e => setEnabled(e.target.checked));
    extEnabledEl?.addEventListener('change', e => setEnabled(e.target.checked));

    bind('auto-analyze', 'autoAnalyze', 'checkbox');
    bind('auto-synth', 'autoSynthesize', 'checkbox');
    bind('llm-base', 'llmBaseUrl');
    bind('llm-model', 'llmModel');
    bind('llm-proxy', 'llmUseProxy', 'checkbox');
    bind('language', 'language', 'select', () => { if (!settings.llmSystemPromptOverride) syncPromptTextarea(); });
    bind('llm-ctx', 'llmContextCount', 'number');
    bind('llm-temp', 'llmTemperature', 'number');
    bind('llm-prompt', 'llmCustomPrompt');
    bind('llm-strip', 'llmStripPatterns');
    bind('ignore-user', 'ignoreUser', 'checkbox');
    bind('fallback', 'fallback', 'checkbox');

    bind('base', 'baseUrl');
    bind('model', 'model', 'text', () => { if (!settings.llmSystemPromptOverride) syncPromptTextarea(); });
    bind('tts-proxy', 'ttsUseProxy', 'checkbox');
    bind('tts-format', 'ttsFormat', 'select');
    bind('tts-bitrate', 'ttsBitrate', 'number');
    bind('tts-latency', 'ttsLatency', 'select');
    bind('tts-normalize', 'ttsNormalize', 'checkbox');
    bind('tts-adv', 'ttsAdvancedOverride', 'checkbox', updateRangeDisplays);
    bind('tts-speed', 'ttsSpeed', 'number', updateRangeDisplays);
    bind('tts-temp', 'ttsTemperature', 'number', updateRangeDisplays);
    bind('tts-topp', 'ttsTopP', 'number', updateRangeDisplays);
    bind('tts-chunk', 'ttsChunkLength', 'number', updateRangeDisplays);
    bind('default', 'defaultVoice');
    bind('block-enabled', 'blockEnabled', 'checkbox');
    bind('block-names', 'blockedNames');
    updateRangeDisplays();

    for (const chip of studio.querySelectorAll('.fa-engine-chip')) {
        chip.addEventListener('click', event => {
            event.stopPropagation();
            const eng = chip.dataset.engine;
            $('model').value = eng;
            settings.model = eng;
            save();
            stopAll();
            if (!settings.llmSystemPromptOverride) syncPromptTextarea();
            log('INFO', `语音引擎已切换为 ${eng}`);
        });
    }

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

    // --- Prompt Studio ---
    function updatePromptBadge() {
        const isCustom = Boolean(String(settings.llmSystemPromptOverride || '').trim());
        const badge = $('prompt-badge');
        if (!badge) return;
        const autoMode = isDrama3Engine(settings.model)
            ? 'Drama 3 ASMR 满血版'
            : (isS3ProEngine(settings.model) ? 'S3 Pro 精准表演版' : 'S2 自然版');
        badge.textContent = isCustom
            ? '当前：自定义模板（已完全接管）'
            : `当前：内置自动适配（${autoMode}）`;
        badge.classList.toggle('fa-badge-custom', isCustom);
    }

    function syncPromptTextarea() {
        const area = $('llm-sysprompt');
        if (!area) return;
        area.value = String(settings.llmSystemPromptOverride || '').trim()
            || buildDefaultSystemPromptTemplate({ language: settings.language || 'ja', ttsModel: settings.model || 's2.1-pro-free' });
        updatePromptBadge();
    }
    syncPromptTextarea();

    for (const chip of studio.querySelectorAll('.fa-chip[data-var]')) {
        chip.addEventListener('click', event => {
            event.stopPropagation();
            const area = $('llm-sysprompt');
            const token = chip.dataset.var;
            const start = area.selectionStart ?? area.value.length;
            const end = area.selectionEnd ?? area.value.length;
            area.value = area.value.slice(0, start) + token + area.value.slice(end);
            area.focus();
            area.selectionStart = area.selectionEnd = start + token.length;
        });
    }

    click('preset-s3pro', () => {
        $('llm-sysprompt').value = buildDefaultSystemPromptTemplate({
            language: settings.language || 'ja',
            ttsModel: 's3-pro-free',
            preset: 's3-pro',
        });
        log('INFO', '已载入 S3 Pro 精准表演模板（支持 7 种词级标签，点“保存为自定义模板”即可锁定生效）');
    });

    click('preset-drama3', () => {
        $('llm-sysprompt').value = buildDefaultSystemPromptTemplate({
            language: settings.language || 'ja',
            ttsModel: 'drama-3',
            preset: 'drama3-asmr',
        });
        log('INFO', '已载入 Drama 3 ASMR 满血导演模板（点“保存为自定义模板”即可锁定生效）');
    });

    click('preset-s2', () => {
        $('llm-sysprompt').value = buildDefaultSystemPromptTemplate({
            language: settings.language || 'ja',
            ttsModel: 's2.1-pro-free',
            preset: 's2',
        });
        log('INFO', '已载入 S2 自然版模板（点“保存为自定义模板”即可锁定生效）');
    });

    click('prompt-save', () => {
        const text = $('llm-sysprompt').value.trim();
        settings.llmSystemPromptOverride = text;
        save();
        updatePromptBadge();
        log('INFO', text ? '自定义 LLM 系统提示词已保存并生效' : '内容为空，已切回内置自动适配');
    });

    click('prompt-reset', () => {
        settings.llmSystemPromptOverride = '';
        save();
        syncPromptTextarea();
        log('INFO', '已恢复内置自动适配模板（按当前语音引擎自动切换 Drama 3 / S2）');
    });

    click('analyze-latest', async () => {
        const { id } = resolveTargetMessage();
        await analyzeMessageById(id, { force: true, autoSynthAfter: settings.autoSynthesize });
    });

    click('synth-latest', () => {
        const { id } = resolveTargetMessage();
        synthesizeMessageById(id);
    });

    // --- Voice Catalog & Visual Voice Bindings ---
    function createAvatarEl(meta, fallbackLabel = '?') {
        const wrap = document.createElement('div');
        wrap.className = 'fa-avatar';
        const letter = String(meta?.title || fallbackLabel || '?').trim().slice(0, 1).toUpperCase() || '?';
        const showLetter = () => {
            wrap.replaceChildren();
            wrap.textContent = letter;
        };
        if (meta?.coverImage) {
            const img = document.createElement('img');
            img.src = meta.coverImage;
            img.alt = meta.title || '';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.onerror = showLetter;
            wrap.append(img);
        } else {
            showLetter();
        }
        return wrap;
    }

    function stopSampleAudio() {
        sampleAudio.pause();
        sampleAudio.removeAttribute('src');
        playingSampleId = '';
        renderCatalogGrid();
        renderDefaultVoiceMeta();
        refreshAllVoiceRowVisuals();
    }

    sampleAudio.addEventListener('ended', stopSampleAudio);
    sampleAudio.addEventListener('error', () => {
        if (playingSampleId) log('WARN', '该音色官网原声样本无法直接播放（可能被跨域拦截），可点“试听默认”试听');
        stopSampleAudio();
    });

    async function toggleSamplePlay(meta) {
        if (!meta?.sampleUrl) {
            log('WARN', '该音色暂无官网免费原声样本，可设为默认后点“试听默认”');
            return;
        }
        if (playingSampleId === meta.id) {
            stopSampleAudio();
            return;
        }
        queue.stop();
        playingSampleId = meta.id;
        sampleAudio.src = meta.sampleUrl;
        renderCatalogGrid();
        renderDefaultVoiceMeta();
        refreshAllVoiceRowVisuals();
        try {
            await sampleAudio.play();
        } catch {
            log('WARN', '浏览器拦截了样本播放，请重试');
            stopSampleAudio();
        }
    }

    function cacheVoiceMeta(meta) {
        if (!meta?.id) return null;
        settings.voiceMetaCache[meta.id] = meta;
        const keys = Object.keys(settings.voiceMetaCache);
        if (keys.length > 300) {
            const keep = new Set([settings.defaultVoice, ...Object.values(settings.voices || {}), ...settings.voiceFavorites]);
            for (const k of keys) {
                if (!keep.has(k) && Object.keys(settings.voiceMetaCache).length > 250) {
                    delete settings.voiceMetaCache[k];
                }
            }
        }
        save();
        return meta;
    }

    async function ensureVoiceMeta(id, { force = false, silent = true } = {}) {
        const cleanId = String(id || '').trim();
        if (!cleanId) return null;
        const cached = settings.voiceMetaCache[cleanId];
        if (!force && cached && (Date.now() - (cached.fetchedAt || 0) < 7 * 86400 * 1000)) {
            return cached;
        }
        if (!ttsApiKey) {
            if (!silent) throw new Error('请先填写 Fish API Key');
            return cached || null;
        }
        if (inflightMeta.has(cleanId)) return inflightMeta.get(cleanId);
        const promise = fetchVoiceById(cleanId, {
            baseUrl: settings.baseUrl,
            apiKey: ttsApiKey,
            useProxy: settings.ttsUseProxy !== false,
        }).then(meta => {
            cacheVoiceMeta(meta);
            renderDefaultVoiceMeta();
            refreshAllVoiceRowVisuals();
            renderCatalogGrid();
            return meta;
        }).catch(err => {
            if (!silent) throw err;
            return cached || null;
        }).finally(() => {
            inflightMeta.delete(cleanId);
        });
        inflightMeta.set(cleanId, promise);
        return promise;
    }

    async function resolveAllBoundVoiceMetas({ force = false, silent = true } = {}) {
        const ids = new Set();
        if (settings.defaultVoice) ids.add(settings.defaultVoice);
        for (const v of Object.values(settings.voices || {})) {
            const vid = typeof v === 'string' ? v : v?.default;
            if (vid) ids.add(vid);
        }
        for (const row of $('voices').children) {
            const vid = row.querySelector('.fa-voice-id-input')?.value.trim();
            if (vid) ids.add(vid);
        }
        for (const fav of settings.voiceFavorites) if (fav) ids.add(fav);
        const list = [...ids];
        for (const id of list) {
            await ensureVoiceMeta(id, { force, silent });
        }
    }

    function getCatalogOptionsList() {
        const ids = [];
        const seen = new Set();
        const push = id => {
            const clean = String(id || '').trim();
            if (!clean || seen.has(clean)) return;
            seen.add(clean);
            ids.push(clean);
        };
        for (const id of settings.voiceFavorites) push(id);
        for (const m of myCreatedVoices) push(m.id);
        push(settings.defaultVoice);
        for (const id of Object.keys(settings.voiceMetaCache || {})) push(id);
        return ids.map(id => settings.voiceMetaCache[id] || { id, title: id.slice(0, 10) + '…', languages: [] });
    }

    function populateVoicePickerSelect(selectEl, currentId) {
        const opts = getCatalogOptionsList();
        selectEl.replaceChildren();
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '从音色库选择（留空用默认）';
        selectEl.append(blank);
        for (const meta of opts) {
            const opt = document.createElement('option');
            opt.value = meta.id;
            const langTag = meta.languages?.length ? ` [${meta.languages.slice(0, 2).join('/')}]` : '';
            opt.textContent = `${meta.title}${langTag}`;
            if (meta.id === currentId) opt.selected = true;
            selectEl.append(opt);
        }
        if (currentId && !opts.some(o => o.id === currentId)) {
            const custom = document.createElement('option');
            custom.value = currentId;
            custom.textContent = `未命名 (${currentId.slice(0, 8)}…)`;
            custom.selected = true;
            selectEl.append(custom);
        }
    }

    function renderVoiceMetaStrip(container, id, emptyText = '未填写默认音色 ID') {
        if (!container) return;
        const cleanId = String(id || '').trim();
        container.replaceChildren();
        if (!cleanId) {
            const hint = document.createElement('span');
            hint.className = 'fa-muted';
            hint.textContent = emptyText;
            container.append(hint);
            return;
        }
        const meta = settings.voiceMetaCache[cleanId];
        container.append(createAvatarEl(meta, cleanId));
        const info = document.createElement('div');
        info.className = 'fa-meta-info';
        const title = document.createElement('div');
        title.className = 'fa-meta-title';
        title.textContent = meta?.title || '未识别音色（点“识别音色名”拉取）';
        const sub = document.createElement('div');
        sub.className = 'fa-meta-sub';
        const langs = meta?.languages?.length ? meta.languages.join('/').toUpperCase() + ' · ' : '';
        sub.textContent = `${langs}${cleanId.slice(0, 12)}…`;
        info.append(title, sub);
        container.append(info);

        if (meta?.sampleUrl) {
            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'fa-btn fa-btn-ghost fa-btn-sm';
            playBtn.textContent = playingSampleId === cleanId ? '⏹ 停止' : '▶ 原声';
            playBtn.onclick = e => { e.stopPropagation(); void toggleSamplePlay(meta); };
            container.append(playBtn);
        }
    }

    function renderDefaultVoiceMeta() {
        renderVoiceMetaStrip($('default-meta'), settings.defaultVoice, '请填写默认音色 ID，或在下方音色库点“设为默认”');
    }

    function refreshAllVoiceRowVisuals() {
        for (const row of $('voices').children) {
            const idInput = row.querySelector('.fa-voice-id-input');
            const strip = row.querySelector('.fa-voice-row-meta');
            const picker = row.querySelector('.fa-voice-picker');
            const vid = idInput?.value.trim() || '';
            if (strip) renderVoiceMetaStrip(strip, vid, '跟随默认音色');
            if (picker) populateVoicePickerSelect(picker, vid);
        }
    }

    function refreshBindTargetSelect() {
        const sel = $('bind-target');
        if (!sel) return;
        const prev = sel.value;
        const names = new Set(collectKnownSpeakers());
        for (const row of $('voices').children) {
            const n = row.querySelector('.fa-voice-name-input')?.value.trim();
            if (n) names.add(n);
        }
        sel.replaceChildren();
        const list = [...names];
        if (!list.length) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = '（请先添加角色或进入聊天）';
            sel.append(opt);
            return;
        }
        for (const name of list) {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            sel.append(opt);
        }
        if (prev && names.has(prev)) sel.value = prev;
        else if (ctx().name2 && names.has(ctx().name2)) sel.value = ctx().name2;
    }

    function addVoiceRow(name = '', voice = '') {
        const row = document.createElement('div');
        row.className = 'fa-voice-card';

        const top = document.createElement('div');
        top.className = 'fa-row';
        const nameInput = document.createElement('input');
        nameInput.className = 'fa-input fa-flex-1 fa-voice-name-input';
        nameInput.placeholder = '角色名（与聊天中角色一致）';
        nameInput.value = name;
        nameInput.addEventListener('input', refreshBindTargetSelect);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'fa-btn fa-btn-ghost fa-btn-sm';
        remove.textContent = '删除';
        remove.onclick = e => { e.stopPropagation(); row.remove(); refreshBindTargetSelect(); };
        top.append(nameInput, remove);

        const strip = document.createElement('div');
        strip.className = 'fa-voice-meta-strip fa-voice-row-meta';

        const bottom = document.createElement('div');
        bottom.className = 'fa-grid-2-tight';
        const picker = document.createElement('select');
        picker.className = 'fa-input fa-voice-picker';
        const idInput = document.createElement('input');
        idInput.className = 'fa-input fa-voice-id-input';
        idInput.placeholder = '音色 ID（留空用默认）';
        idInput.value = voice;

        picker.addEventListener('change', () => {
            idInput.value = picker.value;
            renderVoiceMetaStrip(strip, idInput.value, '跟随默认音色');
            if (idInput.value) void ensureVoiceMeta(idInput.value, { silent: true });
        });
        idInput.addEventListener('change', () => {
            const vid = idInput.value.trim();
            populateVoicePickerSelect(picker, vid);
            renderVoiceMetaStrip(strip, vid, '跟随默认音色');
            if (vid.length >= 16) void ensureVoiceMeta(vid, { silent: true });
        });

        bottom.append(picker, idInput);
        row.append(top, strip, bottom);
        $('voices').append(row);

        populateVoicePickerSelect(picker, voice);
        renderVoiceMetaStrip(strip, voice, '跟随默认音色');
        refreshBindTargetSelect();
        return row;
    }

    function bindVoiceToCharacter(speakerName, voiceId, meta) {
        const cleanSpeaker = String(speakerName || '').trim();
        const cleanVoice = String(voiceId || '').trim();
        if (!cleanSpeaker) throw new Error('请先在“目标角色”里选择或添加一个角色');
        if (meta) cacheVoiceMeta(meta);

        let targetRow = [...$('voices').children].find(
            r => r.querySelector('.fa-voice-name-input')?.value.trim() === cleanSpeaker,
        );
        if (!targetRow) targetRow = addVoiceRow(cleanSpeaker, cleanVoice);
        else {
            const idInput = targetRow.querySelector('.fa-voice-id-input');
            idInput.value = cleanVoice;
        }
        settings.voices[cleanSpeaker] = cleanVoice;
        stopAll();
        save();
        refreshAllVoiceRowVisuals();
        log('INFO', `已将音色「${meta?.title || cleanVoice.slice(0, 8)}」绑定给角色「${cleanSpeaker}」`);
    }

    function toggleFavorite(meta) {
        if (!meta?.id) return;
        cacheVoiceMeta(meta);
        const idx = settings.voiceFavorites.indexOf(meta.id);
        if (idx >= 0) {
            settings.voiceFavorites.splice(idx, 1);
            log('INFO', `已从收藏库移除「${meta.title}」`);
        } else {
            settings.voiceFavorites.unshift(meta.id);
            log('INFO', `已收藏音色「${meta.title}」`);
        }
        save();
        refreshAllVoiceRowVisuals();
        renderCatalogGrid();
    }

    function renderCatalogCard(meta) {
        const card = document.createElement('div');
        card.className = 'fa-cat-card';

        const head = document.createElement('div');
        head.className = 'fa-cat-head';
        head.append(createAvatarEl(meta, meta.id));

        const info = document.createElement('div');
        info.className = 'fa-cat-info';
        const title = document.createElement('div');
        title.className = 'fa-cat-title';
        title.textContent = meta.title;
        title.title = `${meta.title} (${meta.id})`;

        const badges = document.createElement('div');
        badges.className = 'fa-cat-badges';
        for (const lang of (meta.languages || []).slice(0, 3)) {
            const b = document.createElement('span');
            b.className = 'fa-mini-tag';
            b.textContent = lang.toUpperCase();
            badges.append(b);
        }
        if (meta.visibility === 'private') {
            const b = document.createElement('span');
            b.className = 'fa-mini-tag fa-tag-private';
            b.textContent = '私密';
            badges.append(b);
        }
        if (meta.taskCount > 0) {
            const c = document.createElement('span');
            c.className = 'fa-muted';
            c.textContent = meta.taskCount >= 1000 ? `${(meta.taskCount / 1000).toFixed(1)}k次` : `${meta.taskCount}次`;
            badges.append(c);
        }
        info.append(title, badges);
        head.append(info);

        const actions = document.createElement('div');
        actions.className = 'fa-cat-actions';

        if (meta.sampleUrl) {
            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'fa-btn fa-btn-ghost fa-btn-sm';
            playBtn.textContent = playingSampleId === meta.id ? '⏹ 停' : '▶ 原声';
            playBtn.onclick = e => { e.stopPropagation(); void toggleSamplePlay(meta); };
            actions.append(playBtn);
        }

        const defBtn = document.createElement('button');
        defBtn.type = 'button';
        defBtn.className = 'fa-btn fa-btn-sm';
        defBtn.textContent = settings.defaultVoice === meta.id ? '✓ 默认' : '设为默认';
        defBtn.onclick = e => {
            e.stopPropagation();
            cacheVoiceMeta(meta);
            settings.defaultVoice = meta.id;
            $('default').value = meta.id;
            stopAll();
            save();
            renderDefaultVoiceMeta();
            renderCatalogGrid();
            log('INFO', `已将「${meta.title}」设为默认音色`);
        };
        actions.append(defBtn);

        const bindBtn = document.createElement('button');
        bindBtn.type = 'button';
        bindBtn.className = 'fa-btn fa-btn-primary fa-btn-sm';
        bindBtn.textContent = '🔗 绑定';
        bindBtn.onclick = e => {
            e.stopPropagation();
            try { bindVoiceToCharacter($('bind-target').value, meta.id, meta); }
            catch (err) { log('ERROR', err.message); }
        };
        actions.append(bindBtn);

        const isFav = settings.voiceFavorites.includes(meta.id);
        const favBtn = document.createElement('button');
        favBtn.type = 'button';
        favBtn.className = 'fa-btn fa-btn-ghost fa-btn-sm';
        favBtn.textContent = isFav ? '★ 已藏' : '☆ 收藏';
        favBtn.onclick = e => { e.stopPropagation(); toggleFavorite(meta); };
        actions.append(favBtn);

        card.append(head, actions);
        return card;
    }

    function renderCatalogGrid() {
        const grid = $('catalog-grid');
        if (!grid) return;
        let items = [];
        let emptyHint = '';
        if (currentCatalogView === 'favorites') {
            items = settings.voiceFavorites.map(id => settings.voiceMetaCache[id] || { id, title: id.slice(0, 12) + '…', languages: [] });
            emptyHint = '收藏库还是空的：点上方“☁️ 同步官网收藏”拉取 Fish 官网收藏，或粘贴 ID / 链接添加。';
        } else if (currentCatalogView === 'mine') {
            items = myCreatedVoices;
            emptyHint = '点上方“🔄 同步我创建的音色”拉取你账号创建的公/私密音色。';
        } else {
            items = searchResultVoices;
            emptyHint = '点上方“🔍 搜索”浏览 Fish Audio 官网热门音色（支持直接免费试听原声）。';
        }
        if (!items.length) {
            grid.innerHTML = `<div class="fa-muted fa-cat-empty">${emptyHint}</div>`;
            return;
        }
        const frag = document.createDocumentFragment();
        for (const meta of items) frag.append(renderCatalogCard(meta));
        grid.replaceChildren(frag);
    }

    for (const btn of studio.querySelectorAll('.fa-subtab-btn')) {
        btn.addEventListener('click', event => {
            event.stopPropagation();
            currentCatalogView = btn.dataset.cview;
            for (const b of studio.querySelectorAll('.fa-subtab-btn')) {
                b.classList.toggle('is-active', b.dataset.cview === currentCatalogView);
            }
            for (const view of ['favorites', 'mine', 'discover']) {
                const ctrl = $(`cat-ctrl-${view}`);
                if (ctrl) ctrl.hidden = view !== currentCatalogView;
            }
            renderCatalogGrid();
        });
    }

    $('default').addEventListener('change', () => {
        renderDefaultVoiceMeta();
        if (settings.defaultVoice?.length >= 16) void ensureVoiceMeta(settings.defaultVoice, { silent: true });
    });

    click('refresh-metas', async () => {
        log('INFO', '正在从 Fish Audio 官网识别所有音色名称与头像…');
        await resolveAllBoundVoiceMetas({ force: true, silent: false });
        renderDefaultVoiceMeta();
        refreshAllVoiceRowVisuals();
        renderCatalogGrid();
        log('INFO', '音色名称与头像已更新');
    });

    function mergeIntoFavorites(metas) {
        let added = 0;
        const incomingIds = [];
        for (const meta of metas) {
            if (!meta?.id) continue;
            cacheVoiceMeta(meta);
            incomingIds.push(meta.id);
            if (!settings.voiceFavorites.includes(meta.id)) added += 1;
        }
        const rest = settings.voiceFavorites.filter(id => !incomingIds.includes(id));
        settings.voiceFavorites = [...new Set([...incomingIds, ...rest])];
        save();
        renderDefaultVoiceMeta();
        refreshAllVoiceRowVisuals();
        renderCatalogGrid();
        return { synced: incomingIds.length, added };
    }

    async function runOfficialCollectionSync(kind) {
        const label = kind === 'likes' ? '官网点赞' : '官网收藏';
        const fetcherFn = kind === 'likes' ? listLikedVoices : listMarkedVoices;
        log('INFO', `正在从 Fish Audio 同步你的${label}…`);
        try {
            const res = await fetcherFn({
                baseUrl: settings.baseUrl,
                apiKey: ttsApiKey,
                useProxy: settings.ttsUseProxy !== false,
                pageSize: 30,
                maxPages: 5,
            });
            if (!res.items.length) {
                log('INFO', `同步完成：你的 Fish Audio ${label}目前为空`);
                return;
            }
            const { synced, added } = mergeIntoFavorites(res.items);
            log('INFO', `已同步 ${synced} 个${label}音色（新增收藏 ${added} 个）`);
        } catch (err) {
            if (err?.status === 401 || err?.status === 403) {
                const details = $('import-details');
                if (details) details.open = true;
            }
            throw err;
        }
    }

    click('sync-marks', () => runOfficialCollectionSync('marks'));
    click('sync-likes', () => runOfficialCollectionSync('likes'));

    click('fav-add-btn', async () => {
        const rawInput = $('fav-add-id').value.trim();
        const voiceId = extractVoiceId(rawInput);
        if (!voiceId) throw new Error('请先粘贴 32 位音色 ID 或 fish.audio 链接');
        log('INFO', `正在拉取音色 ${voiceId} 的名称与头像…`);
        const meta = await ensureVoiceMeta(voiceId, { force: true, silent: false });
        mergeIntoFavorites([meta]);
        $('fav-add-id').value = '';
        log('INFO', `已拉取并收藏音色「${meta.title}」`);
    });

    click('import-btn', async () => {
        const raw = $('import-text').value.trim();
        if (!raw) throw new Error('请先粘贴音色 ID、链接或官网 marks/likes 的 Response JSON');
        const { metas, idsOnly } = parseImportedVoices(raw);
        if (metas.length) {
            const { synced, added } = mergeIntoFavorites(metas);
            $('import-text').value = '';
            const details = $('import-details');
            if (details) details.open = false;
            log('INFO', `已从 JSON 导入 ${synced} 个音色（新增收藏 ${added} 个，含名称与头像）`);
            return;
        }
        if (!idsOnly.length) throw new Error('未识别到有效的 32 位音色 ID 或 Fish JSON 数据');
        log('INFO', `识别到 ${idsOnly.length} 个音色 ID，正在批量拉取名称与头像…`);
        const results = await Promise.allSettled(idsOnly.map(id => ensureVoiceMeta(id, { force: true, silent: true })));
        const resolved = results
            .map((r, i) => (r.status === 'fulfilled' && r.value ? r.value : { id: idsOnly[i], title: idsOnly[i].slice(0, 12) + '…', languages: [] }));
        const { synced, added } = mergeIntoFavorites(resolved);
        $('import-text').value = '';
        const details = $('import-details');
        if (details) details.open = false;
        log('INFO', `已批量导入 ${synced} 个音色（新增收藏 ${added} 个）`);
    });

    click('mine-sync', async () => {
        log('INFO', '正在同步你账号创建的音色…');
        const res = await listVoices({
            baseUrl: settings.baseUrl,
            apiKey: ttsApiKey,
            useProxy: settings.ttsUseProxy !== false,
            selfOnly: true,
            pageSize: 50,
        });
        myCreatedVoices = res.items;
        for (const m of myCreatedVoices) cacheVoiceMeta(m);
        refreshAllVoiceRowVisuals();
        renderCatalogGrid();
        log('INFO', `同步完成：找到 ${myCreatedVoices.length} 个你创建的音色`);
    });

    const runCatalogSearch = async () => {
        const q = $('search-q').value.trim();
        const lang = $('search-lang').value;
        log('INFO', `正在搜索官网音色${q ? `「${q}」` : '热门榜'}…`);
        const res = await listVoices({
            baseUrl: settings.baseUrl,
            apiKey: ttsApiKey,
            useProxy: settings.ttsUseProxy !== false,
            selfOnly: false,
            title: q,
            language: lang,
            sortBy: 'task_count',
            pageSize: 24,
        });
        searchResultVoices = res.items;
        for (const m of searchResultVoices) cacheVoiceMeta(m);
        renderCatalogGrid();
        log('INFO', `搜索完成：返回 ${searchResultVoices.length} 个音色`);
    };
    click('search-btn', runCatalogSearch);
    $('search-q').addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            $('search-btn').click();
        }
    });

    Object.entries(settings.voices || {}).forEach(([name, voice]) => {
        addVoiceRow(name, typeof voice === 'string' ? voice : voice?.default || '');
    });
    renderDefaultVoiceMeta();
    refreshBindTargetSelect();
    renderCatalogGrid();

    click('add', () => addVoiceRow());

    click('import-speakers', () => {
        const existingNames = new Set(
            [...$('voices').children].map(r => r.querySelector('.fa-voice-name-input')?.value.trim()).filter(Boolean),
        );
        const candidates = collectKnownSpeakers().filter(name => !existingNames.has(name));
        if (!candidates.length) {
            log('INFO', '当前聊天没有发现新的未添加角色名');
            return;
        }
        for (const name of candidates) addVoiceRow(name, '');
        log('INFO', `已导入 ${candidates.length} 个角色名：${candidates.join('、')}`);
    });

    click('save-voices', () => {
        const voices = Object.create(null);
        for (const row of $('voices').children) {
            const name = row.querySelector('.fa-voice-name-input')?.value.trim() || '';
            const voice = row.querySelector('.fa-voice-id-input')?.value.trim() || '';
            if (!name && !voice) continue;
            if (!name || Object.hasOwn(voices, name)) throw new Error('角色名不能为空或重复');
            voices[name] = voice;
        }
        stopAll();
        settings.voices = voices;
        save();
        refreshBindTargetSelect();
        log('INFO', '角色音色绑定已保存');
    });

    // --- Library & Logs ---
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
            down.className = 'fa-btn fa-btn-sm';
            down.textContent = '下载';
            down.onclick = async e => {
                e.stopPropagation();
                try {
                    const blob = await api('audio', { id: entry.id });
                    const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('ogg') ? 'ogg' : 'mp3';
                    download(blob, `${entry.id}.${ext}`);
                } catch (err) { log('ERROR', err.message); }
            };
            row.append(info, down);
            list.append(row);
        }
    }

    click('library-refresh', refreshLibrary);
    click('limit-save', async () => {
        stopAll();
        const result = await api('library/limit', { maxFiles: Number($('limit').value) });
        await refreshLibrary();
        log('INFO', `保留上限已保存，清理 ${result.removed} 个最旧音频`);
    });

    // --- Inline DOM integration ---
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

    // --- SillyTavern Events ---
    const c = ctx();
    const bindEvent = (eventName, handler) => {
        if (!eventName || !c.eventSource?.on) return;
        c.eventSource.on(eventName, handler);
        eventBindings.push([eventName, handler]);
    };

    bindEvent(c.eventTypes.CHARACTER_MESSAGE_RENDERED, async (id, type) => {
        if (settings.enabled === false) return;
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
                if (event === 'CHAT_CHANGED' || event === 'MESSAGE_SWIPED') cancelAllAnalyses();
                stopAll();
                seenAuto.clear();
                inline.schedule();
            });
        }
    }
    for (const event of ['MORE_MESSAGES_LOADED', 'CHAT_LOADED', 'APP_READY']) {
        if (c.eventTypes[event]) bindEvent(c.eventTypes[event], () => { ensureWandItem(); inline.schedule(); });
    }

    const onAudioPlay = () => { queue.paused = false; };
    const onAudioPause = () => inline.schedule();
    audio.addEventListener('play', onAudioPlay);
    audio.addEventListener('pause', onAudioPause);

    function dispose() {
        cancelAllAnalyses();
        stopAll();
        sampleAudio.pause();
        sampleAudio.removeAttribute('src');
        clearInterval(progressTimer);
        wandObserver?.disconnect();
        inline?.disconnect();
        for (const [eventName, handler] of eventBindings) {
            try {
                c.eventSource?.removeListener?.(eventName, handler);
                c.eventSource?.off?.(eventName, handler);
            } catch {}
        }
        eventBindings.length = 0;
        document.removeEventListener('keydown', onKeyDown);
        audio.removeEventListener('play', onAudioPlay);
        audio.removeEventListener('pause', onAudioPause);
        window.removeEventListener('pagehide', dispose);
        extCard.remove();
        studio.remove();
        document.getElementById('fa-wand-item')?.remove();
        ttsApiKey = '';
        llmApiKey = '';
    }

    window.addEventListener('pagehide', dispose);
    switchTab(initialTab);
    if (openStudioOnMount) openStudio(initialTab);
    log('INFO', `Fish 对话音声 Next ${version} 已加载${openStudioOnMount ? '（热重载完成）' : ''}。`);
    return dispose;
}
