/**
 * srBook · 尾部状态主页
 *
 * 读取 AI 回复里的 <wb-status>（也兼容 <sr-status> / <xhs-status>）JSON，
 * 渲染成小红书风的个人主页浮层。主页头部（背景 / UID / 数据 / 签名 / 性别年龄）
 * 复用 srBook「编辑主页」的页面装饰；这里只补状态块带来的动态内容。
 *
 * 入口只有尾部：
 *   - 末尾 AI 楼有有效状态时，srBook 底部的「查看被折叠的评论」占位块可点
 *   - 其它有状态的旧楼，点那一楼的头像
 *   - 浮层里再点大头像收起；没有额外的退出按钮
 */

const STATUS_TAGS = 'wb-status|sr-status|xhs-status';
const STATUS_TAG_PREFIXES = ['<wb-status', '<sr-status', '<xhs-status'];
const STATUS_STAT_LABELS = [
    ['follow', '关注'],
    ['fans', '粉丝'],
    ['likes', '获赞与收藏'],
];

function textOf(value) {
    if (typeof value === 'string') return value.replace(/\r\n?/g, '\n').trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return '';
}

function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeStatus(value) {
    if (Array.isArray(value)) return value.map(textOf).filter(Boolean);
    const text = textOf(value);
    if (!text) return [];
    return text.split(/\s*[·•・|｜,，、/]\s*/).map(item => item.trim()).filter(Boolean);
}

function hasStatusTag(raw) {
    const text = String(raw ?? '').toLowerCase();
    return STATUS_TAG_PREFIXES.some(prefix => text.includes(prefix));
}

export function parseStatusPayload(raw) {
    let source = String(raw ?? '').trim();
    if (!source) return null;
    source = source.replace(/^```(?:json|wb-status|sr-status|xhs-status)?\s*/i, '').replace(/\s*```$/i, '').trim();
    let data = null;
    try {
        data = JSON.parse(source);
    } catch {
        const start = source.indexOf('{');
        const end = source.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        try {
            data = JSON.parse(source.slice(start, end + 1));
        } catch {
            return null;
        }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

    const status = normalizeStatus(data.status ?? data['状态'] ?? data['心情'] ?? '');
    for (const item of normalizeStatus(data.mood ?? data['心情'] ?? '')) {
        if (!status.includes(item)) status.push(item);
    }
    const parsed = {
        time: textOf(data.time ?? data['时间']),
        place: textOf(data.place ?? data['地点']),
        status,
        mind: textOf(data.mind ?? data['心理'] ?? data['心理活动']),
        subtext: textOf(data.subtext ?? data['潜台词'] ?? data['正文']),
        quote: textOf(data.quote ?? data['一句诗'] ?? data['现代诗'] ?? data['诗句'] ?? data['引用']),
        source: textOf(data.source ?? data['来自']),
    };
    if (!parsed.time && !parsed.place && !parsed.status.length && !parsed.mind
        && !parsed.subtext && !parsed.quote && !parsed.source) return null;
    return parsed;
}

export function parseStatusFromText(raw) {
    const source = String(raw ?? '');
    if (!hasStatusTag(source)) return null;
    const re = new RegExp(`<(?:${STATUS_TAGS})[^>]*>([\\s\\S]*?)(?:<\\/(?:${STATUS_TAGS})>|$)`, 'gi');
    let found = null;
    let match;
    while ((match = re.exec(source))) {
        const parsed = parseStatusPayload(match[1]);
        if (parsed) found = parsed;
        if (match.index === re.lastIndex) re.lastIndex += 1;
    }
    return found;
}

export function stripStatusBlocks(raw) {
    const source = String(raw ?? '');
    if (!hasStatusTag(source)) return source;
    return source.replace(new RegExp(`<(?:${STATUS_TAGS})[^>]*>[\\s\\S]*?(?:<\\/(?:${STATUS_TAGS})>|$)`, 'gi'), '');
}

export function initStatusBar(deps = {}) {
    const ctx = deps.ctx || (() => SillyTavern.getContext());
    const formatCount = typeof deps.formatCount === 'function' ? deps.formatCount : value => String(Math.max(0, Math.round(Number(value) || 0)));
    const avatarUrl = typeof deps.avatarUrl === 'function'
        ? deps.avatarUrl
        : id => `/thumbnail?type=avatar&file=${encodeURIComponent(id)}`;

    const overlay = document.createElement('section');
    overlay.id = 'xhs-status-overlay';
    overlay.className = 'xhs-st-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '状态主页');
    document.body.appendChild(overlay);

    let openKey = null;
    let openEntry = null;
    let openProfile = null;
    let openToken = 0;
    let entriesByKey = new Map();
    let tailKey = null;
    let timer = 0;
    let formatterHooked = false;
    let eventsBound = false;

    function isMobile() {
        return window.matchMedia('(max-width: 768px)').matches;
    }

    function isChat() {
        if (typeof deps.isChat === 'function') return Boolean(deps.isChat());
        return document.body.classList.contains('xhs-chat');
    }

    function switchOn() {
        return Boolean(deps.getSwitch?.());
    }

    function installDisplayHook() {
        if (formatterHooked) return;
        const formatter = ctx()?.messageFormatter;
        if (!formatter || typeof formatter.addHook !== 'function') return;
        formatterHooked = true;
        try {
            formatter.addHook(mes => stripStatusBlocks(mes), {
                stage: formatter.stage?.BEFORE_REGEX ?? 'beforeRegex',
                order: formatter.order?.EARLIEST ?? 0,
            });
        } catch (error) {
            formatterHooked = false;
            console.warn('[XHS] 状态块显示过滤注册失败', error);
        }
    }

    function statusEntries() {
        const c = ctx();
        const chat = Array.isArray(c.chat) ? c.chat : [];
        const entries = [];
        for (let i = 0; i < chat.length; i += 1) {
            const message = chat[i];
            if (!message || message.is_user || message.is_system) continue;
            if (message.extra?.type === 'comment') continue;
            const raw = String(message.mes || '');
            if (!hasStatusTag(raw)) continue;
            const data = parseStatusFromText(raw);
            if (data) entries.push({ key: String(i), mesid: i, message, data });
        }
        return entries;
    }

    function ownerFor(message) {
        const c = ctx();
        const chars = Array.isArray(c.characters) ? c.characters : [];
        let avatar = message?.original_avatar ? String(message.original_avatar) : '';
        let char = avatar ? chars.find(item => item?.avatar === avatar) : null;
        if (!char && message?.name) char = chars.find(item => item?.name === message.name) || null;
        if (!char && !c.groupId && Number.isFinite(Number(c.characterId)) && Number(c.characterId) >= 0) {
            char = chars[Number(c.characterId)] || null;
        }
        if (!avatar && char?.avatar) avatar = String(char.avatar);
        const name = textOf(message?.name) || textOf(char?.name) || textOf(c.name2) || '角色';
        return { avatar, name };
    }

    function renderedMessages() {
        const chat = document.getElementById('chat');
        const rendered = new Map();
        if (!chat) return rendered;
        for (const el of chat.children) {
            if (!(el instanceof Element) || !el.classList.contains('mes')) continue;
            const id = el.getAttribute('mesid');
            if (id !== null) rendered.set(String(id), el);
        }
        return rendered;
    }

    function defaultProfile() {
        return { uid: '', stats: { follow: 0, fans: 0, likes: 0 }, sig: '', sex: '', age: '', bg: '' };
    }

    async function loadOpenProfile(entry, token) {
        let profile = defaultProfile();
        try {
            const loaded = await deps.getProfile?.(entry.owner.avatar);
            if (loaded && typeof loaded === 'object') {
                profile = {
                    ...profile,
                    ...loaded,
                    stats: { ...profile.stats, ...(loaded.stats && typeof loaded.stats === 'object' ? loaded.stats : {}) },
                };
            }
        } catch (error) {
            console.warn('[XHS] 读取状态主页装饰失败', error);
        }
        if (token !== openToken || openKey !== entry.key) return;
        openProfile = profile;
        renderOverlay(entry, profile);
    }

    function statsMarkup(stats) {
        return STATUS_STAT_LABELS.map(([key, label]) => {
            const value = Math.max(0, Math.round(Number(stats?.[key]) || 0));
            return `<span class="xhs-st-stat"><b>${esc(formatCount(value))}</b>${label}</span>`;
        }).join('');
    }

    function renderOverlay(entry, profile = defaultProfile()) {
        const data = entry.data;
        const owner = entry.owner;
        const p = profile || defaultProfile();
        const url = owner.avatar ? avatarUrl(owner.avatar) : '';
        const initial = esc((owner.name || '?').slice(0, 1));
        const avatarImage = url
            ? `<span class="xhs-st-avatar-ph">${initial}</span><img src="${esc(url)}" alt="" onerror="this.remove()">`
            : `<span class="xhs-st-avatar-ph">${initial}</span>`;
        const smallAvatar = url
            ? `<img class="xhs-st-c-avatar" src="${esc(url)}" alt="" loading="lazy" onerror="this.remove()">`
            : `<span class="xhs-st-c-avatar is-ph">${initial}</span>`;
        const tags = data.status.length
            ? `<div class="xhs-st-tags">${data.status.map(item => `<span class="xhs-st-tag">#${esc(item)}</span>`).join('')}</div>`
            : '';
        const mind = data.mind
            ? `<div class="xhs-st-mind">${esc(data.mind)}</div>`
            : '';
        let source = data.source;
        if (!source && data.place) source = /^来自/.test(data.place) ? data.place : `来自 ${data.place}`;
        const footer = (data.quote || source || data.time)
            ? `<footer class="xhs-st-footer">
                    ${data.quote ? `<p class="xhs-st-quote">${esc(data.quote)}</p>` : ''}
                    ${source ? `<div class="xhs-st-source">${esc(source)}</div>` : ''}
                    ${data.time ? `<div class="xhs-st-time">${esc(data.time)}</div>` : ''}
               </footer>`
            : '';

        overlay.innerHTML = `
            <div class="xhs-st-hero${p.bg ? ' has-bg' : ''}">
                <div class="xhs-st-hero-main">
                    <button type="button" class="xhs-st-avatar-btn" data-st="close" aria-label="收起状态主页">${avatarImage}</button>
                    <div class="xhs-st-hero-text">
                        <div class="xhs-st-name">${esc(owner.name || '角色')}</div>
                        ${p.uid ? `<div class="xhs-st-id">UID: ${esc(p.uid)}</div>` : ''}
                    </div>
                </div>
                <div class="xhs-st-stats">${statsMarkup(p.stats)}</div>
                ${p.sig ? `<p class="xhs-st-sig">${esc(p.sig)}</p>` : ''}
                ${mind}
                ${tags}
            </div>
            <div class="xhs-st-tabs" aria-hidden="true">
                <span class="xhs-st-tab">笔记</span>
                <span class="xhs-st-tab is-active">评论</span>
                <span class="xhs-st-tab">收藏</span>
                <span class="xhs-st-tab">赞过</span>
            </div>
            <div class="xhs-st-scroll">
                <div class="xhs-st-comment">
                    ${smallAvatar}
                    <div class="xhs-st-comment-main">
                        <div class="xhs-st-comment-name">${esc(owner.name || '角色')}</div>
                        <p class="xhs-st-comment-text${data.subtext ? '' : ' is-empty'}">${esc(data.subtext || '暂无潜台词')}</p>
                    </div>
                    <i class="fa-regular fa-heart xhs-st-heart" aria-hidden="true"></i>
                </div>
                ${footer}
            </div>`;

        if (p.bg) {
            const hero = overlay.querySelector('.xhs-st-hero');
            if (hero) hero.style.backgroundImage = `url("${String(p.bg).replace(/["\\]/g, '\\$&')}")`;
        }
    }

    function closeOverlay() {
        if (!openKey && overlay.hidden) return false;
        openKey = null;
        openEntry = null;
        openProfile = null;
        openToken += 1;
        overlay.hidden = true;
        document.body.classList.remove('xhs-status-open');
        return true;
    }

    function sync(force = false) {
        const active = isMobile() && isChat() && switchOn();
        const rendered = renderedMessages();
        const entries = active
            ? statusEntries().map(entry => ({ ...entry, owner: ownerFor(entry.message) })).filter(entry => rendered.has(entry.key))
            : [];
        entriesByKey = new Map(entries.map(entry => [entry.key, entry]));

        for (const [key, mesEl] of rendered) {
            const wrapper = mesEl.querySelector('.mesAvatarWrapper');
            if (!wrapper) continue;
            const eligible = active && Number(key) > 0 && mesEl.getAttribute('is_user') !== 'true' && entriesByKey.has(key);
            if (eligible) {
                if (wrapper.dataset.xhsStatusAvatar !== '1') {
                    wrapper.dataset.xhsStatusAvatar = '1';
                    wrapper.setAttribute('role', 'button');
                    wrapper.setAttribute('tabindex', '0');
                    wrapper.setAttribute('aria-label', '查看这一楼的状态主页');
                }
            } else if (wrapper.dataset.xhsStatusAvatar === '1') {
                delete wrapper.dataset.xhsStatusAvatar;
                wrapper.removeAttribute('role');
                wrapper.removeAttribute('tabindex');
                wrapper.removeAttribute('aria-label');
            }
        }

        const lastKey = rendered.size ? [...rendered.keys()][rendered.size - 1] : null;
        tailKey = active && lastKey && entriesByKey.has(lastKey) ? lastKey : null;
        const folded = document.querySelector('#chat .xhs-folded');
        if (folded) {
            if (tailKey) {
                if (folded.dataset.xhsStatusEntry !== '1') {
                    folded.dataset.xhsStatusEntry = '1';
                    folded.setAttribute('role', 'button');
                    folded.setAttribute('tabindex', '0');
                    folded.setAttribute('aria-label', '查看这一楼的状态主页');
                }
            } else if (folded.dataset.xhsStatusEntry === '1') {
                delete folded.dataset.xhsStatusEntry;
                folded.removeAttribute('role');
                folded.removeAttribute('tabindex');
                folded.removeAttribute('aria-label');
            }
        }

        if (openKey) {
            const entry = entriesByKey.get(openKey);
            if (!active || !entry) {
                closeOverlay();
            } else if (force || !openEntry || JSON.stringify(openEntry.data) !== JSON.stringify(entry.data)) {
                openEntry = entry;
                if (force || !openProfile) {
                    const token = ++openToken;
                    void loadOpenProfile(entry, token);
                } else {
                    renderOverlay(entry, openProfile);
                }
            }
        }
    }

    async function openOverlay(key) {
        if (!isMobile() || !isChat() || !switchOn()) return false;
        sync();
        const entry = entriesByKey.get(String(key));
        if (!entry) return false;
        if (openKey === entry.key) return true;
        openKey = entry.key;
        openEntry = entry;
        openProfile = null;
        openToken += 1;
        const token = openToken;
        overlay.scrollTop = 0;
        overlay.hidden = false;
        document.body.classList.add('xhs-status-open');
        deps.onOpen?.();
        renderOverlay(entry, defaultProfile());
        overlay.scrollTop = 0;
        await loadOpenProfile(entry, token);
        return true;
    }

    function toggleOverlay(key) {
        if (openKey === String(key)) return closeOverlay();
        return openOverlay(key);
    }

    function triggerFromEvent(event) {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return null;
        if (target.closest('#xhs-status-overlay')) return null;
        const folded = target.closest('#chat .xhs-folded[data-xhs-status-entry="1"]');
        if (folded) return tailKey;
        const avatar = target.closest('#chat .mesAvatarWrapper[data-xhs-status-avatar="1"]');
        if (!avatar) return null;
        return avatar.closest('.mes')?.getAttribute('mesid') || null;
    }

    function bindEvents() {
        if (eventsBound) return;
        eventsBound = true;
        document.addEventListener('click', event => {
            const key = triggerFromEvent(event);
            if (!key) return;
            event.preventDefault();
            event.stopPropagation();
            void toggleOverlay(key);
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            const key = triggerFromEvent(event);
            if (!key) return;
            event.preventDefault();
            event.stopPropagation();
            void toggleOverlay(key);
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !openKey) return;
            event.preventDefault();
            event.stopPropagation();
            closeOverlay();
        }, true);
        overlay.addEventListener('click', event => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('[data-st="close"]')) closeOverlay();
        });
        try {
            const c = ctx();
            const types = c.eventTypes || {};
            const source = c.eventSource;
            if (source && typeof source.on === 'function') {
                const refresh = () => schedule(90);
                for (const key of ['MESSAGE_RECEIVED', 'CHARACTER_MESSAGE_RENDERED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SENT']) {
                    if (types[key]) source.on(types[key], refresh);
                }
                if (types.CHAT_CHANGED) {
                    source.on(types.CHAT_CHANGED, () => {
                        closeOverlay();
                        schedule(180);
                    });
                }
            }
        } catch { /* 没有事件时仍靠 #chat 观察器与 updateMode 刷新 */ }
        const chat = document.getElementById('chat');
        if (chat) {
            new MutationObserver(() => schedule(120)).observe(chat, {
                childList: true,
                subtree: true,
                characterData: true,
            });
        }
    }

    function schedule(delay = 120) {
        if (timer) return;
        timer = setTimeout(() => {
            timer = 0;
            sync();
        }, delay);
    }

    installDisplayHook();
    bindEvents();
    sync();

    return {
        sync,
        refresh: () => sync(true),
        schedule,
        openOverlay,
        closeOverlay,
        isOpen: () => Boolean(openKey),
    };
}
