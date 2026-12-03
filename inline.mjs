import { dialogueRecords, isBlocked, quickDigest, storedDialogueFor } from './core.mjs';

const PROTECTED_SELECTOR = 'pre,code,iframe,script,style,textarea,button,input,select,svg,canvas,.fa-inline,.fa-inline-note,.fa-line-dock,.fa-msg-bar,[contenteditable="true"]';
const SAFE_TAGS = new Set(['P', 'SPAN', 'EM', 'STRONG', 'B', 'I', 'BR', 'Q', 'S', 'DEL', 'MARK', 'SMALL', 'U']);
const TRAILING_PUNCT = /^["”」』’）】.。!?！？…~～]{1,2}/;

function createInlineControl(doc, segment) {
    const span = doc.createElement('span');
    span.className = 'fa-inline';
    span.dataset.faBlock = String(segment.block);
    span.dataset.faInjected = '1';
    span.title = `${segment.speaker} (${segment.language}): ${segment.text}`;

    const playBtn = doc.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'fa-line-play';
    playBtn.textContent = '▶';
    playBtn.setAttribute('aria-label', '播放这一句');

    const replayBtn = doc.createElement('button');
    replayBtn.type = 'button';
    replayBtn.className = 'fa-line-replay';
    replayBtn.textContent = '↺';
    replayBtn.title = '重播这一句';
    replayBtn.setAttribute('aria-label', '重播这一句');

    const state = doc.createElement('span');
    state.className = 'fa-line-state';

    span.append(playBtn, state, replayBtn);
    return span;
}

function collectSafeTextPieces(root) {
    const pieces = [];
    let text = '';
    function walk(node) {
        if (node.nodeType === 3) {
            if (node.data.length) {
                pieces.push({ node, start: text.length, end: text.length + node.data.length });
                text += node.data;
            }
            return;
        }
        if (node.nodeType !== 1 && node !== root) return;
        if (node !== root && (node.matches(PROTECTED_SELECTOR) || !SAFE_TAGS.has(node.tagName))) {
            text += '\0';
            return;
        }
        for (const child of node.childNodes) walk(child);
    }
    walk(root);
    return { pieces, text };
}

export function findAnchorInsertPoint(fullText, anchor, cursor = 0) {
    const raw = String(anchor || '').trim();
    if (!raw) return -1;

    const candidates = [raw];
    const stripped = raw.replace(/^["“「『']+|["”」』']+$/g, '').trim();
    if (stripped && stripped !== raw) candidates.push(stripped);
    if (stripped.length > 14) {
        candidates.push(stripped.slice(-14));
        candidates.push(stripped.slice(0, 14));
    }

    for (const needle of candidates) {
        if (!needle) continue;
        const idx = fullText.indexOf(needle, cursor);
        if (idx >= 0) {
            let end = idx + needle.length;
            const tail = fullText.slice(end, end + 3);
            const m = TRAILING_PUNCT.exec(tail);
            if (m) end += m[0].length;
            return end;
        }
    }
    return -1;
}

function insertControlAtOffset(doc, pieces, offset, control) {
    const piece = pieces.find(p => offset >= p.start && offset <= p.end);
    if (!piece) return false;
    const localOffset = offset - piece.start;
    const range = doc.createRange();
    range.setStart(piece.node, localOffset);
    range.setEnd(piece.node, localOffset);
    range.insertNode(control);
    return true;
}

function injectInlineControls(target, records, signature) {
    if (target.dataset.faSignature === signature) {
        // Already injected for this exact record set; verify present count.
        return new Set([...target.querySelectorAll('.fa-inline[data-fa-block]')].map(n => Number(n.dataset.faBlock)));
    }

    // Clear previous injected controls cleanly without touching host DOM.
    for (const old of target.querySelectorAll('.fa-inline[data-fa-injected="1"]')) old.remove();

    const doc = target.ownerDocument;
    const { pieces, text } = collectSafeTextPieces(target);
    const placements = [];
    let cursor = 0;

    for (const seg of records) {
        const insertAt = findAnchorInsertPoint(text, seg.anchor, cursor);
        if (insertAt >= 0) {
            placements.push({ seg, offset: insertAt });
            cursor = insertAt;
        }
    }

    const present = new Set();
    // Insert from back to front so earlier text node offsets stay valid.
    for (const { seg, offset } of placements.sort((a, b) => b.offset - a.offset)) {
        const control = createInlineControl(doc, seg);
        if (insertControlAtOffset(doc, pieces, offset, control)) {
            present.add(seg.block);
        }
    }
    target.dataset.faSignature = signature;
    return present;
}

function reconcileDock(container, target, records, present) {
    let dock = [...container.children].find(n => n.classList.contains('fa-line-dock'));
    const missing = records.filter(seg => !present.has(seg.block));
    if (!missing.length) {
        dock?.remove();
        return;
    }
    if (!dock) {
        dock = target.ownerDocument.createElement('div');
        dock.className = 'fa-line-dock';
        dock.setAttribute('aria-label', '本条消息逐句语音');
        target.after(dock);
    }
    const sig = missing.map(s => `${s.block}:${s.speaker}:${s.text.length}`).join('|');
    if (dock.dataset.signature !== sig) {
        const frag = target.ownerDocument.createDocumentFragment();
        for (const seg of missing) frag.append(createInlineControl(target.ownerDocument, seg));
        dock.replaceChildren(frag);
        dock.dataset.signature = sig;
    }
}

function reconcileMessageBar(container, target, id, message, records, analyzingState, current) {
    let bar = [...container.children].find(n => n.classList.contains('fa-msg-bar'));
    if (!bar) {
        bar = target.ownerDocument.createElement('div');
        bar.className = 'fa-msg-bar';
        const dock = [...container.children].find(n => n.classList.contains('fa-line-dock'));
        (dock || target).after(bar);
    }

    const stored = storedDialogueFor(message);
    const isAnalyzing = analyzingState === 'analyzing';
    const isStale = false;
    const isPlayingMsg = Boolean(current.running && current.uiKey?.startsWith(`${id}:`));
    const errText = stored?.status === 'error' ? (stored.error || '解析失败') : '';

    const sig = JSON.stringify([
        isAnalyzing,
        records.length,
        stored?.status || '',
        errText,
        isStale,
        isPlayingMsg,
        stored?.language || '',
    ]);
    if (bar.dataset.signature === sig) return;
    bar.dataset.signature = sig;

    const doc = target.ownerDocument;
    const frag = doc.createDocumentFragment();

    if (isAnalyzing) {
        const note = doc.createElement('span');
        note.className = 'fa-bar-note';
        note.textContent = '⏳ 旁路模型正在解析台词…';
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'fa-bar-btn fa-bar-cancel-analyze';
        cancelBtn.textContent = '取消';
        frag.append(note, cancelBtn);
    } else {
        if (records.length > 0) {
            const playAllBtn = doc.createElement('button');
            playAllBtn.type = 'button';
            playAllBtn.className = isPlayingMsg ? 'fa-bar-btn fa-bar-stop' : 'fa-bar-btn fa-bar-play-all';
            playAllBtn.textContent = isPlayingMsg ? '⏹ 停止播放' : `▶ 连播本楼 (${records.length})`;
            frag.append(playAllBtn);
        }

        const analyzeBtn = doc.createElement('button');
        analyzeBtn.type = 'button';
        analyzeBtn.className = 'fa-bar-btn fa-bar-analyze';
        analyzeBtn.textContent = stored?.version === 2 ? '↻ 重新解析' : '🐟 解析语音';
        frag.append(analyzeBtn);

        if (isStale) {
            const stale = doc.createElement('span');
            stale.className = 'fa-bar-note fa-bar-warn';
            stale.textContent = '正文已修改，建议重新解析';
            frag.append(stale);
        } else if (errText) {
            const err = doc.createElement('span');
            err.className = 'fa-bar-note fa-bar-error';
            err.textContent = `⚠ ${errText.slice(0, 60)}`;
            err.title = errText;
            frag.append(err);
        } else if (stored?.version === 2 && records.length === 0) {
            const empty = doc.createElement('span');
            empty.className = 'fa-bar-note';
            empty.textContent = '未检测到对白';
            frag.append(empty);
        }
    }

    bar.replaceChildren(frag);
}

export function installInline({
    context,
    settings,
    play,
    playAll,
    stop,
    pause,
    resume,
    analyze,
    cancelAnalyze,
    isAnalyzing,
    current,
    log,
    progress = () => null,
}) {
    let pending = false;
    let disconnected = false;

    const recordsFor = message => dialogueRecords(message, settings, context().name2);

    function clearInjectedDom() {
        for (const el of document.querySelectorAll('#chat .fa-inline[data-fa-injected="1"], #chat .fa-line-dock, #chat .fa-msg-bar')) {
            el.remove();
        }
        for (const t of document.querySelectorAll('#chat .mes_text[data-fa-signature]')) {
            delete t.dataset.faSignature;
        }
    }

    function render() {
        if (disconnected) return;
        if (settings.enabled === false) {
            clearInjectedDom();
            return;
        }
        const c = context();
        const state = current();

        for (const element of document.querySelectorAll('#chat .mes[mesid]')) {
            const id = Number(element.getAttribute('mesid'));
            const message = c.chat?.[id];
            const target = element.querySelector('.mes_text');
            if (!target || !message || message.is_user || message.is_system || target.querySelector('textarea')) continue;

            const records = recordsFor(message);
            const sig = JSON.stringify([
                quickDigest(message.mes),
                records.map(r => [r.block, r.anchor, r.speaker, r.language, r.text.length]),
            ]);

            const present = injectInlineControls(target, records, sig);
            reconcileDock(target.parentElement, target, records, present);
            reconcileMessageBar(target.parentElement, target, id, message, records, isAnalyzing(id) ? 'analyzing' : 'idle', state);

            const distinctSpeakers = new Set(records.map(r => String(r.speaker || '').trim()).filter(Boolean));
            const multiSpeaker = distinctSpeakers.size > 1;

            for (const control of element.querySelectorAll('.fa-inline[data-fa-block]')) {
                const idx = Number(control.dataset.faBlock);
                const b = records[idx];
                if (!b) continue;
                const button = control.querySelector('.fa-line-play');
                const replay = control.querySelector('.fa-line-replay');
                const detail = control.querySelector('.fa-line-state');
                if (!button || !replay || !detail) continue;

                const muted = isBlocked(b.speaker, settings, c.name1);
                const active = state.uiKey === `${id}:${b.block}`;
                const p = progress(`${id}:${b.block}`);

                button.disabled = muted;
                replay.disabled = muted;
                const label = muted
                    ? '⊘'
                    : (active && state.running
                        ? (state.phase === 'generating' ? '⏳' : state.paused ? '▶' : '❚❚')
                        : '▶');
                if (button.textContent !== label) button.textContent = label;

                const suffix = p
                    ? ({ queued: '待', requesting: '生', receiving: '收', saving: '存', ready: '', failed: '败', canceled: '' }[p.status] || '')
                    : '';
                const baseTag = multiSpeaker ? `${b.speaker}·${b.block + 1}` : `${b.block + 1}`;
                const value = suffix ? `${baseTag}·${suffix}` : baseTag;
                if (detail.textContent !== value) detail.textContent = value;
                control.classList.toggle('fa-line-active', Boolean(active && state.running));
            }
        }
    }

    function schedule() {
        if (pending || disconnected) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            render();
        });
    }

    const observer = new MutationObserver(mutations => {
        if (mutations.every(m => (m.target.nodeType === 3 ? m.target.parentElement : m.target).closest?.('.fa-inline,.fa-inline-note,.fa-line-dock,.fa-msg-bar'))) return;
        schedule();
    });
    const chat = document.querySelector('#chat');
    if (chat) observer.observe(chat, { childList: true, characterData: true, subtree: true });

    const onClick = async event => {
        if (settings.enabled === false) return;
        const barBtn = event.target.closest?.('.fa-bar-btn');
        if (barBtn) {
            const element = barBtn.closest('.mes[mesid]');
            if (!element) return;
            event.preventDefault();
            event.stopPropagation();
            const id = Number(element.getAttribute('mesid'));
            try {
                if (barBtn.classList.contains('fa-bar-analyze')) await analyze(id, { force: true });
                else if (barBtn.classList.contains('fa-bar-cancel-analyze')) cancelAnalyze(id);
                else if (barBtn.classList.contains('fa-bar-play-all')) await playAll(id);
                else if (barBtn.classList.contains('fa-bar-stop')) stop();
            } catch (e) {
                log('ERROR', e.message);
            }
            schedule();
            return;
        }

        const button = event.target.closest?.('.fa-line-play,.fa-line-replay');
        if (!button) return;
        const element = button.closest('.mes[mesid]');
        const control = button.closest('.fa-inline');
        if (!element || !control) return;
        event.preventDefault();
        event.stopPropagation();

        const id = Number(element.getAttribute('mesid'));
        const ordinal = Number(control.dataset.faBlock);
        const b = recordsFor(context().chat?.[id])[ordinal];
        if (!b?.valid || isBlocked(b.speaker, settings, context().name1)) return;

        const state = current();
        try {
            if (button.classList.contains('fa-line-play') && state.uiKey === `${id}:${ordinal}` && state.running) {
                if (state.phase === 'generating') return;
                if (state.paused) await resume();
                else pause();
            } else {
                await play(id, ordinal);
            }
        } catch (e) {
            log('ERROR', e.message);
        }
        schedule();
    };

    document.addEventListener('click', onClick);
    render();
    return {
        refresh: schedule,
        schedule,
        disconnect() {
            disconnected = true;
            observer.disconnect();
            document.removeEventListener('click', onClick);
            clearInjectedDom();
        },
    };
}
