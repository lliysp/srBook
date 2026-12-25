/**
 * srBook · manage.js —— 用户（persona）管理层
 *
 * 职责：
 *   - 用户列表：推荐 / 关注、搜索、文件夹 chips、综合排序、懒加载、⋯ 六项菜单
 *   - 个人主页：背景图 / UID / IP / 三个数字 / 签名 / 性别年龄 + 四 tab（只有评论有内容）
 *   - 评论：列表 + 条目编辑器（正文 / 配图 / 引用 / 来源 / 日期 / 地点）
 *   - 资料编辑：主页上那些自定义字段
 *
 * 约定：
 *   - 本文件顶层不产生任何副作用，一切由 index.js 的 boot() 调 initManage() 触发
 *   - 数据写在 extension_settings.xhs 下（和首页共用同一个 MODULE key），主键统一用 avatarId
 *   - 角色部分：列表 / 主页 / 世界书 / 标签都复用原生数据与原生面板，不另存一份
 */

const MOBILE_MQ = '(max-width: 768px)';
const PEOPLE_ID = 'xhs-people';
const PAGE_SIZE = 40;

// 角色世界书：直接用原生导出的活引用和写入函数，不自己维护一份（路径相对本模块，兼容反代子路径）
import { world_info } from '../../../world-info.js';
// 只把表单填成这个人，不动「当前角色」、也不加载聊天（原生导出，和世界书同一个思路）
import { select_selected_character, setCharacterId, printCharacters, saveSettings } from '../../../../script.js';
// 回退到原生用户面板时要先把人设列表渲染出来（面板一打开才有内容）
import { getUserAvatars, setUserAvatar } from '../../../personas.js';
// 群组编辑用原生面板，不自绘
import { openGroupById, createNewGroupChat } from '../../../group-chats.js';
// 角色标签：调原生导出，写 tag_map 的同时它自己会 saveSettings + 重画原生列表
import { addTagsToEntity, removeTagFromEntity } from '../../../tags.js';
const STAT_LABELS = [
    ['follow', '关注'],
    ['fans', '粉丝'],
    ['likes', '获赞与收藏'],
];

const EMPTY_TEXT = {
    notes: '你还没有发布过笔记~',
    comments: '还没有评论过~',
    favs: '还没有收藏过~',
    likes: '还没有赞过~',
};

const TAB_LABELS = [
    ['notes', '笔记'],
    ['comments', '评论'],
    ['favs', '收藏'],
    ['likes', '赞过'],
];

/** 排序模式：名字正/倒序、时间新/旧 */
const SORT_MODES = [
    ['time-desc', '时间 新→旧'],
    ['time-asc', '时间 旧→新'],
    ['name-asc', '名字 A→Z'],
    ['name-desc', '名字 Z→A'],
];

const SORT_SHORT = {
    'time-desc': '新→旧',
    'time-asc': '旧→新',
    'name-asc': 'A→Z',
    'name-desc': 'Z→A',
};

let deps = null;      // { ctx, toastr }
let shell = null;     // #xhs-people
let opened = false;

function ctx() {
    if (deps && typeof deps.ctx === 'function') return deps.ctx();
    return SillyTavern.getContext();
}

function toast(kind, text) {
    const box = (deps && deps.toastr) || globalThis.toastr;
    try {
        if (box && typeof box[kind] === 'function') box[kind](text);
        else console.log('[XHS]', text);
    } catch { /* 提示不可见不影响主流程 */ }
}

function isMobile() {
    return window.matchMedia(MOBILE_MQ).matches;
}

/** 手机浏览器的地址栏 / 软键盘会吃掉视口高度：把「当前可见高度」写成 CSS 变量，
 *  overlay 和上拉面板都按它算，避免底部按钮被地址栏压住（100vh 在地址栏弹出时偏大）。 */
function syncViewport() {
    const viewport = window.visualViewport;
    const height = viewport ? viewport.height : window.innerHeight;
    if (!height) return;
    document.documentElement.style.setProperty('--xhs-vh', `${Math.round(height)}px`);
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 大数字用中文单位，否则 9999999 会把主页那行撑破。
 *  用「向下取整」而不是四舍五入：999.9 万不该显示成 1000 万。 */
function formatCount(value) {
    const number = Math.max(0, Math.round(Number(value) || 0));
    const short = (unit, base) => {
        const scaled = number / base;
        return scaled >= 100 ? String(Math.floor(scaled)) : String(Math.floor(scaled * 10) / 10);
    };
    if (number < 10000) return String(number);
    if (number < 100000000) return `${short('万', 10000)}万`;
    return `${short('亿', 100000000)}亿`;
}

function today() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// ---------------------------------------------------------------- 存储

/** extension_settings.xhs 里属于「用户管理」的那部分，读的时候顺手做一次结构校验 */
function store() {
    const c = ctx();
    if (!c.extensionSettings.xhs || typeof c.extensionSettings.xhs !== 'object') {
        c.extensionSettings.xhs = {};
    }
    const s = c.extensionSettings.xhs;

    if (!Array.isArray(s.folders)) s.folders = [];
    s.folders = s.folders
        .filter(item => item && typeof item.id === 'string')
        .map((item, index) => ({
            id: item.id,
            name: String(item.name || '未命名').slice(0, 20),
            order: Number.isFinite(item.order) ? item.order : index,
        }));

    for (const key of ['assign', 'following', 'profiles', 'lastUsed']) {
        if (!s[key] || typeof s[key] !== 'object' || Array.isArray(s[key])) s[key] = {};
    }

    // 排序：名字 A→Z / Z→A，时间 新→旧 / 旧→新
    if (s.peopleSort === 'name') s.peopleSort = 'name-asc';     // 旧值迁移
    if (s.peopleSort === 'recent') s.peopleSort = 'time-desc';
    if (!SORT_MODES.some(([key]) => key === s.peopleSort)) s.peopleSort = 'time-desc';
    // 自己记一份「当前用的是谁」：原生没有对外暴露 user_avatar，只能靠 PERSONA_CHANGED 事件维护
    if (typeof s.currentPersona !== 'string') s.currentPersona = '';

    // 角色列表：tab（推荐/关注/群组）、排序、标签筛选
    if (!CHAR_TABS.some(([key]) => key === s.charTab)) s.charTab = 'recommend';
    if (!SORT_MODES.some(([key]) => key === s.charSort)) s.charSort = 'time-desc';
    if (typeof s.charTag !== 'string') s.charTag = 'all';
    // 'all' | 'none' | 文件夹 id
    // 「全部」这个筛选去掉了：没归类就是「未分组」，新建的用户默认落在这里
    if (s.peopleFolder === 'all') s.peopleFolder = 'none';
    if (s.peopleFolder !== 'none' && !s.folders.some(f => f.id === s.peopleFolder)) {
        s.peopleFolder = 'none';
    }
    if (!['recommend', 'following'].includes(s.peopleTab)) s.peopleTab = 'recommend';

    for (const id of Object.keys(s.profiles)) {
        const p = s.profiles[id];
        if (!p || typeof p !== 'object' || Array.isArray(p)) {
            delete s.profiles[id];
            continue;
        }
        p.name = typeof p.name === 'string' ? p.name : '';
        p.bg = typeof p.bg === 'string' ? p.bg : '';
        p.uid = typeof p.uid === 'string' ? p.uid : '';
        p.ip = typeof p.ip === 'string' ? p.ip : '';
        p.sig = typeof p.sig === 'string' ? p.sig : '';
        p.sex = ['', '♀', '♂'].includes(p.sex) ? p.sex : '';
        p.age = typeof p.age === 'string' ? p.age : '';
        if (!p.stats || typeof p.stats !== 'object' || Array.isArray(p.stats)) p.stats = {};
        for (const [key] of STAT_LABELS) {
            const value = Number(p.stats[key]);
            p.stats[key] = Number.isFinite(value) && value >= 0 ? Math.min(9999999, Math.round(value)) : 0;
        }
        if (!Array.isArray(p.comments)) p.comments = [];
        p.comments = p.comments
            .filter(item => item && typeof item === 'object')
            .map(item => ({
                id: typeof item.id === 'string' ? item.id : uid('c'),
                text: String(item.text || ''),
                image: typeof item.image === 'string' ? item.image : '',
                quote: typeof item.quote === 'string' ? item.quote : '',
                source: typeof item.source === 'string' ? item.source : '',
                date: typeof item.date === 'string' ? item.date : '',
                location: typeof item.location === 'string' ? item.location : '',
            }));
    }
    return s;
}

function save() {
    try {
        ctx().saveSettingsDebounced();
    } catch (error) {
        console.warn('[XHS] 保存设置失败', error);
    }
}

/** 取某个人设的主页资料，没有就建一份空壳（不落盘，写的时候才落） */
function profileOf(id, { create = false } = {}) {
    const s = store();
    if (!s.profiles[id] && create) {
        s.profiles[id] = {
            name: nameOf(id), bg: '', uid: '', ip: '',
            stats: { follow: 0, fans: 0, likes: 0 },
            sig: '', sex: '', age: '', comments: [],
        };
    }
    return s.profiles[id] || null;
}

// ---------------------------------------------------------------- 数据

function personasMap() {
    const c = ctx();
    const pu = c.powerUserSettings || {};
    return pu.personas && typeof pu.personas === 'object' ? pu.personas : {};
}

function descriptions() {
    const c = ctx();
    const pu = c.powerUserSettings || {};
    return pu.persona_descriptions && typeof pu.persona_descriptions === 'object'
        ? pu.persona_descriptions : {};
}

function nameOf(id) {
    return String(personasMap()[id] || '未命名');
}

/** 当前正在用的 user：自己记的标记 → 原生列表里选中的 → 会话绑定 / 默认 */
function currentPersonaId() {
    const s = store();
    const personas = personasMap();
    if (s.currentPersona && Object.hasOwn(personas, s.currentPersona)) return s.currentPersona;
    const selected = document.querySelector('#user_avatar_block .avatar-container.selected');
    if (selected?.dataset.avatarId) return String(selected.dataset.avatarId);
    const c = ctx();
    const pu = c.powerUserSettings || {};
    return String(c.chatMetadata?.persona || pu.default_persona || '').trim();
}

/** 列表要用的全部 user，已按存储补齐文件夹 / 最近使用 / 关注 */
function personaRows() {
    const s = store();
    const desc = descriptions();
    const current = currentPersonaId();
    const rows = Object.keys(personasMap()).map(id => ({
        id,
        name: nameOf(id),
        thumb: `/thumbnail?type=persona&file=${encodeURIComponent(id)}`,
        connections: (desc[id] && desc[id].connections) || {},
        isCurrent: id === current,
        folder: s.assign[id] || '',
        following: Boolean(s.following[id]),
        lastUsed: Number(s.lastUsed[id]) || 0,
    }));
    return rows;
}

/** 「链接至」那一行的文案。
 *  注意：酒馆的 connections 是**数组**（[{ type: 'character'|'group'|'chat'|'default', id }]），
 *  不是对象——按对象读会永远拿到空，这一版是按数组实现的。 */
function connectionText(connections) {
    const c = ctx();
    if (!Array.isArray(connections) || !connections.length) return '—';
    const first = connections[0] || {};
    const more = connections.length > 1 ? ` +${connections.length - 1}` : '';
    if (first.type === 'character') {
        const character = (c.characters || []).find(item => item.avatar === first.id);
        return `角色 · ${character?.name || first.id}${more}`;
    }
    if (first.type === 'group') {
        const group = (c.groups || []).find(item => item.id === first.id);
        return `群组 · ${group?.name || first.id}${more}`;
    }
    if (first.type === 'chat') return `聊天 · ${first.id}${more}`;
    if (first.type === 'default') return `默认${more}`;
    return '—';
}

/**
 * 换头像会把 avatarId 换掉，主页资料 / 文件夹归属 / 关注 / 最近使用都会变成孤儿。
 * 这里用「profiles 里存的名字快照」做一次同名唯一匹配，把四条记录的键迁到新 id。
 * 找不到同名、或同名有多个 → 原样保留（不删数据），留给用户自己处理。
 */
function reconcile() {
    const s = store();
    const personas = personasMap();
    const byName = new Map();
    for (const [id, name] of Object.entries(personas)) {
        const key = String(name);
        byName.set(key, byName.has(key) ? '' : id); // '' = 重名，不可迁移
    }
    let changed = false;
    for (const key of Object.keys(s.profiles)) {
        if (Object.hasOwn(personas, key)) continue;
        const snapshot = String(s.profiles[key].name || '');
        if (!snapshot) continue;
        const target = byName.get(snapshot);
        if (!target || Object.hasOwn(s.profiles, target)) continue;
        s.profiles[target] = s.profiles[key];
        delete s.profiles[key];
        if (s.assign[key]) {
            s.assign[target] = s.assign[key];
            delete s.assign[key];
        }
        if (s.following[key]) {
            s.following[target] = s.following[key];
            delete s.following[key];
        }
        if (s.lastUsed[key]) {
            s.lastUsed[target] = s.lastUsed[key];
            delete s.lastUsed[key];
        }
        changed = true;
    }
    if (changed) save();
}

/** 删掉某个 user 在本扩展里的全部痕迹（原生那边删完再调） */
function forgetPersona(id) {
    const s = store();
    delete s.profiles[id];
    delete s.assign[id];
    delete s.following[id];
    delete s.lastUsed[id];
    save();
}

// ---------------------------------------------------------------- 图片（IndexedDB）

let dbPromise = null;

function db() {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open('xhs-manage', 1);
            request.onupgradeneeded = () => {
                const base = request.result;
                if (!base.objectStoreNames.contains('files')) base.createObjectStore('files');
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        }).catch(() => null);
    }
    return dbPromise;
}

async function idbGet(key) {
    const base = await db();
    if (!base) return '';
    return new Promise(resolve => {
        const tx = base.transaction('files', 'readonly');
        const request = tx.objectStore('files').get(key);
        request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : '');
        request.onerror = () => resolve('');
    });
}

async function idbSet(key, value) {
    const base = await db();
    if (!base) return false;
    return new Promise(resolve => {
        const tx = base.transaction('files', 'readwrite');
        tx.objectStore('files').put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
    });
}

async function idbDel(key) {
    const base = await db();
    if (!base) return;
    const tx = base.transaction('files', 'readwrite');
    tx.objectStore('files').delete(key);
}

/** 读文件 → 压到 maxWidth 宽 → 返回 dataURL（和主楼大图同一套思路，但不落服务器） */
function compressImage(file, maxWidth = 1080, quality = 0.82) {
    return new Promise(resolve => {
        const reader = new FileReader();
        reader.onerror = () => resolve('');
        reader.onload = () => {
            const image = new Image();
            image.onerror = () => resolve('');
            image.onload = () => {
                const scale = Math.min(1, maxWidth / (image.width || maxWidth));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(image.width * scale));
                canvas.height = Math.max(1, Math.round(image.height * scale));
                const paint = canvas.getContext('2d');
                paint.drawImage(image, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            image.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
    });
}

/* 相册选择器：input 不能是 display:none —— Android Chrome 有时会直接忽略这种元素的 click()，
   表现就是「第一次点没反应」。改成常驻 DOM、挪到屏幕外的 1px 元素。 */
let fileInput = null;

function ensureFileInput() {
    if (fileInput && fileInput.isConnected) return fileInput;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
    document.body.appendChild(input);
    fileInput = input;
    return input;
}

function pickImage() {
    return new Promise(resolve => {
        const input = ensureFileInput();
        input.value = '';
        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            input.removeEventListener('change', onChange);
            window.removeEventListener('focus', onFocus);
            resolve(value);
        };
        const onChange = async () => {
            const file = input.files && input.files[0];
            if (!file) return finish('');
            finish(await compressImage(file));
        };
        // 用户取消相册时不会触发 change：回到页面后兜底放行，避免 Promise 一直挂着
        const onFocus = () => {
            setTimeout(() => {
                if (!settled && (!input.files || !input.files.length)) finish('');
            }, 700);
        };
        input.addEventListener('change', onChange);
        window.addEventListener('focus', onFocus);
        input.click();
    });
}

// ---------------------------------------------------------------- 视图状态

const ui = {
    view: 'list',       // list | profile | edit | editor
    profileId: '',
    editorId: '',
    tab: 'comments',
    shown: PAGE_SIZE,
    query: '',
    charQuery: '',
    charNoteQuery: '',
    charNoteSearch: false,
    profileKind: 'user',   // user | character
    keepOrder: false,   // 选择当前设定后先别重排，避免行跳动
};

// 用户列表多选（只活在当前打开期间，离开页面就清空）
let peopleSelectMode = false;
const peopleSelected = new Set();

function viewNode(name) {
    return shell ? shell.querySelector(`.xhs-p-view[data-view="${name}"]`) : null;
}

function setView(name) {
    // 离开编辑页就把原生右列还回去，别让它一直留在我们的容器里
    if (name !== 'editor') unmountNativeEditor();
    ui.view = name;
    shell?.querySelectorAll('.xhs-p-view').forEach(node => {
        node.hidden = node.dataset.view !== name;
    });
    shell?.querySelectorAll('.xhs-p-sheet').forEach(node => {
        node.hidden = true;
    });
}

// ---------------------------------------------------------------- 外壳

function ensureShell() {
    if (shell) return shell;
    const existing = document.getElementById(PEOPLE_ID);
    if (existing) {
        shell = existing;
        return shell;
    }
    const sheld = document.getElementById('sheld');
    if (!sheld) return null;
    const node = document.createElement('div');
    node.id = PEOPLE_ID;
    node.innerHTML = `
        <section class="xhs-p-view" data-view="list">
            <header class="xhs-p-head">
                <button class="xhs-p-icon" data-act="close" title="返回"><i class="fa-solid fa-chevron-left"></i></button>
                <span class="xhs-p-head-pad"></span>
                <strong class="xhs-p-title">用户</strong>
                <button class="xhs-p-icon" data-act="more" title="更多"><i class="fa-solid fa-ellipsis"></i></button>
                <button class="xhs-p-icon" data-act="new-user" title="新建用户"><i class="fa-solid fa-plus"></i></button>
            </header>
            <div class="xhs-p-tabs">
                <button class="xhs-p-tab is-active" data-tab="recommend">推荐</button>
                <button class="xhs-p-tab" data-tab="following">关注</button>
            </div>
            <div class="xhs-p-search">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" data-role="search" placeholder="搜索用户" autocomplete="off" enterkeyhint="search">
            </div>
            <div class="xhs-p-selectbar" data-role="selectbar" hidden>
                <span class="xhs-p-select-count">已选 <b data-people-selected-count>0</b> 人</span>
                <button type="button" data-act="people-select-all">全选</button>
                <button type="button" data-act="people-select-cancel">取消</button>
                <button type="button" class="xhs-p-select-move" data-act="people-select-move" disabled>移动到文件夹</button>
            </div>
            <div class="xhs-p-chiprow" data-role="chiprow">
                <div class="xhs-p-chips" data-role="chips"></div>
                <button class="xhs-p-chip is-more" data-act="folder-manage" title="文件夹管理"><i class="fa-solid fa-angle-down"></i></button>
            </div>
            <div class="xhs-p-meta">
                <span data-role="count">全部（0）</span>
                <button class="xhs-p-sort" data-act="sort"><span data-role="sortlabel">综合排序</span><i class="fa-solid fa-arrow-down-wide-short"></i></button>
            </div>
            <div class="xhs-p-rows" data-role="rows"></div>
        </section>
        <section class="xhs-p-view" data-view="profile" hidden></section>
        <section class="xhs-p-view" data-view="edit" hidden></section>
        <section class="xhs-p-view" data-view="editor" hidden></section>
        <section class="xhs-p-view" data-view="characters" hidden></section>
        <div class="xhs-p-sheet" data-sheet="menu" hidden></div>
        <div class="xhs-p-sheet" data-sheet="folder-pick" hidden></div>
        <div class="xhs-p-sheet" data-sheet="folder-manage" hidden></div>
        <div class="xhs-p-sheet" data-sheet="comment-edit" hidden></div>
        <div class="xhs-p-sheet" data-sheet="ask" hidden></div>`;
    // 挂在 body 上：固定在视口，避免被 #sheld 的 transform/层叠上下文困住（否则会盖不住顶栏）
    document.body.appendChild(node);

    node.addEventListener('click', onClick);
    node.addEventListener('input', onInput);
    node.addEventListener('change', onChange);
    node.addEventListener('scroll', onScroll, true);
    shell = node;
    return shell;
}

function openPeople() {
    if (!isMobile()) return;
    if (document.body.classList.contains('xhs-group-editor')) closeNativePanel({ silent: true });
    resetPeopleSelection();
    const node = ensureShell();
    if (!node) return;
    syncViewport();
    watchNativePersonas();
    reconcile();
    opened = true;
    document.body.classList.add('xhs-people-open');
    ui.view = 'list';
    ui.query = '';
    ui.shown = PAGE_SIZE;
    ui.keepOrder = false;   // 每次重新进列表才按最新顺序排
    const input = node.querySelector('[data-role="search"]');
    if (input) input.value = '';
    setView('list');
    renderList();
}

function closePeople() {
    resetPeopleSelection();
    // 只有列表真的开着时才顺带收掉借来的原生面板。
    // 进群组编辑时 mountNativePanel() 会先 closePeople() 把 opened 置 false，紧接着 openGroupById()
    // 进了群聊 → index.js 的 updateMode() 换页清理又调一次 closePeople()；
    // 不判断 opened 的话这次会把刚挂上的编辑面板拆掉，表现就是「第一次点进入编辑却进了聊天」。
    const wasOpen = opened;
    opened = false;
    if (wasOpen && document.body.classList.contains('xhs-group-editor')) closeNativePanel({ silent: true });
    unmountNativeEditor();
    // 离开列表就等于离开了编辑页，把临时指过去的「当前角色」还原
    exitPeek();
    document.body.classList.remove('xhs-people-open');
    shell?.querySelectorAll('.xhs-p-sheet').forEach(node => { node.hidden = true; });
}

// ---------------------------------------------------------------- 列表

function currentTab() {
    return store().peopleTab;
}

function filteredRows() {
    const s = store();
    let rows = personaRows();
    if (!peopleSelectMode) {
        if (s.peopleTab === 'following') {
            rows = rows.filter(row => row.following);
        } else if (s.peopleFolder === 'none') {
            rows = rows.filter(row => !row.folder);
        } else {
            rows = rows.filter(row => row.folder === s.peopleFolder);
        }
    }
    const query = ui.query.trim().toLowerCase();
    if (query) rows = rows.filter(row => row.name.toLowerCase().includes(query));
    const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN');
    rows.sort((a, b) => {
        switch (s.peopleSort) {
            case 'name-asc': return byName(a, b);
            case 'name-desc': return byName(b, a);
            case 'time-asc': return (a.lastUsed - b.lastUsed) || byName(a, b);
            default: return (b.lastUsed - a.lastUsed) || byName(a, b);
        }
    });
    return rows;
}

function chipLabel() {
    const s = store();
    if (s.peopleFolder === 'none') return '未分组';
    return s.folders.find(folder => folder.id === s.peopleFolder)?.name || '未分组';
}

function renderChips() {
    const row = shell.querySelector('[data-role="chiprow"]');
    const node = shell.querySelector('[data-role="chips"]');
    if (!row || !node) return;
    const s = store();
    // 关注 tab 不套文件夹：人本来就少，再分一层反而更难找
    if (s.peopleTab === 'following') {
        node.innerHTML = '';
        row.hidden = true;
        return;
    }
    row.hidden = false;
    const folders = [...s.folders].sort((a, b) => a.order - b.order);
    // 下箭头固定在行尾（不在滚动容器里），这里只放会滚动的 chip
    node.innerHTML = [
        `<button class="xhs-p-chip is-add" data-act="new-folder">＋新建文件夹</button>`,
        `<button class="xhs-p-chip ${s.peopleFolder === 'none' ? 'is-active' : ''}" data-folder="none">未分组</button>`,
        ...folders.map(folder => `<button class="xhs-p-chip ${s.peopleFolder === folder.id ? 'is-active' : ''}"
            data-folder="${escapeHtml(folder.id)}">${escapeHtml(folder.name)}</button>`),
    ].join('');
}

function renderRow(row) {
    const selected = peopleSelectMode && peopleSelected.has(row.id);
    return `<div class="xhs-p-row ${row.isCurrent ? 'is-current' : ''}${peopleSelectMode ? ' is-selectable' : ''}${selected ? ' is-selected' : ''}" data-id="${escapeHtml(row.id)}">
        ${peopleSelectMode ? `<span class="xhs-p-check" aria-hidden="true">${selected ? '✓' : ''}</span>` : ''}
        <img class="xhs-p-avatar" src="${escapeHtml(row.thumb)}" alt="" loading="lazy">
        <div class="xhs-p-main">
            <div class="xhs-p-name"><span class="xhs-p-name-text">${escapeHtml(row.name)}</span>${row.isCurrent ? '<span class="xhs-p-cur">当前</span>' : ''}</div>
            <div class="xhs-p-sub">链接至: ${escapeHtml(connectionText(row.connections))}</div>
        </div>
        ${peopleSelectMode ? '' : `<button class="xhs-p-follow ${row.following ? 'is-on' : ''}" data-act="follow" data-id="${escapeHtml(row.id)}">${row.following ? '已关注' : '关注'}</button>
        <button class="xhs-p-more" data-act="menu" data-id="${escapeHtml(row.id)}" title="更多"><i class="fa-solid fa-ellipsis"></i></button>`}
    </div>`;
}

function resetPeopleSelection() {
    peopleSelectMode = false;
    peopleSelected.clear();
}

function syncPeopleSelectBar() {
    const bar = shell?.querySelector('[data-role="selectbar"]');
    if (!bar) return;
    const count = bar.querySelector('[data-people-selected-count]');
    if (count) count.textContent = String(peopleSelected.size);
    const move = bar.querySelector('[data-act="people-select-move"]');
    if (move) move.disabled = peopleSelected.size === 0;
}

function paintPeopleRow(rowEl, on) {
    if (!rowEl) return;
    rowEl.classList.toggle('is-selected', on);
    const check = rowEl.querySelector('.xhs-p-check');
    if (check) check.textContent = on ? '✓' : '';
}

function togglePeopleSelection(id) {
    if (!peopleSelectMode || !id) return;
    if (peopleSelected.has(id)) peopleSelected.delete(id);
    else peopleSelected.add(id);
    paintPeopleRow(shell?.querySelector(`.xhs-p-row[data-id="${CSS.escape(id)}"]`), peopleSelected.has(id));
    syncPeopleSelectBar();
}

function selectAllPeople() {
    if (!peopleSelectMode) return;
    for (const row of personaRows()) peopleSelected.add(row.id);
    for (const rowEl of shell?.querySelectorAll('.xhs-p-row[data-id]') || []) {
        paintPeopleRow(rowEl, peopleSelected.has(rowEl.dataset.id));
    }
    syncPeopleSelectBar();
}

function openPeopleMovePicker() {
    const ids = [...peopleSelected];
    if (!ids.length) return;
    const s = store();
    const folders = [...s.folders].sort((a, b) => a.order - b.order);
    openSheet('people-move', `
        <header class="xhs-p-sheet-head">
            <strong>移动 ${ids.length} 个用户到</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item" data-act="people-move-to" data-folder="">未分组</button>
            ${folders.map(folder => `<button class="xhs-p-menu-item" data-act="people-move-to" data-folder="${escapeHtml(folder.id)}">${escapeHtml(folder.name)}</button>`).join('')}
        </div>`);
}

function renderList() {
    const node = ensureShell();
    if (!node) return;
    const s = store();
    node.querySelectorAll('.xhs-p-tab').forEach(tab => {
        tab.classList.toggle('is-active', tab.dataset.tab === s.peopleTab);
    });
    renderChips();
    const selecting = peopleSelectMode;
    const listView = viewNode('list');
    if (listView) {
        const titleNode = listView.querySelector('.xhs-p-title');
        if (titleNode) titleNode.textContent = selecting ? '选择用户' : '用户';
        const moreBtn = listView.querySelector('.xhs-p-icon[data-act="more"]');
        if (moreBtn) moreBtn.hidden = selecting;
        const newBtn = listView.querySelector('.xhs-p-icon[data-act="new-user"]');
        if (newBtn) newBtn.hidden = selecting;
        const tabsNode = listView.querySelector('.xhs-p-tabs');
        if (tabsNode) tabsNode.hidden = selecting;
        const chipRow = listView.querySelector('[data-role="chiprow"]');
        if (chipRow) chipRow.hidden = selecting;
        const metaNode = listView.querySelector('.xhs-p-meta');
        if (metaNode) metaNode.hidden = selecting;
        const selectBar = listView.querySelector('[data-role="selectbar"]');
        if (selectBar) selectBar.hidden = !selecting;
    }
    syncPeopleSelectBar();

    const rows = filteredRows();
    // 切换「当前设定」时保持现有顺序，直到下次进列表 / 换筛选才重排
    if (ui.keepOrder) {
        const order = [...node.querySelectorAll('.xhs-p-row')].map(row => row.dataset.id);
        const index = new Map(order.map((id, i) => [id, i]));
        rows.sort((a, b) => (index.get(a.id) ?? 1e9) - (index.get(b.id) ?? 1e9));
    }
    const countNode = node.querySelector('[data-role="count"]');
    if (countNode) {
        countNode.textContent = s.peopleTab === 'following'
            ? `我的关注（${rows.length}）`
            : `${chipLabel()}（${rows.length}）`;
    }
    const sortLabel = node.querySelector('[data-role="sortlabel"]');
    if (sortLabel) sortLabel.textContent = SORT_SHORT[s.peopleSort] || '新→旧';

    const listNode = node.querySelector('[data-role="rows"]');
    if (!listNode) return;
    const shown = rows.slice(0, ui.shown);
    let html = shown.map(renderRow).join('');
    if (!rows.length) {
        html = `<div class="xhs-p-empty"><i class="fa-regular fa-user"></i><p>${
            s.peopleTab === 'following' ? '还没有关注过用户~'
                : ui.query.trim() ? '没有找到这个人~'
                    : s.peopleFolder === 'none' ? '还没有用户~' : '这个文件夹还没有人~'}</p></div>`;
    } else if (rows.length > shown.length) {
        html += '<div class="xhs-p-more-hint">继续下滑加载更多</div>';
    } else {
        // 末尾留一块占位，别让最后一行被手机浏览器的地址栏挡住
        html += '<div class="xhs-p-more-hint is-end">已经到底了~</div>';
    }
    listNode.innerHTML = html;
}

function onScroll(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (ui.view === 'characters') {
        if (!target.matches('[data-role="char-rows"]') && !target.matches('.xhs-p-view[data-view="characters"]')) return;
        const rows = visibleCharacters();
        if (ui.shown >= rows.length) return;
        if (target.scrollTop + target.clientHeight >= target.scrollHeight - 120) {
            ui.shown += PAGE_SIZE;
            renderCharacters();
        }
        return;
    }
    if (ui.view !== 'list') return;
    if (!target.matches('[data-role="rows"]') && !target.matches('.xhs-p-view[data-view="list"]')) return;
    const rows = filteredRows();
    if (ui.shown >= rows.length) return;
    if (target.scrollTop + target.clientHeight >= target.scrollHeight - 120) {
        ui.shown += PAGE_SIZE;
        renderList();
    }
}

// ---------------------------------------------------------------- 弹层

function openSheet(name, html) {
    // 一次只留一层：从 ⋯ 菜单点进「移动至文件夹」时，旧菜单不能留在后面
    shell?.querySelectorAll('.xhs-p-sheet').forEach(item => { item.hidden = true; });
    let node = shell?.querySelector(`.xhs-p-sheet[data-sheet="${name}"]`);
    if (!node) {
        // 新弹层不在预置列表里就现建一个，省得每加一个功能都要改外壳
        node = document.createElement('div');
        node.className = 'xhs-p-sheet';
        node.dataset.sheet = name;
        node.hidden = true;
        shell?.appendChild(node);
    }
    if (!node || !shell) return null;
    node.innerHTML = `<div class="xhs-p-mask" data-act="close-sheet"></div>
        <section class="xhs-p-panel">${html}</section>`;
    node.hidden = false;
    return node;
}

function closeSheet(name) {
    const node = name
        ? shell?.querySelector(`.xhs-p-sheet[data-sheet="${name}"]`)
        : null;
    if (node) node.hidden = true;
    if (!name) shell?.querySelectorAll('.xhs-p-sheet').forEach(item => { item.hidden = true; });
}

/** 通用文本输入弹层，返回 Promise<string>（取消得到空串） */
function askText(title, value = '', { maxlength = 24, placeholder = '' } = {}) {
    return new Promise(resolve => {
        const node = openSheet('ask', `
            <header class="xhs-p-sheet-head"><strong>${escapeHtml(title)}</strong></header>
            <div class="xhs-p-sheet-body">
                <input class="xhs-p-input" data-role="ask-input" type="text" maxlength="${maxlength}"
                    value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off">
            </div>
            <footer class="xhs-p-sheet-foot">
                <button class="xhs-p-btn" data-act="ask-cancel">取消</button>
                <button class="xhs-p-btn is-primary" data-act="ask-ok">确定</button>
            </footer>`);
        if (!node) return resolve('');
        const input = node.querySelector('[data-role="ask-input"]');
        const done = result => {
            closeSheet('ask');
            resolve(result);
        };
        node.querySelector('[data-act="ask-ok"]').addEventListener('click', () => done(String(input.value || '').trim()), { once: true });
        node.querySelector('[data-act="ask-cancel"]').addEventListener('click', () => done(''), { once: true });
        node.querySelector('.xhs-p-mask').addEventListener('click', () => done(''), { once: true });
        setTimeout(() => {
            input.focus();
            input.select();
        }, 60);
    });
}

// ---------------------------------------------------------------- 个人主页

function personaThumb(id, big = false) {
    return `/thumbnail?type=persona&file=${encodeURIComponent(id)}${big ? '&big=true' : ''}`;
}

function openProfile(id) {
    if (!id) return;
    profileOf(id, { create: true });
    ui.profileId = id;
    ui.tab = 'comments';
    setView('profile');
    renderProfile();
    save();
}

function renderProfile() {
    const node = viewNode('profile');
    if (!node) return;
    const id = ui.profileId;
    const p = profileOf(id, { create: true });
    const name = nameOf(id);
    if (!p) return;

    // 每个统计项包一层：数字和标签贴紧，项与项之间才留 gap
    const stats = STAT_LABELS
        .map(([key, label]) => `<span class="xhs-p-stat"><b>${formatCount(p.stats[key])}</b>${label}</span>`)
        .join('');
    const sex = [p.sex, p.age ? `${p.age}岁` : ''].filter(Boolean).join(' ');

    node.innerHTML = `
        <div class="xhs-p-hero" data-role="hero">
            <header class="xhs-p-hero-head">
                <button class="xhs-p-icon is-light" data-act="back-list"><i class="fa-solid fa-chevron-left"></i></button>
                <span class="xhs-p-hero-actions">
                    <button class="xhs-p-edit-home" data-act="edit-profile">编辑主页</button>
                    <button class="xhs-p-icon is-light" data-act="open-native-editor" title="用户设定管理"><i class="fa-solid fa-pen"></i></button>
                </span>
            </header>
            <div class="xhs-p-hero-main">
                <img class="xhs-p-avatar is-big" src="${escapeHtml(personaThumb(id, true))}" alt="">
                <div class="xhs-p-hero-text">
                    <div class="xhs-p-hero-name">${escapeHtml(name)}</div>
                    ${p.uid ? `<div class="xhs-p-hero-id">UID: ${escapeHtml(p.uid)}</div>` : ''}
                    ${p.ip ? `<div class="xhs-p-hero-id">IP: ${escapeHtml(p.ip)}</div>` : ''}
                </div>
            </div>
            <div class="xhs-p-stats">${stats}</div>
            ${p.sig ? `<p class="xhs-p-sig">${escapeHtml(p.sig)}</p>` : ''}
            ${sex ? `<div class="xhs-p-sex">${escapeHtml(sex)}</div>` : ''}
        </div>
        <div class="xhs-p-tabs is-profile">
            ${TAB_LABELS.map(([key, label]) => `<button class="xhs-p-tab ${key === ui.tab ? 'is-active' : ''}"
                data-tab="${key}">${label}</button>`).join('')}
        </div>
        <div class="xhs-p-tabbody" data-role="tabbody"></div>`;

    void loadHeroBg(id);
    renderTabBody();
}

async function loadHeroBg(id) {
    const hero = shell?.querySelector('.xhs-p-hero');
    if (!hero) return;
    const url = await idbGet(`bg:${id}`);
    if (!url || !hero.isConnected) return;
    hero.style.backgroundImage = `url("${url}")`;
    hero.classList.add('has-bg');
}

function renderTabBody() {
    const node = shell?.querySelector('[data-role="tabbody"]');
    if (!node) return;
    shell.querySelectorAll('.xhs-p-tabs.is-profile .xhs-p-tab').forEach(tab => {
        tab.classList.toggle('is-active', tab.dataset.tab === ui.tab);
    });
    if (ui.tab !== 'comments') {
        node.innerHTML = `<div class="xhs-p-empty"><i class="fa-regular fa-note-sticky"></i>
            <p>${escapeHtml(EMPTY_TEXT[ui.tab] || '还没有内容~')}</p></div>`;
        return;
    }
    const p = profileOf(ui.profileId, { create: true });
    const comments = p ? p.comments : [];
    if (!comments.length) {
        node.innerHTML = `<div class="xhs-p-empty"><i class="fa-regular fa-comment"></i>
            <p>${EMPTY_TEXT.comments}</p></div>
            <button class="xhs-p-add-comment" data-act="add-comment">＋ 添加一条</button>`;
        return;
    }
    const name = nameOf(ui.profileId);
    // 引用：左边那条竖线由 CSS 画，用户习惯性打的 ▍ / | 要去掉，否则会出现两条
    const quoteText = value => String(value || '').replace(/^[\s▍|｜]+/, '');
    const list = comments.map(item => `
        <div class="xhs-p-comment" data-cid="${escapeHtml(item.id)}">
            <img class="xhs-p-avatar is-sm" src="${escapeHtml(personaThumb(ui.profileId))}" alt="">
            <div class="xhs-p-comment-main">
                <div class="xhs-p-comment-name">${escapeHtml(name)}</div>
                <p class="xhs-p-comment-text">${escapeHtml(item.text)}</p>
                ${item.image ? `<img class="xhs-p-comment-img" src="${escapeHtml(item.image)}" alt="" loading="lazy">` : ''}
                ${item.quote ? `<p class="xhs-p-comment-quote">${escapeHtml(quoteText(item.quote))}</p>` : ''}
                ${item.source ? `<div class="xhs-p-comment-src">${escapeHtml(item.source)}</div>` : ''}
                <div class="xhs-p-comment-foot">
                    <span>${escapeHtml([item.date, item.location].filter(Boolean).join(' '))}</span>
                    <button class="xhs-p-comment-edit" data-act="edit-comment" data-cid="${escapeHtml(item.id)}">编辑</button>
                </div>
            </div>
            <i class="fa-regular fa-heart xhs-p-comment-heart"></i>
        </div>`).join('');
    node.innerHTML = list + '<button class="xhs-p-add-comment" data-act="add-comment">＋ 添加一条</button>';
}

// ---------------------------------------------------------------- 评论编辑

let commentDraft = null;

function openCommentEditor(cid) {
    const p = profileOf(ui.profileId, { create: true });
    if (!p) return;
    const found = cid ? p.comments.find(item => item.id === cid) : null;
    commentDraft = found
        ? { ...found }
        : { id: uid('c'), text: '', image: '', quote: '', source: '', date: today(), location: '' };
    renderCommentSheet();
}

/** 单独抽出来：加/删配图后要重画，但不能丢掉已经输入的内容 */
function renderCommentSheet() {
    if (!commentDraft) return;
    const isNew = !(profileOf(ui.profileId)?.comments || []).some(item => item.id === commentDraft.id);
    openSheet('comment-edit', `
        <header class="xhs-p-sheet-head">
            <strong>${isNew ? '添加评论' : '编辑评论'}</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-sheet-body">
            <textarea class="xhs-p-textarea" data-role="c-text" rows="4"
                placeholder="说点什么…">${escapeHtml(commentDraft.text)}</textarea>
            <div class="xhs-p-imgrow" data-role="c-imgrow">
                ${commentDraft.image
                    ? `<img class="xhs-p-imgpreview" src="${escapeHtml(commentDraft.image)}" alt="">
                       <button class="xhs-p-btn" data-act="comment-img-clear">移除配图</button>`
                    : '<button class="xhs-p-btn" data-act="comment-img">添加配图</button>'}
            </div>
            <input class="xhs-p-input" data-role="c-quote" type="text" maxlength="80"
                value="${escapeHtml(commentDraft.quote)}" placeholder="引用一条回复（可选）" autocomplete="off">
            <input class="xhs-p-input" data-role="c-source" type="text" maxlength="60"
                value="${escapeHtml(commentDraft.source)}" placeholder="来源，例如：来自对话 · 雨夜列车" autocomplete="off">
            <div class="xhs-p-row2">
                <input class="xhs-p-input" data-role="c-date" type="text" maxlength="10"
                    value="${escapeHtml(commentDraft.date)}" placeholder="11-27" autocomplete="off">
                <input class="xhs-p-input" data-role="c-location" type="text" maxlength="12"
                    value="${escapeHtml(commentDraft.location)}" placeholder="湖北" autocomplete="off">
            </div>
        </div>
        <footer class="xhs-p-sheet-foot">
            ${isNew ? '' : '<button class="xhs-p-btn is-danger" data-act="comment-del">删除</button>'}
            <button class="xhs-p-btn" data-act="close-sheet">取消</button>
            <button class="xhs-p-btn is-primary" data-act="comment-save">保存</button>
        </footer>`);
}

function readCommentDraft() {
    if (!commentDraft) return;
    const node = shell.querySelector('.xhs-p-sheet[data-sheet="comment-edit"]');
    if (!node) return;
    const value = role => String(node.querySelector(`[data-role="${role}"]`)?.value || '').trim();
    commentDraft.text = value('c-text');
    commentDraft.quote = value('c-quote');
    commentDraft.source = value('c-source');
    commentDraft.date = value('c-date');
    commentDraft.location = value('c-location');
}

function saveComment() {
    readCommentDraft();
    if (!commentDraft) return;
    if (!commentDraft.text) {
        toast('warning', '评论内容不能为空');
        return;
    }
    const p = profileOf(ui.profileId, { create: true });
    if (!p) return;
    const index = p.comments.findIndex(item => item.id === commentDraft.id);
    if (index >= 0) p.comments[index] = { ...commentDraft };
    else p.comments.unshift({ ...commentDraft });
    save();
    closeSheet('comment-edit');
    renderTabBody();
    toast('success', '已保存');
}

async function deleteComment() {
    readCommentDraft();
    if (!commentDraft) return;
    const p = profileOf(ui.profileId, { create: true });
    if (!p) return;
    p.comments = p.comments.filter(item => item.id !== commentDraft.id);
    save();
    closeSheet('comment-edit');
    renderTabBody();
}

// ---------------------------------------------------------------- 资料编辑

function renderEdit() {
    const node = viewNode('edit');
    if (!node) return;
    const p = profileOf(ui.profileId, { create: true });
    if (!p) return;
    const name = ui.profileKind === 'character' ? nameOfChar(ui.profileId) : nameOf(ui.profileId);
    node.innerHTML = `
        <header class="xhs-p-head">
            <button class="xhs-p-icon" data-act="edit-cancel"><i class="fa-solid fa-chevron-left"></i></button>
            <strong class="xhs-p-title">编辑主页</strong>
            <button class="xhs-p-textbtn" data-act="edit-save">完成</button>
        </header>
        <div class="xhs-p-form">
            <div class="xhs-p-form-row">
                <span>背景图</span>
                <span class="xhs-p-form-actions">
                    <button class="xhs-p-btn" data-act="edit-bg">选择图片</button>
                    <button class="xhs-p-btn" data-act="edit-bg-clear">移除</button>
                </span>
            </div>
            <label class="xhs-p-field"><span>UID</span>
                <input class="xhs-p-input" data-role="e-uid" type="text" maxlength="20" value="${escapeHtml(p.uid)}" placeholder="0123456789" autocomplete="off"></label>
            <label class="xhs-p-field"><span>IP / 地点</span>
                <input class="xhs-p-input" data-role="e-ip" type="text" maxlength="20" value="${escapeHtml(p.ip)}" placeholder="湖北" autocomplete="off"></label>
            <div class="xhs-p-field"><span>关注 / 粉丝 / 获赞</span>
                <div class="xhs-p-row3">
                    ${STAT_LABELS.map(([key]) => `<input class="xhs-p-input" data-role="e-stat-${key}" type="number"
                        min="0" max="9999999" inputmode="numeric" value="${p.stats[key] || 0}">`).join('')}
                </div>
            </div>
            <label class="xhs-p-field"><span>签名</span>
                <textarea class="xhs-p-textarea" data-role="e-sig" rows="5" maxlength="120"
                    placeholder="天才在左，疯子在右…">${escapeHtml(p.sig)}</textarea></label>
            <div class="xhs-p-field"><span>性别 / 年龄</span>
                <div class="xhs-p-row3">
                    <select class="xhs-p-input" data-role="e-sex">
                        <option value=""${p.sex ? '' : ' selected'}>不显示</option>
                        <option value="♀"${p.sex === '♀' ? ' selected' : ''}>♀</option>
                        <option value="♂"${p.sex === '♂' ? ' selected' : ''}>♂</option>
                    </select>
                    <input class="xhs-p-input" data-role="e-age" type="number" min="0" max="999" inputmode="numeric"
                        value="${escapeHtml(p.age)}" placeholder="年龄">
                </div>
            </div>
            <p class="xhs-p-form-note">名字和头像来自「${escapeHtml(name)}」这个人设，在酒馆原生的用户设定里改。</p>
        </div>`;
}

function saveEdit() {
    const node = viewNode('edit');
    const p = profileOf(ui.profileId, { create: true });
    if (!node || !p) return;
    const value = role => String(node.querySelector(`[data-role="${role}"]`)?.value || '').trim();
    p.uid = value('e-uid');
    p.ip = value('e-ip');
    for (const [key] of STAT_LABELS) {
        const raw = Number(value(`e-stat-${key}`));
        p.stats[key] = Number.isFinite(raw) && raw >= 0 ? Math.min(9999999, Math.round(raw)) : 0;
    }
    p.sig = value('e-sig');
    p.sex = value('e-sex');
    p.age = value('e-age');
    save();
    setView('profile');
    if (ui.profileKind === 'character') renderCharProfile();
    else renderProfile();
    toast('success', '主页已更新');
}

/** 角色主页的「编辑主页」：复用同一套表单，数据落在 profiles[avatarId] */
function openCharProfileEdit() {
    ui.profileKind = 'character';
    setView('edit');
    renderEdit();
}

// ---------------------------------------------------------------- ⋯ 菜单 / 文件夹弹层

function openMenu(id) {
    const row = personaRows().find(item => item.id === id);
    if (!row) return;
    const items = [
        ['m-edit', '进入编辑', false],
        ['m-select', '选择当前设定', true],
        ['m-rename', '重命名', false],
        ['m-copy', '复制', false],
        ['m-export', '导出此设定', false],
        ['m-move', '移动至文件夹', false],
        ['m-delete', '删除', false],
        ['m-connect', '连接至当前角色', false],
    ];
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>${escapeHtml(row.name)}</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            ${items.map(([act, label, disabled]) => `<button class="xhs-p-menu-item ${act === 'm-delete' ? 'is-danger' : ''}"
                data-act="${act}" data-id="${escapeHtml(id)}"${disabled && row.isCurrent ? ' disabled' : ''}>${label}</button>`).join('')}
        </div>`);
}

/** 排序选择：名字正/倒序、时间新/旧 */
function openSort() {
    const s = store();
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>排序</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            ${SORT_MODES.map(([key, label]) => `<button class="xhs-p-menu-item ${s.peopleSort === key ? 'is-active' : ''}"
                data-act="pick-sort" data-sort="${key}">${label}</button>`).join('')}
        </div>`);
}

/** 角色排序面板 */
function openCharSort() {
    const s = store();
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>排序</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            ${SORT_MODES.map(([key, label]) => `<button class="xhs-p-menu-item ${s.charSort === key ? 'is-active' : ''}"
                data-act="pick-char-sort" data-sort="${key}">${label}</button>`).join('')}
        </div>`);
}

/** 列表页右上「⋯」：把酒馆原生的三个功能（使用统计 / 备份 / 恢复）收进来 */
function openMore() {
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>更多</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item" data-act="people-select">多选用户</button>
        <button class="xhs-p-menu-item" data-act="native-stats">使用统计</button>
            <button class="xhs-p-menu-item" data-act="native-backup">备份</button>
            <button class="xhs-p-menu-item" data-act="native-restore">恢复</button>
        </div>`);
}

function openFolderPick(id) {
    const s = store();
    const folders = [...s.folders].sort((a, b) => a.order - b.order);
    const current = s.assign[id] || '';
    openSheet('folder-pick', `
        <header class="xhs-p-sheet-head">
            <strong>移动至文件夹</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item ${current ? '' : 'is-active'}" data-act="move-to" data-id="${escapeHtml(id)}" data-folder="">未分组</button>
            ${folders.map(folder => `<button class="xhs-p-menu-item ${current === folder.id ? 'is-active' : ''}"
                data-act="move-to" data-id="${escapeHtml(id)}" data-folder="${escapeHtml(folder.id)}">${escapeHtml(folder.name)}</button>`).join('')}
        </div>`);
}

/** ▾：既能选文件夹（不用横向滑），也能改名 / 删除 / 新建 */
function openFolderManage() {
    const s = store();
    const folders = [...s.folders].sort((a, b) => a.order - b.order);
    openSheet('folder-manage', `
        <header class="xhs-p-sheet-head">
            <strong>文件夹</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item ${s.peopleFolder === 'none' ? 'is-active' : ''}"
                data-act="pick-folder" data-folder="none">未分组</button>
            ${folders.map(folder => `<div class="xhs-p-folderrow">
                <button class="xhs-p-menu-item ${s.peopleFolder === folder.id ? 'is-active' : ''}"
                    data-act="pick-folder" data-folder="${escapeHtml(folder.id)}">${escapeHtml(folder.name)}</button>
                <button class="xhs-p-icon" data-act="folder-rename" data-folder="${escapeHtml(folder.id)}" title="重命名"><i class="fa-solid fa-pen"></i></button>
                <button class="xhs-p-icon is-danger" data-act="folder-delete" data-folder="${escapeHtml(folder.id)}" title="删除"><i class="fa-solid fa-trash"></i></button>
            </div>`).join('')}
            <button class="xhs-p-menu-item" data-act="new-folder">＋ 新建文件夹</button>
        </div>`);
}

// ---------------------------------------------------------------- 动作

function markUsed(id) {
    store().lastUsed[id] = Date.now();
    save();
}

function selectPersona(id) {
    const node = document.querySelector(`#user_avatar_block .avatar-container[data-avatar-id="${CSS.escape(id)}"]`);
    // 先记下当前是谁：原生没有对外暴露 user_avatar，只能自己维护（PERSONA_CHANGED 会再确认一次）
    store().currentPersona = id;
    save();
    if (node) {
        node.click();
    } else {
        // 原生列表还没渲染过（没打开过面板）时只能走 slash 命令，按名字或 id 都能匹配
        try {
            ctx().executeSlashCommandsWithOptions?.(`/persona-set mode=lookup "${id}"`);
        } catch {
            toast('error', '切换失败，请用原生用户设定面板');
            return;
        }
    }
    markUsed(id);
    closeSheet('menu');
    // 只更新高亮，不重排（重排会让这一行飞上去，手指还在原位容易误点）
    ui.keepOrder = true;
    renderList();
    toast('success', `已切换到 ${nameOf(id)}`);
}

async function renamePersona(id) {
    closeSheet('menu');
    const name = await askText('重命名', nameOf(id), { maxlength: 40 });
    if (!name) return;
    const c = ctx();
    if (!c.powerUserSettings.personas) c.powerUserSettings.personas = {};
    c.powerUserSettings.personas[id] = name;
    const profile = store().profiles[id];
    if (profile) profile.name = name; // 名字快照跟着改，换头像时还能对上
    save();
    renderList();
}

async function duplicatePersona(id) {
    closeSheet('menu');
    const c = ctx();
    const name = nameOf(id);
    try {
        const response = await fetch(personaThumb(id), { cache: 'no-cache' });
        if (!response.ok) throw new Error('读取头像失败');
        const blob = await response.blob();
        const newId = `${Date.now()}.png`;
        const form = new FormData();
        form.append('avatar', new File([blob], 'avatar.png', { type: blob.type || 'image/png' }));
        form.append('overwrite_name', newId);
        const upload = await fetch('/api/avatars/upload', {
            method: 'POST',
            headers: c.getRequestHeaders({ omitContentType: true }),
            body: form,
        });
        if (!upload.ok) throw new Error('上传失败');
        const copyName = `${name} (副本)`;
        c.powerUserSettings.personas[newId] = copyName;
        const desc = c.powerUserSettings.persona_descriptions;
        if (desc && desc[id]) c.powerUserSettings.persona_descriptions[newId] = JSON.parse(JSON.stringify(desc[id]));
        const s = store();
        if (s.profiles[id]) s.profiles[newId] = JSON.parse(JSON.stringify({ ...s.profiles[id], name: copyName }));
        if (s.assign[id]) s.assign[newId] = s.assign[id];
        if (s.following[id]) s.following[newId] = s.following[id];
        save();
        renderList();
        toast('success', '已复制一份');
    } catch (error) {
        console.warn('[XHS] 复制失败', error);
        toast('error', '复制失败，请用原生面板');
    }
}

/** 自绘确认弹层：不依赖原生 popup，手机上和其它弹层长得一样 */
function confirmSheet(html, okText = '确定') {
    return new Promise(resolve => {
        const node = openSheet('ask', `
            <header class="xhs-p-sheet-head"><strong>确认</strong></header>
            <div class="xhs-p-sheet-body"><p class="xhs-p-confirm-text">${html}</p></div>
            <footer class="xhs-p-sheet-foot">
                <button class="xhs-p-btn" data-act="confirm-no">取消</button>
                <button class="xhs-p-btn is-danger" data-act="confirm-yes">${escapeHtml(okText)}</button>
            </footer>`);
        if (!node) return resolve(false);
        const done = value => {
            closeSheet('ask');
            resolve(value);
        };
        node.querySelector('[data-act="confirm-yes"]').addEventListener('click', () => done(true), { once: true });
        node.querySelector('[data-act="confirm-no"]').addEventListener('click', () => done(false), { once: true });
        node.querySelector('.xhs-p-mask').addEventListener('click', () => done(false), { once: true });
    });
}

async function deletePersona(id) {
    closeSheet('menu');
    const name = nameOf(id);
    if (!(await confirmSheet(`确定删除「${escapeHtml(name)}」？<br>头像文件会一起删掉，主页资料也会清空。`, '删除'))) return;
    const c = ctx();
    const pu = c.powerUserSettings;
    try {
        const response = await fetch('/api/avatars/delete', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ avatar: id }),
        });
        // 404 说明文件本来就不在，继续清数据，不然会留下幽灵条目
        if (!response.ok && response.status !== 404) throw new Error('删除失败');

        delete pu.personas[id];
        if (pu.persona_descriptions) delete pu.persona_descriptions[id];

        // 默认人设 / 当前会话锁定的就是它 → 一起清掉，否则会指向一个不存在的 id
        if (pu.default_persona === id) {
            pu.default_persona = null;
            toast('warning', '默认人设已删除，请重新指定一个');
        }
        if (c.chatMetadata?.persona === id) {
            delete c.chatMetadata.persona;
            try {
                c.saveMetadata?.();
            } catch { /* 保存失败不影响删除 */ }
        }

        // 原生列表的 DOM 节点也要拿掉，否则原生面板里还会显示这条
        document.querySelector(`#user_avatar_block .avatar-container[data-avatar-id="${CSS.escape(id)}"]`)?.remove();

        try {
            c.eventSource?.emit?.(c.eventTypes.PERSONA_DELETED, { avatarId: id, name });
        } catch { /* 事件没人听也无所谓 */ }

        forgetPersona(id);
        if (ui.profileId === id) {
            ui.profileId = '';
            setView('list');
        }
        save();
        renderList();
        toast('success', '已删除');
    } catch (error) {
        console.warn('[XHS] 删除失败', error);
        toast('error', '删除失败，请用原生面板');
    }
}

/** 只导出这一个用户设定，格式和酒馆原生「备份」一致，可以直接用原生「恢复」导入 */
function exportPersona(id) {
    closeSheet('menu');
    const c = ctx();
    const pu = c.powerUserSettings;
    const name = String(pu.personas?.[id] || 'persona');
    const payload = {
        personas: { [id]: pu.personas?.[id] ?? '' },
        persona_descriptions: { [id]: pu.persona_descriptions?.[id] ?? {} },
    };
    if (pu.default_persona === id) payload.default_persona = id;
    try {
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `persona_${name.replace(/[\\/:*?"<>|]/g, '_')}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('success', '已导出');
    } catch (error) {
        console.warn('[XHS] 导出失败', error);
        toast('error', '导出失败');
    }
}

function connectCharacter(id) {
    closeSheet('menu');
    const c = ctx();
    const index = c.characterId;
    const character = index !== undefined && index !== null ? (c.characters || [])[index] : null;
    if (!character) {
        toast('warning', '当前没有打开的角色');
        return;
    }
    if (!c.powerUserSettings.persona_descriptions) c.powerUserSettings.persona_descriptions = {};
    const desc = c.powerUserSettings.persona_descriptions[id]
        || (c.powerUserSettings.persona_descriptions[id] = {});
    // connections 是数组（[{type,id}]），不是对象
    if (!Array.isArray(desc.connections)) desc.connections = [];
    if (!desc.connections.some(item => item.type === 'character' && item.id === character.avatar)) {
        desc.connections.push({ type: 'character', id: character.avatar });
    }
    save();
    renderList();
    toast('success', `已连接到 ${character.name}`);
}

function moveToFolder(id, folderId) {
    const s = store();
    if (folderId) s.assign[id] = folderId;
    else delete s.assign[id];
    save();
    closeSheet('folder-pick');
    renderList();
}

function toggleFollow(id) {
    const s = store();
    if (s.following[id]) delete s.following[id];
    else s.following[id] = Date.now();
    save();
    renderList();
}

async function createFolder() {
    closeSheet('folder-manage');
    const name = await askText('新建文件夹', '', { maxlength: 20, placeholder: '例如：古风' });
    if (!name) return;
    const s = store();
    s.folders.push({ id: uid('f'), name, order: s.folders.length });
    save();
    renderList();
}

async function renameFolder(folderId) {
    const s = store();
    const folder = s.folders.find(item => item.id === folderId);
    if (!folder) return;
    closeSheet('folder-manage');
    const name = await askText('重命名文件夹', folder.name, { maxlength: 20 });
    if (!name) return;
    folder.name = name;
    save();
    renderList();
}

function deleteFolder(folderId) {
    const s = store();
    s.folders = s.folders.filter(item => item.id !== folderId);
    for (const [id, value] of Object.entries(s.assign)) {
        if (value === folderId) delete s.assign[id];
    }
    if (s.peopleFolder === folderId) s.peopleFolder = 'none';
    save();
    renderList();
    closeSheet('folder-manage');
}

/** 新建用户：用原生那个 name 弹窗（#create_dummy_persona）。同一 id 可能有多份，全点一遍 */
function createPersona() {
    if (clickAllById('create_dummy_persona')) return;
    try {
        ctx().executeSlashCommandsWithOptions?.('/persona-set mode=create');
    } catch {
        toast('warning', '请用原生用户设定面板新建');
    }
}

/** 笔：进「用户设定管理」编辑页（自绘布局 + 原生右列整块复用） */
let editorOpening = false;

async function openNativeEditor(id) {
    // 连点：第一次还在等 getUserAvatars，第二次直接忽略（否则会重绘一次编辑页）
    if (editorOpening) return;
    editorOpening = true;
    try {
        const target = String(id || currentPersonaId() || ui.profileId || '');
        ui.editorId = target;
        // 原生右列显示的是「当前选中的人设」，点列表里那一条才行；
        // 列表没渲染时点不到，所以先让原生把用户列表画出来，再按 id 选中
        const select = async () => {
            await getUserAvatars(true, '');
            const node = document.querySelector(`#user_avatar_block .avatar-container[data-avatar-id="${CSS.escape(target)}"]`);
            if (node) {
                node.click();
                return true;
            }
            return false;
        };
        let ok = false;
        try {
            ok = await select();
        } catch (error) {
            console.warn('[XHS] 选中用户失败', error);
        }
        if (!ok && target) {
            // 列表里还是没有这个人（比如分页没翻到），直接走原生 setUserAvatar
            try {
                await setUserAvatar(target, { navigateToCurrent: false });
                ok = true;
            } catch (error) {
                console.warn('[XHS] setUserAvatar 失败', error);
            }
        }
        setView('editor');
        renderEditorPage();
    } finally {
        editorOpening = false;
    }
}

/** 原生右列里已经带着改名 / 换图 / 复制 / 删除 / 描述 / 位置 / 链接 / 全局设置的全部逻辑，
 *  这里整块搬进来重排，不重写任何一条。 */
let editorHost = null;

function renderEditorPage() {
    const view = viewNode('editor');
    if (!view) return;
    // 重建 innerHTML 会把挂在容器里的原生右列一起删掉（真实节点，删了就找不回来，
    // 之后每次进编辑都是白屏）——所以先把它还回原位，重建完再搬进来
    unmountNativeEditor();
    const name = nameOf(ui.editorId || currentPersonaId());
    view.innerHTML = `
        <header class="xhs-p-head">
            <button class="xhs-p-icon" data-act="close" title="关闭"><i class="fa-solid fa-xmark"></i></button>
            <strong class="xhs-p-title">用户设定管理</strong>
            <span class="xhs-p-head-pad"></span>
        </header>
        <div class="xhs-p-editor-bar">
            <strong>用户设定编辑</strong>
            <span class="xhs-p-editor-tools">
                <button data-act="native-stats">使用统计</button>
                <button data-act="native-backup">备份</button>
                <button data-act="native-restore">恢复</button>
            </span>
        </div>
        <button class="xhs-p-editor-back" data-act="editor-back"><i class="fa-solid fa-chevron-left"></i>返回列表</button>
        <div class="xhs-p-editor-body" data-role="editor-body">
            <div class="xhs-p-curpersona"><span>当前人设</span><b>${escapeHtml(name)}</b></div>
            <div class="xhs-p-native-slot" data-role="native-slot"></div>
        </div>`;
    mountNativeEditor();
}

function mountNativeEditor() {
    const slot = shell?.querySelector('[data-role="native-slot"]');
    const column = document.querySelector('.persona_management_right_column');
    if (!slot || !column) return;
    if (!editorHost) editorHost = { parent: column.parentElement, next: column.nextSibling };
    if (column.parentElement !== slot) slot.appendChild(column);
}

function unmountNativeEditor() {
    const column = document.querySelector('.persona_management_right_column');
    if (!column || !editorHost?.parent) {
        editorHost = null;
        return;
    }
    const { parent, next } = editorHost;
    if (next && next.parentElement === parent) parent.insertBefore(column, next);
    else parent.appendChild(column);
    editorHost = null;
}

// ---------------------------------------------------------------- 事件

async function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const actNode = target.closest('[data-act]');
    const act = actNode?.dataset.act || '';

    if (act === 'close-sheet') {
        closeSheet();
        return;
    }

    switch (act) {
        case 'close': {
            if (peopleSelectMode) {
                resetPeopleSelection();
                renderList();
                return;
            }
            closePeople();
            return;
        }
        // ---------- 角色列表 ----------
        case 'char-more': openCharMore(); return;
        case 'char-menu': openCharMenu(actNode.dataset.cid); return;
        case 'group-menu': openGroupMenu(actNode.dataset.gid); return;
        case 'g-chat': {
            closeSheet('menu');
            closePeople();
            const gid = String(actNode.dataset.gid);
            // 原生「点群组行」就是这个函数：会选中群组并打开它的对话
            try {
                // 群聊存档被删空时 chat_id 是空的，原生 openGroupById 会拿空 id 去存盘：
                // 服务端 400 返回纯文本，ST 的 saveGroupChat 又对它调 .json() → 整条链路 reject，
                // 表现就是「聊天进去了但弹进入群聊失败，而且退出再进还是空的」。
                // 这种状态先走原生「新建群聊」：它分配新 id、写进 chats、editGroup 落盘，再打开聊天。
                const group = (ctx().groups || []).find(item => String(item.id) === gid);
                if (group && !String(group.chat_id || '')) {
                    if (!Array.isArray(group.chats)) group.chats = [];
                    await createNewGroupChat(gid);
                }
                // 统一由 openGroupById 选中群组并加载对话（它会设置 selected_group）。
                // 刚补过 chat_id 的群这里会再加载一次刚建好的存档，开场白不会重复生成——它已经是文件里的消息了。
                await openGroupById(gid);
            } catch (error) {
                console.warn('[XHS] 进入群聊失败', error);
                toast('error', '进入群聊失败');
            }
            return;
        }
        case 'g-edit': {
            closeSheet('menu');
            try {
                openGroupEditor(actNode.dataset.gid);
            } catch (error) {
                console.warn('[XHS] 打开群组编辑失败', error);
                toast('error', '进入编辑失败');
            }
            return;
        }
        case 'group-editor-back': closeNativePanel(); return;
        case 'g-rename': void renameGroup(actNode.dataset.gid); return;
        case 'g-delete': void deleteGroup(actNode.dataset.gid); return;
        // 新建角色 = 原生「Create New Character」（#create_dummy_persona 是 persona 的，别点错）
        case 'char-new': void openNativeCreate().then(ok => { if (!ok) toast('warning', '找不到原生新建角色按钮'); }); return;
        case 'group-new': openGroupCreate(); return;
        case 'char-sort': openCharSort(); return;
        case 'pick-char-sort': {
            store().charSort = actNode.dataset.sort || 'time-desc';
            save();
            ui.shown = PAGE_SIZE;
            renderCharacters();
            closeSheet('menu');
            return;
        }
        case 'char-fav': {
            if (toggleCharacterFav(actNode.dataset.cid)) {
                save();
                renderCharacters();
            }
            return;
        }
        // 复用原生标签管理：原生把入口挂在 .tags_view 上（document 代理，元素隐藏也能触发）
        case 'tag-manage': closeSheet(); document.querySelector('.tags_view')?.click(); return;
        case 'char-tag-pick': openCharTagPick(); return;
        case 'pick-ctag': {
            store().charTag = actNode.dataset.ctag || 'all';
            save();
            ui.shown = PAGE_SIZE;
            renderCharacters();
            closeSheet('menu');
            return;
        }
        case 'c-edit': {
            closeSheet('menu');
            void openNativeCharEditor(actNode.dataset.cid);
            return;
        }
        case 'c-tags': openTagPick(actNode.dataset.cid); return;
        case 'tag-toggle': toggleCharacterTag(actNode.dataset.cid, actNode.dataset.tag, actNode); return;
        case 'tag-manage': openNativeTagManager(actNode.closest('.xhs-p-sheet')?.dataset.cid || ''); return;
        case 'c-rename': void renameCharacter(actNode.dataset.cid); return;
        case 'c-copy': void duplicateCharacter(actNode.dataset.cid); return;
        case 'c-export': void exportCharacter(actNode.dataset.cid); return;
        case 'c-world': openWorldSheet(actNode.dataset.cid); return;
        case 'c-switch': {
            closeSheet('menu');
            void openLatestChat(actNode.dataset.cid);
            return;
        }
        case 'c-delete': void deleteCharacter(actNode.dataset.cid); return;
        case 'world-set': void applyPrimaryWorld(actNode.dataset.cid, actNode.dataset.world || ''); return;
        case 'world-save': void saveWorldSheet(); return;
        // ---------- 角色主页 ----------
        case 'char-profile-back': {
            ui.profileKind = 'user';
            setView('characters');
            renderCharacters();
            return;
        }
        case 'char-profile-edit': {
            closeSheet();
            openCharProfileEdit();
            return;
        }
        case 'char-profile-fav': {
            if (toggleCharacterFav(ui.profileId)) renderCharProfile();
            return;
        }
        case 'char-profile-dm': void openLatestChat(ui.profileId); return;
        case 'char-note-new': openCharNote(''); return;
        case 'char-note-save': saveCharNote(); return;
        case 'char-note-del': deleteCharNote(); return;
        case 'char-note-img': {
            syncNoteDraft();
            const data = await pickImage();
            if (!data || !ui.noteDraft) return;
            ui.noteDraft.img = data;
            renderCharNoteSheet();
            return;
        }
        case 'char-note-img-clear': {
            syncNoteDraft();
            if (!ui.noteDraft) return;
            ui.noteDraft.img = '';
            renderCharNoteSheet();
            return;
        }
        case 'char-note-search': {
            ui.charNoteSearch = !ui.charNoteSearch;
            if (!ui.charNoteSearch) ui.charNoteQuery = '';
            renderCharProfile();
            if (ui.charNoteSearch) viewNode('profile')?.querySelector('[data-role="char-note-search"]')?.focus();
            return;
        }
        case 'char-profile-native-edit': {
            void openNativeCharEditor(ui.profileId);
            return;
        }
        case 'native-groups': {
            closeSheet();
            closePeople();
            // 群组直接交回原生：走侧栏那条已验证的「角色设定管理」入口
            toast('info', '群组在「角色设定管理」里');
            return;
        }
        case 'native-import-char': closeSheet(); document.getElementById('character_import_button')?.click(); return;
        case 'native-export-all': closeSheet(); document.querySelector('#export_button, [data-i18n="Export"]')?.click(); return;
        case 'native-char-manage': closeSheet(); document.getElementById('rm_button_characters')?.click(); return;
        case 'native-char-settings': closeSheet(); document.getElementById('char_management_button')?.click(); return;
        case 'more': openMore(); return;
        case 'people-select': {
            closeSheet('menu');
            peopleSelectMode = true;
            peopleSelected.clear();
            ui.shown = PAGE_SIZE;
            renderList();
            return;
        }
        case 'people-select-all': selectAllPeople(); return;
        case 'people-select-cancel': {
            resetPeopleSelection();
            renderList();
            return;
        }
        case 'people-select-move': openPeopleMovePicker(); return;
        case 'people-move-to': {
            const folder = actNode.dataset.folder || '';
            const s = store();
            for (const id of peopleSelected) {
                if (folder) s.assign[id] = folder;
                else delete s.assign[id];
            }
            save();
            closeSheet();
            resetPeopleSelection();
            ui.shown = PAGE_SIZE;
            ui.keepOrder = false;
            renderList();
            return;
        }
        case 'native-stats': closeSheet(); document.querySelector('.user_stats_button')?.click(); return;
        case 'native-backup': closeSheet(); document.getElementById('personas_backup')?.click(); return;
        case 'native-restore': closeSheet(); document.getElementById('personas_restore')?.click(); return;
        case 'new-user': createPersona(); return;
        case 'sort': openSort(); return;
        case 'pick-sort': {
            store().peopleSort = actNode.dataset.sort || 'time-desc';
            save();
            ui.shown = PAGE_SIZE;
            ui.keepOrder = false;
            renderList();
            closeSheet('menu');
            return;
        }
        case 'new-folder': void createFolder(); return;
        case 'folder-manage': openFolderManage(); return;
        case 'pick-folder': {
            store().peopleFolder = actNode.dataset.folder || 'none';
            save();
            ui.shown = PAGE_SIZE;
            ui.keepOrder = false;
            renderList();
            closeSheet('folder-manage');
            return;
        }
        case 'folder-rename': void renameFolder(actNode.dataset.folder); return;
        case 'folder-delete': deleteFolder(actNode.dataset.folder); return;
        case 'follow': toggleFollow(actNode.dataset.id); return;
        case 'menu': openMenu(actNode.dataset.id); return;
        case 'm-edit': closeSheet('menu'); openNativeEditor(actNode.dataset.id); return;
        case 'm-select': selectPersona(actNode.dataset.id); return;
        case 'm-rename': void renamePersona(actNode.dataset.id); return;
        case 'm-copy': void duplicatePersona(actNode.dataset.id); return;
        case 'm-export': exportPersona(actNode.dataset.id); return;
        case 'm-move': openFolderPick(actNode.dataset.id); return;
        case 'm-delete': void deletePersona(actNode.dataset.id); return;
        case 'm-connect': connectCharacter(actNode.dataset.id); return;
        case 'move-to': moveToFolder(actNode.dataset.id, actNode.dataset.folder || ''); return;
        case 'back-list': setView('list'); renderList(); return;
        case 'edit-profile': ui.profileKind = 'user'; setView('edit'); renderEdit(); return;
        // 笔 = 进「用户设定管理」编辑页
        case 'open-native-editor': openNativeEditor(ui.profileId); return;
        case 'editor-back': setView('list'); renderList(); return;
        case 'edit-cancel': setView('profile'); if (ui.profileKind === 'character') renderCharProfile(); else renderProfile(); return;
        case 'edit-save': saveEdit(); return;
        case 'edit-bg': {
            const data = await pickImage();
            if (!data) return;
            await idbSet(`bg:${ui.profileId}`, data);
            const hero = shell.querySelector('.xhs-p-hero');
            if (hero) {
                hero.style.backgroundImage = `url("${data}")`;
                hero.classList.add('has-bg');
            }
            return;
        }
        case 'edit-bg-clear': {
            await idbDel(`bg:${ui.profileId}`);
            const hero = shell.querySelector('.xhs-p-hero');
            if (hero) {
                hero.style.backgroundImage = '';
                hero.classList.remove('has-bg');
            }
            return;
        }
        case 'add-comment': openCommentEditor(''); return;
        case 'edit-comment': openCommentEditor(actNode.dataset.cid); return;
        case 'comment-save': saveComment(); return;
        case 'comment-del': void deleteComment(); return;
        case 'comment-img': {
            readCommentDraft();
            const data = await pickImage();
            if (!data || !commentDraft) return;
            commentDraft.image = data;
            renderCommentSheet();
            return;
        }
        case 'comment-img-clear': {
            readCommentDraft();
            if (!commentDraft) return;
            commentDraft.image = '';
            renderCommentSheet();
            return;
        }
        default: break;
    }

    const ctab = target.closest('.xhs-p-tab[data-ctab]');
    if (ctab) {
        store().charTab = ctab.dataset.ctab;
        save();
        ui.shown = PAGE_SIZE;
        renderCharacters();
        return;
    }

    const ctag = target.closest('.xhs-p-chip[data-ctag]');
    if (ctag) {
        store().charTag = ctag.dataset.ctag;
        save();
        ui.shown = PAGE_SIZE;
        renderCharacters();
        return;
    }

    const crow = target.closest('.xhs-p-row[data-cid]');
    if (crow) {
        closeSheet('menu');
        void openCharProfile(crow.dataset.cid);
        return;
    }

    const card = target.closest('.xhs-card[data-note]');
    if (card && ui.profileKind === 'character') {
        openCharNote(card.dataset.note);
        return;
    }

    const grow = target.closest('.xhs-p-row[data-gid]');
    if (grow) {
        openGroupMenu(grow.dataset.gid);
        return;
    }

    const tab = target.closest('.xhs-p-tab');
    if (tab) {
        if (tab.closest('.xhs-p-tabs.is-profile')) {
            ui.tab = tab.dataset.tab;
            renderTabBody();
        } else if (tab.dataset.tab) {
            store().peopleTab = tab.dataset.tab;
            save();
            ui.shown = PAGE_SIZE;
            ui.keepOrder = false;
            renderList();
        }
        return;
    }

    const chip = target.closest('.xhs-p-chip[data-folder]');
    if (chip) {
        store().peopleFolder = chip.dataset.folder;
        save();
        ui.shown = PAGE_SIZE;
        ui.keepOrder = false;
        renderList();
        return;
    }

    if (peopleSelectMode) {
        const selRow = target.closest('#xhs-people .xhs-p-row[data-id]');
        if (selRow) {
            togglePeopleSelection(selRow.dataset.id);
            return;
        }
    }

    const row = target.closest('.xhs-p-row');
    if (row && row.dataset.id) openProfile(row.dataset.id);
}

function onInput(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches('[data-role="search"]')) {
        ui.query = String(target.value || '');
        ui.shown = PAGE_SIZE;
        ui.keepOrder = false;
        renderList();
    }
    if (target.matches('[data-role="char-search"]')) {
        ui.charQuery = String(target.value || '');
        ui.shown = PAGE_SIZE;
        renderCharacterRows();   // 只换行，输入框和键盘都保持
        return;
    }
    if (target.matches('[data-role="char-note-search"]')) {
        ui.charNoteQuery = String(target.value || '');
        renderCharProfile();
        const input = viewNode('profile')?.querySelector('[data-role="char-note-search"]');
        if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }
    }
}

function onChange(event) {
    const target = event.target;
    if (!(target instanceof Element) || !worldDraft) return;
    if (target.name === 'world-primary') {
        worldDraft.primary = target.value;
    } else if (target.name === 'world-extra') {
        if (target.checked) worldDraft.extras.add(target.value);
        else worldDraft.extras.delete(target.value);
    }
}

// ---------------------------------------------------------------- 角色列表

// 群组不做自绘主页：列表里给 tab，进去只用原生编辑页
const CHAR_TABS = [
    ['recommend', '推荐'],
    ['following', '关注'],
    ['groups', '群组'],
];

function charactersOf() {
    const c = ctx();
    return Array.isArray(c.characters) ? c.characters : [];
}

function nativeTags() {
    const c = ctx();
    return Array.isArray(c.tags) ? c.tags : [];
}

function tagMapOf() {
    const c = ctx();
    return c.tagMap && typeof c.tagMap === 'object' ? c.tagMap : {};
}

/** 角色的「最近对话 / 对话数」映射：/api/chats/recent 拉一次，缓存 60 秒 */
let charStats = { at: 0, map: {} };

async function ensureCharStats(force = false) {
    if (!force && Date.now() - charStats.at < 60000) return charStats.map;
    try {
        const c = ctx();
        const response = await fetch('/api/chats/recent', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ max: 300, pinned: [] }),
            cache: 'no-cache',
        });
        if (!response.ok) throw new Error('chats/recent failed');
        const list = await response.json();
        const map = {};
        for (const item of Array.isArray(list) ? list : []) {
            const avatar = String(item.avatar || '');
            if (!avatar) continue;
            const when = typeof item.last_mes === 'number'
                ? item.last_mes
                : (Date.parse(String(item.last_mes || '')) || 0);
            const slot = map[avatar] || (map[avatar] = { count: 0, last: 0 });
            slot.count += 1;
            if (when > slot.last) slot.last = when;
        }
        charStats = { at: Date.now(), map };
    } catch {
        charStats = { at: Date.now(), map: charStats.map || {} };
    }
    return charStats.map;
}

function timeText(stamp) {
    if (!stamp) return '';
    const diff = Date.now() - stamp;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
    if (diff < 86400000 * 7) return `${Math.floor(diff / 86400000)} 天前`;
    const date = new Date(stamp);
    const pad = value => String(value).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function characterRows() {
    const tags = nativeTags();
    const map = tagMapOf();
    return charactersOf().map((character, index) => {
        const rawIds = Array.isArray(map[character.avatar]) ? map[character.avatar] : [];
        const tagIds = rawIds.map(String);
        const names = tagIds
            .map(id => tags.find(tag => String(tag.id) === id)?.name)
            .filter(Boolean);
        const stat = charStats.map[character.avatar] || { count: 0, last: 0 };
        return {
            id: character.avatar,
            index,
            name: String(character.name || '未命名'),
            tags: names,
            tagIds,
            fav: Boolean(character.fav),
            count: stat.count,
            last: stat.last,
        };
    });
}

function groupRows() {
    const c = ctx();
    const groups = Array.isArray(c.groups) ? c.groups : [];
    return groups.map(group => ({
        id: String(group.id),
        name: String(group.name || '未命名群组'),
        members: Array.isArray(group.members) ? group.members.length : 0,
        chatId: String(group.chat_id || ''),
        raw: group,
    }));
}

function sortRows(rows, mode) {
    const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN');
    return rows.sort((a, b) => {
        switch (mode) {
            case 'name-asc': return byName(a, b);
            case 'name-desc': return byName(b, a);
            case 'time-asc': return ((a.last || 0) - (b.last || 0)) || byName(a, b);
            default: return ((b.last || 0) - (a.last || 0)) || byName(a, b);
        }
    });
}

function visibleCharacters() {
    const s = store();
    let rows = characterRows();
    if (s.charTab === 'following') {
        rows = rows.filter(row => row.fav);
    } else if (s.charTag === 'none') {
        rows = rows.filter(row => !row.tagIds.length);
    } else if (s.charTag !== 'all') {
        rows = rows.filter(row => row.tagIds.includes(s.charTag));
    }
    const query = ui.charQuery.trim().toLowerCase();
    if (query) {
        rows = rows.filter(row => row.name.toLowerCase().includes(query)
            || row.tags.some(tag => tag.toLowerCase().includes(query)));
    }
    return sortRows(rows, s.charSort);
}

function visibleGroups() {
    const query = ui.charQuery.trim().toLowerCase();
    const rows = groupRows().filter(row => !query || row.name.toLowerCase().includes(query));
    return sortRows(rows, store().charSort);
}

/** 当前标签筛选的显示名（计数那行用） */
function charTagName() {
    const id = store().charTag;
    if (id === 'all') return '全部';
    if (id === 'none') return '无标签';
    return nativeTags().find(tag => String(tag.id) === id)?.name || '标签';
}

function renderCharChips() {
    const s = store();
    if (s.charTab !== 'recommend') return '';
    const tags = nativeTags();
    const chips = [
        `<button class="xhs-p-chip is-add" data-act="tag-manage">⚙ 设置标签</button>`,
        `<button class="xhs-p-chip ${s.charTag === 'all' ? 'is-active' : ''}" data-ctag="all">全部</button>`,
        `<button class="xhs-p-chip ${s.charTag === 'none' ? 'is-active' : ''}" data-ctag="none">无标签</button>`,
        ...tags.map(tag => `<button class="xhs-p-chip ${s.charTag === String(tag.id) ? 'is-active' : ''}"
            data-ctag="${escapeHtml(String(tag.id))}">${escapeHtml(tag.name)}</button>`),
    ];
    return `<div class="xhs-p-chiprow">
        <div class="xhs-p-chips">${chips.join('')}</div>
        <button class="xhs-p-chip is-more" data-act="char-tag-pick" title="选择标签"><i class="fa-solid fa-angle-down"></i></button>
    </div>`;
}

/** ▾：标签太多时不用横向滑，直接列出来选 */
function openCharTagPick() {
    const s = store();
    const tags = nativeTags();
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>标签</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item ${s.charTag === 'all' ? 'is-active' : ''}" data-act="pick-ctag" data-ctag="all">全部</button>
            <button class="xhs-p-menu-item ${s.charTag === 'none' ? 'is-active' : ''}" data-act="pick-ctag" data-ctag="none">无标签</button>
            ${tags.map(tag => `<button class="xhs-p-menu-item ${s.charTag === String(tag.id) ? 'is-active' : ''}"
                data-act="pick-ctag" data-ctag="${escapeHtml(String(tag.id))}">${escapeHtml(tag.name)}</button>`).join('')}
            <button class="xhs-p-menu-item" data-act="tag-manage">⚙ 设置标签</button>
        </div>`);
}

function renderCharRow(row) {
    const sub = [...row.tags.slice(0, 2), row.last ? `最近对话 ${timeText(row.last)}` : '']
        .filter(Boolean).join(' · ') || '—';
    return `<div class="xhs-p-row" data-cid="${escapeHtml(row.id)}">
        <img class="xhs-p-avatar" src="/thumbnail?type=avatar&file=${encodeURIComponent(row.id)}" alt="" loading="lazy">
        <div class="xhs-p-main">
            <div class="xhs-p-name"><span class="xhs-p-name-text">${escapeHtml(row.name)}</span></div>
            <div class="xhs-p-sub">${escapeHtml(sub)}</div>
        </div>
        <button class="xhs-p-follow ${row.fav ? 'is-on' : ''}" data-act="char-fav" data-cid="${escapeHtml(row.id)}">${row.fav ? '已关注' : '关注'}</button>
        <button class="xhs-p-more" data-act="char-menu" data-cid="${escapeHtml(row.id)}" title="更多"><i class="fa-solid fa-ellipsis"></i></button>
    </div>`;
}

function renderCharacterRows() {
    // 只更新行和计数，不重建整个视图：搜索框不会被销毁，键盘也就不会收起来
    const view = viewNode('characters');
    if (!view) return;
    const s = store();
    const rows = visibleCharacters();
    const shown = rows.slice(0, ui.shown);
    const box = view.querySelector('[data-role="char-rows"]');
    if (box) {
        const body = shown.map(renderCharRow).join('');
        box.innerHTML = body
            || `<div class="xhs-p-empty"><i class="fa-regular fa-user"></i><p>${s.charTab === 'following' ? '还没有关注过角色~' : '没有找到角色~'}</p></div>`;
    }
    const label = view.querySelector('.xhs-p-meta span');
    if (label) {
        label.textContent = s.charTab === 'following'
            ? `我的关注（${rows.length}）`
            : `${charTagName()}（${rows.length}）`;
    }
}

function renderGroupRow(row) {
    return `<div class="xhs-p-row" data-gid="${escapeHtml(row.id)}">
        <span class="xhs-p-avatar is-group"><i class="fa-solid fa-users"></i></span>
        <div class="xhs-p-main">
            <div class="xhs-p-name"><span class="xhs-p-name-text">${escapeHtml(row.name)}</span></div>
            <div class="xhs-p-sub">${row.members} 个成员</div>
        </div>
        <button class="xhs-p-more" data-act="group-menu" data-gid="${escapeHtml(row.id)}" title="更多"><i class="fa-solid fa-ellipsis"></i></button>
    </div>`;
}

function renderCharacters() {
    const view = viewNode('characters');
    if (!view) return;
    const s = store();
    const isGroupTab = s.charTab === 'groups';
    const rows = isGroupTab ? visibleGroups() : visibleCharacters();
    const shown = rows.slice(0, ui.shown);
    const body = shown.map(isGroupTab ? renderGroupRow : renderCharRow).join('');

    view.innerHTML = `
        <header class="xhs-p-head">
            <button class="xhs-p-icon" data-act="close" title="返回"><i class="fa-solid fa-chevron-left"></i></button>
            <span class="xhs-p-head-pad"></span>
            <strong class="xhs-p-title">角色</strong>
            <button class="xhs-p-icon" data-act="char-more" title="更多"><i class="fa-solid fa-ellipsis"></i></button>
            <button class="xhs-p-icon" data-act="${isGroupTab ? 'group-new' : 'char-new'}" title="${isGroupTab ? '新建群组' : '新建角色'}"><i class="fa-solid fa-plus"></i></button>
        </header>
        <div class="xhs-p-tabs">
            ${CHAR_TABS.map(([key, label]) => `<button class="xhs-p-tab ${s.charTab === key ? 'is-active' : ''}" data-ctab="${key}">${label}</button>`).join('')}
        </div>
        <div class="xhs-p-search">
            <i class="fa-solid fa-magnifying-glass"></i>
            <input type="search" data-role="char-search" placeholder="搜索角色或标签" autocomplete="off" enterkeyhint="search">
        </div>
        ${renderCharChips()}
        <div class="xhs-p-meta">
            <span>${isGroupTab ? `群组（${rows.length}）` : (s.charTab === 'following' ? `我的关注（${rows.length}）` : `${charTagName()}（${rows.length}）`)}</span>
            <button class="xhs-p-sort" data-act="char-sort">${SORT_SHORT[s.charSort] || '新→旧'}<i class="fa-solid fa-arrow-down-wide-short"></i></button>
        </div>
        <div class="xhs-p-rows" data-role="char-rows">${body || `<div class="xhs-p-empty"><i class="fa-regular fa-user"></i><p>${
            isGroupTab ? '还没有群组~' : (s.charTab === 'following' ? '还没有关注过角色~' : '没有找到角色~')}</p></div>`}${
            rows.length > shown.length ? '<div class="xhs-p-more-hint">继续下滑加载更多</div>' : (body ? '<div class="xhs-p-more-hint is-end">已经到底了~</div>' : '')}</div>`;

    const input = view.querySelector('[data-role="char-search"]');
    if (input) input.value = ui.charQuery;
    // 从 ▾ 里选了标签后，把对应的 chip 滚到可见位置
    view.querySelector('.xhs-p-chip.is-active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

async function openCharacters() {
    if (!isMobile()) return;
    // 群组编辑页开着就收掉，避免置顶的原生面板挡在别的页面上
    if (document.body.classList.contains('xhs-group-editor')) closeNativePanel({ silent: true });
    const node = ensureShell();
    if (!node) return;
    syncViewport();
    watchNativePersonas();
    opened = true;
    document.body.classList.add('xhs-people-open');
    ui.view = 'characters';
    ui.shown = PAGE_SIZE;
    ui.charQuery = '';
    // 先切到角色面板、用手上的数据画一版：await 期间界面还停在上一页（用户列表），
    // 就是「点角色先跳到用户」那 0.5s 的来源
    setView('characters');
    renderCharacters();
    // 原生那边的收藏 / 改名是在保存时才落库，进列表前先拉一次，保证「关注」和原生星星一致
    await refreshCharacters();
    await ensureCharStats();
    // 这期间可能已经点进角色主页 / 关掉了列表，别再盖回去
    if (!opened || ui.view !== 'characters') return;
    renderCharacters();
}

// ---------------------------------------------------------------- 角色主页

async function charChats(id) {
    try {
        const c = ctx();
        const response = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: id, metadata: true }),
        });
        const list = await response.json();
        if (!Array.isArray(list)) return [];
        // last_mes 有两种形态：毫秒数和 ISO 日期字符串，直接 Number() 会把字符串算成 0，
        // 排序就失效了（结果「进入聊天」打开的是列表里第一条，不一定是新的）
        const stamp = value => {
            if (typeof value === 'number') return value;
            const parsed = Date.parse(String(value || ''));
            return Number.isNaN(parsed) ? 0 : parsed;
        };
        return list
            .filter(item => item && item.file_name)
            .sort((a, b) => stamp(b.last_mes) - stamp(a.last_mes));
    } catch {
        return [];
    }
}

/** 进聊天：直接打开「最近一次」对话（按 last_mes 排，和首页那张卡一致）。
 *  顺序上先切角色再查列表：切换本身就会进聊天页，用户马上有反馈；
 *  查到的「最新」如果和当前这条不一样再补一次 openCharacterChat。
 *  反过来（先 await 列表再切角色）要空等一次网络往返，看起来像「点了没反应」。 */
async function openLatestChat(id) {
    const c = ctx();
    const index = charIndex(id);
    if (index < 0) {
        toast('error', '找不到这个角色');
        return;
    }
    // 一按下去就同步收掉列表：切角色要等 clearChat/getChat，可能好几秒；
    // 而且从聊天里打开列表时模式一直是 chat，切角色不会触发「换页」那条清理，
    // 列表会一直盖在聊天页上，看起来就是「停在角色列表不动」。
    if (document.body.classList.contains('xhs-people-open')) closePeople();
    // 已经是当前角色就别再调 selectCharacterById：它对「点自己」的处理是打开编辑面板
    if (String(c.characterId ?? '') !== String(index)) {
        try {
            await c.selectCharacterById?.(index);
        } catch (error) {
            console.warn('[XHS] 切换角色失败', error);
        }
    }
    // 切完角色立刻收掉我们的列表：否则聊天页在底下已经开了，上面还盖着一层列表，
    // 得等 updateMode 的事件才关——中间那一下会变成「进了聊天但要手动退出列表」
    if (document.body.classList.contains('xhs-people-open')) closePeople();
    const chats = await charChats(id);
    if (!chats.length) {
        const button = document.querySelector('#option_start_new_chat, #newChatFromManageScreenButton');
        if (button) button.click();
        else toast('info', '已切换角色，请手动新建对话');
        return;
    }
    // 只去掉一层 .jsonl，别直接拿 file_name 去开
    const latest = String(chats[0].file_name || '').replace(/\.jsonl$/i, '');
    if (String(ctx().chatId || '') !== latest) c.openCharacterChat?.(latest);
}

/** 角色笔记：自己填的内容，存在 profiles[avatarId].notes */
function charNoteStore(id) {
    const s = store();
    if (!s.profiles[id]) {
        s.profiles[id] = {
            name: nameOfChar(id), bg: '', uid: '', ip: '',
            stats: { follow: 0, fans: 0, likes: 0 },
            sig: '', sex: '', age: '', comments: [], notes: [],
        };
    }
    const profile = s.profiles[id];
    if (!Array.isArray(profile.notes)) profile.notes = [];
    return profile.notes;
}

function charNotesOf(id) {
    const s = store();
    const profile = s.profiles[id];
    return profile && Array.isArray(profile.notes) ? profile.notes : [];
}

function openCharNote(noteId) {
    const note = noteId ? charNotesOf(ui.profileId).find(item => item.id === noteId) : null;
    ui.noteDraft = {
        id: note?.id || '',
        title: note?.title || '',
        text: note?.text || '',
        img: note?.img || '',
        likes: Number(note?.likes) || 0,
    };
    renderCharNoteSheet();
}

/** 编辑配图时会重绘弹层，先把已经打好的字收进 draft，别丢掉 */
function syncNoteDraft() {
    const draft = ui.noteDraft;
    const sheet = shell?.querySelector('.xhs-p-sheet[data-sheet="note-edit"]');
    if (!draft || !sheet) return;
    draft.title = String(sheet.querySelector('[data-role="n-title"]')?.value || '');
    draft.text = String(sheet.querySelector('[data-role="n-text"]')?.value || '');
    const likes = sheet.querySelector('[data-role="n-likes"]');
    if (likes) draft.likes = Math.max(0, Math.min(9999999, Number(likes.value) || 0));
}

function renderCharNoteSheet() {
    const draft = ui.noteDraft;
    if (!draft) return;
    openSheet('note-edit', `
        <header class="xhs-p-sheet-head">
            <strong>${draft.id ? '编辑笔记' : '写笔记'}</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-sheet-body">
            <label class="xhs-p-field"><span>标题</span>
                <input class="xhs-p-input" data-role="n-title" type="text" maxlength="40" value="${escapeHtml(draft.title)}" placeholder="起个标题" autocomplete="off"></label>
            <label class="xhs-p-field"><span>正文</span>
                <textarea class="xhs-p-input" data-role="n-text" rows="5" placeholder="写点什么">${escapeHtml(draft.text)}</textarea></label>
            <div class="xhs-p-field"><span>配图</span>
                <div class="xhs-p-imgrow">
                    ${draft.img
                        ? `<img class="xhs-p-imgpreview" src="${escapeHtml(draft.img)}" alt="">
                           <button class="xhs-p-btn" data-act="char-note-img-clear">移除配图</button>`
                        : '<button class="xhs-p-btn" data-act="char-note-img">添加配图</button>'}
                </div>
            </div>
            <label class="xhs-p-field"><span>爱心数</span>
                <input class="xhs-p-input" data-role="n-likes" type="number" min="0" max="9999999" step="1" value="${Number(draft.likes) || 0}"></label>
        </div>
        <footer class="xhs-p-sheet-foot">
            ${draft.id ? '<button class="xhs-p-btn is-danger" data-act="char-note-del">删除</button>' : ''}
            <button class="xhs-p-btn" data-act="close-sheet">取消</button>
            <button class="xhs-p-btn is-primary" data-act="char-note-save">保存</button>
        </footer>`);
}

function saveCharNote() {
    const draft = ui.noteDraft;
    if (!draft) return;
    syncNoteDraft();
    const title = String(draft.title || '').trim();
    const text = String(draft.text || '').trim();
    if (!title && !text && !draft.img) {
        toast('warning', '写点东西再保存');
        return;
    }
    const notes = charNoteStore(ui.profileId);
    const img = draft.img || '';
    const likes = Math.max(0, Math.min(9999999, Number(draft.likes) || 0));
    if (draft.id) {
        const note = notes.find(item => item.id === draft.id);
        if (note) {
            note.title = title;
            note.text = text;
            note.img = img;
            note.likes = likes;
        }
    } else {
        notes.unshift({ id: `note_${Date.now()}`, title, text, img, likes, at: Date.now() });
    }
    ui.noteDraft = null;
    save();
    closeSheet('note-edit');
    renderCharProfile();
    toast('success', '已保存');
}

function deleteCharNote() {
    const draft = ui.noteDraft;
    if (!draft?.id) return;
    const notes = charNoteStore(ui.profileId);
    const index = notes.findIndex(item => item.id === draft.id);
    if (index >= 0) notes.splice(index, 1);
    ui.noteDraft = null;
    save();
    closeSheet('note-edit');
    renderCharProfile();
    toast('success', '已删除');
}

function charProfileOf(id) {
    const s = store();
    const saved = s.profiles[id] || {};
    return {
        uid: saved.uid || '',
        ip: saved.ip || '',
        stats: saved.stats || { follow: 0, fans: 0, likes: 0 },
        sig: saved.sig || '',
        sex: saved.sex || '',
        age: saved.age || '',
        bg: saved.bg || '',
    };
}

/** 状态主页复用「编辑主页」的页面装饰：UID / 数据 / 签名 / 性别年龄 / 背景图；不返回 IP。 */
export async function getStatusProfile(id) {
    const saved = id ? charProfileOf(id) : null;
    const stats = saved?.stats || {};
    const value = key => {
        const number = Number(stats[key]);
        return Number.isFinite(number) && number >= 0 ? Math.round(number) : 0;
    };
    return {
        uid: saved?.uid || '',
        stats: { follow: value('follow'), fans: value('fans'), likes: value('likes') },
        sig: saved?.sig || '',
        sex: saved?.sex || '',
        age: saved?.age || '',
        bg: id ? await idbGet(`bg:${id}`) : '',
    };
}

async function openCharProfile(id) {
    if (!isMobile()) return;
    const node = ensureShell();
    if (!node) return;
    syncViewport();
    ui.profileKind = 'character';
    ui.profileId = id;
    opened = true;
    document.body.classList.add('xhs-people-open');
    setView('profile');
    renderCharProfile();
}

function renderCharProfile() {
    const view = viewNode('profile');
    if (!view) return;
    const id = ui.profileId;
    const character = charactersOf().find(item => item.avatar === id);
    if (!character) {
        setView('characters');
        renderCharacters();
        return;
    }
    const profile = charProfileOf(id);
    const fav = Boolean(character.fav);
    const query = ui.charNoteQuery.trim().toLowerCase();
    // 笔记 = 自己填的内容，不依赖真实对话文件（之前那种「笔记 = 对话」的接法太容易出事）
    const notes = charNotesOf(id).filter(note => {
        if (!query) return true;
        return `${note.title || ''}${note.text || ''}`.toLowerCase().includes(query);
    });
    const thumb = `/thumbnail?type=avatar&file=${encodeURIComponent(id)}`;

    // 卡片 markup 和首页完全一致（.xhs-card / .xhs-cover / .xhs-title / .xhs-meta）
    const cardOf = note => {
        const likes = Number(note.likes) || 0;
        // 有配图就用配图当封面；没有就按「文字笔记」排版，别再拿角色头像冒充笔记图
        const cover = note.img
            ? `<div class="xhs-cover"><img src="${escapeHtml(note.img)}" alt="" loading="lazy"></div>`
            : `<div class="xhs-cover is-text"><span class="xhs-cover-text">${escapeHtml(note.title || note.text || '无标题')}</span></div>`;
        return `<article class="xhs-card" data-note="${escapeHtml(note.id)}">
            ${cover}
            <div class="xhs-body">
                <button class="xhs-title"><span>${escapeHtml(note.title || '无标题')}</span></button>
                <div class="xhs-meta">
                    <img class="xhs-mini-avatar" src="${thumb}" alt="" loading="lazy">
                    <div class="xhs-who">
                        <span class="xhs-who-name">${escapeHtml(character.name)}</span>
                        <small class="xhs-who-time">${escapeHtml(timeText(note.at || 0))}</small>
                    </div>
                    <span class="xhs-p-note-like"><i class="fa-regular fa-heart"></i>${escapeHtml(formatCount(likes))}</span>
                </div>
            </div>
        </article>`;
    };
    const columns = [[], []];
    notes.forEach((note, index) => columns[index % 2].push(cardOf(note)));
    const feed = columns.some(column => column.length)
        ? `<div class="xhs-feed">${columns.map(column => `<div class="xhs-col">${column.join('')}</div>`).join('')}</div>`
        : `<div class="xhs-p-empty"><i class="fa-regular fa-file-lines"></i>
            <p>${query ? '没有找到笔记~' : '还没有写过笔记~'}</p>
            ${query ? '' : '<button class="xhs-p-btn is-primary" data-act="char-note-new">写一条</button>'}</div>`;

    view.innerHTML = `
        <div class="xhs-p-hero ${profile.bg ? 'has-bg' : ''}" ${profile.bg ? `style="background-image:url('${escapeHtml(profile.bg)}')"` : ''}>
            <div class="xhs-p-hero-head">
                <button class="xhs-p-icon is-light" data-act="char-profile-back" title="返回"><i class="fa-solid fa-chevron-left"></i></button>
                <span class="xhs-p-hero-actions">
                    <button class="xhs-p-edit-home" data-act="char-profile-edit">编辑主页</button>
                    <button class="xhs-p-icon is-light" data-act="char-profile-native-edit" title="角色设定"><i class="fa-solid fa-pen"></i></button>
                </span>
            </div>
            <div class="xhs-p-hero-main">
                <img class="xhs-p-avatar is-big" src="/thumbnail?type=avatar&file=${encodeURIComponent(id)}" alt="">
                <div class="xhs-p-hero-text">
                    <div class="xhs-p-hero-name">${escapeHtml(character.name)}</div>
                    ${profile.uid ? `<div class="xhs-p-hero-id">UID: ${escapeHtml(profile.uid)}</div>` : ''}
                    ${profile.ip ? `<div class="xhs-p-hero-id">IP: ${escapeHtml(profile.ip)}</div>` : ''}
                </div>
            </div>
            <div class="xhs-p-stats">
                ${STAT_LABELS.map(([key, label]) => `<span class="xhs-p-stat"><b>${escapeHtml(formatCount(profile.stats[key]))}</b>${label}</span>`).join('')}
            </div>
            ${profile.sig ? `<p class="xhs-p-sig">${escapeHtml(profile.sig)}</p>` : ''}
            ${profile.sex || profile.age ? `<div class="xhs-p-sex">${escapeHtml([profile.sex, profile.age ? `${profile.age}岁` : ''].filter(Boolean).join(' · '))}</div>` : ''}
            <div class="xhs-p-actions">
                <button class="xhs-p-btn ${fav ? 'is-on' : 'is-primary'}" data-act="char-profile-fav">${fav ? '已关注' : '关注'}</button>
                <button class="xhs-p-btn is-on" data-act="char-profile-dm">发私信</button>
            </div>
        </div>
        <div class="xhs-p-tabs is-single">
            <button class="xhs-p-tab is-active" data-tab="notes">笔记</button>
            <button class="xhs-p-tabsearch" data-act="char-note-search" title="搜索笔记"><i class="fa-solid fa-magnifying-glass"></i></button>
            <button class="xhs-p-tabsearch is-add" data-act="char-note-new" title="写笔记" style="right:52px"><i class="fa-solid fa-plus"></i></button>
        </div>
        ${ui.charNoteSearch ? `<div class="xhs-p-search">
            <i class="fa-solid fa-magnifying-glass"></i>
            <input type="search" data-role="char-note-search" placeholder="搜索笔记" autocomplete="off" enterkeyhint="search">
            <button class="xhs-p-search-cancel" data-act="char-note-search">取消</button>
        </div>` : ''}
        <div class="xhs-p-scroll">
            ${feed}
        </div>`;

    // 背景图存在 IndexedDB（和 user 主页同一套），渲染后再贴上去
    if (!profile.bg) {
        void idbGet(`bg:${id}`).then(data => {
            if (!data || ui.view !== 'profile' || ui.profileId !== id) return;
            const hero = view.querySelector('.xhs-p-hero');
            if (!hero) return;
            hero.style.backgroundImage = `url("${data}")`;
            hero.classList.add('has-bg');
        });
    }
}

/** 标签选择弹层里的一行：点一下即时写进 tag_map，不关弹层，可以连着点几个 */
function tagPickRows(id) {
    const tags = nativeTags();
    const map = tagMapOf();
    const assigned = (Array.isArray(map[id]) ? map[id] : []).map(String);
    if (!tags.length) {
        return '<div class="xhs-p-empty"><i class="fa-solid fa-tags"></i><p>还没有标签，点右上角去创建</p></div>';
    }
    return tags.map(tag => {
        const on = assigned.includes(String(tag.id));
        const color = tag.color || '#d9d9d9';
        return `<button class="xhs-p-tagrow ${on ? 'is-on' : ''}" data-act="tag-toggle"
            data-cid="${escapeHtml(id)}" data-tag="${escapeHtml(tag.id)}">
            <span class="xhs-p-tagdot" style="background:${escapeHtml(color)}"></span>
            <span class="xhs-p-tagname">${escapeHtml(tag.name)}</span>
            <i class="fa-solid fa-check xhs-p-tagcheck"></i>
        </button>`;
    }).join('');
}

function openTagPick(id) {
    const node = openSheet('tag-pick', `
        <header class="xhs-p-sheet-head">
            <strong>选择标签</strong>
            <span class="xhs-p-head-pad"></span>
            <button class="xhs-p-icon" data-act="tag-manage" title="管理标签"><i class="fa-solid fa-tags"></i></button>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-sheet-body">
            <div class="xhs-p-taglist" data-role="tag-list">${tagPickRows(id)}</div>
        </div>
        <footer class="xhs-p-sheet-foot">
            <button class="xhs-p-btn is-primary" data-act="close-sheet">完成</button>
        </footer>`);
    if (node) node.dataset.cid = id;
    return node;
}

function rerenderTagPick(id) {
    const list = shell?.querySelector('.xhs-p-sheet[data-sheet="tag-pick"] [data-role="tag-list"]');
    if (list) list.innerHTML = tagPickRows(id);
}

function toggleCharacterTag(id, tagId, node) {
    const tag = nativeTags().find(item => String(item.id) === String(tagId));
    if (!tag) return;
    const map = tagMapOf();
    const assigned = (Array.isArray(map[id]) ? map[id] : []).map(String);
    const on = assigned.includes(String(tagId));
    try {
        if (on) removeTagFromEntity(tag, id);
        else addTagsToEntity(tag, id);
    } catch (error) {
        console.warn('[XHS] 改标签失败', error);
        toast('error', '改标签失败，请用原生面板');
        return;
    }
    node?.classList.toggle('is-on', !on);
    // 只重画行，不整页重绘（搜索框焦点、滚动位置都不动）
    renderCharacterRows();
}

/** 右上角 🏷：弹原生「标签管理」（新建 / 改名 / 删除都在里面），关掉后把我们的列表刷新一遍 */
function openNativeTagManager(id) {
    const icon = document.querySelector('#rm_ch_create_block .tags_view') || document.querySelector('.tags_view');
    if (!icon) {
        toast('info', '找不到原生标签管理入口');
        return;
    }
    const snapshot = () => nativeTags().map(tag => String(tag.id)).join('|');
    const before = snapshot();
    icon.click();
    let waited = 0;
    const timer = setInterval(() => {
        waited += 400;
        const open = document.querySelector('dialog.popup[open], #dialogue_popup.visible');
        if (open) {
            if (waited > 30000) clearInterval(timer);
            return;
        }
        // 原生弹窗还没出现（<1.2s）就再等等，出现了再等它关
        if (waited < 1200) return;
        clearInterval(timer);
        if (!document.body.classList.contains('xhs-people-open')) return;
        if (snapshot() !== before) rerenderTagPick(id);
    }, 400);
}

function openCharMenu(id) {
    const row = characterRows().find(item => item.id === id);
    if (!row) return;
    const items = [
        ['c-edit', '进入编辑'],
        ['c-tags', '选择标签'],
        ['c-rename', '重命名'],
        ['c-copy', '复制'],
        ['c-export', '导出此设定'],
        ['c-world', '设置世界书'],
        ['c-switch', '进入聊天'],
        ['c-delete', '删除'],
    ];
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>${escapeHtml(row.name)}</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            ${items.map(([act, label]) => `<button class="xhs-p-menu-item ${act === 'c-delete' ? 'is-danger' : ''}"
                data-act="${act}" data-cid="${escapeHtml(id)}">${label}</button>`).join('')}
        </div>`);
}

/** 原生右面板临时挂到 body 上置顶显示（群组编辑/新建、角色新建都用它） */
let groupPanelHost = null;
// 挂载是分几次补的（0/400/1000/1800ms），关掉之后这些定时器不能再把面板挂回来
let panelEpoch = 0;
// 面板的「返回列表」该回到哪（角色编辑回角色列表、群组编辑回群组 tab）
let panelBack = null;

function mountNativePanel(title, panelSelector = '#rightNavHolder .drawer-content', { hideListIcon = true, back = null } = {}) {
    const epoch = ++panelEpoch;
    panelBack = back;
    closePeople();
    document.body.classList.toggle('xhs-panel-edit', hideListIcon);
    let bar = document.querySelector('.xhs-group-editor-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'xhs-group-editor-bar';
        bar.innerHTML = `<button class="xhs-group-editor-back" type="button">
                <i class="fa-solid fa-chevron-left"></i><span>返回列表</span></button>
            <strong></strong>
            <span class="xhs-group-editor-pad"></span>`;
        bar.querySelector('.xhs-group-editor-back')?.addEventListener('click', () => closeNativePanel());
        document.body.appendChild(bar);
    }
    const titleNode = bar.querySelector('strong');
    if (titleNode) titleNode.textContent = title || '群组';
    document.body.classList.add('xhs-group-editor');

    const mount = () => {
        if (epoch !== panelEpoch) return;
        const panel = document.body.querySelector(':scope > .drawer-content.is-xhs-top')
            || document.querySelector(panelSelector);
        if (!panel) return;
        if (!groupPanelHost && panel.parentElement !== document.body) {
            groupPanelHost = { parent: panel.parentElement, next: panel.nextSibling };
        }
        if (panel.parentElement !== document.body) document.body.appendChild(panel);
        panel.classList.add('is-xhs-top');
    };
    mount();
    setTimeout(mount, 400);
    setTimeout(mount, 1000);
    setTimeout(mount, 1800);
    return mount;
}

/** 进入编辑：原生“选中群组”和“进入该群组”绑死，这里破例先选中；首次调用可能被原生挡回，失败就重试 */
function openGroupEditor(gid) {
    const group = (ctx().groups || []).find(item => String(item.id) === String(gid));
    mountNativePanel(group?.name || '群组', '#rightNavHolder .drawer-content', {
        back: () => {
            store().charTab = 'groups';
            save();
            void openCharacters();
        },
    });
    const panelMenuType = () => document.getElementById('right-nav-panel')?.dataset.menuType;
    void (async () => {
        for (let i = 0; i < 4; i++) {
            if (panelMenuType() === 'group_edit') break;
            await openGroupById(String(gid));
            await wait(350);
        }
    })();
}

/** 开关：回退到原生角色管理（原生角色/群组列表，就在右面板里） */
function openNativeCharactersPanel() {
    mountNativePanel('角色管理', '#rightNavHolder .drawer-content', { hideListIcon: false });
    // 原生列表按钮：同 id 可能有多份，全点一遍
    clickAllById('rm_button_characters');
    setTimeout(() => clickAllById('rm_button_characters'), 300);
    // 面板藏着的时候原生不会真把角色行画出来，这里补一次
    [600, 1400].forEach(delay => setTimeout(() => {
        void printCharacters(true).catch(() => {});
    }, delay));
}

/** 开关：回退到原生用户（人设）管理面板 */
async function openNativePeoplePanel() {
    // 人设列表是面板打开时才渲染的，先让原生把人设列表画出来
    try {
        await getUserAvatars(true, '');
    } catch (error) {
        console.warn('[XHS] 渲染原生人设列表失败', error);
    }
    mountNativePanel('用户设定管理', '#PersonaManagement', { hideListIcon: false });
}

/** 新建群组：直接用原生新建群组面板，保存交给它自己的按钮 */
function openGroupCreate() {
    mountNativePanel('新建群组', '#rightNavHolder .drawer-content', {
        back: () => {
            store().charTab = 'groups';
            save();
            void openCharacters();
        },
    });
    clickAllById('rm_button_group_chats');
    setTimeout(() => clickAllById('rm_button_group_chats'), 300);
}

function closeNativePanel({ silent = false } = {}) {
    panelEpoch++;   // 让还没执行的挂载定时器失效
    const back = silent ? null : panelBack;
    panelBack = null;
    const panel = document.body.querySelector(':scope > .drawer-content.is-xhs-top');
    if (panel) {
        panel.classList.remove('is-xhs-top');
        panel.style.display = '';
        if (groupPanelHost?.parent) {
            if (groupPanelHost.next && groupPanelHost.next.parentElement === groupPanelHost.parent) {
                groupPanelHost.parent.insertBefore(panel, groupPanelHost.next);
            } else {
                groupPanelHost.parent.appendChild(panel);
            }
        }
    }
    groupPanelHost = null;
    document.body.classList.remove('xhs-group-editor');
    document.body.classList.remove('xhs-panel-edit');
    document.querySelector('.xhs-group-editor-bar')?.remove();
    if (typeof back === 'function') {
        try {
            back();
        } catch (error) {
            console.warn('[XHS] 返回列表失败', error);
        }
    }
}

/** 群组 ⋯：只给四项，编辑用原生面板 */
function openGroupMenu(id) {
    const row = groupRows().find(item => item.id === id);
    if (!row) return;
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>${escapeHtml(row.name)}</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item" data-act="g-chat" data-gid="${escapeHtml(id)}">进入聊天</button>
            <button class="xhs-p-menu-item" data-act="g-edit" data-gid="${escapeHtml(id)}">进入编辑</button>
            <button class="xhs-p-menu-item" data-act="g-rename" data-gid="${escapeHtml(id)}">重命名</button>
            <button class="xhs-p-menu-item is-danger" data-act="g-delete" data-gid="${escapeHtml(id)}">删除</button>
        </div>`);
}

async function renameGroup(id) {
    closeSheet('menu');
    const group = (ctx().groups || []).find(item => String(item.id) === String(id));
    if (!group) return;
    const next = await askText('重命名群组', String(group.name || ''), { maxlength: 60 });
    if (!next || next === group.name) return;
    try {
        const c = ctx();
        const response = await fetch('/api/groups/edit', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ ...group, name: next }),
        });
        if (!response.ok) throw new Error('rename group failed');
        group.name = next;
        save();
        renderCharacters();
        toast('success', '已重命名');
    } catch (error) {
        console.warn('[XHS] 群组重命名失败', error);
        toast('error', '重命名失败，请用原生面板');
    }
}

async function deleteGroup(id) {
    closeSheet('menu');
    const group = (ctx().groups || []).find(item => String(item.id) === String(id));
    if (!group) return;
    if (!(await confirmSheet(`确定删除群组「${escapeHtml(String(group.name || ''))}」？<br>群组里的聊天文件会一起删掉。`, '删除'))) return;
    try {
        const c = ctx();
        const response = await fetch('/api/groups/delete', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ id }),
        });
        if (!response.ok) throw new Error('delete group failed');
        const arr = Array.isArray(c.groups) ? c.groups : [];
        const index = arr.findIndex(item => String(item.id) === String(id));
        if (index >= 0) arr.splice(index, 1);
        renderCharacters();
        toast('success', '已删除');
    } catch (error) {
        console.warn('[XHS] 删除群组失败', error);
        toast('error', '删除失败，请用原生面板');
    }
}

/** 角色列表右上「⋯」：低频重功能一律转发原生 */
function openCharMore() {
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>更多</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-menu">
            <button class="xhs-p-menu-item" data-act="native-import-char">导入角色</button>
            <button class="xhs-p-menu-item" data-act="native-export-all">导出全部角色</button>
            <button class="xhs-p-menu-item" data-act="native-char-manage">角色管理（批量）</button>
            <button class="xhs-p-menu-item" data-act="native-char-settings">角色管理设置</button>
            <button class="xhs-p-menu-item" data-act="tag-manage">设置标签</button>
        </div>`);
}

/** 重新拉一次角色列表并原地替换（characters 是共享数组，splice 才能让原生也看到） */
async function refreshCharacters() {
    try {
        const c = ctx();
        const response = await fetch('/api/characters/all', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({}),
        });
        if (!response.ok) return;
        const list = await response.json();
        if (!Array.isArray(list)) return;
        const arr = charactersOf();
        arr.splice(0, arr.length, ...list);
    } catch (error) {
        console.warn('[XHS] 刷新角色失败', error);
    }
}

/** 关注 = 原生珍藏。写库的同时把原生编辑页那颗星也同步过来，避免两边不一致。
 *  返回被改的角色对象（成功）或 null（失败）——不要返回 fav 的布尔值，取消关注时它是 false，会被当成失败。
 *
 *  注意：fav 在卡里存了两份（v1 的 `fav` 和 v2 的 `data.extensions.fav`），酒馆读卡时以 v2 为准。
 *  `/edit-attribute` 只写 `fav` + `data.fav`，不碰 `data.extensions.fav`，所以用过之后
 *  每次读卡都会报 "Spec v2 data mismatch ... fav"，而且刷新后关注会退回去。
 *  改用 merge-attributes 把两份一起写。 */
function toggleCharacterFav(id) {
    const character = charactersOf().find(item => item.avatar === id);
    if (!character) return null;
    character.fav = !character.fav;
    void fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({
            avatar: character.avatar,
            fav: character.fav,
            data: { extensions: { fav: character.fav } },
        }),
    });
    const button = document.getElementById('favorite_button');
    if (button) {
        button.classList.toggle('fav_on', Boolean(character.fav));
        button.classList.toggle('fav_off', !character.fav);
    }
    return character;
}

function charIndex(id) {
    return charactersOf().findIndex(character => character.avatar === id);
}

function selectCharacter(id) {
    const index = charIndex(id);
    if (index < 0) return false;
    try {
        ctx().selectCharacterById?.(index);
        return true;
    } catch {
        return false;
    }
}

/** 原生角色面板里塞一个「返回列表」，点了回我们自己的角色列表 */
function injectCharBack() {
    const block = document.getElementById('rm_ch_create_block');
    if (!block || block.querySelector('.xhs-char-back')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xhs-char-back';
    button.innerHTML = '<i class="fa-solid fa-chevron-left"></i><span>返回列表</span>';
    button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        exitPeek();
        const holder = document.getElementById('rightNavHolder');
        const content = holder?.querySelector('.drawer-content');
        if (content?.classList.contains('openDrawer')) holder.querySelector('.drawer-toggle')?.click();
        void openCharacters();
    });
    block.prepend(button);
}

/** 页面里有些 id 是重复的（#rm_button_create / #right-nav-panel 都有两份），
 *  getElementById 往往拿到没绑事件的那份，所以按 id 把每一份都点一遍 */
function clickAllById(id) {
    const nodes = [...document.querySelectorAll(`#${CSS.escape(id)}`)];
    nodes.forEach(node => node.click());
    return nodes.length;
}

/** 新建角色：点开原生「Create New Character」（原来能用，别动）。
 *  万一某个环境里原生抽屉点不开（无头浏览器就是这样），才把面板挂到 body 上兜底。 */
async function openNativeCreate() {
    const drawer = document.getElementById('rightNavHolder');
    const content = drawer?.querySelector('.drawer-content');
    const isOpen = () => Boolean(content?.classList.contains('openDrawer'));

    if (content && !isOpen()) {
        drawer.querySelector('.drawer-toggle')?.click();
        await wait(320);
    }
    const count = clickAllById('rm_button_create');
    if (!count) return false;
    await wait(320);

    if (isOpen()) {
        // 真机一般走这条：原生抽屉自己展开，新建页就在里面
        closePeople();
        await wait(120);
        injectCharBack();
        watchCreateDone();
    } else {
        // 抽屉点不动：把原生面板挂到 body 上，页面内容还是原生的新建角色页
        mountNativePanel('新建角色', '#rightNavHolder .drawer-content', {
            back: () => { void openCharacters(); },
        });
        await wait(120);
        watchCreateDone();
    }
    return true;
}

/** 新建角色页收起（保存成功 / 取消）后，把原生抽屉或挂载面板收掉，回到我们自己的角色列表。
 *  不这么做的话：原生只是把表单 display:none，抽屉还开着、menuType 还停在 create，
 *  用户就会停在原生的「角色管理」列表上（看起来像主题失效了）。 */
function watchCreateDone() {
    const form = document.getElementById('rm_ch_create_block');
    if (!form || form.dataset.xhsCreateWatch) return;
    form.dataset.xhsCreateWatch = '1';
    let done = false;
    const finish = () => {
        if (done) return;
        done = true;
        formObserver.disconnect();
        drawerObserver?.disconnect();
        delete form.dataset.xhsCreateWatch;
        // 用原生自己的开关去关抽屉（manage.js 里没有 index.js 的 closeOpenDrawer）
        const content = document.querySelector('#rightNavHolder .drawer-content');
        if (content?.classList.contains('openDrawer')) {
            document.querySelector('#rightNavHolder .drawer-toggle')?.click();
        }
        if (document.body.classList.contains('xhs-group-editor')) closeNativePanel({ silent: true });
        void openCharacters();
    };
    const formObserver = new MutationObserver(() => {
        if (getComputedStyle(form).display === 'none') finish();
    });
    formObserver.observe(form, { attributes: true, attributeFilter: ['style', 'class'] });
    // 抽屉被原生 × 关掉（取消）：同样算结束，回我们的列表
    const content = document.querySelector('#rightNavHolder .drawer-content');
    const drawerObserver = content
        ? new MutationObserver(() => {
            if (!content.classList.contains('openDrawer')) finish();
        })
        : null;
    drawerObserver?.observe(content, { attributes: true, attributeFilter: ['class'] });
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 只在编辑期间把「当前角色」临时指过去：原生面板里世界书 / 绑定 / 星星 / 保存都用它，
 *  不这么做的话这些按钮会作用到别人身上。离开编辑时再还原，聊天不受影响（不调 getChat）。 */
let peekRestore = null;
let peekActive = false;
let peekObserver = null;

function ensurePeekWatch() {
    if (peekObserver) return;
    const content = document.querySelector('#rightNavHolder .drawer-content');
    if (!content) return;
    peekObserver = new MutationObserver(() => {
        if (!content.classList.contains('openDrawer')) exitPeek();
    });
    peekObserver.observe(content, { attributes: true, attributeFilter: ['class'] });
}

function enterPeek(index) {
    ensurePeekWatch();
    if (!peekActive) {
        peekActive = true;
        peekRestore = ctx().characterId ?? null;
    }
    try {
        setCharacterId(index);
    } catch (error) {
        console.warn('[XHS] 临时切换失败', error);
    }
}

function exitPeek() {
    if (!peekActive) return;
    peekActive = false;
    const previous = peekRestore;
    peekRestore = null;
    // 原来就没有当前角色的话，不要写 undefined 进去（会把首页那些依赖角色的操作弄挂）
    if (previous === null || previous === undefined) return;
    try {
        setCharacterId(Number(previous));
    } catch (error) {
        console.warn('[XHS] 还原当前角色失败', error);
    }
}

/** 进入编辑：只填表单（不动当前角色、不拉聊天），然后把原生面板挂到 body 上置顶显示 */
async function openNativeCharEditor(id) {
    const index = charIndex(id);
    if (index < 0) {
        toast('error', '找不到这个角色');
        return;
    }

    // 1) 只填表单 + 临时把「当前角色」指过去（不拉聊天，所以不会切角色）
    enterPeek(index);
    try {
        select_selected_character(index);
    } catch (error) {
        console.warn('[XHS] 打开编辑表单失败', error);
        exitPeek();
        toast('error', '打开编辑页失败');
        return;
    }

    // 2) 原生右面板在主题里是藏着的，直接挂到 body 上（mountNativePanel 内部会先关我们的列表）
    mountNativePanel(nameOfChar(id) || '角色', '#rightNavHolder .drawer-content', {
        back: () => { void openCharacters(); },
    });
    await wait(120);
}

async function renameCharacter(id) {
    closeSheet('menu');
    const name = nameOfChar(id);
    const next = await askText('重命名角色', name, { maxlength: 60 });
    if (!next || next === name) return;
    try {
        const c = ctx();
        const response = await fetch('/api/characters/rename', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: id, new_name: next }),
        });
        if (!response.ok) throw new Error('rename failed');
        await refreshCharacters();
        renderCharacters();
        toast('success', '已重命名');
    } catch (error) {
        console.warn('[XHS] 重命名失败', error);
        toast('error', '重命名失败，请用原生面板');
    }
}

function nameOfChar(id) {
    return charactersOf().find(character => character.avatar === id)?.name || '角色';
}

async function duplicateCharacter(id) {
    closeSheet('menu');
    try {
        const c = ctx();
        const response = await fetch('/api/characters/duplicate', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: id }),
        });
        if (!response.ok) throw new Error('duplicate failed');
        await refreshCharacters();
        renderCharacters();
        toast('success', '已复制一份');
    } catch (error) {
        console.warn('[XHS] 复制失败', error);
        toast('error', '复制失败，请用原生面板');
    }
}

/** 导出：直接用原生 /api/characters/export，格式和原生导出一致 */
async function exportCharacter(id) {
    closeSheet('menu');
    try {
        const c = ctx();
        const response = await fetch('/api/characters/export', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: id, format: 'json' }),
        });
        if (!response.ok) throw new Error('export failed');
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${nameOfChar(id).replace(/[\\/:*?"<>|]/g, '_')}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('success', '已导出');
    } catch (error) {
        console.warn('[XHS] 导出失败', error);
        toast('error', '导出失败，请用原生面板');
    }
}

/** 设置世界书：主要写角色卡 PNG，附加写原生 world_info.charLore；两边都确认成功后才提示已保存 */
let worldDraft = null;

function worldKeyOf(id) {
    return String(id).replace(/\.[^.]+$/, '');
}

function openWorldSheet(id) {
    const character = charactersOf().find(item => item.avatar === id);
    const key = worldKeyOf(id);
    const extras = world_info?.charLore?.find(entry => entry.name === key)?.extraBooks || [];
    worldDraft = {
        id,
        key,
        primary: character?.data?.extensions?.world || '',
        extras: new Set(Array.isArray(extras) ? extras : []),
    };
    renderWorldSheet();
}

function renderWorldSheet() {
    const draft = worldDraft;
    if (!draft) return;
    const names = ctx().getWorldInfoNames?.() || [];
    openSheet('menu', `
        <header class="xhs-p-sheet-head">
            <strong>设置世界书</strong>
            <button class="xhs-p-icon" data-act="close-sheet"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="xhs-p-sheet-body">
            <div class="xhs-p-field-title">主要世界书</div>
            <div class="xhs-p-choices">
                <label class="xhs-p-choice"><input type="radio" name="world-primary" value="" ${draft.primary ? '' : 'checked'}><span>不绑定</span></label>
                ${names.map(name => `<label class="xhs-p-choice"><input type="radio" name="world-primary" value="${escapeHtml(name)}" ${draft.primary === name ? 'checked' : ''}><span>${escapeHtml(name)}</span></label>`).join('')}
            </div>
            <div class="xhs-p-field-title">附加世界书</div>
            <div class="xhs-p-choices">
                ${names.map(name => `<label class="xhs-p-choice"><input type="checkbox" name="world-extra" value="${escapeHtml(name)}" ${draft.extras.has(name) ? 'checked' : ''}><span>${escapeHtml(name)}</span></label>`).join('')}
            </div>
        </div>
        <footer class="xhs-p-sheet-foot">
            <button class="xhs-p-btn" data-act="close-sheet">取消</button>
            <button class="xhs-p-btn is-primary" data-act="world-save">确定</button>
        </footer>`);
}

async function saveWorldSheet() {
    const draft = worldDraft;
    if (!draft) return;
    worldDraft = null;
    closeSheet('menu');
    const primarySaved = await applyPrimaryWorld(draft.id, draft.primary, { quiet: true });
    if (!primarySaved) {
        toast('error', '设置失败，请用原生面板');
        return;
    }
    const extrasSaved = await applyAuxWorlds(draft.key, [...draft.extras]);
    if (extrasSaved) toast('success', '已保存');
}

async function applyPrimaryWorld(id, world, { quiet = false } = {}) {
    try {
        const c = ctx();
        const response = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            // 单角色模式失败才返回非 2xx；批量模式校验失败也可能 200 + failed:[id]
            body: JSON.stringify({ avatar: id, data: { extensions: { world } } }),
        });
        if (!response.ok) {
            let detail = '';
            try { detail = (await response.json())?.message || ''; } catch { /* 非 JSON 响应 */ }
            throw new Error(detail || `merge failed: HTTP ${response.status}`);
        }
        const character = charactersOf().find(item => item.avatar === id);
        if (character) {
            character.data = character.data || {};
            character.data.extensions = character.data.extensions || {};
            character.data.extensions.world = world;
        }
        if (!quiet) {
            renderCharacters();
            toast('success', world ? `已绑定 ${world}` : '已解除绑定');
        }
        return true;
    } catch (error) {
        console.warn('[XHS] 设置世界书失败', error);
        if (!quiet) toast('error', '设置失败，请用原生面板');
        return false;
    }
}

/** 等待原生设置保存真正成功。saveSettings 自己吞异常，只能靠 SETTINGS_UPDATED 事件确认。 */
function saveSettingsConfirmed(timeout = 5000) {
    const c = ctx();
    const source = c.eventSource;
    const type = c.eventTypes?.SETTINGS_UPDATED;
    if (!source || !type || typeof source.on !== 'function') {
        return saveSettings().then(() => true, () => false);
    }
    return new Promise(resolve => {
        let done = false;
        let timer = null;
        const finish = ok => {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            source.removeListener?.(type, onSaved);
            resolve(ok);
        };
        const onSaved = () => finish(true);
        timer = setTimeout(() => finish(false), timeout);
        source.on(type, onSaved);
        Promise.resolve(saveSettings()).catch(() => finish(false));
    });
}

/** 附加世界书写入原生 world_info.charLore，并等真正落盘；失败就回滚，不能假报已保存。
 *  不直接调 charSetAuxWorlds：menu_type 残留 create 时它会写到 create_save.extra_books。 */
async function applyAuxWorlds(key, books) {
    if (!key) {
        toast('error', '附加世界书保存失败');
        return false;
    }
    const prev = Array.isArray(world_info.charLore)
        ? JSON.parse(JSON.stringify(world_info.charLore))
        : null;
    const charLore = Array.isArray(world_info.charLore) ? world_info.charLore : [];
    const idx = charLore.findIndex(entry => entry.name === key);
    const next = [...new Set((Array.isArray(books) ? books : []).filter(Boolean).map(String))];
    if (next.length === 0) {
        if (idx !== -1) charLore.splice(idx, 1);
    } else if (idx === -1) {
        charLore.push({ name: key, extraBooks: next });
    } else {
        charLore[idx] = { ...charLore[idx], extraBooks: next };
    }
    world_info.charLore = charLore;
    const saved = await saveSettingsConfirmed();
    if (!saved) {
        if (prev === null) delete world_info.charLore;
        else world_info.charLore = prev;
        toast('error', '附加世界书保存失败');
        return false;
    }
    // 关联世界书属于世界书设置。补发原生 WORLDINFO_SETTINGS_UPDATED，让预设 token 刷新
    // 走插件的快速调度，而不是只依赖保存设置触发的 SETTINGS_UPDATED。
    try {
        const c = ctx();
        const type = c.eventTypes?.WORLDINFO_SETTINGS_UPDATED;
        if (type && typeof c.eventSource?.emit === 'function') void c.eventSource.emit(type);
    } catch { /* 通知失败不影响已保存的设置 */ }
    return true;
}

async function deleteCharacter(id) {
    closeSheet('menu');
    const name = nameOfChar(id);
    if (!(await confirmSheet(`确定删除「${escapeHtml(name)}」？<br>角色卡文件会被删掉，聊天记录保留。`, '删除'))) return;
    try {
        const c = ctx();
        const response = await fetch('/api/characters/delete', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: id, delete_chats: false }),
        });
        if (!response.ok) throw new Error('delete failed');
        const arr = charactersOf();
        const index = arr.findIndex(character => character.avatar === id);
        if (index >= 0) arr.splice(index, 1);
        renderCharacters();
        toast('success', '已删除');
    } catch (error) {
        console.warn('[XHS] 删除角色失败', error);
        toast('error', '删除失败，请用原生面板');
    }
}

// ---------------------------------------------------------------- 对外


/** 原生用户列表一有增删改（新建 / 删除 / 换头像 / 恢复备份），这里跟着重画，
 *  否则新建完必须刷新页面才能在列表里看到。 */
function watchNativePersonas() {
    const native = document.getElementById('user_avatar_block');
    if (!native || native.dataset.xhsWatch) return;
    native.dataset.xhsWatch = '1';
    new MutationObserver(() => {
        if (opened && ui.view === 'list') renderList();
    }).observe(native, { childList: true });
}

export function initManage(options = {}) {
    deps = { ctx: options.ctx || null, toastr: options.toastr || null };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);
    // 从原生弹窗 / 相册切回来时补一次，避免列表停在旧数据上
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && opened && ui.view === 'list') renderList();
    });
    watchNativePersonas();
    const c = ctx();
    if (c.eventTypes?.CHARACTER_PAGE_LOADED) {
        // 原生导入 / 删除 / 编辑角色之后，列表要自己刷新，不然得切页才看得到
        c.eventSource.on(c.eventTypes.CHARACTER_PAGE_LOADED, () => {
            if (opened && ui.view === 'characters') {
                void refreshCharacters().then(() => renderCharacters()).catch(() => {});
            }
        });
    }
    if (c.eventTypes?.PERSONA_CHANGED) {
        // 事件带的就是新的 avatarId，原生切换 / 我们自己的切换都会走到这里
        c.eventSource.on(c.eventTypes.PERSONA_CHANGED, id => {
            const next = String(id || '');
            if (next) {
                store().currentPersona = next;
                save();
            }
            if (opened && ui.view === 'list') {
                ui.keepOrder = true;
                renderList();
            }
        });
    }
}

export { openPeople, openCharacters, closePeople, openNativeCharactersPanel, openNativePeoplePanel, formatCount as formatStatusCount };

/** 侧栏「当前 user」直接进自己的主页 */
export function openPersonaProfile(id) {
    openPeople();
    if (id) openProfile(id);
}
