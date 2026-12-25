/**
 * XHS Layout — 仿小红书版式 for SillyTavern 1.19
 *
 * 目标：在不修改 ST 核心源码的前提下，把「首页 / 聊天详情 / 侧栏 / 输入区」
 * 重绘成小红书（RED）的三段式移动版式。
 *
 * 本文件只负责 v0.1 的首页（信息流）：
 *   - 在 #sheld 内新建独立 overlay（不碰 .welcomePanel，避免与 ST-Archive 首页互相重绘）
 *   - 顶栏（☰ / 关注 / 发现 / 🔍）插入 #top-bar，原生 9 个 drawer 图标仅隐藏 toggle
 *   - 双列瀑布流卡片，封面取角色完整立绘（characters/<avatar>）
 *   - 爱心 = 收藏，收藏项进入「关注」tab；不使用原生 pin
 *   - ☰ / ‹ 打开自绘侧栏（#xhs-sidebar），九个入口转发原生抽屉
 */

import { initManage, openPeople, openPersonaProfile, openCharacters, closePeople, openNativeCharactersPanel, openNativePeoplePanel, getStatusProfile, formatStatusCount } from './manage.js';
import { initStatusBar } from './status.js';
// 原生只允许滑「最后一楼」；历史楼层要翻版本只能自己改 swipe_id 再重画
import { syncMesToSwipe, syncSwipeToMes, updateMessageElement, saveChatConditional } from '../../../../script.js';

// 构建标记：手机/USB 调试时在 Console 看到这行，说明加载的是这一版
console.info('[XHS] srBook 1.3.2 row-anchor build');

const MODULE = 'xhs';const MOBILE_MQ = '(max-width: 768px)';
const PLACEHOLDER_TEXT = '良言一句三冬暖，恶语伤人六月寒';

/** @type {{chats: any[], tab: 'following'|'discover', filter: string|null, loading: boolean, loaded: boolean, booted: boolean, observer: MutationObserver|null, frame: number}} */
const state = {
    chats: [],
    tab: 'following',
    filter: null,
    place: '',
    loading: false,
    loaded: false,
    booted: false,
    observer: null,
    frame: 0,
    charWait: 0,      // 等 characters 加载的重试次数（见 refresh）
    charTimer: 0,
};
let statusBar = null;

// 记住上次待的 tab：从聊天退出来回到原来那一页，而不是每次都跳「关注」
try {
    const savedTab = localStorage.getItem('xhs:last-tab');
    if (savedTab && ['following', 'discover', 'place'].includes(savedTab)) state.tab = savedTab;
} catch { /* 隐私模式下读不到，用默认值 */ }

function ctx() {
    return SillyTavern.getContext();
}

/** 这份脚本自己的路径（扩展装在任何目录名都能用） */
const SCRIPT_SRC = (document.currentScript && document.currentScript.src)
    || [...document.scripts].map(script => script.src).find(src => /\/srBook\/index\.js/.test(src) || /\/xhs\/index\.js/.test(src))
    || '';
const STYLE_SRC = SCRIPT_SRC ? SCRIPT_SRC.split('?')[0].replace(/index\.js$/, 'style.css') : '';

/* ---------------------------------------------------------------------------
 * 首屏启动页：脚本一加载就盖一张全屏白幕（小红书 wordmark + 标语），
 * 遮住酒馆原生界面在主题就绪前的那几帧。首屏画完 → 淡出 → 移除；
 * 另外给 <html> 加 .xhs-ready，配合主题 custom_css 里的同一张启动页（如果导入了主题）。
 * 4 秒兜底，boot 出错也不会卡在 logo 上。
 * ------------------------------------------------------------------------- */

const SPLASH_ID = 'xhs-splash';
const SPLASH_MIN_MS = 650;
let splashMountedAt = 0;
let splashNode = null;

/* 启动页用真实 DOM（不是伪元素）：能确定性地渲染在 body 之上，
 * 内容就是「小红书 / 你的生活兴趣社区」两行字。 */
function mountSplash() {
    if (typeof window === 'undefined' || window.self !== window.top) return;
    if (!window.matchMedia(MOBILE_MQ).matches) return;
    splashMountedAt = Date.now();
    document.documentElement.classList.add('xhs-booting');

    if (document.getElementById(SPLASH_ID)) return;
    splashNode = document.createElement('div');
    splashNode.id = SPLASH_ID;
    // 内联样式：不依赖 style.css 是否来得及加载
    splashNode.style.cssText = [
        'position:fixed', 'top:0', 'left:0', 'width:100vw', 'height:100vh',
        'z-index:2147483647',
        'display:flex', 'flex-direction:column', 'align-items:center', 'justify-content:center',
        'gap:14px', 'background:#fff', 'margin:0', 'padding:0',
        'font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif',
    ].join(';');
    splashNode.innerHTML = '<div style="font-size:44px;font-weight:800;letter-spacing:1px;line-height:1;color:#ff2442">srBook</div>';
    document.body.appendChild(splashNode);
    document.body.classList.add('xhs-splashing');
}

function removeSplash() {
    document.documentElement.classList.remove('xhs-booting');
    document.body.classList.remove('xhs-splashing');
    splashNode?.remove();
    splashNode = null;
}

/** 首屏画好之后揭幕：保证启动页至少停 650ms */
function liftoffSplash() {
    document.documentElement.classList.add('xhs-ready');
    const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - splashMountedAt));
    if (wait > 0) setTimeout(removeSplash, wait);
    else removeSplash();
}

/* 这段 CSS 会写进「用户设置 → 自定义 CSS」。它由酒馆在加载设置时就应用（比扩展更早），
 * 所以原生界面刚被酒馆 loader 揭开的那一瞬间就已经被白幕盖住，中间不会露出原版顶栏。 */
const EARLY_SPLASH_MARK = '/* srBook-early-splash-v7 */';
// base64 的 SVG：白底 + srBook 字标（inline SVG 的 url 编码在某些内核里不渲染，base64 稳）
const EARLY_SPLASH_SVG_B64 = 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzOTAiIGhlaWdodD0iODQ0Ij48cmVjdCB3aWR0aD0iMzkwIiBoZWlnaHQ9Ijg0NCIgZmlsbD0iI2ZmZmZmZiIvPjx0ZXh0IHg9IjE5NSIgeT0iNDIyIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmb250LWZhbWlseT0iUGluZ0ZhbmcgU0MsTWljcm9zb2Z0IFlhSGVpLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iNDQiIGZvbnQtd2VpZ2h0PSI4MDAiIGxldHRlci1zcGFjaW5nPSIxIiBmaWxsPSIjZmYyNDQyIj5zckJvb2s8L3RleHQ+PC9zdmc+';
// 两条硬超时：白幕 5 秒自毁、被藏起来的原生界面 8 秒恢复。
// 只开主题不开扩展时，xhs-ready 永远不会来，全靠这两条把人放出来。
const EARLY_SPLASH_CSS = `${EARLY_SPLASH_MARK}
@media (max-width: 768px) {
    html:not(.xhs-ready) body { background: #fff !important; }
    html.xhs-booting:not(.xhs-ready) body > :not(#xhs-splash) {
        /* 不能写 !important：!important 的声明会盖过 @keyframes，8 秒兜底就失效了 */
        visibility: hidden;
        animation: xhs-splash-release 0s linear 8s forwards;
    }
    html:not(.xhs-ready)::before {
        content: "";
        position: fixed;
        top: 0;
        left: 0;
        width: 100vw;
        height: 100vh;
        z-index: 2147483647;
        background: #fff url("data:image/svg+xml;base64,${EARLY_SPLASH_SVG_B64}") center / contain no-repeat;
        animation: xhs-splash-out 0s linear 5s forwards;
    }
    @keyframes xhs-splash-out {
        to { opacity: 0; visibility: hidden; }
    }
    @keyframes xhs-splash-release {
        to { visibility: visible; }
    }
}`;

/** 维护「自定义 CSS」里的启动页片段：
 *  - 每次启动都检查一遍，旧版本写进去的会被替换掉（不会越堆越多）
 *  - 你自己写的其它 CSS 原样保留 */
function ensureEarlySplashCss() {
    const area = document.getElementById('customCSS');
    if (!area) return;
    const current = String(area.value);
    // 旧版本（v1~v6）的整段：从标记行到该段的结尾 `}`
    const stale = /\/\* srBook-early-splash[\s\S]*?\n\}/g;
    const cleaned = current.replace(stale, '').replace(/\s+$/, '');
    const next = cleaned ? `${cleaned}\n\n${EARLY_SPLASH_CSS}` : EARLY_SPLASH_CSS;
    if (next === current) return;
    area.value = next;
    area.dispatchEvent(new Event('input', { bubbles: true }));
}

/* 主题配色变量放在 theme-srBook.json 的 custom_css 里，由你随时改；
 * 扩展不往「自定义 CSS」写这些变量，避免和主题重复。 */


mountSplash();
// 兜底计时器紧跟挂载注册：本文件后面的顶层代码只要有一行抛错，start() 里那个
// 4 秒计时器就永远不会注册，启动页会永久停留。放这里才是真正的兜底。
setTimeout(liftoffSplash, 4000);


/** ST 给扩展样式不带版本号，浏览器会缓存旧 CSS；这里强制拉一次新的 */
function bustStylesheet() {
    if (!STYLE_SRC) return false;
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')]
        .filter(link => (link.getAttribute('href') || '').split('?')[0] === STYLE_SRC)
        .filter(link => !link.dataset.srbBusted);
    for (const link of links) {
        const base = link.getAttribute('href').split('?')[0];
        link.dataset.srbBusted = '1';
        link.setAttribute('href', `${base}?v=${Date.now()}`);
    }
    return links.length > 0;
}

// 我们自己的 JS 可能比 <link> 先执行，所以边等边看 head
function watchStylesheet() {
    bustStylesheet();
    const head = document.head;
    if (!head) return;
    // 改完就断开：head 里酒馆会不停插 <style>，一直盯着会白白触发
    const observer = new MutationObserver(() => {
        if (bustStylesheet()) observer.disconnect();
    });
    observer.observe(head, { childList: true, subtree: true });
    setTimeout(() => {
        bustStylesheet();
        observer.disconnect();
    }, 1500);
}

watchStylesheet();

function isMobile() {
    return window.matchMedia(MOBILE_MQ).matches;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const DEBUG = location.hash.includes('xhsdebug');

function showDebug(text) {
    let box = document.getElementById('xhs-debug');
    if (!box) {
        box = document.createElement('div');
        box.id = 'xhs-debug';
        box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#111;color:#0f0;'
            + 'font:11px/1.4 monospace;padding:4px 8px;white-space:pre-wrap;max-height:40vh;overflow:auto';
        document.body.appendChild(box);
    }
    box.textContent = `${new Date().toLocaleTimeString()} ${text}\n${box.textContent}`.slice(0, 4000);
}

function reportError(error) {
    const message = error?.message || String(error);
    console.warn('[XHS]', error);
    try {
        globalThis.toastr?.error?.(`XHS: ${message}`);
    } catch { /* ignore */ }
    if (DEBUG) showDebug(`ERROR ${message}`);
}

// ---------------------------------------------------------------- settings

const DEFAULT_LIMITS = { discover: 24, following: 12 };
const LOOK_VERSION = 3;
const LOOK_FONT_MAX = 3;   // 自定义字体最多存几个（再多面板里也放不下）
const DEFAULT_LOOK = {
    size: 13,
    accent: '#ff2442',
    font: 'default',
    fontId: '',
    fonts: [],
    globalFont: false,
    statusTail: false,
};
const ACCENTS = ['#ff2442', '#f0386b', '#ff7a1a', '#2f6bff', '#12a15c', '#1f1f1f'];
// 旧版把字体存在 look.fontUrl/fontName 里，迁移进 fonts 之后要把旧字段删掉；
// settings() 是纯读函数，这里只记个标记，由 flushLookCleanup() 统一存一次盘
let lookLegacyCleanupPending = false;
const FONT_SONG = '"Songti SC", "SimSun", "宋体", STSong, serif';

function settings() {
    const c = ctx();
    if (!c.extensionSettings[MODULE] || typeof c.extensionSettings[MODULE] !== 'object') {
        c.extensionSettings[MODULE] = {};
    }
    const s = c.extensionSettings[MODULE];
    if (!s.favorites || typeof s.favorites !== 'object' || Array.isArray(s.favorites)) {
        s.favorites = {};
    }
    // 旧版本把角色头像当地点存过，这里做一次迁移
    if (Array.isArray(s.places) && s.places.some(place => String(place).endsWith('.png'))) {
        s.places = [];
        s.chatPlaces = {};
    }
    if (!Array.isArray(s.places)) {
        s.places = [];
    }
    if (!s.chatPlaces || typeof s.chatPlaces !== 'object' || Array.isArray(s.chatPlaces)) {
        s.chatPlaces = {};
    }
    if (!s.limits || typeof s.limits !== 'object') {
        s.limits = { ...DEFAULT_LIMITS };
    }
    // 开关：用户/角色 两个入口回退到原生面板（默认走自绘）
    if (typeof s.useNativeManage !== 'boolean') s.useNativeManage = false;
    for (const tab of ['discover', 'following']) {
        const value = Number(s.limits[tab]);
        s.limits[tab] = Number.isFinite(value) && value >= 4 ? Math.min(60, Math.round(value)) : DEFAULT_LIMITS[tab];
    }
    // 外观：正文大小 / 字体（由侧栏「外观」入口调整，不跟随 --SmartTheme*）
    if (!s.look || typeof s.look !== 'object') {
        s.look = { ...DEFAULT_LOOK, fonts: [] };
    }
    // v1 的默认字号是 15，这一版改成 13；强调色不再开放调节，统一回品牌红
    if (Number(s.look.version) !== LOOK_VERSION) {
        s.look.size = DEFAULT_LOOK.size;
        s.look.accent = DEFAULT_LOOK.accent;
        s.look.version = LOOK_VERSION;
    }
    const size = Number(s.look.size);
    s.look.size = Number.isFinite(size) ? Math.max(13, Math.min(20, Math.round(size))) : DEFAULT_LOOK.size;
    if (!ACCENTS.includes(s.look.accent)) s.look.accent = DEFAULT_LOOK.accent;
    if (!['default', 'song', 'custom'].includes(s.look.font)) s.look.font = 'default';
    if (typeof s.look.statusTail !== 'boolean') s.look.statusTail = DEFAULT_LOOK.statusTail;

    // 自定义字体列表：字体字节在 IndexedDB（见 idbFontPut），这里只存 id / 名字；
    // 老数据里只有 fontUrl，收进 fonts 时保留 url 作为兜底来源（下次用的时候会顺手缓存到本地）
    const fonts = [];
    const pushFont = (id, name, url) => {
        if (fonts.length >= LOOK_FONT_MAX) return;
        const fid = id || (url ? shortHash(url) : '');
        if (!fid) return;
        if (fonts.some(item => item.id === fid || (url && item.url === url))) return;
        const font = { id: fid, name: (name || '自定义字体').slice(0, 12) };
        if (url) font.url = url;
        fonts.push(font);
    };
    if (Array.isArray(s.look.fonts)) {
        for (const item of s.look.fonts) {
            if (!item || typeof item !== 'object') continue;
            pushFont(
                typeof item.id === 'string' ? item.id : '',
                typeof item.name === 'string' ? item.name.trim() : '',
                typeof item.url === 'string' ? item.url : '',
            );
        }
    }
    const legacyFontUrl = typeof s.look.fontUrl === 'string' ? s.look.fontUrl : '';
    if (legacyFontUrl) {
        const known = fonts.find(item => item.url === legacyFontUrl);
        pushFont(known?.id || shortHash(legacyFontUrl), known?.name || '自定义字体', legacyFontUrl);
    }
    s.look.fonts = fonts;
    // 旧字段（fontUrl / fontName）已经并进 fonts：url 还在 fonts[n].url 里，
    // 这里把旧字段删掉，免得两份数据打架。只有「确实收进去了」才删——
    // 万一列表已满没塞进去，就留着下次再迁。settings() 只读，存盘交给 flushLookCleanup()
    const legacyMerged = !legacyFontUrl || fonts.some(item => item.url === legacyFontUrl);
    if (legacyMerged && ('fontUrl' in s.look || 'fontName' in s.look)) {
        delete s.look.fontUrl;
        delete s.look.fontName;
        lookLegacyCleanupPending = true;
        setTimeout(flushLookCleanup, 0);
    }

    // 当前选中的自定义字体：优先 fontId，其次退回老数据里的 fontUrl，最后用第一个
    const currentFont = fonts.find(item => item.id === s.look.fontId)
        || fonts.find(item => item.url === legacyFontUrl)
        || fonts[0]
        || null;
    if (s.look.font === 'custom' && !currentFont) s.look.font = 'default';
    s.look.fontId = currentFont ? currentFont.id : '';
    s.look.globalFont = Boolean(s.look.globalFont);
    // 每个存档的自定义大图：chatKey -> 上传后的路径（存服务器设置，不进 localStorage）
    if (!s.images || typeof s.images !== 'object' || Array.isArray(s.images)) {
        s.images = {};
    }
    // v0.4 之前的键带 .jsonl，统一去掉，避免同一个存档出现两套 key
    for (const store of [s.favorites, s.chatPlaces, s.images]) {
        for (const key of Object.keys(store)) {
            if (!key.includes('.jsonl')) continue;
            const next = key.replace(/(\.jsonl)+$/i, '');
            if (!(next in store)) store[next] = store[key];
            delete store[key];
        }
    }
    return s;
}

/** 把外观设置写到 CSS 变量上：整份主题只用 --xhs-red / --xhs-msg-size / --xhs-font 三个出口。
 *  注意要写在 body 上：style.css 里 `body.xhs { … }` 会把 html 上的值盖掉。 */
function applyLook() {
    const look = settings().look;
    const body = document.body;
    body.style.setProperty('--xhs-red', look.accent);
    body.style.setProperty('--xhs-msg-size', `${look.size}px`);

    const custom = look.font === 'custom' ? currentCustomFont() : null;
    let family = '';
    if (look.font === 'song') {
        family = FONT_SONG;
    } else if (custom) {
        // 字体字节在 IndexedDB 里，先把 family 挂上（浏览器会先用 system-ui），取出来再补 @font-face
        family = `"${fontFamily(custom.id)}", system-ui, sans-serif`;
        queueFontFace(custom);
    }

    if (family) body.style.setProperty('--xhs-font', family);
    else body.style.removeProperty('--xhs-font');

    // 「把当前字体设为全局」：直接改写酒馆的 --mainFontFamily，所有原生界面一起换字
    const root = document.documentElement;
    if (look.globalFont && family) root.style.setProperty('--mainFontFamily', family);
    else root.style.removeProperty('--mainFontFamily');
    statusBar?.sync(true);
}

/** 用户上传的字体用一次 <style> 注入 @font-face */
function ensureFontFace(url, family) {
    let style = document.getElementById('xhs-font-face');
    if (!style) {
        style = document.createElement('style');
        style.id = 'xhs-font-face';
        document.head.appendChild(style);
    }
    const css = `@font-face{font-family:"${family}";src:url("${url}");font-display:swap;}`;
    if (style.textContent !== css) style.textContent = css;
}

function setLook(patch) {
    const look = settings().look;
    if (Number.isFinite(Number(patch.size))) {
        look.size = Math.max(13, Math.min(20, Math.round(Number(patch.size))));
    }
    if (typeof patch.accent === 'string' && ACCENTS.includes(patch.accent)) {
        look.accent = patch.accent;
    }
    if (['default', 'song', 'custom'].includes(patch.font)) {
        look.font = patch.font;
    }
    if (typeof patch.globalFont === 'boolean') look.globalFont = patch.globalFont;
    if (typeof patch.statusTail === 'boolean') look.statusTail = patch.statusTail;
    saveSettings();
    applyLook();
    renderLook();
}

// ---------------------------------------------------------------- 存档大图

/** 当前打开的对话的 key（必须和首页卡片用同一套） */
function currentChatKey() {
    const c = ctx();
    const chatId = String(c.chatId || '');
    if (!chatId) return '';
    if (c.groupId) return `g:${c.groupId}::${chatId}`;
    const character = (c.characters ?? [])[c.characterId];
    if (!character?.avatar) return '';
    return `c:${character.avatar}::${chatId}`;
}

function noteImage(key) {
    const path = settings().images[key] || '';
    // 存在服务器上的是相对路径（user/images/xxx.png），这里转成可直接引用的 URL
    return path ? `/${String(path).replace(/^\/+/, '')}` : '';
}

function setNoteImage(key, path) {
    const store = settings();
    if (path) store.images[key] = path;
    else delete store.images[key];
    saveSettings();
}

function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^;]+;base64,/, ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

function imageFormatOf(file) {
    const type = String(file.type || '').toLowerCase();
    if (type.includes('png')) return 'png';
    if (type.includes('webp')) return 'webp';
    if (type.includes('gif')) return 'gif';
    return 'jpg';
}

function shortHash(text) {
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
        hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
}

/** 上传到 ST 的 user/images 目录，返回相对路径（不落 localStorage） */
async function uploadImage(file, chatKeyForName) {
    const c = ctx();
    const image = await fileToBase64(file);
    const format = imageFormatOf(file);
    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({
            image,
            format,
            ch_name: `xhs-${shortHash(String(chatKeyForName || 'note'))}`,
        }),
    });
    if (!response.ok) throw new Error(`upload ${response.status}`);
    const data = await response.json();
    return String(data.path || '');
}

function places() {
    const store = settings();
    // 只要给某个存档设过地点，这个城市就算「我的地点」——不能只依赖 places 数组，
    // 否则老版本数据（或 places 被清过一次）会出现「卡片上有城市、列表里却是空的」
    const set = new Set(store.places);
    for (const value of Object.values(store.chatPlaces)) {
        if (value) set.add(value);
    }
    return [...set];
}

function chatPlace(key) {
    return settings().chatPlaces[key] || '';
}

function setChatPlace(key, place) {
    const store = settings();
    if (place) store.chatPlaces[key] = place;
    else delete store.chatPlaces[key];
    saveSettings();
}

function addPlace(name) {
    const value = String(name || '').trim().slice(0, 12);
    if (!value) return false;
    // 注意：places() 现在返回的是并集（新数组），不能往里 push，必须写回 settings().places
    if (places().includes(value)) return false;
    settings().places.push(value);
    saveSettings();
    return true;
}

function removePlace(name) {
    const store = settings();
    const index = store.places.indexOf(name);
    if (index >= 0) store.places.splice(index, 1);
    for (const [key, value] of Object.entries(store.chatPlaces)) {
        if (value === name) delete store.chatPlaces[key];
    }
    saveSettings();
}

function limitFor(tab) {
    return settings().limits[tab] ?? DEFAULT_LIMITS[tab];
}

function bumpLimit(tab, delta) {
    const store = settings();
    const next = Math.max(4, Math.min(60, (store.limits[tab] ?? DEFAULT_LIMITS[tab]) + delta));
    store.limits[tab] = next;
    saveSettings();
    return next;
}

function saveSettings() {
    try {
        ctx().saveSettingsDebounced();
    } catch (error) {
        console.warn('[XHS] 保存设置失败', error);
    }
}

/** 旧字体字段迁移后存一次盘（settings() 只读，不在里面直接写） */
function flushLookCleanup() {
    if (!lookLegacyCleanupPending) return;
    lookLegacyCleanupPending = false;
    saveSettings();
}

function isFavorite(key) {
    return Object.prototype.hasOwnProperty.call(settings().favorites, key);
}

function toggleFavorite(key) {
    const s = settings();
    if (isFavorite(key)) {
        delete s.favorites[key];
    } else {
        s.favorites[key] = Date.now();
    }
    saveSettings();
}

function favoriteCount() {
    return Object.keys(settings().favorites).length;
}

// ---------------------------------------------------------------- chat data

function chatKey(item) {
    const owner = item.group ? `g:${item.group}` : `c:${item.avatar}`;
    return `${owner}::${item.chatId}`;
}

/** 原生自动命名是 2026-11-11@14h13m06s735ms，直接显示太丑 */
function prettyName(chatId) {
    const match = chatId.match(/^(\d{4})-(\d{2})-(\d{2})@/);
    if (match) return `新对话 · ${match[2]}-${match[3]}`;
    return chatId;
}

function formatDate(value) {
    if (!value) return '最近对话时间';
    // last_mes 既可能是 mtimeMs（数字），也可能是 ISO 字符串
    const then = typeof value === 'number' ? new Date(value) : new Date(String(value));
    if (Number.isNaN(then.getTime())) return '最近对话时间';
    const diff = Date.now() - then.getTime();
    const minute = 60 * 1000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diff < 5 * minute) return '刚刚';
    if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
    if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
    if (diff < 2 * day) return '昨天';
    if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
    const sameYear = then.getFullYear() === new Date().getFullYear();
    const pad = n => String(n).padStart(2, '0');
    return sameYear
        ? `${pad(then.getMonth() + 1)}-${pad(then.getDate())}`
        : `${then.getFullYear()}-${pad(then.getMonth() + 1)}-${pad(then.getDate())}`;
}

function normalize(raw) {
    const c = ctx();
    const chars = Array.isArray(c.characters) ? c.characters : [];
    const groups = Array.isArray(c.groups) ? c.groups : [];
    const character = raw.avatar ? chars.find(x => x.avatar === raw.avatar) : null;
    const group = raw.group ? groups.find(x => x.id === raw.group) : null;
    if (!character && !group) return null;

    const owner = raw.avatar || raw.group || '';
    // 原生 data-file / openCharacterChat 要的都是「去掉最后一个 .jsonl」的对话名。
    // 注意只能去一层：分支对话的真实文件名可能是 xxx.jsonl.jsonl，全去掉就会指向一个不存在的名字，
    // 酒馆会照着这个名字新建一个对话文件。
    const chatId = String(raw.file_name || '').replace(/\.jsonl$/i, '');
    const key = chatKey({ ...raw, chatId });
    const lastMes = typeof raw.last_mes === 'number'
        ? raw.last_mes
        : Date.parse(String(raw.last_mes || '')) || 0;
    return {
        key,
        file: raw.file_name,
        chatId,
        chatName: prettyName(chatId),
        charName: character?.name || group?.name || '',
        avatar: owner,
        group: raw.group || '',
        isGroup: Boolean(group),
        lastMes,
        dateText: formatDate(raw.last_mes),
        cover: character && character.avatar && character.avatar !== 'none'
            ? `characters/${encodeURIComponent(character.avatar)}`
            : '',
        thumb: character && character.avatar && character.avatar !== 'none'
            ? `/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}`
            : '',
        items: Number(raw.chat_items) || 0,
        preview: String(raw.mes || ''),
    };
}

async function loadChats() {
    const c = ctx();
    const max = Math.max(24, limitFor('discover'), limitFor('following'));
    const response = await fetch('/api/chats/recent', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({ max, pinned: [] }),
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`recent chats ${response.status}`);
    const list = await response.json();
    if (!Array.isArray(list)) return [];
    return list
        .map(normalize)
        .filter(Boolean)
        .sort((a, b) => b.lastMes - a.lastMes);
}

async function refresh(force = false) {
    if (state.loading) return;
    // 首页现在可能在酒馆把 characters 拉下来之前就切过来了（关对话那一刻就切）。
    // 那时 normalize() 找不到角色，所有对话都会被过滤成空数组；这个空结果一旦被缓存，
    // 之后就不会再拉。所以先等角色列表到位，最多等 8 秒。
    if (!(ctx().characters || []).length && state.charWait < 20) {
        state.charWait += 1;
        clearTimeout(state.charTimer);
        state.charTimer = setTimeout(() => { void refresh(true); }, 400);
        return;
    }
    if (state.loaded && !force) {
        render();
        return;
    }
    state.loading = true;
    try {
        const chats = await loadChats();
        // 早启动 + 大库/多插件时 8 秒可能还没等来 getCharacters：此时 normalize 会把对话全部滤掉，
        // 不能把空数组当成“加载完成”缓存下来（否则首页一直空到下次 CHAT_CHANGED）。继续等。
        if (!(ctx().characters || []).length) {
            state.charWait = Math.min(state.charWait + 1, 19);
            clearTimeout(state.charTimer);
            state.charTimer = setTimeout(() => { void refresh(true); }, 400);
            return;
        }
        state.chats = chats;
        state.loaded = true;
        state.charWait = 0;
        clearTimeout(state.charTimer);
        pruneFavorites();
        // 新用户没有收藏时，直接落到「发现」，避免首屏空白
        if (favoriteCount() === 0 && state.tab === 'following') state.tab = 'discover';
        render();
    } catch (error) {
        console.warn('[XHS] 读取最近对话失败', error);
        renderError();
    } finally {
        state.loading = false;
    }
}

/** 清理指向已不存在对话的收藏（删档/改名后会留下死键） */
function pruneFavorites() {
    const alive = new Set(state.chats.map(chat => chat.key));
    const store = settings().favorites;
    let changed = false;
    for (const key of Object.keys(store)) {
        if (!alive.has(key)) {
            delete store[key];
            changed = true;
        }
    }
    if (changed) saveSettings();
}

// ---------------------------------------------------------------- rendering

const RATIOS = ['3 / 4'];

function ratioFor() {
    return RATIOS[0];
}

function visibleChats() {
    let list = state.chats;
    if (state.tab === 'following') {
        list = list.filter(chat => isFavorite(chat.key));
    }
    if (state.filter) {
        list = list.filter(chat => chat.avatar === state.filter);
    }
    return list;
}

function authorsOf(list) {
    const seen = new Map();
    for (const chat of list) {
        if (!chat.avatar || seen.has(chat.avatar)) continue;
        seen.set(chat.avatar, chat);
    }
    return [...seen.values()];
}

/** 全库角色（用于筛选器与地点），不受当前筛选影响 */
function allAuthors() {
    const seen = new Map();
    for (const chat of state.chats) {
        if (!chat.avatar || seen.has(chat.avatar)) continue;
        seen.set(chat.avatar, { avatar: chat.avatar, name: chat.charName, thumb: chat.thumb || chat.cover });
    }
    return [...seen.values()];
}

const CHIP_LIMIT = 6;

function renderAuthors(list) {
    if (state.tab === 'place') {
        const items = places().map(place => `<button class="xhs-chip ${state.place === place ? 'is-active' : ''}"
            data-action="place-filter" data-place="${escapeHtml(place)}">${escapeHtml(place)}</button>`).join('');
        return `<div class="xhs-chips">${items || '<span class="xhs-chip-empty">还没有地点</span>'}
            <button class="xhs-chip-more" data-action="manage-place" title="管理地点"><i class="fa-solid fa-sliders"></i></button></div>`;
    }
    const authors = authorsOf(list).slice(0, 12);
    if (!authors.length) return '';
    if (state.tab === 'following') {
        return `<div class="xhs-authors">${authors.map(author => `
            <button class="xhs-author ${state.filter === author.avatar ? 'is-active' : ''}" data-avatar="${escapeHtml(author.avatar)}">
                <span class="xhs-author-ring"><img src="${escapeHtml(author.thumb || author.cover)}" alt="" loading="lazy"></span>
                <span class="xhs-author-name">${escapeHtml(author.charName)}</span>
            </button>`).join('')}</div>`;
    }
    const shown = authorsOf(list).slice(0, CHIP_LIMIT);
    return `<div class="xhs-chips">${shown.map(author => `
        <button class="xhs-chip ${state.filter === author.avatar ? 'is-active' : ''}" data-avatar="${escapeHtml(author.avatar)}">${escapeHtml(author.charName)}</button>`).join('')}
        <button class="xhs-chip-more" data-action="pick" title="更多角色"><i class="fa-solid fa-chevron-down"></i></button></div>`;
}

function renderCard(chat) {
    const favorite = isFavorite(chat.key);
    const place = chatPlace(chat.key);
    const note = noteImage(chat.key);
    const cover = note || chat.cover;
    return `<article class="xhs-card" data-key="${escapeHtml(chat.key)}">
        <div class="xhs-cover" style="--xhs-ratio:${ratioFor(chat.key)}">
            ${cover
                ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy" decoding="async" onerror="this.classList.add('is-broken');this.removeAttribute('src')">`
                : ''}
            <span class="xhs-cover-fallback">${escapeHtml((chat.charName || '?').slice(0, 1))}</span>
            ${place ? `<span class="xhs-cover-place"><i class="fa-solid fa-location-dot"></i>${escapeHtml(place)}</span>` : ''}
        </div>
        <div class="xhs-body">
            <button class="xhs-title" data-action="open"><span>${escapeHtml(chat.chatName)}</span></button>
            <div class="xhs-meta">
                <img class="xhs-mini-avatar" src="${escapeHtml(chat.thumb || chat.cover)}" alt="" loading="lazy">
                <div class="xhs-who">
                    <span class="xhs-who-name">${escapeHtml(chat.charName)}</span>
                    <small class="xhs-who-time">${escapeHtml(chat.dateText)}</small>
                </div>
                <button class="xhs-fav ${favorite ? 'is-fav' : ''}" data-action="fav" aria-pressed="${favorite}" title="收藏">
                    <i class="fa-${favorite ? 'solid' : 'regular'} fa-heart"></i>
                </button>
            </div>
        </div>
    </article>`;
}

function renderEmpty() {
    if (state.place) {
        return `<div class="xhs-empty">
            <i class="fa-solid fa-location-dot"></i>
            <p>「${escapeHtml(state.place)}」下还没有对话</p>
            <small>长按任意卡片，给它设置地点</small>
            <button class="xhs-empty-action" data-action="clear-place">看全部地点</button>
        </div>`;
    }
    if (state.tab === 'place') {
        return `<div class="xhs-empty">
            <i class="fa-solid fa-location-dot"></i>
            <p>还没有设置地点的对话</p>
            <small>长按任意卡片，给它设置一个地点</small>
            <button class="xhs-empty-action" data-action="manage-place">管理地点</button>
        </div>`;
    }
    if (state.tab === 'following') {
        const any = favoriteCount();
        return `<div class="xhs-empty">
            <i class="fa-regular fa-heart"></i>
            <p>${any ? '当前筛选下没有收藏的对话' : '还没有收藏的对话'}</p>
            <small>在「发现」里点亮爱心，对话就会出现在这里</small>
            ${any ? '' : '<button class="xhs-empty-action" data-action="discover">去发现</button>'}
        </div>`;
    }
    return `<div class="xhs-empty">
        <i class="fa-regular fa-comment-dots"></i>
        <p>还没有对话</p>
        <small>先在一个角色身上开始聊天吧</small>
    </div>`;
}

function render() {
    const grid = document.querySelector('#xhs-app .xhs-grid');
    const authors = document.querySelector('#xhs-app .xhs-authors-slot');
    if (!grid || !authors) return;
    let base;
    if (state.tab === 'following') {
        base = state.chats.filter(chat => isFavorite(chat.key));
    } else if (state.tab === 'place') {
        base = state.chats.filter(chat => chatPlace(chat.key));
        if (state.place) base = base.filter(chat => chatPlace(chat.key) === state.place);
    } else {
        base = state.chats;
    }
    base = base.slice(0, limitFor(state.tab === 'following' ? 'following' : 'discover'));
    const list = state.filter ? base.filter(chat => chat.avatar === state.filter) : base;
    authors.innerHTML = renderAuthors(base);
    renderGrid(grid, list);
    document.querySelectorAll('#xhs-topbar .xhs-tab').forEach(tab => {
        tab.classList.toggle('is-active', tab.dataset.tab === state.tab);
        if (tab.dataset.tab === 'place') {
            // 选过的城市一直留在「地点」栏上，切到别的页面也不还原
            tab.textContent = state.place || '地点';
            tab.classList.toggle('is-city', Boolean(state.place));
        }
    });
}

// ---------------------------------------------------------------- 瀑布流分列

/** 粗略估算一张卡的高度：封面固定 3:4（约 245），标题 1–2 行，再加作者信息 */
function estimateCardHeight(chat) {
    const name = String(chat.chatName || '');
    const lines = Math.min(2, Math.max(1, Math.ceil(name.length / 13)));
    return 245 + lines * 17 + 32;
}

/** 按顺序把卡片分到两列：每次放进当前更矮的那列 —— 阅读顺序仍是「左→右，再下一行」，
    但每列高度错开，标题长短不同就会排出高矮不一的瀑布流。 */
function renderColumns(list) {
    const columns = [[], []];
    const heights = [0, 0];
    for (const chat of list) {
        const target = heights[0] <= heights[1] ? 0 : 1;
        columns[target].push(chat);
        heights[target] += estimateCardHeight(chat);
    }
    return columns
        .map(items => `<div class="xhs-col">${items.map(renderCard).join('')}</div>`)
        .join('');
}

/** 首页网格：空状态直接铺满，否则两列瀑布流 */
function renderGrid(grid, list) {
    if (!grid) return;
    grid.innerHTML = list.length ? renderColumns(list) : renderEmpty();
}

const TAB_STORAGE_KEY = 'xhs:last-tab';

function switchTab(next) {
    if (!['following', 'discover', 'place'].includes(next)) return;
    if (next === state.tab) return;
    state.tab = next;
    state.filter = null;
    try { localStorage.setItem(TAB_STORAGE_KEY, next); } catch { /* 隐私模式忽略 */ }
    render();
    document.querySelector('#xhs-app .xhs-scroll')?.scrollTo({ top: 0 });
}

function renderError() {
    const grid = document.querySelector('#xhs-app .xhs-grid');
    if (!grid) return;
    grid.innerHTML = `<div class="xhs-empty">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <p>读取最近对话失败</p>
        <button class="xhs-empty-action" data-action="retry">重试</button>
    </div>`;
}

// ---------------------------------------------------------------- sheets

function openSheet(id) {
    document.querySelectorAll('#xhs-app .xhs-sheet.is-open').forEach(el => el.classList.remove('is-open'));
    const sheet = document.getElementById(id);
    if (!sheet) return;
    if (id === 'xhs-picker') renderPicker();
    if (id === 'xhs-places') renderPlaces();
    sheet.classList.add('is-open');
}

function closeSheets() {
    document.querySelectorAll('#xhs-app .xhs-sheet.is-open').forEach(el => el.classList.remove('is-open'));
}

function renderPicker() {
    const body = document.getElementById('xhs-picker-body');
    if (!body) return;
    const list = allAuthors();
    body.innerHTML = `<button class="xhs-pill ${state.filter ? '' : 'is-active'}" data-action="filter" data-avatar="">全部角色</button>`
        + list.map(author => `<button class="xhs-pill ${state.filter === author.avatar ? 'is-active' : ''}"
            data-action="filter" data-avatar="${escapeHtml(author.avatar)}">${escapeHtml(author.name)}</button>`).join('');
}

function renderPlaces() {
    const mine = document.getElementById('xhs-places-mine');
    if (!mine) return;
    const counts = {};
    for (const chat of state.chats) {
        const place = chatPlace(chat.key);
        if (place) counts[place] = (counts[place] || 0) + 1;
    }
    const list = places();
    mine.innerHTML = list.length
        ? list.map(place => `<span class="xhs-pill ${state.place === place ? 'is-active' : ''}">
                <button class="xhs-pill-main" data-action="place-filter" data-place="${escapeHtml(place)}">
                    ${escapeHtml(place)}${counts[place] ? `<small>${counts[place]}</small>` : ''}
                </button>
                <button class="xhs-pill-x" data-action="place-remove" data-place="${escapeHtml(place)}"><i class="fa-solid fa-xmark"></i></button>
            </span>`).join('')
        : '<p class="xhs-pill-empty">还没有地点，下面加一个</p>';
    document.querySelectorAll('#xhs-places [data-limit]').forEach(node => {
        const value = limitFor(node.dataset.limit);
        if (node.value !== String(value)) node.value = value;
    });
}

function renderAssign(key) {
    const body = document.getElementById('xhs-assign-body');
    if (!body) return;
    body.dataset.key = key;
    const current = chatPlace(key);
    const options = ['', ...places()];
    body.innerHTML = options.map(place => `<button class="xhs-pill ${current === place ? 'is-active' : ''}"
            data-action="set-place" data-place="${escapeHtml(place)}">${place ? escapeHtml(place) : '无地点'}</button>`).join('')
        + (places().length ? '' : '<p class="xhs-pill-empty">还没有地点，先到「地点」里添加</p>');
}

function openAssign(key) {
    if (!key) return;
    renderAssign(key);
    openSheet('xhs-assign');
}

// ---------------------------------------------------------------- 卡片长按菜单（地点 / 重命名 / 删除）

function buildCardMenu() {
    if (document.getElementById('xhs-cardmenu')) return;
    const menu = document.createElement('div');
    menu.id = 'xhs-cardmenu';
    menu.innerHTML = `
        <div class="xhs-cm2-mask" data-card="close"></div>
        <section class="xhs-cm2-panel">
            <header class="xhs-cm2-head"><span class="xhs-cm2-title">存档</span></header>
            <div class="xhs-cm2-body"></div>
        </section>`;
    document.body.appendChild(menu);
    menu.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const action = target.closest('[data-card]')?.dataset.card;
        if (!action) return;
        try {
            handleCardMenu(action, target);
        } catch (error) {
            reportError(error);
        }
    });
}

function openCardMenu(key) {
    const chat = state.chats.find(item => item.key === key);
    if (!chat) return;
    buildCardMenu();
    renderCardMenu(chat, 'root');
    const menu = document.getElementById('xhs-cardmenu');
    menu.dataset.key = key;
    menu.classList.add('is-open');
}

function closeCardMenu() {
    const menu = document.getElementById('xhs-cardmenu');
    menu?.classList.remove('is-open');
    if (menu) delete menu.dataset.key;
}

function currentCard() {
    const menu = document.getElementById('xhs-cardmenu');
    const key = menu?.dataset.key || '';
    return state.chats.find(item => item.key === key) || null;
}

function renderCardMenu(chat, mode) {
    const menu = document.getElementById('xhs-cardmenu');
    if (!menu) return;
    const title = menu.querySelector('.xhs-cm2-title');
    const body = menu.querySelector('.xhs-cm2-body');
    const name = chat.chatName || chat.chatId;
    if (title.textContent !== name) title.textContent = name;

    if (mode === 'rename') {
        body.innerHTML = `
            <input class="xhs-cm2-input" type="text" maxlength="60" value="${escapeHtml(name)}" autocomplete="off">
            <div class="xhs-cm2-actions">
                <button class="xhs-cm2-btn" data-card="cancel">取消</button>
                <button class="xhs-cm2-btn is-primary" data-card="rename-save">保存</button>
            </div>`;
        const input = body.querySelector('.xhs-cm2-input');
        setTimeout(() => {
            input?.focus();
            input?.select?.();
        }, 60);
        input?.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                body.querySelector('[data-card="rename-save"]')?.click();
            }
        });
        return;
    }

    if (mode === 'delete') {
        body.innerHTML = `
            <p class="xhs-cm2-note">删除「${escapeHtml(name)}」？聊天记录会一起删掉，不能恢复。</p>
            <div class="xhs-cm2-actions">
                <button class="xhs-cm2-btn" data-card="cancel">取消</button>
                <button class="xhs-cm2-btn is-danger" data-card="delete-do">删除</button>
            </div>`;
        return;
    }

    body.innerHTML = `
        <button class="xhs-cm2-item" data-card="place"><i class="fa-solid fa-location-dot"></i>设置地点</button>
        <button class="xhs-cm2-item" data-card="rename"><i class="fa-solid fa-pen"></i>重命名</button>
        ${noteImage(chat.key) ? '<button class="xhs-cm2-item" data-card="image-clear"><i class="fa-solid fa-image"></i>移除大图</button>' : ''}
        <button class="xhs-cm2-item is-danger" data-card="delete"><i class="fa-solid fa-trash-can"></i>删除</button>
        <button class="xhs-cm2-item" data-card="close">取消</button>`;
}

async function handleCardMenu(action, target) {
    const chat = currentCard();
    if (action === 'close') {
        closeCardMenu();
        return;
    }
    if (!chat) return;
    if (action === 'cancel') {
        renderCardMenu(chat, 'root');
        return;
    }
    if (action === 'place') {
        closeCardMenu();
        openAssign(chat.key);
        return;
    }
    if (action === 'rename') {
        renderCardMenu(chat, 'rename');
        return;
    }
    if (action === 'delete') {
        renderCardMenu(chat, 'delete');
        return;
    }
    if (action === 'image-clear') {
        setNoteImage(chat.key, '');
        state.loaded = false;
        void refresh(true);
        closeCardMenu();
        return;
    }
    if (action === 'rename-save') {
        const value = target.closest('#xhs-cardmenu')?.querySelector('.xhs-cm2-input')?.value || '';
        const ok = await renameSavedChat(chat, value);
        if (ok) closeCardMenu();
        return;
    }
    if (action === 'delete-do') {
        target.closest('.xhs-cm2-btn')?.setAttribute('disabled', 'disabled');
        const ok = await deleteSavedChat(chat);
        if (ok) closeCardMenu();
    }
}

/** 改存档名：走原生 /api/chats/rename，并把收藏/地点/大图迁移到新 key */
async function renameSavedChat(chat, value) {
    const c = ctx();
    const next = String(value || '').trim();
    if (!next || next === chat.chatId) return false;
    try {
        const response = await fetch('/api/chats/rename', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({
                is_group: chat.isGroup,
                avatar_url: chat.group ? undefined : chat.avatar,
                // 和删除一样，用列表给的原始文件名，别自己拼（名字里可能本来就带 .jsonl）
                original_file: chat.file || `${chat.chatId}.jsonl`,
                renamed_file: `${next}.jsonl`,
            }),
        });
        if (!response.ok) throw new Error(`rename ${response.status}`);
        const data = await response.json();
        if (data?.error) throw new Error('rename failed');
        const finalName = data?.sanitizedFileName || next;

        // settings 里的键跟着搬
        const owner = chat.isGroup ? `g:${chat.group}` : `c:${chat.avatar}`;
        const oldKey = `${owner}::${chat.chatId}`;
        const newKey = `${owner}::${finalName}`;
        const store = settings();
        for (const bucket of [store.favorites, store.chatPlaces, store.images]) {
            if (bucket[oldKey] === undefined) continue;
            bucket[newKey] = bucket[oldKey];
            delete bucket[oldKey];
        }
        saveSettings();
        state.loaded = false;
        await refresh(true);
        return true;
    } catch (error) {
        console.warn('[XHS] 重命名失败', error);
        globalThis.toastr?.error?.('重命名失败');
        return false;
    }
}

/** 删除存档：角色走 /api/chats/delete，群聊走 /api/chats/group/delete（和原生 deleteGroupChat 一致） */
async function deleteSavedChat(chat) {
    const c = ctx();

    if (chat.isGroup) {
        try {
            const group = (c.groups || []).find(item => String(item.id) === String(chat.group));
            const response = await fetch('/api/chats/group/delete', {
                method: 'POST',
                headers: c.getRequestHeaders(),
                body: JSON.stringify({ id: chat.chatId }),
            });
            if (!response.ok) throw new Error(`group delete ${response.status}`);

            // 群组自己那份 chats 列表也要同步，否则原生面板里还留着一条
            if (group && Array.isArray(group.chats)) {
                const index = group.chats.findIndex(name => String(name) === chat.chatId);
                if (index >= 0) group.chats.splice(index, 1);
                if (String(group.chat_id || '') === chat.chatId) {
                    group.chat_id = group.chats[group.chats.length - 1] || '';
                }
            }

            const store = settings();
            delete store.favorites[chat.key];
            delete store.chatPlaces[chat.key];
            delete store.images[chat.key];
            saveSettings();

            state.loaded = false;
            await refresh(true);
            return true;
        } catch (error) {
            console.warn('[XHS] 删除群聊失败', error);
            globalThis.toastr?.error?.('删除失败');
            return false;
        }
    }

    try {
        const response = await fetch('/api/chats/delete', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({
                // 优先用列表接口给的原始文件名：有些存档名字里本身就带 .jsonl（比如分支对话 xxx.jsonl.jsonl），
                // 再用 chatId 拼一遍就对不上了，会导致删除失败
                chatfile: chat.file || `${chat.chatId}.jsonl`,
                avatar_url: chat.avatar,
            }),
        });
        if (!response.ok) throw new Error(`delete ${response.status}`);

        /* 文件删掉之后还要清掉酒馆这边的「记忆」，否则它会照着记忆把同名文件重新写回来：
         *   1) characters[chid].chat 还记着这个存档名 → 下次进角色/自动保存就会重建
         *   2) 当前正打开这条对话 → 不能 reloadCurrentChat（文件没了它会新建），要 clearChat */
        const isCurrent = String(c.getCurrentChatId?.() || '') === chat.chatId;
        const character = (c.characters || []).find(item => item.avatar === chat.avatar);
        if (character && String(character.chat || '') === chat.chatId) {
            character.chat = '';
        }
        try {
            c.eventSource?.emit?.(c.eventTypes.CHAT_DELETED, chat.chatId);
        } catch { /* ignore */ }

        const store = settings();
        delete store.favorites[chat.key];
        delete store.chatPlaces[chat.key];
        delete store.images[chat.key];
        saveSettings();

        if (isCurrent) {
            try {
                await c.clearChat?.({ clearData: true });
            } catch { /* ignore */ }
        }

        state.loaded = false;
        await refresh(true);
        return true;
    } catch (error) {
        console.warn('[XHS] 删除失败', error);
        globalThis.toastr?.error?.('删除失败');
        return false;
    }
}

// ---------------------------------------------------------------- 主楼大图

function buildNoteImageInput() {
    if (document.getElementById('xhs-note-file')) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'xhs-note-file';
    input.accept = 'image/*';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', onNoteImagePicked);
}

function openNoteImagePicker() {
    buildNoteImageInput();
    const input = document.getElementById('xhs-note-file');
    if (!input) return;
    input.value = '';
    input.click();
}

async function onNoteImagePicked(event) {
    const input = event.target;
    const file = input?.files?.[0];
    if (!file) return;
    const key = currentChatKey();
    if (!key) {
        globalThis.toastr?.warning?.('先打开一个存档再设置图片');
        return;
    }
    try {
        globalThis.toastr?.info?.('正在上传图片…');
        const path = await uploadImage(file, key);
        if (!path) throw new Error('上传失败');
        setNoteImage(key, path);
        decorateNoteImage();
        state.loaded = false;
        void refresh(true);
        globalThis.toastr?.success?.('图片已设置');
    } catch (error) {
        console.warn('[XHS] 图片上传失败', error);
        globalThis.toastr?.error?.('图片上传失败');
    } finally {
        if (input) input.value = '';
    }
}

/** 主楼文字上面的图片位（没有图就显示一个「添加图片」块） */
function decorateNoteImage() {
    if (!document.body.classList.contains('xhs-chat')) return;
    const block = document.querySelector('#chat .mes[mesid="0"] .mes_block');
    if (!block) return;
    const key = currentChatKey();
    const src = key ? noteImage(key) : '';
    let node = block.querySelector('.xhs-note-image');
    if (!node) {
        node = document.createElement('div');
        node.className = 'xhs-note-image';
        node.dataset.xhs = 'note-image';
        const bar = block.querySelector('.xhs-author-bar');
        if (bar && bar.nextSibling) block.insertBefore(node, bar.nextSibling);
        else block.insertBefore(node, block.firstChild);
    }
    if (node.dataset.src !== src) {
        node.dataset.src = src;
        node.classList.toggle('is-empty', !src);
        node.innerHTML = src
            ? `<img src="${escapeHtml(src)}" alt="存档大图">`
            : '<span class="xhs-note-image-add"><i class="fa-solid fa-image"></i>添加图片</span>';
    }
}

// ---------------------------------------------------------------- 长按设置地点

let pressTimer = 0;
let pressOrigin = null;
let pressKey = '';
let longPressFiredAt = 0;

function bindLongPress(app) {
    app.addEventListener('pointerdown', event => {
        const target = event.target instanceof Element ? event.target : null;
        const card = target?.closest('.xhs-card');
        if (!card || target.closest('.xhs-fav')) return;
        pressKey = card.dataset.key || '';
        pressOrigin = { x: event.clientX, y: event.clientY };
        if (DEBUG) showDebug(`press ${pressKey}`);
        clearTimeout(pressTimer);
        pressTimer = setTimeout(() => {
            longPressFiredAt = Date.now();
            openCardMenu(pressKey);
        }, 520);
    });
    app.addEventListener('pointermove', event => {
        if (!pressOrigin) return;
        if (Math.hypot(event.clientX - pressOrigin.x, event.clientY - pressOrigin.y) > 12) {
            clearTimeout(pressTimer);
            pressOrigin = null;
        }
    });
    const stop = () => {
        clearTimeout(pressTimer);
        pressOrigin = null;
    };
    app.addEventListener('pointerup', stop);
    app.addEventListener('pointercancel', stop);
    app.addEventListener('contextmenu', event => {
        const target = event.target instanceof Element ? event.target : null;
        const card = target?.closest('.xhs-card');
        if (!card) return;
        event.preventDefault();
        openCardMenu(card.dataset.key || '');
    });
}

// ---------------------------------------------------------------- actions

/**
 * 优先复用原生卡片的点击：原生处理函数已经包含 selectCharacterById /
 * setActiveCharacter / 失败提示等全套逻辑，比自己重写稳。
 * 原生列表被 ST-Archive 隐藏也仍然在 DOM 里，且监听器还在。
 */
function findNativeCard(chat) {
    const nodes = document.querySelectorAll('#chat .recentChatList .recentChat');
    for (const node of nodes) {
        // 原生 data-file 是「不带 .jsonl」的对话名
        if (node.getAttribute('data-file') !== chat.chatId) continue;
        if (chat.group) {
            if (node.getAttribute('data-group') === chat.group) return node;
        } else if (node.getAttribute('data-avatar') === chat.avatar) {
            return node;
        }
    }
    return null;
}

async function openChat(chat) {
    const native = findNativeCard(chat);
    if (native) {
        native.click();
        return;
    }
    const c = ctx();
    try {
        if (chat.isGroup) {
            await c.openGroupChat?.(chat.group, chat.chatId);
            return;
        }
        const index = (c.characters ?? []).findIndex(item => item.avatar === chat.avatar);
        if (index === -1) {
            console.warn('[XHS] 找不到角色', chat.avatar);
            return;
        }
        await c.selectCharacterById(index);
        if (c.getCurrentChatId?.() === chat.chatId) return;
        await c.openCharacterChat(chat.chatId);
    } catch (error) {
        console.warn('[XHS] 打开对话失败', error);
        reportError(error);
    }
}

function openNativeCharacterPanel() {
    openNativeDrawer('rightNavHolder');
}

/**
 * 「关注」= 当前角色编辑。
 * 原生 #rm_button_selected_ch 只负责填表单，不会把抽屉打开，所以顺序必须是：
 * 先开角色设定管理，再点它跳到编辑态。
 */
function openCharacterEdit() {
    openNativeDrawer('rightNavHolder');
    const entry = document.getElementById('rm_button_selected_ch');
    if (entry) {
        entry.click();
        return;
    }
    openNativeCharacterPanel();
}

function onAppClick(event) {
    try {
        handleAppClick(event);
    } catch (error) {
        reportError(error);
    }
}

function handleAppClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (DEBUG) showDebug(`click ${target.className || target.tagName}`);

    const action = target.closest('[data-action]')?.dataset.action;
    const card = target.closest('.xhs-card');
    const avatar = target.closest('[data-avatar]')?.dataset.avatar ?? null;
    const place = target.closest('[data-place]')?.dataset.place ?? '';

    // 长按之后紧跟着的那一次 click 要吞掉（不然会立刻把菜单里的项也点一遍），
    // 但不能像以前那样用一个布尔标记把「之后的每一次点击」都吞掉 —— 那会导致
    // 「设置地点」要点两次才生效。这里只认 500ms 内那一下。
    if (longPressFiredAt && Date.now() - longPressFiredAt < 500) {
        longPressFiredAt = 0;
        return;
    }
    if (action === 'pick') {
        openSheet('xhs-picker');
        return;
    }
    if (action === 'close-sheet') {
        closeSheets();
        return;
    }
    if (action === 'filter') {
        state.filter = avatar || null;
        closeSheets();
        render();
        return;
    }
    if (action === 'place-filter') {
        state.place = state.place === place ? '' : place;
        if (state.tab !== 'place') state.tab = 'place';
        closeSheets();
        render();
        return;
    }
    if (action === 'manage-place') {
        openSheet('xhs-places');
        return;
    }
    if (action === 'reset-place') {
        state.place = '';
        renderPlaces();
        render();
        return;
    }
    if (action === 'place-remove') {
        removePlace(place);
        renderPlaces();
        render();
        return;
    }
    if (action === 'add-place') {
        const input = document.getElementById('xhs-place-input');
        if (input && addPlace(input.value)) {
            input.value = '';
            renderPlaces();
        }
        return;
    }
    if (action === 'limit') {
        const tab = target.closest('[data-tab]')?.dataset.tab;
        const delta = Number(target.closest('[data-delta]')?.dataset.delta) || 0;
        if (tab === 'discover' || tab === 'following') {
            bumpLimit(tab, delta);
            if (state.chats.length < Math.max(limitFor('discover'), limitFor('following'))) {
                state.loaded = false;
                void refresh(true);
            }
            renderPlaces();
            render();
        }
        return;
    }
    if (action === 'set-place') {
        const key = document.getElementById('xhs-assign-body')?.dataset.key || '';
        setChatPlace(key, place);
        closeSheets();
        render();
        return;
    }
    if (action === 'fav' && card) {
        toggleFavorite(card.dataset.key);
        render();
        return;
    }
    // 整张卡片都可点开（设计稿写的是「点击对话名」，但只让标题可点会让用户觉得点不动）
    if (card) {
        const chat = state.chats.find(item => item.key === card.dataset.key);
        if (chat) void openChat(chat);
        return;
    }
    const author = target.closest('.xhs-author, .xhs-chip');
    if (author) {
        const next = author.dataset.avatar || null;
        state.filter = state.filter === next ? null : next;
        render();
        return;
    }
    if (action === 'discover') {
        state.tab = 'discover';
        render();
        return;
    }
    if (action === 'clear-place') {
        state.place = '';
        render();
        return;
    }
    if (action === 'retry') {
        void refresh(true);
    }
}

function onSearchInput(event) {
    const value = String(event.target.value || '').trim().toLowerCase();
    const grid = document.querySelector('#xhs-app .xhs-grid');
    if (!grid) return;
    const list = visibleChats().filter(chat => !value
        || chat.chatName.toLowerCase().includes(value)
        || chat.charName.toLowerCase().includes(value));
    renderGrid(grid, list);
}

// ---------------------------------------------------------------- chrome

function buildTopbar() {
    if (document.getElementById('xhs-topbar')) return;
    const topBar = document.getElementById('top-bar');
    if (!topBar) return;
    const bar = document.createElement('div');
    bar.id = 'xhs-topbar';
    bar.innerHTML = `
        <button class="xhs-bar-button" data-bar="menu" title="菜单"><i class="xhs-ico-back fa-solid fa-bars"></i><i class="xhs-ico-x fa-solid fa-xmark"></i></button>
        <span class="xhs-page-title"></span>
        <nav class="xhs-tabs">
            <button class="xhs-tab is-active" data-tab="following">关注</button>
            <button class="xhs-tab" data-tab="discover">发现</button>
            <button class="xhs-tab" data-tab="place">地点</button>
        </nav>
        <button class="xhs-bar-button" data-bar="search" title="搜索"><i class="fa-solid fa-magnifying-glass"></i></button>
        <div class="xhs-search">
            <input type="search" placeholder="搜索对话 / 角色" enterkeyhint="search">
            <button class="xhs-search-cancel" data-bar="cancel">取消</button>
        </div>`;
    topBar.appendChild(bar);

    bar.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (DEBUG) showDebug(`bar ${target.className || target.tagName}`);
        const tab = target.closest('.xhs-tab');
        if (tab) {
            // 再点一次当前城市标签 = 取消筛选
            if (tab.dataset.tab === 'place' && state.tab === 'place' && state.place) {
                state.place = '';
                render();
                return;
            }
            switchTab(tab.dataset.tab);
            return;
        }
        if (target.closest('[data-bar="menu"]')) {
            onMenuPress();
            return;
        }
        if (target.closest('[data-bar="cancel"]')) {
            closeSearch();
            return;
        }
        if (target.closest('[data-bar="search"]')) {
            bar.classList.toggle('is-searching');
            const input = bar.querySelector('.xhs-search input');
            if (bar.classList.contains('is-searching')) input?.focus();
            else closeSearch();
        }
    });
    bar.querySelector('.xhs-search input')?.addEventListener('input', onSearchInput);
    bar.querySelector('.xhs-search input')?.addEventListener('keydown', event => {
        if (event.key === 'Escape') closeSearch();
    });
}

function closeSearch() {
    const bar = document.getElementById('xhs-topbar');
    if (!bar) return;
    bar.classList.remove('is-searching');
    const input = bar.querySelector('.xhs-search input');
    if (input) {
        input.value = '';
        input.blur();
    }
    render();
}

function syncPlaceholder() {
    const textarea = document.getElementById('send_textarea');
    if (!textarea) return;
    if (textarea.getAttribute('connected_text') !== PLACEHOLDER_TEXT) {
        textarea.setAttribute('connected_text', PLACEHOLDER_TEXT);
    }
    if (textarea.getAttribute('no_connection_text') !== PLACEHOLDER_TEXT) {
        textarea.setAttribute('no_connection_text', PLACEHOLDER_TEXT);
    }
    if (textarea.placeholder !== PLACEHOLDER_TEXT) {
        textarea.placeholder = PLACEHOLDER_TEXT;
    }
    // 部分 Chromium 不会因为 placeholder 变化重绘，强制抖一下透明层
    const previous = textarea.style.opacity;
    textarea.style.opacity = '0.999';
    void textarea.offsetHeight;
    textarea.style.opacity = previous;
}

const placeholderWatched = new WeakSet();

/* 输入框自动长高：酒馆给 #send_textarea 写死了 height，光靠 CSS 的 field-sizing 长不起来，
 * 所以这里自己量 scrollHeight —— 最少 1 行，最多屏幕高度的 42%（约 16 行），再长就内部滚动。 */
const TEXTAREA_MAX_RATIO = 0.42;

function growTextarea(el) {
    if (!el) return;
    const max = Math.round(window.innerHeight * TEXTAREA_MAX_RATIO);
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, max);
    el.style.height = `${Math.max(next, 40)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
}

function bindTextareaGrow() {
    const el = document.getElementById('send_textarea');
    if (!el || el.dataset.xhsGrow === '1') return;
    el.dataset.xhsGrow = '1';
    el.addEventListener('input', () => growTextarea(el));
    window.addEventListener('resize', () => growTextarea(el));
    growTextarea(el);
}

/** 一次属性监听（不是轮询）：原生/i18n 改写 placeholder 时立刻改回 */
function ensurePlaceholderWatch() {
    const textarea = document.getElementById('send_textarea');
    if (!textarea) return;
    if (!placeholderWatched.has(textarea)) {
        placeholderWatched.add(textarea);
        new MutationObserver(() => syncPlaceholder())
            .observe(textarea, { attributes: true, attributeFilter: ['placeholder'] });
    }
    syncPlaceholder();
    bindTextareaGrow();
}

function buildApp() {
    if (document.getElementById('xhs-app')) return;
    const sheld = document.getElementById('sheld');
    if (!sheld) return;
    const app = document.createElement('div');
    app.id = 'xhs-app';
    app.innerHTML = `
        <div class="xhs-scroll">
            <div class="xhs-authors-slot"></div>
            <div class="xhs-grid"></div>
        </div>
        <div class="xhs-sheet" id="xhs-picker">
            <div class="xhs-sheet-mask" data-action="close-sheet"></div>
            <section class="xhs-sheet-panel">
                <header class="xhs-sheet-head">
                    <strong>选择角色</strong>
                    <button class="xhs-sheet-close" data-action="close-sheet"><i class="fa-solid fa-xmark"></i></button>
                </header>
                <div class="xhs-sheet-body">
                    <div class="xhs-pillgrid" id="xhs-picker-body"></div>
                </div>
            </section>
        </div>
        <div class="xhs-sheet" id="xhs-places">
            <div class="xhs-sheet-mask" data-action="close-sheet"></div>
            <section class="xhs-sheet-panel">
                <header class="xhs-sheet-head">
                    <strong>地点</strong>
                    <button class="xhs-sheet-link" data-action="reset-place">恢复默认</button>
                    <button class="xhs-sheet-close" data-action="close-sheet"><i class="fa-solid fa-xmark"></i></button>
                </header>
                <div class="xhs-sheet-body">
                    <h4 class="xhs-sheet-title">我的地点 <small>点一下只看这个城市</small></h4>
                    <div class="xhs-pillgrid" id="xhs-places-mine"></div>
                    <div class="xhs-place-add">
                        <input id="xhs-place-input" type="text" maxlength="12" placeholder="添加地点，例如 北京" autocomplete="off">
                        <button data-action="add-place"><i class="fa-solid fa-plus"></i>添加</button>
                    </div>
                    <h4 class="xhs-sheet-title">渲染上限 <small>各栏最多显示几张</small></h4>
                    <div class="xhs-limits">
                        <div class="xhs-limit">
                            <span>发现</span>
                            <button data-action="limit" data-tab="discover" data-delta="-4">−</button>
                            <input class="xhs-limit-input" data-limit="discover" type="number" min="4" max="60" step="4" inputmode="numeric" value="24">
                            <button data-action="limit" data-tab="discover" data-delta="4">+</button>
                        </div>
                        <div class="xhs-limit">
                            <span>关注</span>
                            <button data-action="limit" data-tab="following" data-delta="-4">−</button>
                            <input class="xhs-limit-input" data-limit="following" type="number" min="4" max="60" step="4" inputmode="numeric" value="12">
                            <button data-action="limit" data-tab="following" data-delta="4">+</button>
                        </div>
                    </div>
                    <p class="xhs-sheet-note">长按任意卡片，可以给它设置地点</p>
                </div>
            </section>
        </div>
        <div class="xhs-sheet" id="xhs-assign">
            <div class="xhs-sheet-mask" data-action="close-sheet"></div>
            <section class="xhs-sheet-panel">
                <header class="xhs-sheet-head">
                    <strong>设置地点</strong>
                    <button class="xhs-sheet-close" data-action="close-sheet"><i class="fa-solid fa-xmark"></i></button>
                </header>
                <div class="xhs-sheet-body">
                    <div class="xhs-pillgrid" id="xhs-assign-body"></div>
                </div>
            </section>
        </div>`;
    const form = document.getElementById('form_sheld');
    if (form) sheld.insertBefore(app, form);
    else sheld.appendChild(app);

    app.addEventListener('click', onAppClick);
    app.querySelector('#xhs-place-input')?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const button = app.querySelector('#xhs-places [data-action="add-place"]');
        button?.click();
    });
    app.addEventListener('change', event => {
        const input = event.target instanceof Element ? event.target.closest('.xhs-limit-input') : null;
        if (!input) return;
        const tab = input.dataset.limit;
        if (tab !== 'discover' && tab !== 'following') return;
        const raw = Number(input.value);
        const value = Number.isFinite(raw) ? Math.max(4, Math.min(60, Math.round(raw))) : limitFor(tab);
        settings().limits[tab] = value;
        saveSettings();
        input.value = String(value);
        render();
        if (state.chats.length < Math.max(limitFor('discover'), limitFor('following'))) {
            state.loaded = false;
            void refresh(true);
        }
    });
    bindLongPress(app);
}

// ---------------------------------------------------------------- mode

function buildChatbar() {
    if (document.getElementById('xhs-chatbar')) return;
    const topBar = document.getElementById('top-bar');
    if (!topBar) return;
    const bar = document.createElement('div');
    bar.id = 'xhs-chatbar';
    bar.innerHTML = `
        <button class="xhs-cb-side" data-chat="back" title="侧边栏">
            <i class="xhs-ico-back fa-solid fa-chevron-left"></i>
            <i class="xhs-ico-x fa-solid fa-xmark"></i>
            <img class="xhs-chat-avatar" alt="">
            <span class="xhs-chat-name">角色</span>
        </button>
        <span class="xhs-page-title"></span>
        <button class="xhs-cb-follow" data-chat="edit">关注</button>
        <button class="xhs-cb-more" data-chat="more" title="转发"><i class="fa-solid fa-arrow-up-from-bracket"></i></button>`;
    topBar.appendChild(bar);

    bar.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const action = target?.closest('[data-chat]')?.dataset.chat;
        if (action === 'back') {
            // 左箭头 = 一级返回：抽屉开着先关抽屉，否则打开侧栏（设计稿如此）
            onMenuPress();
            return;
        }
        if (action === 'edit') {
            // 关注 = 编辑当前角色
            openCharacterEdit();
            return;
        }
        if (action === 'more') {
            openChatMenu();
        }
    });
}

function buildChatMenu() {
    if (document.getElementById('xhs-chatmenu')) return;
    const sheld = document.getElementById('sheld');
    if (!sheld) return;
    const menu = document.createElement('div');
    menu.id = 'xhs-chatmenu';
    menu.innerHTML = `
        <div class="xhs-cm-mask" data-cm="close"></div>
        <section class="xhs-cm-panel">
            <button data-cm="close-chat"><i class="fa-solid fa-arrow-left"></i>关闭对话，回到首页</button>
            <button data-cm="sidebar"><i class="fa-solid fa-users"></i>角色面板</button>
            <button data-cm="settings"><i class="fa-solid fa-sliders"></i>用户设置</button>
            <button data-cm="cancel"><i class="fa-solid fa-xmark"></i>取消</button>
        </section>`;
    sheld.appendChild(menu);
    menu.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const action = target?.closest('[data-cm]')?.dataset.cm;
        if (!action) return;
        if (action === 'close-chat') {
            closeChatMenu();
            document.getElementById('option_close_chat')?.click();
            return;
        }
        if (action === 'sidebar') {
            closeChatMenu();
            openNativeCharacterPanel();
            return;
        }
        if (action === 'settings') {
            closeChatMenu();
            document.querySelector('#user-settings-button .drawer-toggle')?.click();
            return;
        }
        closeChatMenu();
    });
}

function openChatMenu() {
    document.getElementById('xhs-chatmenu')?.classList.add('is-open');
}

function closeChatMenu() {
    document.getElementById('xhs-chatmenu')?.classList.remove('is-open');
}

// ---------------------------------------------------------------- 侧栏

/**
 * 侧栏：九个入口转发到原生抽屉（点击后就是原生界面），
 * 底部是「当前 user」（= persona / {{user}}，不是角色）。
 */
const SIDEBAR_GROUPS = [
    [
        { drawer: 'ai-config-button', label: '对话补全预设', icon: 'fa-sliders' },
        { drawer: 'sys-settings-button', label: 'API 连接配置', icon: 'fa-plug' },
        { drawer: 'advanced-formatting-button', label: '高级格式化设置', icon: 'fa-font' },
        { drawer: 'WI-SP-button', label: '世界书', icon: 'fa-book-atlas' },
        { drawer: 'user-settings-button', label: '用户设置', icon: 'fa-user-cog' },
        { drawer: 'backgrounds-button', label: '背景', icon: 'fa-panorama' },
        { drawer: 'extensions-settings-button', label: '扩展程序', icon: 'fa-cubes' },
    ],
    [
        { people: true, label: '用户', icon: 'fa-face-smile' },
        { characters: true, label: '角色', icon: 'fa-address-card' },
        { nativeToggle: true, label: '用原生管理用户/角色', icon: 'fa-right-left' },
    ],
    [
        { sheet: 'look', label: '外观', icon: 'fa-palette' },
    ],
];

const SIDEBAR_ITEMS = SIDEBAR_GROUPS.flat();

/** 当前角色 / 当前群聊（聊天顶栏用） */
function activeSubject() {
    const c = ctx();
    const groupId = c.groupId ?? '';
    const group = groupId ? (c.groups ?? []).find(item => item.id === groupId) : null;
    if (group) {
        return { name: group.name || '群聊', avatar: '', isGroup: true };
    }
    const index = c.characterId;
    const character = index !== undefined && index !== null ? (c.characters ?? [])[index] : null;
    const avatar = character?.avatar && character.avatar !== 'none'
        ? `characters/${encodeURIComponent(character.avatar)}`
        : '';
    return { name: character?.name || '', avatar, isGroup: false };
}

/**
 * 当前 user（persona / {{user}}）。侧栏底部显示的是「你」，不是角色。
 * 取值顺序：会话绑定的 persona → 默认 persona → 角色列表里选中的那个 → 名字对得上 name1 的。
 */
function currentUser() {
    const c = ctx();
    const pu = c.powerUserSettings || {};
    const personas = pu.personas || {};
    let avatar = String(c.chatMetadata?.persona || pu.default_persona || '').trim();

    if (!avatar) {
        const selected = document.querySelector('#user_avatar_block .avatar-container.selected');
        avatar = selected?.getAttribute('data-avatar-id')?.trim() || '';
    }
    if (!avatar) {
        const byName = Object.keys(personas).find(key => personas[key] === c.name1);
        avatar = byName || '';
    }

    const name = (avatar && personas[avatar]) || c.name1 || '我';
    return {
        name,
        avatar,
        avatarUrl: avatar ? `/thumbnail?type=persona&file=${encodeURIComponent(avatar)}` : '',
    };
}

function isSidebarOpen() {
    // 不要用 body 上的 class 记状态：body 的 class 一变，浏览器要对整页（长对话几万个节点）
    // 重新匹配样式，长对话里点开侧栏会先卡 100ms+ 才动。侧栏自己的 .is-open 就够判断了。
    return Boolean(document.getElementById('xhs-sidebar')?.classList.contains('is-open'));
}

function buildSidebar() {
    if (document.getElementById('xhs-sidebar')) return;
    const bar = document.createElement('div');
    bar.id = 'xhs-sidebar';
    bar.innerHTML = `
        <div class="xhs-sb-mask" data-sb="close"></div>
        <aside class="xhs-sb-panel" role="dialog" aria-modal="true" aria-label="菜单">
            <nav class="xhs-sb-list">
                ${SIDEBAR_GROUPS.map(group => `
                    <section class="xhs-sb-card">
                        ${group.map(item => `
                            <button class="xhs-sb-row" ${item.sheet ? `data-sheet="${item.sheet}"` : item.people ? 'data-people="1"' : item.characters ? 'data-characters="1"' : item.groups ? 'data-groups="1"' : item.nativeToggle ? 'data-native-toggle="1"' : `data-drawer="${item.drawer}"`}>
                                <i class="xhs-sb-ico fa-solid ${item.icon}"></i>
                                <span class="xhs-sb-label">${escapeHtml(item.label)}</span>
                                ${item.nativeToggle ? `<span class="xhs-sb-switch ${settings().useNativeManage ? 'is-on' : ''}">${settings().useNativeManage ? '开' : '关'}</span>` : ''}
                            </button>`).join('')}
                    </section>`).join('')}
            </nav>
            <footer class="xhs-sb-foot">
                <button class="xhs-sb-user" data-sb="user">
                    <span class="xhs-sb-user-avatar"><img alt=""><b></b></span>
                    <span class="xhs-sb-user-name">当前角色</span>
                </button>
            </footer>
        </aside>`;
    document.body.appendChild(bar);
    bar.addEventListener('click', event => {
        try {
            handleSidebarClick(event);
        } catch (error) {
            reportError(error);
        }
    });
}

function handleSidebarClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const action = target.closest('[data-sb]')?.dataset.sb;
    if (action === 'close') {
        closeSidebar();
        return;
    }
    const sheetRow = target.closest('[data-sheet]');
    if (sheetRow) {
        closeSidebar();
        if (sheetRow.dataset.sheet === 'look') openLook();
        return;
    }
    if (target.closest('[data-characters]')) {
        closeSidebar();
        if (settings().useNativeManage) openNativeCharactersPanel();
        else openCharacters();
        return;
    }
    // 开关：用户/角色 两个入口在「自绘」和「原生」之间切换
    if (target.closest('[data-native-toggle]')) {
        const store = settings();
        store.useNativeManage = !store.useNativeManage;
        saveSettings();
        syncSidebar();
        // 开关那行的文字要立刻变（syncSidebar 不重建行）
        const sw = target.closest('[data-native-toggle]')?.querySelector('.xhs-sb-switch');
        if (sw) {
            sw.textContent = store.useNativeManage ? '开' : '关';
            sw.classList.toggle('is-on', store.useNativeManage);
        }
        globalThis.toastr?.info?.(store.useNativeManage ? '已切到原生管理' : '已切回 srBook 管理');
        return;
    }
    // 群组：直接开原生角色面板（入口在角色列表的 ⋯ 里）
    if (target.closest('[data-groups]')) {
        closeSidebar();
        openNativeDrawer('rightNavHolder');
        return;
    }
    // 用户管理（自绘的列表 / 主页，见 manage.js）
    if (target.closest('[data-people]')) {
        closeSidebar();
        if (settings().useNativeManage) void openNativePeoplePanel();
        else openPeople();
        return;
    }
    // 侧栏底部的「当前 user」：直接进自己的主页
    if (action === 'user') {
        closeSidebar();
        openPersonaProfile(currentUser().avatar);
        return;
    }
    const row = target.closest('[data-drawer]');
    const drawerId = row?.dataset.drawer || '';
    if (!drawerId) return;
    closeSidebar();
    openNativeDrawer(drawerId);
}

// ---------------------------------------------------------------- 对话补全预设：折叠 + 滑块锁（移植自 ST-Folio）

/* 这一块是 ST-Folio 的实现搬过来的（作者同一个，MIT）：
   四个模块（预设 / 参数调整 / 高级选项 / 预设条目）点击折叠、记住状态、
   预设名与条目数实时显示、滑动条防误触锁、顶部提示行归位。
   只把外观换成了 srBook 的样式，状态从 localStorage 挪到扩展设置里。 */

const FOLD_KEYS = ['preset', 'params', 'advanced', 'entries'];
const FOLD_TITLES = { preset: '预设', params: '参数调整', advanced: '高级选项', entries: '预设条目' };
const FOLD_TARGETS = {
    preset: ['respective-presets-block'],
    params: ['common-gen-settings-block', 'respective-ranges-and-temps'],
    advanced: ['advanced-ai-config-block'],
    entries: ['completion_prompt_manager'],
};
const PRESET_SELECTS = [
    'settings_preset',
    'settings_preset_novel',
    'settings_preset_openai',
    'settings_preset_textgenerationwebui',
];

function foldState() {
    const store = settings();
    if (!store.folds || typeof store.folds !== 'object') store.folds = {};
    return store.folds;
}

function foldWrap(key) {
    return document.querySelector(`#left-nav-panel .xhs-fold[data-fold="${key}"]`);
}

function foldTargets(key) {
    return (FOLD_TARGETS[key] || [])
        .map(id => document.getElementById(id))
        .filter(Boolean);
}

/** 把状态套到标题和内容上（不改状态本身） */
function applyFold(key) {
    const collapsed = foldState()[key] === true;
    if (key === 'advanced') {
        // 高级选项里还嵌着「预设条目」这一整段（原生结构就是套在 #openai_settings 里的），
        // 所以不能整块 display:none，只藏采样器，预设条目单独一段留着自己折叠。
        document.getElementById('advanced-ai-config-block')
            ?.classList.toggle('xhs-adv-collapsed', collapsed);
    } else {
        for (const node of foldTargets(key)) node.classList.toggle('xhs-folded', collapsed);
    }
    const wrap = foldWrap(key);
    if (!wrap) return;
    wrap.classList.toggle('is-collapsed', collapsed);
    wrap.querySelector('.xhs-fold-head')?.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}

function toggleFold(key) {
    if (!FOLD_KEYS.includes(key)) return;
    const state = foldState();
    state[key] = !state[key];
    saveSettings();
    applyFold(key);
}

/** 折叠头：红色菱形 + 标题 + 值 + 徽章 + 红三角（整行可点，键盘也认） */
function createFoldHead(key) {
    const wrap = document.createElement('div');
    wrap.className = 'xhs-fold';
    wrap.dataset.fold = key;
    wrap.innerHTML = `
        <button class="xhs-fold-head" type="button" aria-expanded="true">
            <span class="xhs-fold-title">${FOLD_TITLES[key]}</span>
            <span class="xhs-fold-value"></span>
            <span class="xhs-fold-state" hidden></span>
            <i class="xhs-fold-caret" aria-hidden="true"></i>
        </button>`;
    const head = wrap.querySelector('.xhs-fold-head');
    head.addEventListener('click', event => {
        // 徽章自己处理点击（只锁滑块，不折叠）
        if (event.target.closest('.xhs-fold-state')) return;
        toggleFold(key);
    });
    head.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleFold(key);
    });
    return wrap;
}

function syncSliderLock() {
    const locked = Boolean(foldState().sliderLock);
    document.body.classList.toggle('xhs-slider-lock', locked);
    for (const badge of document.querySelectorAll('#left-nav-panel .xhs-fold-state')) {
        const mine = badge.closest('.xhs-fold')?.dataset.fold === 'params';
        badge.hidden = !mine;
        if (!mine) continue;
        badge.innerHTML = locked
            ? '<i class="fa-solid fa-lock"></i>已锁定'
            : '<i class="fa-solid fa-lock-open"></i>未锁定';
        badge.title = locked ? '已锁定：屏蔽滚轮与触摸。点一下解锁' : '锁定滑动条：屏蔽滚轮与触摸，防误触';
        badge.classList.toggle('is-on', locked);
        badge.classList.toggle('is-off', !locked);
    }
}

function toggleSliderLock() {
    const state = foldState();
    state.sliderLock = !state.sliderLock;
    saveSettings();
    syncSliderLock();
}

/** 锁定后拦掉滚轮 / 触摸 / 笔，鼠标仍然能拖（ST-Folio 的原做法） */
function installSliderGuards() {
    if (globalThis.__xhsSliderGuards) return;
    globalThis.__xhsSliderGuards = true;
    const block = event => {
        if (!foldState().sliderLock) return;
        if (event.type === 'pointerdown' && event.pointerType === 'mouse') return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        const slider = target.closest('input[type="range"]');
        if (!slider || !slider.closest('#left-nav-panel')) return;
        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
    };
    for (const type of ['wheel', 'touchstart', 'touchmove', 'pointerdown']) {
        document.addEventListener(type, block, { capture: true, passive: false });
    }
}

let promptToggleFastInstalled = false;

/**
 * 原生每次点提示词开关都会重建整份 prompt 列表再保存整份设置，手机上条目一多就卡。
 * 这里只改当前行和内存里的 enabled，再走原生 saveSettingsDebounced；不写 prompt_order 快照，
 * 也不重建列表。用面板捕获监听：百宝箱等扩展若已在 document 捕获并处理，就不会走到这里。
 */
function installPromptToggleFastPath() {
    if (promptToggleFastInstalled) return;
    const panel = document.getElementById('left-nav-panel');
    if (!panel) return;
    promptToggleFastInstalled = true;
    panel.dataset.xhsFastPromptToggle = '1';
    panel.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const toggle = target?.closest('#completion_prompt_manager_list .prompt-manager-toggle-action');
        if (!toggle) return;
        const row = toggle.closest('li.completion_prompt_manager_prompt[data-pm-identifier]');
        const promptId = row?.dataset.pmIdentifier;
        if (!row || !promptId) return;

        const lists = ctx().chatCompletionSettings?.prompt_order;
        if (!Array.isArray(lists)) return;
        const renderedIds = new Set(Array.from(
            document.querySelectorAll('#completion_prompt_manager_list > li.completion_prompt_manager_prompt[data-pm-identifier]'),
            node => node.dataset.pmIdentifier,
        ));
        const orderList = lists.find(list => Array.isArray(list?.order)
            && list.order.length === renderedIds.size
            && list.order.every(entry => entry && renderedIds.has(entry.identifier)));
        const orderEntry = orderList?.order.find(entry => entry?.identifier === promptId);
        if (!orderEntry) return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        orderEntry.enabled = !orderEntry.enabled;
        row.classList.toggle('completion_prompt_manager_prompt_disabled', !orderEntry.enabled);
        toggle.classList.toggle('fa-toggle-on', orderEntry.enabled);
        toggle.classList.toggle('fa-toggle-off', !orderEntry.enabled);

        const tokenCell = row.querySelector('.prompt_manager_prompt_tokens');
        if (tokenCell) {
            if (!orderEntry.enabled) {
                if (tokenCell.dataset.xhsTokenBefore === undefined) tokenCell.dataset.xhsTokenBefore = tokenCell.innerHTML;
                tokenCell.textContent = '-';
            } else if (tokenCell.dataset.xhsTokenBefore !== undefined) {
                tokenCell.innerHTML = tokenCell.dataset.xhsTokenBefore;
                delete tokenCell.dataset.xhsTokenBefore;
            }
        }

        try {
            ctx().saveSettingsDebounced();
        } catch {
            /* 保存仍按原生路径走；失败时不改回去，等原生下一次保存 */
        }
    }, true);
}

/** 防抖的 DOM 监听（预设名、条目数要跟着原生变化） */function observeElement(target, callback) {
    if (!target || typeof MutationObserver !== 'function') return;
    let pending = 0;
    const schedule = () => {
        if (pending) return;
        pending = requestAnimationFrame(() => {
            pending = 0;
            try {
                callback();
            } catch { /* ignore */ }
        });
    };
    new MutationObserver(schedule).observe(target, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'],
    });
}

/** 当前选中的预设名（有好几个 <select>，取可见的那个） */
function activePresetName() {
    let fallback = '';
    for (const id of PRESET_SELECTS) {
        const select = document.getElementById(id);
        if (!select) continue;
        const text = String(select.selectedOptions?.[0]?.textContent || '').trim();
        if (!text) continue;
        if (select.getClientRects().length > 0) return text;
        if (!fallback) fallback = text;
    }
    return fallback;
}

/** 顶部那行「单击滑块以手动输入值」「?」原生是绝对定位的，滚起来会飘在内容上面 —— 收进普通流 */
function setupPanelTopbar() {
    const panel = document.getElementById('left-nav-panel');
    if (!panel) return;
    const tips = document.getElementById('clickSlidersTips');
    const help = panel.querySelector(':scope > a.topRightInset');
    if (!tips && !help) return;
    let bar = document.getElementById('xhs-panel-topbar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'xhs-panel-topbar';
        const flow = panel.querySelector('.scrollableInner');
        if (flow) flow.insertBefore(bar, flow.firstChild);
        else panel.insertBefore(bar, tips || help);
    }
    if (tips && tips.parentElement !== bar) bar.appendChild(tips);
    if (help && help.parentElement !== bar) bar.appendChild(help);
}

/** 建四个折叠头（可重复调用，已经建好的跳过） */
function buildAiFolds() {
    const panel = document.getElementById('left-nav-panel');
    if (!panel) return;
    // 装了真 ST-Folio 就让给它，别出现两套
    if (panel.querySelector('.stf-fold-header')) return;

    const presetBlock = document.getElementById('respective-presets-block');
    if (presetBlock && !foldWrap('preset')) {
        const wrap = createFoldHead('preset');
        presetBlock.parentElement.insertBefore(wrap, presetBlock);
        const value = wrap.querySelector('.xhs-fold-value');
        const refresh = () => {
            const name = activePresetName();
            if (value.textContent !== name) value.textContent = name;
            value.title = name;
        };
        refresh();
        presetBlock.addEventListener('change', refresh, true);
        observeElement(presetBlock, refresh);
    }

    const paramsAnchor = document.getElementById('common-gen-settings-block')
        || document.getElementById('respective-ranges-and-temps');
    if (paramsAnchor && !foldWrap('params')) {
        const wrap = createFoldHead('params');
        paramsAnchor.parentElement.insertBefore(wrap, paramsAnchor);
        const badge = wrap.querySelector('.xhs-fold-state');
        badge.hidden = false;
        badge.addEventListener('click', event => {
            event.stopPropagation();
            toggleSliderLock();
        });
    }

    const advanced = document.getElementById('advanced-ai-config-block');
    if (advanced && !foldWrap('advanced')) {
        advanced.parentElement.insertBefore(createFoldHead('advanced'), advanced);
    }

    const promptManager = document.getElementById('completion_prompt_manager');
    if (promptManager && !foldWrap('entries')) {
        // 原生把「预设条目」套在 #openai_settings 里面的一个 .range-block 里；
        // 给它打个标记，这样「高级选项」收起时它是独立的一段，不会被一起藏掉。
        const section = promptManager.closest('.range-block') || promptManager.parentElement;
        section?.classList.add('xhs-entries-section');
        const wrap = createFoldHead('entries');
        promptManager.parentElement.insertBefore(wrap, promptManager);
        const value = wrap.querySelector('.xhs-fold-value');
        const refresh = () => {
            const count = promptManager.querySelectorAll(
                '#completion_prompt_manager_list > li.completion_prompt_manager_prompt',
            ).length;
            value.textContent = count ? `${count} 条` : '';
            value.title = `${count} 个提示词条目`;
        };
        refresh();
        observeElement(promptManager, refresh);
    }

    // 第一次进来：只展开「预设」，其余收起
    // 兜底「四个都收着 → 展开预设」只做一次（旧版本可能存成全收起），
    // 否则用户手动把预设也收起来时会被立刻弹回去，看起来就是「收不起来」。
    const state = foldState();
    let changed = false;
    for (const key of FOLD_KEYS) {
        if (state[key] === undefined) {
            state[key] = key !== 'preset';
            changed = true;
        }
    }
    if (state.foldsMigrated !== true) {
        if (FOLD_KEYS.every(key => state[key] === true)) state.preset = false;
        state.foldsMigrated = true;
        changed = true;
    }
    if (changed) saveSettings();

    for (const key of FOLD_KEYS) applyFold(key);
    syncSliderLock();
    setupPanelTopbar();
}

/** 启动：装监听 + 因为面板 DOM 可能晚到，重试几次 */
function bootAiFolds() {
    installSliderGuards();
    installPromptToggleFastPath();
    let attempts = 0;
    const tick = () => {
        attempts += 1;
        try {
            buildAiFolds();
        } catch (error) {
            console.warn('[XHS] 预设面板初始化失败', error);
        }
        if (attempts >= 20) return;
        if (!document.getElementById('respective-presets-block')) setTimeout(tick, 500);
    };
    tick();
}

// ---------------------------------------------------------------- 外观（字号 / 字体）

const FONT_DB = 'xhs-fonts';
const FONT_STORE = 'fonts';
let fontDbPromise = null;
const fontBlobUrls = new Map();   // fontId -> blob URL（同一字体复用，别每次新建）
let fontFaceToken = 0;

function isLookOpen() {
    return document.body.classList.contains('xhs-look-open');
}

/** IndexedDB：字体字节只存本机，不进服务器、也不进 localStorage */
function fontDb() {
    if (!fontDbPromise) {
        fontDbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(FONT_DB, 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(FONT_STORE)) db.createObjectStore(FONT_STORE);
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }
    return fontDbPromise;
}

async function idbFontGet(id) {
    const db = await fontDb();
    return new Promise((resolve, reject) => {
        const request = db.transaction(FONT_STORE, 'readonly').objectStore(FONT_STORE).get(id);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
}

async function idbFontPut(id, blob) {
    const db = await fontDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(FONT_STORE, 'readwrite');
        tx.objectStore(FONT_STORE).put(blob, id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

async function idbFontDelete(id) {
    const db = await fontDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(FONT_STORE, 'readwrite');
        tx.objectStore(FONT_STORE).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

/** 每个自定义字体一个独立的 @font-face family，避免换字体时把上一个覆盖掉 */
function fontFamily(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    return `XHSFont_${safe || 'custom'}`;
}

function currentCustomFont() {
    const look = settings().look;
    return look.fonts.find(item => item.id === look.fontId) || null;
}

/** 取字体二进制：本机没有、但记录里还留着服务器地址（老数据）时，顺手存一份到本地 */
async function fontSource(font) {
    if (fontBlobUrls.has(font.id)) return fontBlobUrls.get(font.id);
    let blob = null;
    try {
        blob = await idbFontGet(font.id);
    } catch (error) {
        console.warn('[XHS] 读取本地字体失败', error);
    }
    if (!blob && font.url) {
        try {
            const response = await fetch(font.url, { cache: 'force-cache' });
            if (response.ok) {
                blob = await response.blob();
                await idbFontPut(font.id, blob).catch(() => {});
            }
        } catch { /* 读不到就退回服务器地址 */ }
    }
    if (!blob) return font.url || '';
    const url = URL.createObjectURL(blob);
    fontBlobUrls.set(font.id, url);
    return url;
}

/** 注入当前字体的 @font-face（异步：字节在 IndexedDB 里） */
async function queueFontFace(font) {
    const token = ++fontFaceToken;
    const source = await fontSource(font);
    if (!source || token !== fontFaceToken) return;
    ensureFontFace(source, fontFamily(font.id));
}

/** 选中已经上传过的某个字体（不重新传文件） */
function useCustomFont(id) {
    const look = settings().look;
    const font = look.fonts.find(item => item.id === id);
    if (!font) return;
    look.font = 'custom';
    look.fontId = font.id;
    saveSettings();
    applyLook();
    renderLook();
}

/** 删掉一个字体：连同 IndexedDB 里的字节一起删，之后再要用得重新上传 */
async function removeCustomFont(id) {
    const look = settings().look;
    const index = look.fonts.findIndex(item => item.id === id);
    if (index < 0) return;
    look.fonts.splice(index, 1);
    if (look.fontId === id) {
        look.font = 'default';
        look.fontId = look.fonts[0]?.id || '';
    }
    saveSettings();
    applyLook();
    renderLook();
    const blobUrl = fontBlobUrls.get(id);
    if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        fontBlobUrls.delete(id);
    }
    try {
        await idbFontDelete(id);
    } catch (error) {
        console.warn('[XHS] 删除本地字体失败', error);
    }
}

let lookPendingDelete = '';

function askDeleteFont(id) {
    const box = document.getElementById('xhs-look');
    const layer = box?.querySelector('[data-role="font-confirm"]');
    const font = settings().look.fonts.find(item => item.id === id);
    if (!layer || !font) return;
    lookPendingDelete = id;
    const text = layer.querySelector('[data-role="font-confirm-text"]');
    if (text) text.textContent = `删除字体「${font.name}」？字体只存在这台设备上，删掉后要重新上传。`;
    layer.hidden = false;
}

function hideFontConfirm() {
    lookPendingDelete = '';
    const layer = document.getElementById('xhs-look')?.querySelector('[data-role="font-confirm"]');
    if (layer) layer.hidden = true;
}

// 长按自定义字体 = 改名（550ms；手指移动超过 10px 就当滚动，取消）
const LONG_PRESS_MS = 550;
let longPressTimer = 0;
let longPressFired = false;
let longPressFrom = null;
let lookPendingRename = '';

function askRenameFont(id) {
    const box = document.getElementById('xhs-look');
    const layer = box?.querySelector('[data-role="font-rename"]');
    const font = settings().look.fonts.find(item => item.id === id);
    if (!layer || !font) return;
    lookPendingRename = id;
    const input = layer.querySelector('.xhs-look-rename-input');
    if (input) {
        input.value = font.name;
        setTimeout(() => {
            input.focus();
            input.select();
            layer.querySelector('.xhs-look-confirm-box')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 40);
    }
    layer.hidden = false;
}

function hideRenameFont() {
    lookPendingRename = '';
    const layer = document.getElementById('xhs-look')?.querySelector('[data-role="font-rename"]');
    if (layer) layer.hidden = true;
}

function commitRenameFont() {
    const id = lookPendingRename;
    const layer = document.getElementById('xhs-look')?.querySelector('[data-role="font-rename"]');
    const input = layer?.querySelector('.xhs-look-rename-input');
    if (!id || !input) return;
    const name = String(input.value || '').trim().slice(0, 12);
    if (!name) {
        globalThis.toastr?.info?.('名字不能为空');
        input.focus();
        return;
    }
    const look = settings().look;
    const font = look.fonts.find(item => item.id === id);
    hideRenameFont();
    if (!font || font.name === name) return;
    font.name = name;
    saveSettings();
    renderLook();
}

function buildLook() {
    if (document.getElementById('xhs-look')) return;
    const box = document.createElement('div');
    box.id = 'xhs-look';
    box.innerHTML = `
        <div class="xhs-look-mask" data-look="close"></div>
        <section class="xhs-look-panel" role="dialog" aria-modal="true" aria-label="外观">
            <header class="xhs-look-head">
                <span class="xhs-look-title">外观</span>
                <button class="xhs-look-done" data-look="close">完成</button>
            </header>
            <div class="xhs-look-body">
                <div class="xhs-look-group">
                    <div class="xhs-look-row">
                        <span class="xhs-look-label">正文字号</span>
                        <div class="xhs-look-stepper">
                            <button data-look="size" data-delta="-1" aria-label="减小">−</button>
                            <b class="xhs-look-size">13</b>
                            <button data-look="size" data-delta="1" aria-label="增大">+</button>
                        </div>
                    </div>
                    <div class="xhs-look-row xhs-look-row-font">
                        <span class="xhs-look-label">字体</span>
                        <span class="xhs-look-hint">最多 3 个 · 长按改名</span>
                    </div>
                    <div class="xhs-look-fonts"></div>
                    <button class="xhs-look-global" data-look="global-font">把当前字体也设为酒馆全局字体</button>
                    <p class="xhs-look-preview">就按这个字号和字体显示正文。</p>
                </div>
                <div class="xhs-look-group">
                    <div class="xhs-look-row">
                        <span class="xhs-look-label">正文颜色</span>
                        <span class="xhs-look-color" aria-hidden="true"></span>
                        <span class="xhs-look-hint xhs-look-color-hint">跟随主题设置</span>
                    </div>
                    <button class="xhs-look-link" data-look="theme-colors">去「用户设置 · 主题颜色 · 主要文本」改</button>
                    <p class="xhs-look-note">斜体 / 引用 / 链接也跟随主题颜色；界面底色固定白色。</p>
                </div>
                <div class="xhs-look-group">
                    <div class="xhs-look-row">
                        <span class="xhs-look-label">尾部状态栏</span>
                        <button type="button" class="xhs-look-toggle" data-look="status-tail" role="switch" aria-checked="false" aria-label="尾部状态栏"><span class="xhs-look-toggle-text">关闭</span></button>
                    </div>
                    <p class="xhs-look-note">AI 回复里带 &lt;wb-status&gt;{...}&lt;/wb-status&gt; 时，末尾的折叠评论占位可以打开这一楼的状态主页；其它有状态的旧楼点头像。</p>
                </div>
            </div>
            <input type="file" class="xhs-look-font-file" accept=".ttf,.otf,.woff,.woff2" hidden>
        </section>
        <div class="xhs-look-confirm" data-role="font-confirm" hidden>
            <div class="xhs-look-confirm-mask" data-look="confirm-cancel"></div>
            <div class="xhs-look-confirm-box">
                <p class="xhs-look-confirm-text" data-role="font-confirm-text">删除这个字体？</p>
                <div class="xhs-look-confirm-actions">
                    <button type="button" class="xhs-look-confirm-cancel" data-look="confirm-cancel">取消</button>
                    <button type="button" class="xhs-look-confirm-ok" data-look="confirm-ok">删除</button>
                </div>
            </div>
        </div>
        <div class="xhs-look-confirm" data-role="font-rename" hidden>
            <div class="xhs-look-confirm-mask" data-look="rename-cancel"></div>
            <div class="xhs-look-confirm-box">
                <p class="xhs-look-confirm-text">给这个字体改个名字</p>
                <input class="xhs-look-rename-input" type="text" maxlength="12" placeholder="字体名字" autocomplete="off">
                <div class="xhs-look-confirm-actions">
                    <button type="button" class="xhs-look-confirm-cancel" data-look="rename-cancel">取消</button>
                    <button type="button" class="xhs-look-confirm-ok" data-look="rename-ok">保存</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(box);
    box.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        // 长按已经处理过了，这次抬起手指产生的 click 要吞掉，别再顺手切字体
        if (longPressFired) {
            longPressFired = false;
            return;
        }
        const action = target.closest('[data-look]')?.dataset.look;
        if (action === 'close') {
            closeLook();
            return;
        }
        if (action === 'confirm-cancel') {
            hideFontConfirm();
            return;
        }
        if (action === 'confirm-ok') {
            const id = lookPendingDelete;
            hideFontConfirm();
            if (id) removeCustomFont(id);
            return;
        }
        if (action === 'rename-cancel') {
            hideRenameFont();
            return;
        }
        if (action === 'rename-ok') {
            commitRenameFont();
            return;
        }
        if (action === 'font-del') {
            const id = target.closest('[data-font-del]')?.dataset.fontDel || '';
            if (id) askDeleteFont(id);
            return;
        }
        if (action === 'size') {
            const delta = Number(target.closest('[data-delta]')?.dataset.delta) || 0;
            setLook({ size: settings().look.size + delta });
            return;
        }
        if (action === 'font') {
            const font = target.closest('[data-font]')?.dataset.font || 'default';
            if (font === '__upload') {
                box.querySelector('.xhs-look-font-file')?.click();
                return;
            }
            if (font.startsWith('custom:')) {
                useCustomFont(font.slice('custom:'.length));
                return;
            }
            setLook({ font });
            return;
        }
        if (action === 'global-font') {
            setLook({ globalFont: !settings().look.globalFont });
            return;
        }
        if (action === 'status-tail') {
            setLook({ statusTail: !settings().look.statusTail });
            return;
        }
        if (action === 'theme-colors') {
            openThemeColors();
        }
    });
    box.querySelector('.xhs-look-font-file')?.addEventListener('change', async event => {
        const input = event.target;
        const file = input?.files?.[0];
        if (!file) return;
        try {
            const look = settings().look;
            if (look.fonts.length >= LOOK_FONT_MAX) {
                globalThis.toastr?.info?.(`最多保存 ${LOOK_FONT_MAX} 个字体，先删一个`);
                return;
            }
            const name = String(file.name || '').replace(/\.[^.]+$/, '').trim().slice(0, 12) || '自定义字体';
            const id = String(Date.now().toString(36));
            // 直接把 File（Blob）结构化克隆进 IndexedDB：不转 base64、不发服务器，手机上不卡
            await idbFontPut(id, file);
            look.fonts.push({ id, name });
            useCustomFont(id);   // 里面会 saveSettings + applyLook + renderLook
            globalThis.toastr?.success?.('字体已应用（只存在本机）');
        } catch (error) {
            console.warn('[XHS] 保存字体失败', error);
            globalThis.toastr?.error?.('保存字体失败');
        } finally {
            if (input) input.value = '';
        }
    });

    // 长按自定义字体 chip = 改名。手机上长按会先弹系统的选择/菜单，这里一并压掉。
    box.addEventListener('pointerdown', event => {
        // 每次按下都清一次：上一下没有触发 click（滑动/取消）时，别把下一次点击吞掉
        longPressFired = false;
        const target = event.target instanceof Element ? event.target : null;
        if (!target || target.closest('[data-font-del]')) return;
        const chip = target.closest('[data-font-id]');
        const id = chip?.dataset.fontId || '';
        if (!id) return;
        longPressFrom = { x: event.clientX, y: event.clientY };
        clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
            longPressTimer = 0;
            longPressFired = true;
            askRenameFont(id);
        }, LONG_PRESS_MS);
    });
    const endPress = () => {
        clearTimeout(longPressTimer);
        longPressTimer = 0;
        longPressFrom = null;
    };
    box.addEventListener('pointerup', endPress);
    box.addEventListener('pointercancel', endPress);
    box.addEventListener('pointerleave', endPress);
    box.addEventListener('pointermove', event => {
        if (!longPressFrom || !longPressTimer) return;
        if (Math.abs(event.clientX - longPressFrom.x) > 10 || Math.abs(event.clientY - longPressFrom.y) > 10) endPress();
    });
    box.addEventListener('contextmenu', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[data-font-id]')) event.preventDefault();
    });
    box.querySelector('.xhs-look-rename-input')?.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            commitRenameFont();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            hideRenameFont();
        }
    });
}

/** 跳到「用户设置 → 主题颜色 → 主要文本」 */
function openThemeColors() {
    closeLook();
    openNativeDrawer('user-settings-button');
    setTimeout(() => {
        const picker = document.getElementById('main-text-color-picker');
        const inline = picker?.closest('.inline-drawer');
        const content = inline?.querySelector('.inline-drawer-content');
        if (content && getComputedStyle(content).display === 'none') {
            inline.querySelector('.inline-drawer-header')?.click();
        }
        setTimeout(() => picker?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 260);
    }, 420);
}

function renderLook() {
    const box = document.getElementById('xhs-look');
    if (!box) return;
    const look = settings().look;
    const size = box.querySelector('.xhs-look-size');
    if (size.textContent !== String(look.size)) size.textContent = String(look.size);
    const preview = box.querySelector('.xhs-look-preview');
    preview.style.fontSize = `${look.size}px`;

    const chips = [
        `<button class="xhs-font-chip ${look.font === 'default' ? 'is-active' : ''}" data-look="font" data-font="default">默认</button>`,
        `<button class="xhs-font-chip ${look.font === 'song' ? 'is-active' : ''}" data-look="font" data-font="song">宋体</button>`,
        ...look.fonts.map(font => {
            const active = look.font === 'custom' && look.fontId === font.id;
            return `<button class="xhs-font-chip ${active ? 'is-active' : ''}" data-look="font" data-font="custom:${escapeHtml(font.id)}" data-font-id="${escapeHtml(font.id)}">`
                + `<span class="xhs-font-name">${escapeHtml(font.name)}</span>`
                + `<span class="xhs-font-x" data-look="font-del" data-font-del="${escapeHtml(font.id)}" role="button" aria-label="删除">✕</span>`
                + '</button>';
        }),
        look.fonts.length < LOOK_FONT_MAX
            ? '<button class="xhs-font-chip is-add" data-look="font" data-font="__upload">＋ 上传</button>'
            : '',
    ].join('');
    const list = box.querySelector('.xhs-look-fonts');
    if (list.innerHTML !== chips) list.innerHTML = chips;

    // 「设为全局」按钮：只在选了宋体 / 已上传自定义字体时可用
    const globalBtn = box.querySelector('.xhs-look-global');
    if (globalBtn) {
        const usable = look.font === 'song' || (look.font === 'custom' && look.fonts.some(item => item.id === look.fontId));
        const on = Boolean(look.globalFont && usable);
        globalBtn.disabled = !usable;
        globalBtn.classList.toggle('is-on', on);
        globalBtn.textContent = !usable
            ? '选宋体或上传字体后可设为全局'
            : (on ? '已设为全局字体（点此取消）' : '把当前字体也设为酒馆全局字体');
    }

    // 正文颜色：直接读主题「主要文本」的实际颜色，偏浅就说明已退回 #222
    const swatch = box.querySelector('.xhs-look-color');
    const textNode = document.querySelector('#chat .mes_text');
    const color = textNode ? getComputedStyle(textNode).color : getComputedStyle(box).color;
    if (swatch) {
        swatch.style.background = color;
        swatch.classList.toggle('is-light', isLightColor(color));
    }
    const hint = box.querySelector('.xhs-look-color-hint');
    if (hint) {
        const fallback = document.body.classList.contains('xhs-text-fallback');
        hint.textContent = fallback ? '主题里偏浅，已用 #222' : '跟随主题设置';
        hint.classList.toggle('is-warn', fallback);
    }

    const statusToggle = box.querySelector('[data-look="status-tail"]');
    if (statusToggle) {
        const on = Boolean(look.statusTail);
        statusToggle.classList.toggle('is-on', on);
        statusToggle.setAttribute('aria-checked', String(on));
        const text = statusToggle.querySelector('.xhs-look-toggle-text');
        const label = on ? '开启' : '关闭';
        if (text && text.textContent !== label) text.textContent = label;
    }
}

/** 读 html 上的主题变量（ST 是写成内联 style 的，所以直接读 documentElement 最准） */
function readThemeVar(name, fallback) {
    try {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
    } catch {
        return fallback;
    }
}

/** 正文颜色跟随「用户设置 · 主题颜色 · 主要文本」；但白底上看不清的浅色会退回 #222 */
function syncTextColor() {
    const raw = readThemeVar('--SmartThemeBodyColor', '');
    const light = !raw || isLightColor(raw);
    const body = document.body;
    body.style.setProperty('--xhs-text', light ? '#222222' : raw);
    // 界面文字也跟着「主题颜色 · 主要文本」走（太浅就退回深灰，保证白底看得见）。
    // 写在 body 的内联样式上，能压过样式表里那句兜底的 #333333。
    body.style.setProperty('--SmartThemeBodyColor', light ? '#333333' : raw);
    body.classList.toggle('xhs-text-fallback', light);

    // 引号 / 下划线（链接）/ 斜体还是跟着主题色走，但这三个 --SmartTheme* 变量
    // 已经被我们在 CSS 里全局灰阶化（否则原生面板会黑底白字）。
    // 所以在 body 上把用户选的原始颜色抄进自己的 --xhs-*，CSS 只认这一份。
    // 白底上太浅的色不换掉色相，而是按亮度整体压暗到能看清为止。
    const quote = readThemeVar('--SmartThemeQuoteColor', '');
    const underline = readThemeVar('--SmartThemeUnderlineColor', '');
    const italics = readThemeVar('--SmartThemeEmColor', '');
    body.style.setProperty('--xhs-quote', readableColor(quote, .55) || '#5c5c5c');
    body.style.setProperty('--xhs-underline', readableColor(underline, .55) || '#2f5d8a');
    body.style.setProperty('--xhs-em', readableColor(italics, .6) || (light ? '#555555' : raw));
    return { raw, light };
}

/** 白底上太浅的颜色按亮度比例压暗（保留色相），已经够深的原样返回 */
function readableColor(color, maxLuminance = .55) {
    const match = String(color).match(/(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)/);
    if (!match) return '';
    const channels = [Number(match[1]), Number(match[2]), Number(match[3])];
    const luminance = (0.299 * channels[0] + 0.587 * channels[1] + 0.114 * channels[2]) / 255;
    if (luminance <= maxLuminance) return String(color).trim();
    const k = maxLuminance / Math.max(luminance, 0.001);
    const [r, g, b] = channels.map(v => Math.max(0, Math.min(255, Math.round(v * k))));
    return `rgb(${r}, ${g}, ${b})`;
}

/** 粗略判断颜色是否太浅（白底上看不清） */
function isLightColor(color) {
    const match = String(color).match(/(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)/);
    if (!match) return true;
    const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.7;
}

function openLook() {
    buildLook();
    renderLook();
    closeSidebar();
    document.getElementById('xhs-look')?.classList.add('is-open');
    document.body.classList.add('xhs-look-open');
}

function closeLook() {
    hideFontConfirm();
    hideRenameFont();
    document.getElementById('xhs-look')?.classList.remove('is-open');
    document.body.classList.remove('xhs-look-open');
}

function syncSidebar() {
    const bar = document.getElementById('xhs-sidebar');
    if (!bar) return;
    const user = currentUser();
    const img = bar.querySelector('.xhs-sb-user-avatar img');
    const letter = bar.querySelector('.xhs-sb-user-avatar b');
    const nameNode = bar.querySelector('.xhs-sb-user-name');

    if (nameNode.textContent !== user.name) nameNode.textContent = user.name;

    if (user.avatarUrl) {
        if (img.getAttribute('src') !== user.avatarUrl) img.src = user.avatarUrl;
        img.style.display = '';
        letter.style.display = 'none';
    } else {
        img.removeAttribute('src');
        img.style.display = 'none';
        letter.style.display = '';
        const initial = (user.name || '我').slice(0, 1);
        if (letter.textContent !== initial) letter.textContent = initial;
    }
}

function openSidebar() {
    buildSidebar();
    const bar = document.getElementById('xhs-sidebar');
    if (!bar) return;
    syncSidebar();
    closeChatMenu();
    bar.classList.add('is-open');
}

function closeSidebar() {
    document.getElementById('xhs-sidebar')?.classList.remove('is-open');
}

// ---------------------------------------------------------------- 原生抽屉转发

function openDrawerContent() {
    return document.querySelector('#top-settings-holder .drawer-content.openDrawer');
}

function drawerPart(drawerId, selector) {
    const drawer = document.getElementById(drawerId);
    if (!drawer) return null;
    return drawer.querySelector(`:scope > ${selector}`) || drawer.querySelector(selector);
}

/** 原生是 toggle：只负责「打开」，已经开着就不要再点，否则会关掉 */
function openNativeDrawer(drawerId) {
    const content = drawerPart(drawerId, '.drawer-content');
    if (!content) {
        console.warn('[XHS] 找不到抽屉', drawerId);
        return false;
    }
    if (content.classList.contains('openDrawer')) return true;
    const toggle = drawerPart(drawerId, '.drawer-toggle');
    if (!toggle) {
        console.warn('[XHS] 抽屉没有 toggle', drawerId);
        return false;
    }
    toggle.click();
    return true;
}

function closeOpenDrawer() {
    const content = openDrawerContent();
    if (!content) return false;
    const drawer = content.closest('.drawer') || content.parentElement;
    const toggle = drawer?.querySelector('.drawer-toggle');
    if (toggle) {
        toggle.click();
        return true;
    }
    content.classList.remove('openDrawer');
    content.classList.add('closedDrawer');
    return true;
}

/** 抽屉开着时把「菜单 / 返回」按钮换成 ✕，让「再点一下=关闭」有视觉反馈，并把顶栏切成面板标题 */function syncDrawerState() {
    const content = openDrawerContent();
    const open = Boolean(content) && document.body.classList.contains('xhs');
    document.body.classList.toggle('xhs-drawer-open', open);
    if (!open) return;
    const drawer = content.closest('.drawer');
    const item = SIDEBAR_ITEMS.find(entry => entry.drawer === drawer?.id);
    const label = item?.label
        || drawer?.querySelector('.drawer-icon')?.getAttribute('title')
        || '';
    for (const node of document.querySelectorAll('.xhs-page-title')) {
        if (node.textContent !== label) node.textContent = label;
    }
    if (content.id === 'left-nav-panel') buildAiFolds();
}

/**
 * 一级返回：侧栏开着 → 关侧栏；原生抽屉开着 → 关抽屉；都没有 → 打开侧栏。
 * 原生在 mousedown 就会自己把抽屉关掉，所以要在按下瞬间记状态，否则会误判。
 */
let drawerOpenOnPress = false;
let lastMode = '';

function onMenuPress() {
    if (isSidebarOpen()) {
        closeSidebar();
        return;
    }
    if (drawerOpenOnPress || openDrawerContent()) {
        closeOpenDrawer();
        drawerOpenOnPress = false;
        return;
    }
    openSidebar();
}

function syncChatbar() {
    const bar = document.getElementById('xhs-chatbar');
    if (!bar) return;
    const subject = activeSubject();

    const name = subject.name || '对话';
    const nameNode = bar.querySelector('.xhs-chat-name');
    if (nameNode.textContent !== name) nameNode.textContent = name;

    const avatarNode = bar.querySelector('.xhs-chat-avatar');
    if (subject.avatar) {
        if (avatarNode.getAttribute('src') !== subject.avatar) avatarNode.src = subject.avatar;
        avatarNode.style.visibility = 'visible';
    } else {
        avatarNode.style.visibility = 'hidden';
    }
}

/** 给每条消息加自己的「名字行 + 元信息行」，结构对齐设计稿 */
function decorateMessages() {
    if (!document.body.classList.contains('xhs-chat')) return;
    const chat = ctx().chat ?? [];
    for (const mes of document.querySelectorAll('#chat .mes:not([data-xhs-head])')) {
        const block = mes.querySelector('.mes_block');
        if (!block) continue;
        mes.dataset.xhsHead = '1';

        const name = mes.getAttribute('ch_name') || '';
        if (!name) continue;

        const isUser = mes.getAttribute('is_user') === 'true';
        const mesid = mes.getAttribute('mesid') || '';
        const time = mes.getAttribute('timestamp') || '';
        const swipes = Number(chat[Number(mesid)]?.swipes?.length) || 1;
        const current = Number(mes.getAttribute('swipeid') || 0) + 1;
        const avatarSrc = mes.querySelector('.mesAvatarWrapper img')?.getAttribute('src') || '';

        // 档案馆的「改字」挂在原生 .mesIDDisplay 上；它默认不显示（要在设置里开「显示消息 ID」），
        // 这里补一个隐藏的原生节点，我们自己的「#n」点一下就能转发过去。
        // 注意：必须放在 mesid 解构之后，否则会 TDZ 崩掉整个装饰流程。
        if (!block.querySelector('.mesIDDisplay')) {
            const idNode = document.createElement('span');
            idNode.className = 'mesIDDisplay';
            idNode.textContent = `#${mesid}`;
            idNode.style.display = 'none';
            block.appendChild(idNode);
        }

        // 0 楼不再复用一次顶栏（顶部导航栏已经有头像/关注/分享，重复一遍很丑）
        let headNode = null;
        let authorBar = null;
        if (Number(mesid) === 0) {
            mes.classList.add('xhs-first');
        } else {
            const head = document.createElement('div');
            head.className = 'xhs-msg-head';
            head.innerHTML = `<span class="xhs-msg-name">${escapeHtml(name)}</span>`
                + (isUser ? '' : '<button class="xhs-author-tag" data-xhs="reasoning">作者</button>');
            block.insertBefore(head, block.firstChild);
            headNode = head;
        }

        // 思考过程的操作按钮：固定在「作者 / 名字」那一行，展开收起都在同一处
        const details = mes.querySelector('.mes_reasoning_details');
        const reasoningText = details?.querySelector('.mes_reasoning')?.textContent?.trim() || '';
        const host = headNode || authorBar;
        if (details && reasoningText && !isUser && host && !host.querySelector('.xhs-reasoning-actions')) {
            const row = document.createElement('div');
            row.className = 'xhs-reasoning-actions';
            row.innerHTML = '<button data-xhs="r-close" title="收起" aria-label="收起"><i class="fa-solid fa-chevron-up"></i></button>'
                + '<button data-xhs="r-copy" title="复制" aria-label="复制"><i class="fa-regular fa-copy"></i></button>'
                + '<button data-xhs="r-edit" title="编辑" aria-label="编辑"><i class="fa-solid fa-pen"></i></button>';
            if (authorBar) {
                // 0 楼：插在「关注」前面，别跑到分享按钮后面
                authorBar.insertBefore(row, authorBar.querySelector('.xhs-author-follow'));
            } else if (headNode) {
                // 0 楼不再有作者条，这一行就没地方放（顶栏已经有同样的操作）
                headNode.appendChild(row);
            }
        }

        const foot = document.createElement('div');
        foot.className = 'xhs-msg-foot';
        if (Number(mesid) === 0) {
            // 0 楼不是评论：没有回复/爱心，改成「编辑于 … #n  1/1 ›」
            foot.classList.add('is-first');
            foot.innerHTML = `<span class="xhs-msg-meta">
                    <button class="xhs-msg-edited" data-xhs="edit" title="编辑这条消息">编辑于</button>
                    ${time ? `<span class="xhs-msg-time">${escapeHtml(time)}</span>` : ''}
                    <button class="xhs-msg-id" data-xhs="floor-id" title="点击楼层号（档案馆改字等插件挂在这里）">#${escapeHtml(mesid)}</button>
                </span>
                <span class="xhs-msg-tools">
                    <span class="xhs-msg-swipes">
                        <button class="xhs-msg-swipe-arrow" data-xhs="swipe-prev" title="上一个开场白"${current <= 1 ? ' disabled' : ''}>&#8249;</button>
                        <span class="xhs-msg-swipe-count">${current}/${swipes}</span>
                        <button class="xhs-msg-swipe-arrow" data-xhs="swipe-next" title="下一个开场白"${current >= swipes ? ' disabled' : ''}>&#8250;</button>
                    </span>
                </span>`;
        } else {
            foot.innerHTML = `<span class="xhs-msg-meta">
                    ${time ? `<span class="xhs-msg-time">${escapeHtml(time)}</span>` : ''}
                    <button class="xhs-msg-id" data-xhs="floor-id" title="楼层号（档案馆改字等插件挂这里）">#${escapeHtml(mesid)}</button>
                    <button class="xhs-msg-reply" data-xhs="reply">回复</button>
                </span>
                <span class="xhs-msg-tools">
                    <button class="xhs-msg-like" data-xhs="edit" title="编辑">&#9825;</button>
                </span>`;
        }
        block.appendChild(foot);
        mountButtonBar(mes, foot);
        decorateFootStats(mes, foot);

        // 滑动条：最后一楼永远显示（右箭头=重 roll）；其它楼层只有多版本才显示
        mountSwipeRow(mes);
    }
    decorateCommentsBar();
    decorateFolded();
}

/** 给一楼挂版本条：最后一楼永远有，其它楼层只有多版本才有 */
function mountSwipeRow(mes) {
    if (!mes || mes.querySelector('.xhs-swipe-row')) return;
    const mesid = Number(mes.getAttribute('mesid'));
    if (!Number.isFinite(mesid) || mesid === 0) return;
    if (mes.getAttribute('is_user') === 'true') return;
    const block = mes.querySelector('.mes_block');
    if (!block) return;
    const chat = ctx().chat ?? [];
    const data = chat[mesid];
    const total = Array.isArray(data?.swipes) ? data.swipes.length : 1;
    const isLast = mesid === chat.length - 1;
    if (!isLast && total <= 1) return;
    const current = Number(data?.swipe_id ?? mes.getAttribute('swipeid') ?? 0) + 1;

    const swipeRow = document.createElement('div');
    swipeRow.className = 'xhs-swipe-row';
    swipeRow.innerHTML = `<span class="xhs-swipe-line" data-xhs="swipe-prev"></span>
        <span class="xhs-swipe-label" data-xhs="swipe-pick">展开${current}条回复</span>
        <span class="xhs-swipe-line" data-xhs="swipe-next"></span>`;
    swipeRow.querySelector('[data-xhs="swipe-prev"]')?.addEventListener('click', event => {
        event.stopPropagation();
        swipeMessage(mes, 'prev');
        setTimeout(refreshSwipeLabels, 300);
    });
    swipeRow.querySelector('[data-xhs="swipe-next"]')?.addEventListener('click', event => {
        event.stopPropagation();
        swipeMessage(mes, 'next');
        setTimeout(refreshSwipeLabels, 300);
    });
    swipeRow.querySelector('[data-xhs="swipe-pick"]')?.addEventListener('click', event => {
        event.stopPropagation();
        // 实时读一遍 chat：最后一楼 roll 出新版本后，装饰时的旧值会让这里点不动
        const live = (ctx().chat ?? [])[mesid];
        const count = Array.isArray(live?.swipes) ? live.swipes.length : 1;
        if (count > 1) openVersionSheet(mesid);
    });
    block.appendChild(swipeRow);
}

/** 聊天更新后校正版本条：只扫「已经画出来的条」+ 最后一楼，不遍历全部楼层 */
function syncSwipeRows() {
    if (!document.body.classList.contains('xhs-chat')) return;
    const chat = ctx().chat ?? [];
    const last = chat.length - 1;
    document.querySelectorAll('#chat .mes .xhs-swipe-row').forEach(row => {
        const mesid = Number(row.closest('.mes')?.getAttribute('mesid'));
        if (!Number.isFinite(mesid)) return;
        const total = Array.isArray(chat[mesid]?.swipes) ? chat[mesid].swipes.length : 1;
        if (mesid !== last && total <= 1) row.remove();
    });
    if (last > 0) {
        const mes = document.querySelector(`#chat .mes[mesid="${last}"]`);
        if (mes && !mes.querySelector('.xhs-swipe-row')) mountSwipeRow(mes);
    }
}

/** 这一楼是不是最后一楼（原生只放行最后一楼的滑动） */
function isLastMessage(mesid) {
    const chat = ctx().chat ?? [];
    return Number(mesid) === chat.length - 1;
}

/** 切到指定版本：原生 isMessageSwipeable() 要求 messageId === chat.length - 1，
 *  所以旧楼层的箭头点了没反应。这里直接改 swipe_id 再只重画这一楼。 */
let swipeSaveTimer = 0;
// 连点版本时，前一次切换的「回位/兜底」定时器必须作废，否则它们会用旧位置把页面又拽走
let swipeScrollToken = 0;
// 锚定恢复用独立定时器：连点时只保留最后一次，避免把 overflow-anchor:none 留死在 #chat 上
let swipeAnchorTimer = 0;

/** 连点版本时合并存盘：400ms 内只落一次 */
function scheduleSwipeSave() {
    clearTimeout(swipeSaveTimer);
    swipeSaveTimer = setTimeout(() => {
        swipeSaveTimer = 0;
        void saveChatConditional();
    }, 400);
}

function switchSwipeTo(mesid, next) {
    const chat = ctx().chat ?? [];
    const message = chat[mesid];
    if (!message || !Array.isArray(message.swipes) || message.swipes.length < 2) return false;
    const total = message.swipes.length;
    const current = Number(message.swipe_id ?? 0);
    const target = Math.min(total - 1, Math.max(0, Number(next) || 0));
    if (target === current) return false;
    try {
        const token = ++swipeScrollToken;
        const chatEl = document.getElementById('chat');
        const scrollBefore = chatEl?.scrollTop ?? 0;
        // 你点的是「展开 N 条回复」这一行，切完要让这一行留在原来的屏幕位置，
        // 不能让它跟着长文本跑到几万 px 之外（那就会觉得跳楼层了）。
        const rowBefore = document.querySelector(`#chat .mes[mesid="${mesid}"] .xhs-swipe-row`);
        const rowTopBefore = rowBefore ? rowBefore.getBoundingClientRect().top : null;
        // 换版本时这一楼的高度会变；先关掉滚动锚定，切完 1.2s 再恢复。
        // 用独立的定时器统一恢复，连点时不会把 'none' 永久留在 #chat 上（否则正常聊天也会变得爱跳）。
        if (chatEl) {
            chatEl.style.overflowAnchor = 'none';
            clearTimeout(swipeAnchorTimer);
            swipeAnchorTimer = setTimeout(() => {
                swipeAnchorTimer = 0;
                if (chatEl) chatEl.style.overflowAnchor = '';
            }, 1200);
        }
        // 先把当前显示的这一版写回 swipes（手动改过的内容不会丢），再换成目标版本
        syncMesToSwipe(mesid);
        syncSwipeToMes(mesid, target);
        // 不换整个 .mes 节点（换节点会让 Chrome 的滚动锚点失效、别的扩展对这条消息的引用也会断），
        // 只把正文 .mes_text 换掉：节点一直在，锚点就一直在，页面不会被重选位置。
        const old = document.querySelector(`#chat .mes[mesid="${mesid}"]`);
        if (old) {
            const fresh = updateMessageElement(message, { messageId: mesid })[0];
            const oldText = old.querySelector('.mes_text');
            const newText = fresh?.querySelector('.mes_text');
            if (oldText && newText) {
                oldText.replaceWith(newText);
                old.setAttribute('swipeid', String(target));
            } else if (fresh) {
                old.replaceWith(fresh);
                decorateMessages();
            }
        }
        const restoreScroll = () => {
            if (token !== swipeScrollToken) return;
            if (!chatEl) return;
            const max = Math.max(0, chatEl.scrollHeight - chatEl.clientHeight);
            const rowNow = document.querySelector(`#chat .mes[mesid="${mesid}"] .xhs-swipe-row`);
            if (rowNow && rowTopBefore !== null) {
                // 让「展开 N 条回复」这一行回到切换前的屏幕位置：位置一直看得见，就不觉得跳楼层
                const delta = rowNow.getBoundingClientRect().top - rowTopBefore;
                chatEl.scrollTop = Math.max(0, Math.min(max, chatEl.scrollTop + delta));
                return;
            }
            const currentEl = document.querySelector(`#chat .mes[mesid="${mesid}"]`);
            if (!currentEl) {
                chatEl.scrollTop = Math.min(scrollBefore, max);
                return;
            }
            const offset = currentEl.getBoundingClientRect().top - chatEl.getBoundingClientRect().top + chatEl.scrollTop;
            chatEl.scrollTop = Math.max(0, Math.min(max, offset - 8));
        };
        // 兜底：布局稳定后（尤其是超长文本、图片解码之后）再确认一次，
        // 只要「展开 N 条回复」不在视口里，就把它滚到视口中间。宁可多滚一次，也不能让它跑丢。
        const ensureRowVisible = () => {
            if (token !== swipeScrollToken) return;
            if (!chatEl) return;
            const row = document.querySelector(`#chat .mes[mesid="${mesid}"] .xhs-swipe-row`);
            if (!row) return;
            const chatRect = chatEl.getBoundingClientRect();
            const rect = row.getBoundingClientRect();
            if (rect.top >= chatRect.top + 4 && rect.bottom <= chatRect.bottom - 4) return;
            const max = Math.max(0, chatEl.scrollHeight - chatEl.clientHeight);
            const offset = rect.top - chatRect.top + chatEl.scrollTop;
            chatEl.scrollTop = Math.max(0, Math.min(max, offset - (chatEl.clientHeight - rect.height) / 2));
        };
        restoreScroll();
        ensureRowVisible();
        // 布局之后浏览器还可能再调一次，补两拍
        requestAnimationFrame(() => {
            restoreScroll();
            ensureRowVisible();
            setTimeout(() => { restoreScroll(); ensureRowVisible(); }, 240);
            setTimeout(ensureRowVisible, 600);
        });
        scheduleSwipeSave();
        setTimeout(refreshSwipeLabels, 120);
        return true;
    } catch (error) {
        console.warn('[XHS] 切换版本失败', error);
        globalThis.toastr?.error?.('切换版本失败');
        return false;
    }
}

/** 生成中就别动历史（#mes_stop 可见就是正在生成） */
function isGeneratingNow() {
    const stop = document.getElementById('mes_stop');
    return Boolean(stop) && getComputedStyle(stop).display !== 'none';
}

/** 统一入口：最后一楼交给原生（右箭头 = 生成新版本），其它楼层自己翻 */
function swipeMessage(mes, direction) {
    if (!mes) return;
    const mesid = Number(mes.getAttribute('mesid'));
    if (!Number.isFinite(mesid)) return;
    if (isLastMessage(mesid)) {
        mes.querySelector(direction === 'prev' ? '.swipe_left' : '.swipe_right')?.click();
        return;
    }
    if (isGeneratingNow()) {
        globalThis.toastr?.info?.('生成中，先停一下再切版本');
        return;
    }
    const message = (ctx().chat ?? [])[mesid];
    if (!message) return;
    switchSwipeTo(mesid, Number(message.swipe_id ?? 0) + (direction === 'prev' ? -1 : 1));
}

// ---------- 版本面板：点「第 2/3 版」看所有版本并跳转 ----------

let versionMesid = -1;

function buildVersionSheet() {
    if (document.getElementById('xhs-versions')) return;
    const sheld = document.getElementById('sheld');
    if (!sheld) return;
    const sheet = document.createElement('div');
    sheet.id = 'xhs-versions';
    sheet.innerHTML = `
        <div class="xhs-vm-mask" data-vm="close"></div>
        <section class="xhs-vm-panel">
            <header class="xhs-vm-head">
                <strong class="xhs-vm-title">版本</strong>
                <button class="xhs-vm-close" data-vm="close" aria-label="关闭"><i class="fa-solid fa-xmark"></i></button>
            </header>
            <div class="xhs-vm-list"></div>
        </section>`;
    sheld.appendChild(sheet);
    sheet.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const action = target.closest('[data-vm]')?.dataset.vm;
        if (action === 'close') {
            closeVersionSheet();
            return;
        }
        if (action === 'pick') {
            const index = Number(target.closest('[data-vm-index]')?.dataset.vmIndex);
            const mesid = versionMesid;
            closeVersionSheet();
            if (Number.isFinite(index) && mesid >= 0) switchSwipeTo(mesid, index);
        }
    });
}

function openVersionSheet(mesid) {
    buildVersionSheet();
    const sheet = document.getElementById('xhs-versions');
    const message = (ctx().chat ?? [])[mesid];
    if (!sheet || !message || !Array.isArray(message.swipes)) return;
    versionMesid = mesid;
    const total = message.swipes.length;
    const current = Number(message.swipe_id ?? 0);
    const title = sheet.querySelector('.xhs-vm-title');
    if (title) title.textContent = `共 ${total} 个版本`;
    const list = sheet.querySelector('.xhs-vm-list');
    if (list) {
        list.innerHTML = message.swipes.map((text, index) => {
            // 先截前 600 字再跑正则：长消息（几 KB 甚至几十 KB）不会整段扫描
            const raw = String(text || '').slice(0, 600);
            const preview = raw
                .replace(/\s+/g, ' ')
                .replace(/[*_`>#]/g, '')
                .trim()
                .slice(0, 60) || '（空）';
            const active = index === current;
            return `<button class="xhs-vm-item${active ? ' is-current' : ''}" data-vm="pick" data-vm-index="${index}">
                <span class="xhs-vm-index">版本 ${index + 1}${active ? ' · 当前' : ''}</span>
                <span class="xhs-vm-text">${escapeHtml(preview)}</span>
            </button>`;
        }).join('');
    }
    sheet.classList.add('is-open');
    setTimeout(() => {
        // 只滚列表自己。不要用 scrollIntoView：它会连带滚动外层容器，
        // 表现就是点开面板的瞬间聊天被滚到顶/底。
        const list = sheet.querySelector('.xhs-vm-list');
        const active = sheet.querySelector('.xhs-vm-item.is-current');
        if (!list || !active || list.scrollHeight <= list.clientHeight) return;
        const listRect = list.getBoundingClientRect();
        const rect = active.getBoundingClientRect();
        list.scrollTop += rect.top - listRect.top - (list.clientHeight - rect.height) / 2;
    }, 30);
}

function closeVersionSheet() {
    versionMesid = -1;
    document.getElementById('xhs-versions')?.classList.remove('is-open');
}

/** 切换版本后，把「展开 N 条回复」里的数字更新成当前版本 */
function refreshSwipeLabels() {
    const chat = ctx().chat ?? [];
    document.querySelectorAll('#chat .mes .xhs-swipe-label').forEach(label => {
        const mes = label.closest('.mes');
        const mesid = Number(mes?.getAttribute('mesid'));
        if (!Number.isFinite(mesid)) return;
        const data = chat[mesid];
        const current = Number(data?.swipe_id ?? mes.getAttribute('swipeid') ?? 0) + 1;
        const text = `展开${current}条回复`;
        if (label.textContent !== text) label.textContent = text;
    });
    // 0 楼右下角那个「‹ 1/7 ›」也跟着更新（含两端灰掉）
    document.querySelectorAll('#chat .mes .xhs-msg-swipes').forEach(group => {
        const mes = group.closest('.mes');
        const mesid = Number(mes?.getAttribute('mesid'));
        if (!Number.isFinite(mesid)) return;
        const data = chat[mesid];
        const total = Math.max(1, Number(data?.swipes?.length ?? 1));
        const current = Number(data?.swipe_id ?? mes.getAttribute('swipeid') ?? 0) + 1;
        const count = group.querySelector('.xhs-msg-swipe-count');
        const text = `${current}/${total}`;
        if (count && count.textContent !== text) count.textContent = text;
        const prev = group.querySelector('[data-xhs="swipe-prev"]');
        const next = group.querySelector('[data-xhs="swipe-next"]');
        if (prev) prev.disabled = current <= 1;
        if (next) next.disabled = current >= total;
    });
}

/** 把酒馆原生动作栏（.mes_buttons）整体搬进我们自己的底栏右侧。
 *  这样任何插件往那栏里加的按钮（档案馆书签、翻译、别的扩展）都会自动出现，
 *  不需要为某个插件单独写镜像代码。我们不要的原生按钮交给 CSS 隐藏。 */
const MES_BUTTON_HIDDEN = [
    'mes_copy', 'mes_edit', 'mes_translate', 'mes_narrate', 'sd_message_gen',
    'mes_embed', 'mes_create_bookmark', 'mes_create_branch', 'mes_hide', 'mes_unhide',
    'extraMesButtonsHint',
];

function mountButtonBar(mes, foot) {
    const tools = foot?.querySelector('.xhs-msg-tools');
    const bar = mes.querySelector('.mes_buttons');
    if (!tools || !bar) return;

    if (!bar.classList.contains('xhs-native-bar')) {
        bar.classList.add('xhs-native-bar');
        // 我们不要的那几个原生按钮打上标记，交给 CSS 隐藏（插件按钮不会被标记，所以会保留）
        MES_BUTTON_HIDDEN.forEach(name => {
            bar.querySelectorAll(`.${name}`).forEach(node => node.classList.add('xhs-bar-hide'));
        });
    }
    // 让后加的插件按钮也算进来
    [...bar.children].forEach(node => {
        if ([...node.classList].some(name => MES_BUTTON_HIDDEN.includes(name))) node.classList.add('xhs-bar-hide');
    });

    if (bar.parentElement !== tools) tools.appendChild(bar);
}

/** 代码块复制按钮保持酒馆原生的 Font Awesome 图标，这里不再改文字 */
function relabelCodeCopyButtons() {}

/** 所有楼层补一遍（插件可能晚一步才注入按钮） */
function syncButtonBars() {
    document.querySelectorAll('#chat .mes').forEach(mes => {
        mountButtonBar(mes, mes.querySelector('.xhs-msg-foot'));
    });
    relabelCodeCopyButtons();
}

// 调试入口（只在 URL 带 xhsdebug 时挂出去，平时不占全局）
if (DEBUG) {
    globalThis.__xhsDebug = { syncButtonBars, decorateMessages, updateMode };
}

/** 点时间 → 这条消息的「楼层 / Token / 耗时」小浮层（0 楼和评论都有时间，统一入口）。
 *  数据本来就有（原生 .mesIDDisplay / .tokenCounterDisplay / .mes_timer 都在头像容器里），
 *  平时藏起来不打断版式，点开才看。 */
function decorateFootStats(mes, foot) {
    if (!foot || foot.querySelector('.xhs-msg-stats')) return;
    const trigger = foot.querySelector('.xhs-msg-time') || foot.querySelector('.xhs-msg-id');
    if (!trigger) return;

    const pop = document.createElement('div');
    pop.className = 'xhs-msg-stats';
    foot.appendChild(pop);
    trigger.classList.add('xhs-stats-trigger');

    trigger.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const wrapper = mes.querySelector('.mesAvatarWrapper') || mes;
        const rows = [];
        const idText = wrapper.querySelector('.mesIDDisplay')?.textContent.trim() || '';
        const tokenText = wrapper.querySelector('.tokenCounterDisplay')?.textContent.trim() || '';
        const timeText = wrapper.querySelector('.mes_timer')?.textContent.trim() || '';
        if (idText) rows.push(['楼层', idText]);
        if (tokenText) rows.push(['Token', tokenText]);
        if (timeText) rows.push(['耗时', timeText]);
        if (!rows.length) rows.push(['提示', '本层还没有数据']);
        pop.innerHTML = rows.map(([key, value]) => `<span><b>${key}</b>${escapeHtml(value)}</span>`).join('');

        const willOpen = !pop.classList.contains('is-open');
        closeStatsPopovers();
        if (willOpen) pop.classList.add('is-open');
    });
}

/** 把所有时间小浮层关掉 */
function closeStatsPopovers() {
    document.querySelectorAll('#chat .xhs-msg-stats.is-open').forEach(node => node.classList.remove('is-open'));
}

/** 最后一楼下面的「查看被折叠的评论」 */
function decorateFolded() {
    const messages = document.querySelectorAll('#chat .mes');
    const last = messages[messages.length - 1];
    if (!last) return;
    let block = document.querySelector('#chat .xhs-folded');
    if (!block) {
        block = document.createElement('div');
        block.className = 'xhs-folded';
        block.innerHTML = '<i class="fa-solid fa-eye-slash"></i><div class="xhs-folded-text">'
            + '<strong>查看被折叠的评论</strong>'
            + '<small>被折叠评论包含疑似广告、不友好或无意义内容</small></div>';
    }
    // 「共 N 条评论」那条如果就贴在最后一楼下面，折叠块要排在它后面
    const bar = document.querySelector('#chat .xhs-comments-bar');
    const anchor = bar && bar.previousElementSibling === last ? bar : last;
    if (block.previousElementSibling !== anchor) {
        anchor.insertAdjacentElement('afterend', block);
    }
}

/** 0 楼下面的「共 N 条评论」分隔条 */
function decorateCommentsBar() {
    const first = document.querySelector('#chat .mes[mesid="0"]');
    if (!first) return;
    const count = Math.max(0, (ctx().chat?.length ?? 0) - 1);
    let bar = document.querySelector('#chat .xhs-comments-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'xhs-comments-bar';
        bar.innerHTML = `<span class="xhs-comments-title"></span><i class="fa-solid fa-bars-staggered"></i>`;
        first.insertAdjacentElement('afterend', bar);
    }
    const title = bar.querySelector('.xhs-comments-title');
    const text = `共 ${count} 条评论`;
    if (title.textContent !== text) title.textContent = text;
}

function closeMessageMenus() {
    document.querySelectorAll('#chat .xhs-msg-menu').forEach(node => node.remove());
}

const MSG_ACTIONS = [
    ['复制', 'fa-copy', '.mes_copy'],
    ['编辑', 'fa-pencil', '.mes_edit'],
    ['翻译', 'fa-language', '.mes_translate'],
    ['朗读', 'fa-bullhorn', '.mes_narrate'],
    ['生成图片', 'fa-paintbrush', '.sd_message_gen'],
    ['嵌入附件', 'fa-paperclip', '.mes_embed'],
    ['创建检查点', 'fa-flag-checkered', '.mes_create_bookmark'],
    ['打开检查点', 'fa-bookmark', '.mes_bookmark'],
    ['创建分支', 'fa-code-branch', '.mes_create_branch'],
    ['隐藏消息', 'fa-eye', '.mes_hide'],
    ['显示消息', 'fa-eye-slash', '.mes_unhide'],
];

/** 回复：把原生消息动作做成带文字的下拉栏 */
/** 复制文本：局域网 http 不是安全上下文，navigator.clipboard 常常不可用，必须留 execCommand 兜底 */
async function copyText(text) {
    const value = String(text || '');
    if (!value) return false;
    try {
        if (navigator.clipboard?.writeText && window.isSecureContext) {
            await navigator.clipboard.writeText(value);
            return true;
        }
    } catch { /* 落到下面的兜底 */ }
    try {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, value.length);
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
    } catch {
        return false;
    }
}

function openMessageMenu(mes) {
    globalThis.__xhsMenuTries = (globalThis.__xhsMenuTries || 0) + 1;
    const existed = mes.querySelector('.xhs-msg-menu');
    document.querySelectorAll('#chat .xhs-msg-menu').forEach(node => {
        if (node !== existed) node.remove();
    });
    if (existed) return;

    const menu = document.createElement('div');
    menu.className = 'xhs-msg-menu';
    let count = 0;
    for (const [label, icon, selector] of MSG_ACTIONS) {
        const target = mes.querySelector(selector);
        if (!target) continue;
        // 隐藏/显示消息这类互斥按钮，只保留当前可用的那个。
        // 注意：被我们主题自己藏起来的按钮（.xhs-bar-hide）不能算「不可用」，否则整张菜单会空掉
        if (!target.classList.contains('xhs-bar-hide') && getComputedStyle(target).display === 'none') continue;
        count += 1;
        const row = document.createElement('button');
        row.className = 'xhs-mm-item';
        row.innerHTML = `<i class="fa-solid ${icon}"></i><span>${escapeHtml(label)}</span>`;
        row.addEventListener('click', event => {
            event.stopPropagation();
            closeMessageMenus();
            if (label === '复制') {
                // 不走 ST 的 .mes_copy：它在 http 局域网上因为 clipboard API 不可用而静默失败
                void copyText(mes.querySelector('.mes_text')?.innerText || '');
                return;
            }
            target.click();
        });
        menu.appendChild(row);
    }

    // 「提示词拆分」：酒馆的原生入口是每层的 .mes_prompt（pointerup 委托在 document 上），
    // 模板里默认 inline display:none，有提示词存档时酒馆才把它打开。
    // 注意只能看 inline 样式：我们的 CSS 也把它藏了，computed 永远是 none
    const promptNode = mes.querySelector('.mes_prompt');
    if (promptNode && promptNode.style.display !== 'none') {
        const row = document.createElement('button');
        row.className = 'xhs-mm-item';
        row.innerHTML = '<i class="fa-solid fa-square-poll-horizontal"></i><span>提示词拆分</span>';
        row.addEventListener('click', event => {
            event.stopPropagation();
            closeMessageMenus();
            promptNode.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
        });
        menu.appendChild(row);
        count += 1;
    }

    globalThis.__xhsMenuCount = count;
    if (!count) return;
    mes.appendChild(menu);
}

/** 消息底部「回复 / 编辑 / 滑动 / 作者标签」的点击转发 */
function onMessageToolClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    const action = target?.closest('[data-xhs]')?.dataset.xhs;
    if (!action) {
        closeMessageMenus();
        closeStatsPopovers();
        document.querySelectorAll('#chat .mes.xhs-actions-open').forEach(mes => {
            mes.classList.remove('xhs-actions-open');
            mes.querySelector('.ch_name')?.style.removeProperty('display');
        });
        return;
    }
    const mes = target.closest('.mes');
    if (!mes) return;
    if (action === 'reply') {
        openMessageMenu(mes);
        return;
    }
    if (action === 'note-image') {
        openNoteImagePicker();
        return;
    }
    if (action === 'edit') {
        mes.querySelector('.mes_edit')?.click();
        return;
    }
    if (action === 'floor-id') {
        // 我们的「#n」替代了原生楼层号；档案馆「改字」这类插件挂在 .mesIDDisplay 上，
        // 点我们这里就转发过去（原生元素被我们藏起来了，但程序化 click 仍然有效）
        const native = mes.querySelector('.mesIDDisplay');
        if (native) native.click();
        else toastr?.info?.('先在「用户设置 → 显示消息 ID」里打开楼层号');
        return;
    }
    if (action === 'swipe') {
        swipeMessage(mes, 'next');
        return;
    }
    if (action === 'swipe-prev') {
        swipeMessage(mes, 'prev');
        return;
    }
    if (action === 'swipe-next') {
        swipeMessage(mes, 'next');
        return;
    }
    if (action === 'reasoning') {
        const open = mes.classList.toggle('xhs-reasoning-open');
        if (open) {
            mes.querySelectorAll('.mes_reasoning_details').forEach(details => {
                details.open = true;
            });
        }
        return;
    }
    if (action === 'r-close') {
        mes.classList.remove('xhs-reasoning-open');
        mes.querySelectorAll('.mes_reasoning_details').forEach(details => { details.open = false; });
        return;
    }
    if (action === 'r-copy') {
        const text = mes.querySelector('.mes_reasoning')?.textContent?.trim() || '';
        if (text) void copyText(text);
        return;
    }
    if (action === 'r-edit') {
        const edit = mes.querySelector('.mes_reasoning_edit') || mes.querySelector('.mes_edit');
        edit?.click();
        return;
    }
    if (action === 'follow') {
        openCharacterEdit();
        return;
    }
    if (action === 'share') {
        openChatMenu();
    }
}

/** 原生的 ☰ 三线菜单（#options）靠「点外面」关闭，而那套判断用的是 :hover —— 触屏上会粘住，
 *  关掉对话后它就一直挂在新页面上闪。换页时用原生按钮点一下，内部可见状态才对得上。 */
function closeNativeOptionsMenu() {
    const menu = document.getElementById('options');
    if (!menu || getComputedStyle(menu).display === 'none') return;
    document.getElementById('options_button')?.click();
}

function updateMode() {
    const c = ctx();
    const welcome = Boolean(document.querySelector('#chat .welcomePanel'));
    // 关掉对话的瞬间 welcomePanel 还没画出来，中间会有一帧「既不是首页也不是聊天」——
    // 那一帧露出来的就是原生白页（有时候 ☰ 菜单还开着）。聊天为空就直接当首页。
    const emptyChat = !c.chatId && !document.querySelector('#chat .mes');
    const home = isMobile() && (welcome || emptyChat);
    const chatOpen = isMobile() && !home && Boolean(c.chatId || document.querySelector('#chat .mes'));
    // 换页（首页 ↔ 聊天）时不要把抽屉/侧栏留在新页面上
    const mode = home ? 'home' : (chatOpen ? 'chat' : 'other');
    if (lastMode && lastMode !== mode) {
        closeSidebar();
        closeOpenDrawer();
        closePeople();
        closeNativeOptionsMenu();
        closeVersionSheet();
    }
    lastMode = mode;
    document.body.classList.toggle('xhs-home', home);
    document.body.classList.toggle('xhs-chat', chatOpen);
    if (!home) closeSheets();
    if (!isMobile()) {
        closeSidebar();
        closeLook();
    }
    ensurePlaceholderWatch();
    syncDrawerState();
    if (isSidebarOpen()) syncSidebar();
    if (chatOpen) {
        syncChatbar();
        decorateMessages();
        decorateNoteImage();
        syncButtonBars();
    }
    if (home) void refresh(!state.loaded);
    if (!chatOpen) statusBar?.closeOverlay();
    statusBar?.schedule(100);
}

/** 编辑态时把「确认」按钮顶到最右（原生样式会覆盖 CSS，这里直接用内联 !important） */
function syncEditToolbar() {
    const mes = document.querySelector('#chat .mes:has(.edit_textarea)');
    if (!mes) return;
    const row = mes.querySelector('.mes_edit_buttons');
    if (!row) return;
    row.style.setProperty('display', 'flex', 'important');
    row.style.setProperty('width', '100%', 'important');
    const done = row.querySelector('.mes_edit_done');
    if (done) done.style.setProperty('margin-left', 'auto', 'important');
}

function observeChat() {
    const chat = document.getElementById('chat');
    if (!chat || state.observer) return;
    state.observer = new MutationObserver(() => {
        if (state.frame) return;
        state.frame = requestAnimationFrame(() => {
            state.frame = 0;
            updateMode();
        });
    });
    state.observer.observe(chat, { childList: true });
    // 进入/退出编辑态时，把按钮行重排一下。
    // 只看 childList：编辑框是原地插入/移除的；盯 attributes 会被酒馆各种 class 变化刷爆
    const editObserver = new MutationObserver(() => {
        if (state.frame) return;
        state.frame = requestAnimationFrame(() => {
            state.frame = 0;
            updateMode();
            syncEditToolbar();
        });
    });
    editObserver.observe(chat, { childList: true, subtree: true });
}

function measureLayout() {
    const rect = selector => {
        const el = document.querySelector(selector);
        if (!el) return `${selector}=none`;
        const box = el.getBoundingClientRect();
        return `${selector}=${Math.round(box.width)}x${Math.round(box.height)}@${Math.round(box.left)},${Math.round(box.top)}`;
    };
    showDebug([
        `vw=${window.innerWidth} vh=${window.innerHeight} dpr=${window.devicePixelRatio}`,
        rect('#xhs-topbar'), rect('#top-bar'), rect('#sheld'),
        rect('#xhs-app'), rect('.xhs-grid'), rect('.xhs-card'),
    ].join(' | '));
}

/** 启动遮罩（灰底 + ST 图标 + 正在初始化 + 齿轮）是酒馆自己的阶段，
 *  这里**不再**往里塞小红书字标 —— 那会让第二段和第三段叠在一起。
 *  小红书启动页是独立的一屏（style.css / 自定义 CSS 里的 body::after）。 */
function decorateLoader() {}

function boot() {
    if (state.booted) return;
    if (!document.getElementById('sheld')) return;
    state.booted = true;
    document.body.classList.add('xhs');
    buildTopbar();
    buildChatbar();
    buildChatMenu();
    buildVersionSheet();
    buildSidebar();
    buildLook();
    statusBar = initStatusBar({
        ctx,
        formatCount: formatStatusCount,
        getProfile: getStatusProfile,
        getSwitch: () => Boolean(settings().look.statusTail),
        isChat: () => document.body.classList.contains('xhs-chat'),
        onOpen: () => {
            closeChatMenu();
        },
    });
    applyLook();
    syncTextColor();
    buildApp();
    observeChat();
    bootAiFolds();
    // 酒馆原生：点「已经选中的角色」会打开角色编辑面板（selectCharacterById 的 else 分支）。
    // 手机上更容易被理解成「怎么又进编辑了」，这里改成关掉面板回到对话。
    document.addEventListener('click', event => {
        const row = event.target instanceof Element
            ? event.target.closest('#rm_print_characters_block .character_select')
            : null;
        if (!row) return;
        const context = ctx();
        if (context.groupId) return;
        const id = Number(row.getAttribute('data-chid'));
        if (!Number.isFinite(id) || Number(context.characterId) !== id) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeOpenDrawer();
    }, true);
    decorateLoader();
    document.removeEventListener('click', onMessageToolClick);
    document.addEventListener('click', onMessageToolClick);
    document.addEventListener('pointerdown', () => {
        drawerOpenOnPress = Boolean(openDrawerContent());
    }, true);
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (isSidebarOpen()) closeSidebar();
        if (isLookOpen()) closeLook();
    });
    // 原生多选（全局世界书 + 世界书条目筛选 + 预设提示词的触发器）：焦点还在 select 上时，
    // Chromium 用系统高亮画选中行（深灰/黑条），只有失焦后才轮到 accent-color。
    // 选完立刻 blur，让样式马上生效。
    document.addEventListener('change', event => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const isThemedMultiSelect = target instanceof HTMLSelectElement && target.multiple
            && (target.closest('.world_entry_edit')
                || target.id === 'completion_prompt_manager_popup_entry_form_injection_trigger');
        if (target.id === 'world_info' || isThemedMultiSelect) target.blur();
    }, true);

    // 抽屉开关只改 class，靠这个把 ✕ 状态跟上
    const holder = document.getElementById('top-settings-holder');
    if (holder) {
        new MutationObserver(() => syncDrawerState())
            .observe(holder, { attributes: true, attributeFilter: ['class'], subtree: true });
    }
    // 用户在「用户设置 · 主题颜色」里改颜色时，ST 会写 html 的 style，这里跟着刷新正文颜色
    new MutationObserver(() => {
        syncTextColor();
        if (isLookOpen()) renderLook();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    updateMode();
    // 首屏已经画好：撤掉主题里那张启动页（连续两帧，确保真的上屏了再揭幕）
    requestAnimationFrame(() => requestAnimationFrame(liftoffSplash));
    ensureEarlySplashCss();
    setTimeout(syncPlaceholder, 1500);
    document.addEventListener('focusin', event => {
        if (event.target instanceof Element && event.target.id === 'send_textarea') {
            syncPlaceholder();
        }
    });
    if (DEBUG) setTimeout(measureLayout, 2500);

    const c = ctx();
    c.eventSource.on(c.eventTypes.CHAT_CHANGED, () => {
        state.loaded = false;
        updateMode();
    });
    if (c.eventTypes?.MESSAGE_SWIPED) {
        c.eventSource.on(c.eventTypes.MESSAGE_SWIPED, () => setTimeout(refreshSwipeLabels, 60));
    }
    // 这两件事会改变「谁是最后一楼」：新消息把上一楼顶下去、删消息把某一楼顶上来。
    // 只在这两个时机校正版本条，不挂在每帧的 updateMode 里。
    for (const type of ['MESSAGE_RECEIVED', 'MESSAGE_DELETED']) {
        if (c.eventTypes?.[type]) c.eventSource.on(c.eventTypes[type], () => setTimeout(syncSwipeRows, 0));
    }
    // 设置加载完 / 切换预设后，折叠头和预设名可能被原生重建，重挂一次（ST-Folio 也是这么干的）
    for (const type of ['SETTINGS_LOADED', 'PRESET_CHANGED']) {
        if (c.eventTypes?.[type]) c.eventSource.on(c.eventTypes[type], () => setTimeout(buildAiFolds, 60));
    }

    // 生成中「发送 → 停止方块」纯由 CSS 的 :has(#mes_stop) 判断，这里不再挂事件；
    // 点击也一样：酒馆自己的发送处理里会检测 #mes_stop 可见并转为停止（script.js 里就有）

    window.matchMedia(MOBILE_MQ).addEventListener('change', () => updateMode());
}

function start() {
    const c = ctx();
    // 用户管理（列表 / 主页 / 评论）挂在 manage.js，这里只做一次初始化
    try {
        initManage({ ctx, toastr: globalThis.toastr });
    } catch (error) {
        console.warn('[XHS] 用户管理初始化失败', error);
    }
    // 4 秒揭幕兜底已经不在这里了：它紧跟在 mountSplash() 后面注册，更早、更可靠
    // 脚本可能在酒馆 getCharacters 之前就跑完 boot（readyState 不是 loading 时走下面的立即 boot）。
    // 到 APP_READY 时角色列表才是齐的：如果早启动把首页加载成了空的，这里强制重拉一次。
    if (c.eventTypes?.APP_READY) {
        c.eventSource.on(c.eventTypes.APP_READY, () => {
            if (!state.booted) {
                boot();
                return;
            }
            if (state.loaded && state.chats.length) return;
            state.loaded = false;
            state.charWait = 0;
            clearTimeout(state.charTimer);
            updateMode();
        });
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
    globalThis.__xhs = {
        state, render, refresh,
        openSidebar, closeSidebar, isSidebarOpen,
        openNativeDrawer, closeOpenDrawer, openDrawerContent,
        openLook, closeLook, setLook, applyLook,
        openCardMenu, closeCardMenu, noteImage, setNoteImage, currentChatKey,
    };
}

start();
