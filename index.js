const STYLE_LINK_ID = 'fish-dialogue-next-hot-css';

let currentDispose = null;
let reloading = false;

function refreshStylesheet(tag) {
    const cssUrl = new URL(`./style.css?v=${tag}`, import.meta.url).href;
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        if (link.id !== STYLE_LINK_ID && /FishDialogue-Next\/style\.css(?:\?|$)/i.test(link.href)) {
            link.remove();
        }
    }
    let hotLink = document.getElementById(STYLE_LINK_ID);
    if (!hotLink) {
        hotLink = document.createElement('link');
        hotLink.id = STYLE_LINK_ID;
        hotLink.rel = 'stylesheet';
        document.head.append(hotLink);
    }
    hotLink.href = cssUrl;
}

async function fetchVersion(tag) {
    try {
        const res = await fetch(new URL(`./manifest.json?v=${tag}`, import.meta.url), { cache: 'no-store' });
        if (res.ok) {
            const manifest = await res.json();
            if (manifest?.version) return String(manifest.version);
        }
    } catch {}
    return '2.2.0';
}

async function boot({ keepOpen = false, activeTab = 'dashboard' } = {}) {
    if (reloading) return;
    reloading = true;
    try {
        const prevStudio = document.getElementById('fa-studio-backdrop');
        const wasStudioOpen = keepOpen || Boolean(prevStudio && !prevStudio.hidden);
        const prevTab = prevStudio?.querySelector('.fa-tab-btn.is-active')?.dataset?.tab || activeTab;

        if (typeof currentDispose === 'function') {
            try { currentDispose(); } catch (e) { console.warn('[FishDialogue-Next] dispose error:', e); }
            currentDispose = null;
        }
        document.getElementById('fish-dialogue')?.remove();
        document.getElementById('fa-studio-backdrop')?.remove();
        document.getElementById('fa-wand-item')?.remove();

        const tag = String(Date.now());
        refreshStylesheet(tag);

        const [
            version,
            core,
            analyzer,
            browserAudio,
            inlineMod,
            player,
            preview,
            synthesis,
            voiceCatalog,
            appMod,
        ] = await Promise.all([
            fetchVersion(tag),
            import(`./core.mjs?v=${tag}`),
            import(`./analyzer.mjs?v=${tag}`),
            import(`./browser-audio.mjs?v=${tag}`),
            import(`./inline.mjs?v=${tag}`),
            import(`./player.mjs?v=${tag}`),
            import(`./preview.mjs?v=${tag}`),
            import(`./synthesis.mjs?v=${tag}`),
            import(`./voice-catalog.mjs?v=${tag}`),
            import(`./app.mjs?v=${tag}`),
        ]);

        currentDispose = appMod.mountApp({
            version,
            openStudioOnMount: wasStudioOpen,
            initialTab: prevTab,
            reload: opts => boot({ keepOpen: true, ...opts }),
            modules: { core, analyzer, browserAudio, inlineMod, player, preview, synthesis, voiceCatalog },
        });
    } finally {
        reloading = false;
    }
}

globalThis.__fishDialogueNextReload = () => boot({ keepOpen: true });
void boot({ keepOpen: false });
