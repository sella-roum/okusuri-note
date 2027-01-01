'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, txt, cls) => {
    const n = document.createElement(tag);
    if (txt !== undefined) n.textContent = txt;
    if (cls) n.className = cls;
    return n;
};
const add = (parent, ...nodes) => {
    parent.append(...nodes);
    return parent;
};
const button = (label, fn, secondary = false) => {
    const b = el('button', label, secondary ? 'secondary' : '');
    b.type = 'button';
    // Guard asynchronous page content that may finish rendering during another operation.
    // Disabled controls are the visible lock; the callback is a second, synchronous gate.
    b.onclick = (event) => {
        if (!busy && !accessDenied) return fn(event);
    };
    return b;
};
const card = () => el('div', undefined, 'card');
const row = (variant = '') => el('div', undefined, 'row' + (variant ? ' ' + variant : ''));
const actionGroup = (...controls) => add(el('div', undefined, 'actions'), ...controls);
const pageHeader = (title, controls = [], meta = '') => {
    const header = add(el('div', undefined, 'page-header'), el('h2', title));
    if (controls.length) header.append(add(el('div', undefined, 'actions page-actions'), ...controls));
    if (meta) header.append(el('p', meta, 'muted page-meta'));
    return header;
};
const labeledControl = (label, control) => add(el('label', label), control);
const dangerButton = (label, fn) => {
    const b = button(label, fn, true);
    b.className = 'secondary danger';
    return b;
};
const pagination = (previous, caption, next) =>
    add(el('div', undefined, 'actions pagination'), previous, el('span', caption), next);
const muted = (s) => el('p', s, 'muted');
const fmt = (n) => String(n / 100000);
let accessDenied = false;
const accessError = () => Error('ACCESS_DENIED');
function requireAccess() {
    if (accessDenied) throw accessError();
}
function clearAccessState() {
    data = { lots: [], imports: [], logs: [], adjustments: [], usedSlots: {}, today: '' };
    sources = [];
    preview = null;
    dialogReq = null;
    bookCache = null;
    importDraft.clear();
    pasteDraft = '';
    searchBook = '';
    searchStock = '';
    historyDay = '';
    historyOffset = 0;
    historyGeneration++;
    expandedStock.clear();
    qrCollector.reset();
    lastFetched = '';
    ready = false;
}
function denyAccess() {
    if (accessDenied) return;
    accessDenied = true;
    stopLiveCamera();
    clearAccessState();
    // The pending operation ID/hash is deliberately retained for recovery after reauthorization.
    document.title = '';
    document.body.replaceChildren();
}
// The Site serves the same RPC contract through a same-origin authenticated Worker.
const api = async (name, ...args) => {
    requireAccess();
    let response;
    try {
        response = await fetch('/api/rpc', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ method: name, args })
        });
    } catch (_) {
        requireAccess();
        throw Error('通信エラー');
    }
    requireAccess();
    if (response.status === 401 || response.status === 403 || response.type === 'opaqueredirect') {
        denyAccess();
        throw accessError();
    }
    let envelope;
    try {
        envelope = await response.json();
    } catch (_) {
        requireAccess();
        // A successful HTML response can be an authentication interstitial;
        // never retain the medication view when the authenticated contract is lost.
        if (response.ok) {
            denyAccess();
            throw accessError();
        }
        throw Error('通信エラー');
    }
    requireAccess();
    if (envelope === null || (envelope?.ok === true && envelope.result === null)) {
        denyAccess();
        throw accessError();
    }
    if (!response.ok || envelope?.ok !== true || !Object.hasOwn(envelope, 'result')) {
        throw Error(typeof envelope?.error === 'string' ? envelope.error : '通信エラー');
    }
    return envelope.result;
};
let data = { lots: [], imports: [], logs: [], adjustments: [], usedSlots: {}, today: '' },
    page = '今日',
    busy = false,
    sources = [],
    preview = null,
    dialogReq = null;
const tabs = ['今日', 'お薬手帳', '在庫', '服薬履歴', '設定'];
const glyphs = ['⌂', '▤', '▣', '◷', '⚙'];
// Local, fixed line icons; the readable labels remain the accessible names.
const navPaths = [
    ['M3 10.5 12 3l9 7.5', 'M5 9.5V21h5v-6h4v6h5V9.5'],
    ['M4 4h7a3 3 0 0 1 3 3v13a4 4 0 0 0-3-1.5H4z', 'M14 7a3 3 0 0 1 3-3h3v14.5h-3a4 4 0 0 0-3 1.5', 'M7 8h4m-4 4h4'],
    ['M3 7h18v14H3z','M3 7l3-4h12l3 4','M9 12h6'],
    ['M12 7v5l3 2','M12 3a9 9 0 1 1-9 9 9 9 0 0 1 9-9Z'],
    ['M4 7h16M4 12h16M4 17h16','M8 5v4m8 1v4m-6 1v4']
];
function navigationIcon(index) {
    const icon = el('span', undefined, 'navIcon');
    icon.setAttribute('aria-hidden', 'true');
    if (typeof document.createElementNS !== 'function') {
        icon.textContent = glyphs[index];
        return icon;
    }
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('focusable', 'false');
    navPaths[index].forEach((d) => {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', d);
        svg.append(path);
    });
    icon.append(svg);
    return icon;
}
let memoryPending = null,
    memoryPendingHash = null,
    lastFetched = '';
function acceptData(next) {
    requireAccess();
    data = next;
    lastFetched = nowLocal().replace('T', ' ');
}
let bookCache = null,
    historyOffset = 0,
    historyDay = '',
    historyGeneration = 0,
    searchBook = '',
    searchStock = '',
    importDraft = new Map(),
    pasteDraft = '',
    showEmpty = false,
    ready = false;
const lotKey = (l) =>
    JSON.stringify(
        [l.codeType, l.code, l.name, l.unit].map((x) =>
            String(x ?? '')
                .normalize('NFKC')
                .trim()
        )
    );
const active = (l, day = data.today) =>
    l.schedule.mode === 'daily' &&
    day >= l.schedule.start &&
    (!l.schedule.end || day <= l.schedule.end);
const pendingKey = () => 'okusuri.pendingOperation.' + (data.dbKey || 'legacy');
function pendingId() {
    try {
        return (
            localStorage.getItem(pendingKey()) ||
            localStorage.getItem('okusuri.pendingOperation') ||
            memoryPending
        );
    } catch (_) {
        return memoryPending;
    }
}
function pendingHash() {
    try {
        return localStorage.getItem(pendingKey() + '.hash') || memoryPendingHash;
    } catch (_) {
        return memoryPendingHash;
    }
}
async function requestDigest(r) {
    if (!crypto.subtle) return null;
    const bytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify([r.type, r.payload || {}]))
    );
    return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('');
}
function markPending(id, expected, digest = null) {
    memoryPending = id;
    memoryPendingHash = digest;
    try {
        if (id) {
            localStorage.setItem(pendingKey(), id);
            if (digest) localStorage.setItem(pendingKey() + '.hash', digest);
            else localStorage.removeItem(pendingKey() + '.hash');
        } else
            for (const key of [pendingKey(), 'okusuri.pendingOperation']) {
                if (!expected || localStorage.getItem(key) === expected) {
                    localStorage.removeItem(key);
                    localStorage.removeItem(key + '.hash');
                }
            }
    } catch (_) {
        /* unavailable in some iframe contexts */
    }
}
function focusPageHeading() {
    if (accessDenied || document.hidden) return;
    const section = $('page');
    const heading = section?.querySelector?.('h2, h3') || section;
    if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
    }
}
function restoreViewFocus(previous, currentPage, wasDialog = false) {
    if (accessDenied || document.hidden || page !== currentPage || !previous || previous === document.body)
        return;
    // Do not steal focus from a control the user or the page has already selected.
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== previous) return;
    const inClosedDialog = wasDialog && !$('dialog').open;
    if (!inClosedDialog) {
        // A stable ID can identify the same logical control after rendering.
        // Never recover by label or array position: medication rows may have reordered.
        const target = previous.isConnected ? previous : previous.id && $(previous.id);
        if (target?.isConnected && !target.disabled && !target.hidden) {
            if (focused !== target) {
                target.focus({ preventScroll: true });
                target.scrollIntoView?.({ block: 'nearest' });
            }
            return;
        }
    }
    if ($('dialog').open) return; // Do not move focus behind a modal.
    focusPageHeading();
}
function navigate(t) {
    if (accessDenied || busy) return;
    if (page !== t && !$('status').classList.contains('warn')) status('');
    page = t;
    render();
    window.scrollTo(0, 0);
    focusPageHeading();
}
async function recover() {
    const id = pendingId();
    if (!id) return;
    const result = await api('operationStatus', id, pendingHash());
    acceptData(result.data);
    bookCache = null;
    render();
    if (result.committed) {
        markPending(null, id);
        status('前回の保存を確認しました');
    } else {
        status(
            result.exists
                ? '操作IDは保存済みですが内容を照合できません。履歴を確認してから設定で解除してください。'
                : '前回の保存結果を確認できません。履歴を確認し、設定から未確定操作を解除してください。',
            true
        );
    }
}
function setStatusNode(node, message, error = false) {
    node.classList.toggle('warn', error);
    // Identical notifications (including polling results) need not be re-announced.
    if (node.textContent !== message) node.textContent = message;
}
function status(s, error = false) {
    if (accessDenied) return;
    const n = $('dialog').open ? $('dialogStatus') : $('status');
    setStatusNode(n, s, error);
}
function refreshButton(label, secondary = true) {
    const control = button(
        label,
        async () => {
            const restoreFocus = document.activeElement === control;
            const currentPage = page;
            await run(async () => {
                acceptData(await api('getData'));
                bookCache = null;
                render();
                status('更新しました');
            });
            if (restoreFocus && page === currentPage && document.activeElement === document.body)
                $('refreshData')?.focus({ preventScroll: true });
        },
        secondary
    );
    control.id = 'refreshData';
    return control;
}
function nowLocal() {
    const d = new Date(Date.now() + 9 * 3600000);
    return d.toISOString().slice(0, 16);
}
function setBusy(v) {
    busy = v;
    document.body.dataset.busy = String(v);
    // Leave the sibling live regions outside aria-busy so pending feedback
    // can be announced while the operation is still in flight.
    $('page')?.setAttribute('aria-busy', String(v));
    $('dialogBody')?.setAttribute('aria-busy', String(v));
    document.querySelectorAll('button,input,textarea,select').forEach((n) => {
        if (v) {
            // render() may run again while busy; do not overwrite the saved state.
            if (n.dataset.wasDisabled === undefined)
                n.dataset.wasDisabled = n.disabled ? '1' : '0';
            n.disabled = true;
        } else if (n.dataset.wasDisabled !== undefined) {
            n.disabled = n.dataset.wasDisabled === '1';
            delete n.dataset.wasDisabled;
        }
    });
}
async function run(fn) {
    if (busy || accessDenied || liveCamera) return;
    const focused = document.activeElement, currentPage = page, dialogWasOpen = $('dialog').open;
    const statusNode = dialogWasOpen ? $('dialogStatus') : $('status');
    const pendingText = dialogWasOpen ? '保存中…' : '処理中…';
    const previousWarning = statusNode.classList.contains('warn') ? statusNode.textContent : '';
    setBusy(true);
    if (dialogWasOpen) $('save').textContent = pendingText;
    status(pendingText);
    try {
        await fn();
    } catch (e) {
        status(e.message, true);
    } finally {
        if (accessDenied) {
            clearAccessState();
        } else {
            // Operations with a more specific outcome keep it; a cancelled
            // confirmation or no-op must not leave a false pending/success state.
            if (statusNode.textContent === pendingText && !statusNode.classList.contains('warn'))
                setStatusNode(statusNode, previousWarning, Boolean(previousWarning));
            setBusy(false);
            $('save').textContent = '保存';
            restoreViewFocus(focused, currentPage, dialogWasOpen);
        }
    }
}
function newId() {
    return (
        'r-' +
        (crypto.randomUUID
            ? crypto.randomUUID()
            : Array.from(crypto.getRandomValues(new Uint8Array(20)), (x) =>
                  x.toString(16).padStart(2, '0')
              ).join(''))
    );
}
async function mutate(type, payload, req) {
    const r = req || { id: newId(), type, payload },
        old = pendingId();
    if (old && old !== r.id)
        throw Error('未確定の保存があります。設定から保存結果を確認してください');
    const digest = await requestDigest(r);
    requireAccess();
    markPending(r.id, null, digest);
    try {
        const result = await api('mutate', r);
        acceptData(result);
    } catch (e) {
        requireAccess();
        try {
            const checked = await api('operationStatus', r.id, r);
            if (checked.committed) acceptData(checked.data);
            else if (checked.exists)
                throw Error('操作IDと保存済み内容が一致しません。履歴を確認してください。');
            else {
                if (e.message.includes('[REJECTED]')) {
                    markPending(null, r.id);
                    throw Error(e.message.replace('[REJECTED]', ''));
                }
                throw Error(
                    '保存結果未確定。同じ内容で再試行するか、設定で保存結果を確認してください。'
                );
            }
        } catch (checkError) {
            requireAccess();
            if (pendingId() === r.id)
                throw Error('保存結果未確定。同じ内容で再試行できます。' + checkError.message);
            throw checkError;
        }
    }
    requireAccess();
    markPending(null, r.id);
    bookCache = null;
    status('保存しました');
    return r;
}
function field(parent, label, value = '', type = 'text', required = true) {
    const wrap = el('label', label),
        input = el(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type;
    input.value = value;
    input.required = required;
    if (type === 'number') {
        input.step = '0.00001';
        input.min = '0';
        input.inputMode = 'decimal';
    }
    wrap.append(input);
    parent.append(wrap);
    return input;
}
function dialog(title, build, action) {
    setStatusNode($('dialogStatus'), '');
    $('dialogTitle').textContent = title;
    $('dialogBody').replaceChildren();
    dialogReq = null;
    const type = typeof action === 'string' ? action : action.type;
    $('save').className = type === 'undo' || type === 'cancelImport' ? 'danger' : '';
    const get = build($('dialogBody'));
    $('dialogForm').onsubmit = (e) => {
        e.preventDefault();
        run(async () => {
            const payload = get();
            const json = JSON.stringify(payload);
            if (!dialogReq || dialogReq.json !== json)
                dialogReq = { json, req: { id: newId(), type, payload } };
            await mutate(type, payload, dialogReq.req);
            $('dialog').close();
            render();
            status('保存しました');
        });
    };
    $('dialog').showModal();
}
$('cancel').onclick = () => {
    if (!busy) $('dialog').close();
};
$('dialog').addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
});
$('dialog').addEventListener('close', () => {
    if (!$('dialog').open) $('save').className = '';
});
function download(name, content, type = 'application/json') {
    requireAccess();
    const a = el('a');
    const u = URL.createObjectURL(new Blob([content], { type }));
    a.href = u;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
}
function render() {
    stopLiveCamera();
    if (accessDenied) return;
    const focused = document.activeElement;
    const nav = $('nav');
    if (!nav.childNodes.length)
        tabs.forEach((t, i) => {
            const b = button(t, () => navigate(t));
            b.replaceChildren(navigationIcon(i), el('span', t));
            b.setAttribute('aria-label', t);
            nav.append(b);
        });
    [...nav.children].forEach((b, i) => {
        const selected = tabs[i] === page || (tabs[i] === 'お薬手帳' && page === '取り込み');
        b.classList.toggle('active', selected);
        if (selected) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
    });
    const p = $('page');
    p.replaceChildren();
    ({
        今日: todayPage,
        取り込み: importPage,
        お薬手帳: bookPage,
        在庫: stockPage,
        服薬履歴: historyPage,
        設定: settingsPage
    })[page](p);
    // initialize/recover may render before the asynchronous operation completes.
    // Newly created controls must remain locked until that operation settles.
    if (busy) setBusy(true);
    else restoreViewFocus(focused, page);
}
function scheduleEdit(l) {
    // Import cards can intentionally retain their draft DOM while focus refresh
    // updates data. Resolve the lot again so initial values and expectedRevision
    // come from the same current snapshot, not an old card's closed-over object.
    const current = data.lots.find((x) => x.id === l.id);
    if (!current) {
        status('この薬剤の情報が更新されています。最新の内容を確認してください。', true);
        return;
    }
    l = current;
    dialog(
        l.name + ' の服薬予定',
        (p) => {
            const expectedRevision = data.revision;
            p.append(
                muted('処方指示に基づき設定してください。予定の自動確定は行いません。'),
                muted('原本用法：' + (l.usage || 'なし'))
            );
            const mode = el('select');
            mode.setAttribute('aria-label', '予定種別');
            for (const [v, t] of [
                ['off', '予定なし・休薬・頓服'],
                ['daily', '毎日']
            ]) {
                const o = el('option', t);
                o.value = v;
                mode.append(o);
            }
            mode.value = l.schedule.mode;
            p.append(labeledControl('予定種別', mode));
            const start = field(p, '開始日', l.schedule.start || data.today, 'date', false),
                end = field(p, '終了日（空欄可）', l.schedule.end || '', 'date', false);
            const container = el('div'),
                entries = [];
            let plus;
            function syncSlotLimit() {
                if (plus) plus.disabled = entries.length >= 12 || mode.value === 'off';
            }
            p.append(container);
            function addSlot(s = { time: '08:00', qty: '', label: '' }) {
                const c = card(),
                    time = field(c, '時刻', s.time, 'time', false),
                    qty = field(
                        c,
                        '数量（' + l.unit + '）',
                        typeof s.qty === 'number' ? fmt(s.qty) : s.qty,
                        'number',
                        false
                    ),
                    label = field(c, '表示名', s.label, 'text', false);
                time.required = qty.required = true;
                qty.min = '0.00001';
                const item = { time, qty, label };
                entries.push(item);
                c.append(actionGroup(
                    button('削除', () => {
                        entries.splice(entries.indexOf(item), 1);
                        c.remove();
                        syncSlotLimit();
                    }, true)
                ));
                container.append(c);
                syncSlotLimit();
            }
            l.schedule.slots.forEach(addSlot);
            if (!entries.length) addSlot();
            plus = button(
                'タイミングを追加',
                () => {
                    if (entries.length < 12) addSlot();
                },
                true
            );
            const preset = el('select');
            preset.setAttribute('aria-label', 'タイミング入力補助');
            for (const [v, t] of [
                ['', 'タイミング入力補助'],
                ['meals', '毎食後'],
                ['morning', '朝食後'],
                ['night', '就寝前']
            ]) {
                const o = el('option', t);
                o.value = v;
                preset.append(o);
            }
            preset.onchange = () => {
                if (!preset.value) return;
                if (
                    entries.some((x) => x.qty.value) &&
                    !window.confirm('現在の入力を置き換えますか？')
                ) {
                    preset.value = '';
                    return;
                }
                container.replaceChildren();
                entries.length = 0;
                const templates = {
                    meals: [
                        ['08:00', '朝食後'],
                        ['12:00', '昼食後'],
                        ['19:00', '夕食後']
                    ],
                    morning: [['08:00', '朝食後']],
                    night: [['23:00', '就寝前']]
                };
                for (const [time, label] of templates[preset.value])
                    addSlot({ time, label, qty: '' });
                preset.value = '';
            };
            const addTiming = actionGroup(plus);
            const presetLabel = labeledControl('タイミング入力補助', preset);
            p.append(presetLabel, addTiming);
            const others = data.lots.filter(
                (x) => x.id !== l.id && lotKey(x) === lotKey(l) && x.schedule.mode === 'daily'
            );
            const replace = el('input');
            replace.type = 'checkbox';
            const label = el('label', '重複する旧ロットの予定を停止する（在庫は保持）');
            label.prepend(replace);
            const overlapMessage = el('p', '', 'warn');
            overlapMessage.setAttribute('aria-live', 'polite');
            p.append(overlapMessage, label);
            let overlapKey = '';
            function updateOverlap() {
                const overlap = mode.value === 'daily' && start.value &&
                    (!end.value || start.value <= end.value)
                    ? others.filter((x) =>
                        (!x.schedule.end || x.schedule.end >= start.value) &&
                        (!end.value || end.value >= x.schedule.start))
                    : [];
                const key = JSON.stringify([mode.value, start.value, end.value, overlap.map(x => x.id)]);
                if (key !== overlapKey) replace.checked = false;
                overlapKey = key;
                const future = overlap.length > 0 && start.value > data.today;
                overlapMessage.hidden = !overlap.length;
                overlapMessage.textContent = future
                    ? '未来開始の予定へは開始日に切り替えてください。現在の旧予定は停止できません。'
                    : '同じ薬剤の予定期間が重複しています。旧予定の停止を確認してください。';
                label.hidden = replace.disabled = !overlap.length || future;
                replace.required = overlap.length > 0 && !future;
            }
            function updateMode() {
                const off = mode.value === 'off';
                for (const n of [start.parentElement, end.parentElement, container, addTiming, plus, presetLabel, preset])
                    n.hidden = off;
                for (const n of [start, end, preset, ...container.querySelectorAll('input,button')])
                    n.disabled = off;
                start.required = !off;
                syncSlotLimit();
                updateOverlap();
            }
            mode.onchange = updateMode;
            start.oninput = end.oninput = updateOverlap;
            updateMode();
            return () => ({
                lotId: l.id,
                expectedRevision,
                replaceOthers: replace.checked,
                schedule:
                    mode.value === 'off'
                        ? { mode: 'off' }
                        : {
                              mode: 'daily',
                              start: start.value,
                              end: end.value,
                              slots: entries.map((e) => ({
                                  time: e.time.value,
                                  qty: e.qty.value,
                                  label: e.label.value
                              }))
                          }
            });
        },
        'schedule'
    );
}
function takeDialog(items) {
    dialog(
        '服薬記録',
        (p) => {
            const at = field(
                p,
                '実際の日時（日本時間）',
                new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19),
                'datetime-local'
            );
            at.step = '1';
            const dateNotice = el('p', '', 'warn');
            dateNotice.setAttribute('aria-live', 'polite');
            const dateConfirm = el('input');
            dateConfirm.type = 'checkbox';
            const dateConfirmLabel = el('label', '予定日と実際の日付が異なることを確認した');
            dateConfirmLabel.prepend(dateConfirm);
            p.append(dateNotice, dateConfirmLabel);
            let updateDateConfirmation = () => {};
            const groups = medicationGroups();
            const fields = items.map((i) => {
                const l = data.lots.find((x) => x.id === i.lotId),
                    c = card();
                const group = groups.get(lotKey(l));
                p.append(c);
                c.append(
                    el('h3', l.name),
                    muted(
                        '合計残数 ' +
                            fmt(group.balance) +
                            ' ' +
                            l.unit +
                            (i.slot ? ' ／ 予定 ' + i.slot.split('|').slice(1).join(' ') : '')
                    )
                );
                const select = el('select');
                for (const [v, t] of i.slot
                    ? [
                          ['taken', '服用した'],
                          ['skipped', '見送った'],
                          ['missed', '飲み忘れ'],
                          ['omit', '今回記録しない']
                      ]
                    : [
                          ['taken', '服用した'],
                          ['omit', '今回記録しない']
                      ]) {
                    const o = el('option', t);
                    o.value = v;
                    select.append(o);
                }
                select.setAttribute('aria-label', l.name + ' の服用状態');
                if (items.length > 1) select.value = 'omit';
                c.append(labeledControl('服用状態', select));
                const candidates = group.lots.filter((x) => x.id === l.id || x.balance > 0);
                const source = el('select');
                source.setAttribute('aria-label', '消費する調剤在庫');
                for (const x of candidates) {
                    const o = el(
                        'option',
                        x.date +
                            ' ／ ' +
                            (x.pharmacy || '手動') +
                            ' ／ 残 ' +
                            fmt(x.balance) +
                            ' ' +
                            x.unit
                    );
                    o.value = x.id;
                    source.append(o);
                }
                source.value = l.id;
                if (l.balance <= 0 && candidates.some((x) => x.balance > 0))
                    source.value = candidates.find((x) => x.balance > 0).id;
                const sourceWrap = el('label', '消費する在庫');
                sourceWrap.append(source);
                if (candidates.length > 1) c.append(sourceWrap);
                const qty = field(
                    c,
                    '実際の数量（' + l.unit + '）',
                    i.qty === undefined ? '' : fmt(i.qty),
                    'number',
                    false
                );
                qty.min = '0.00001';
                const split = el('input');
                split.type = 'checkbox';
                const splitLabel = el('label', '複数の調剤分から使用した');
                splitLabel.prepend(split);
                const allocationBox = el('div'),
                    allocations = [];
                if (candidates.length > 1) {
                    for (const x of candidates.filter((x) => x.balance > 0))
                        allocations.push({
                            lotId: x.id,
                            input: field(
                                allocationBox,
                                x.date +
                                    ' ／ ' +
                                    (x.pharmacy || '手動') +
                                    ' ／ 残 ' +
                                    fmt(x.balance) +
                                    ' ' +
                                    x.unit,
                                '',
                                'number',
                                false
                            )
                        });
                    c.append(splitLabel, allocationBox);
                }
                const qtyNotice = el('p', '', 'warn');
                qtyNotice.setAttribute('aria-live', 'polite');
                c.append(qtyNotice);
                function validateQuantity() {
                    let message = '';
                    if (select.value === 'taken' && qty.value !== '') {
                        const amount = Math.round(Number(qty.value) * 100000);
                        if (split.checked) {
                            const parts = allocations.map((a) => ({
                                value: a.input.value,
                                amount: Math.round(Number(a.input.value) * 100000),
                                lot: candidates.find(x => x.id === a.lotId)
                            }));
                            if (parts.some(a => a.amount > a.lot.balance))
                                message = '在庫内訳が残数を超えています。';
                            else if (parts.some(a => a.value !== '') &&
                                parts.reduce((sum,a) => sum+a.amount, 0) !== amount)
                                message = '在庫内訳の合計と服用量を一致させてください。';
                        } else {
                            const chosen = candidates.find(x => x.id === source.value);
                            if (chosen && amount > chosen.balance)
                                message = '選択した在庫の残数を超えています。';
                        }
                    }
                    qtyNotice.textContent = message;
                    qtyNotice.hidden = !message;
                }
                function mode() {
                    const taken = select.value === 'taken';
                    qty.parentElement.hidden = qty.disabled = !taken;
                    qty.required = taken;
                    sourceWrap.hidden = source.disabled = !taken || split.checked;
                    splitLabel.hidden = split.disabled = !taken;
                    allocationBox.hidden = !taken || !split.checked;
                    for (const a of allocations) a.input.disabled = allocationBox.hidden;
                    validateQuantity();
                    updateDateConfirmation();
                }
                select.onchange = split.onchange = mode;
                qty.oninput = source.onchange = validateQuantity;
                for (const a of allocations) a.input.oninput = validateQuantity;
                mode();
                return { i, select, qty, source, split, allocations, mode };
            });
            updateDateConfirmation = () => {
                const actual = at.value.slice(0, 10);
                const dates = [...new Set(fields.filter(f =>
                    f.select.value !== 'omit' && f.i.slot)
                    .map(f => f.i.slot.split('|')[1]))];
                const mismatch = actual && dates.some(day => day !== actual);
                dateNotice.hidden = dateConfirmLabel.hidden = !mismatch;
                dateConfirm.disabled = !mismatch;
                dateConfirm.required = Boolean(mismatch);
                if (!mismatch) dateConfirm.checked = false;
                dateNotice.textContent = mismatch
                    ? '予定日 ' + dates.join('、') + ' に対し、実際の日付は ' + actual +
                        ' です。記録先の予定日は変わりません。確認してから記録してください。'
                    : '';
            };
            at.oninput = () => {
                dateConfirm.checked = false;
                updateDateConfirmation();
            };
            updateDateConfirmation();
            if (fields.length > 1)
                p.prepend(actionGroup(
                    button(
                        'すべて服用した（個別変更可）',
                        () =>
                            fields.forEach((f) => {
                                f.select.value = 'taken';
                                f.mode();
                            }),
                        true
                    )
                ));
            return () => ({
                at: at.value + (at.value.length === 16 ? ':00' : '') + '+09:00',
                items: fields
                    .filter((f) => f.select.value !== 'omit')
                    .map((f) => {
                        const item = {
                            lotId: f.source.value,
                            slot: f.i.slot || '',
                            status: f.select.value,
                            qty: f.select.value === 'taken' ? f.qty.value : '0'
                        };
                        if (item.status === 'taken' && f.split.checked) {
                            item.allocations = f.allocations
                                .filter((a) => a.input.value !== '' && Number(a.input.value) !== 0)
                                .map((a) => ({ lotId: a.lotId, qty: a.input.value }));
                        }
                        return item;
                    })
            });
        },
        'take'
    );
}
/** Group once per render: the same identity is used for totals, progress and source choice. */
function medicationGroups() {
    const groups = new Map();
    for (const l of data.lots) {
        const key = lotKey(l);
        if (!groups.has(key)) groups.set(key, { lots: [], balance: 0 });
        const g = groups.get(key);
        g.lots.push(l);
        g.balance += l.balance;
    }
    return groups;
}
function lowStock(l, balance, per) {
    if (!per || !l) return false;
    const days = l.schedule.end
        ? Math.max(
              1,
              Math.round((Date.parse(l.schedule.end) - Date.parse(data.today)) / 86400000) + 1
          )
        : Infinity;
    return balance <= per * 3 && balance < per * days;
}
function todayPage(p) {
    const day = data.today,
        groups = medicationGroups(),
        slots = [],
        records = new Map();
    const logsById = new Map(data.logs.map((x) => [x.id, x]));
    const lotsById = new Map(data.lots.map((l) => [l.id, l]));
    for (const [slot, id] of Object.entries(data.usedSlots)) {
        const [lotId, slotDay, time] = slot.split('|'),
            l = lotsById.get(lotId);
        if (!l || slotDay !== day) continue;
        const log = logsById.get(id),
            item = log?.items.find((x) => x.slot === slot && !x.void);
        if (item) records.set(lotKey(l) + '|' + time, { item, at: log.at });
    }
    for (const [key, g] of groups) {
        for (const l of g.lots) {
            if (active(l, day))
                for (const x of l.schedule.slots) {
                    slots.push({
                        lotId: l.id,
                        slot: l.id + '|' + day + '|' + x.time,
                        time: x.time,
                        label: x.label,
                        qty: x.qty,
                        l,
                        key
                    });
                }
        }
    }
    slots.sort((a, b) => a.time.localeCompare(b.time));
    const recorded = (x) => records.get(x.key + '|' + x.time);
    const pending = slots.filter((x) => !recorded(x)),
        done = slots.length - pending.length;
    p.append(pageHeader('服薬予定', [refreshButton('更新')], day));
    if (!data.lots.length) {
        p.append(
            add(
                card(),
                el('h3', 'お薬手帳を始める'),
                muted('調剤データまたは現在の実在庫を登録してください。'),
                actionGroup(
                    button('QR / CSV 取り込み', () => navigate('取り込み')),
                    button('薬剤を手動登録', manual, true)
                )
            )
        );
        return;
    }
    const progress = card(),
        bar = el('progress');
    bar.max = slots.length || 1;
    bar.value = done;
    bar.setAttribute('aria-label', '本日の服薬記録状況');
    progress.append(
        el('span', '本日の記録状況（薬剤・時刻ごと）', 'muted'),
        el('p', `${done} / ${slots.length} 件記録済`, 'big'),
        bar
    );
    if (pending.length)
        progress.append(muted('最初の未記録：' + pending[0].time + ' ' + pending[0].label));
    const fetched = muted(
        lastFetched ? '最終取得：' + lastFetched + '（日本時間）' : '取得時刻未確認'
    );
    fetched.id = 'lastFetched';
    p.append(progress, fetched);
    if (!slots.length)
        p.append(
            add(card(), muted('予定なし。在庫画面から設定できます。'),
                actionGroup(button('服薬予定を設定する', () => navigate('在庫'), true)))
        );
    else if (!pending.length)
        p.append(muted('本日のすべての予定を記録しました（服用・見送り・飲み忘れを含みます）。'));
    const byTime = new Map();
    for (const x of slots) {
        if (!byTime.has(x.time)) byTime.set(x.time, []);
        byTime.get(x.time).push(x);
    }
    for (const [time, group] of [...byTime].sort(
        (a, b) =>
            Number(a[1].every(recorded)) - Number(b[1].every(recorded)) || a[0].localeCompare(b[0])
    )) {
        const c = card();
        const remaining = group.filter(x => !recorded(x)).length;
        c.append(add(row(), el('h3', time), el('span',
            remaining ? remaining + '件 未記録' : '記録済み',
            remaining ? 'warn' : 'state-label')));
        for (const x of group) {
            const rec = recorded(x),
                r = row('action-row'),
                name = el('div', undefined, 'med-label');
            name.append(
                el('strong', x.l.name),
                muted(x.label + ' ／ 予定 ' + fmt(x.qty) + ' ' + x.l.unit)
            );
            r.append(name);
            if (rec) {
                const details = el('div', undefined, 'record-state');
                details.append(
                    el(
                        'span',
                        { taken: '服用済', skipped: '見送り', missed: '飲み忘れ' }[rec.item.status],
                        'state-label'
                    ),
                    muted(jstTime(rec.at, day))
                );
                if (rec.item.status === 'taken') {
                    details.append(muted('実績 ' + fmt(rec.item.qty) + ' ' + x.l.unit));
                    if (rec.item.qty !== x.qty)
                        details.append(el('span', '予定量と実績量が異なります', 'warn'));
                }
                r.append(details);
            } else r.append(button('記録', () => takeDialog([x])));
            c.append(r);
        }
        const available = group.filter((x) => !recorded(x));
        if (available.length > 1)
            c.append(actionGroup(button('この時刻をまとめて記録', () => takeDialog(available))));
        p.append(c);
    }
    const prn = el('details');
    prn.append(el('summary', '頓服・予定外の記録'));
    const choose = el('select');
    choose.setAttribute('aria-label', '頓服・予定外の薬剤');
    for (const g of groups.values()) {
        const l = g.lots.find((x) => x.balance > 0);
        if (!l) continue;
        const o = el('option', l.name + ' ／ 残 ' + fmt(g.balance) + ' ' + l.unit);
        o.value = l.id;
        choose.append(o);
    }
    if (choose.options.length)
        prn.append(
            labeledControl('記録する薬剤', choose),
            actionGroup(button('選択した薬剤の記録', () => takeDialog([{ lotId: choose.value }])))
        );
    else prn.append(muted('在庫のある薬剤がありません。'));
    p.append(prn, el('h2', '残薬の確認'));
    let warnings = 0;
    for (const g of groups.values()) {
        const l = g.lots.find((l) => active(l, day));
        if (!l) continue;
        const per = l.schedule.slots.reduce((n, x) => n + x.qty, 0);
        if (lowStock(l, g.balance, per)) {
            warnings++;
            p.append(
                add(
                    card(),
                    el('strong', l.name),
                    el(
                        'p',
                        fmt(g.balance) +
                            ' ' +
                            l.unit +
                            ' ／ ' +
                            (g.balance === 0 ? '在庫なし' : '概算3日分以下'),
                        'warn'
                    )
                )
            );
        }
    }
    if (warnings) p.append(actionGroup(button('在庫を確認する', () => navigate('在庫'), true)));
    else p.append(muted('設定中の予定に基づく残薬不足はありません。'));
}
function jstTime(at, day) {
    const iso = new Date(Date.parse(at) + 9 * 3600000).toISOString();
    return iso.slice(0, 10) === day ? iso.slice(11, 16) : iso.slice(0, 16).replace('T', ' ');
}
let detectorPromise;
let qrCollector = QRSupport.collector();
const zxingAvailable = () =>
    typeof window.ZXing?.QRCodeReader === 'function' &&
    typeof window.ZXing?.RGBLuminanceSource === 'function';
function qrModeLabel() {
    return zxingAvailable()
        ? '同梱ZXing（対応形式のQR連結を検証）'
        : typeof window.jsQR === 'function'
          ? '同梱jsQR（QR連結非対応）'
          : 'BarcodeDetector' in window
            ? 'ブラウザAPI（QR連結の検証不可）'
            : '画像非対応（CSV・文字列を使用）';
}
async function zxingRead(reader, pixels, collector = qrCollector) {
    const z = window.ZXing;
    let { width, height } = pixels;
    let grey = new Uint8ClampedArray(width * height);
    for (let i = 0, j = 0; i < grey.length; i++, j += 4)
        grey[i] = (pixels.data[j] + 2 * pixels.data[j + 1] + pixels.data[j + 2]) / 4;
    let r,
        turns = 0;
    // A valid QR grid may be missed by the bundled detector in one orientation.
    // Retry exact quarter-turns, without resampling or modifying payload bytes.
    for (;;) {
        try {
            r = reader.decode(
                new z.BinaryBitmap(
                    new z.HybridBinarizer(new z.RGBLuminanceSource(grey, width, height))
                )
            );
            break;
        } catch (_) {
            if (turns === 3) return null;
            // Let the browser render or handle input before retrying a large crop.
            if (grey.length >= 1_000_000) await new Promise((resolve) => setTimeout(resolve, 0));
            const rotated = new Uint8ClampedArray(grey.length);
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++)
                    rotated[x * height + height - 1 - y] = grey[y * width + x];
            grey = rotated;
            [width, height] = [height, width];
            turns++;
        }
    }
    const pts = r.getResultPoints();
    const point = (p) => {
        let x = p.getX(),
            y = p.getY(),
            w = width,
            h = height;
        // Restore the original crop coordinates for the existing multi-QR mask.
        for (let i = 0; i < turns; i++) {
            [x, y] = [y, w - 1 - x];
            [w, h] = [h, w];
        }
        return { x, y };
    };
    let corners = null;
    if (pts?.length >= 3) {
        const [bl, tl, tr] = pts.slice(0, 3).map(point),
            u = { x: tr.x - tl.x, y: tr.y - tl.y },
            v = { x: bl.x - tl.x, y: bl.y - tl.y };
        // Finder centres, not corners. Approximate a mask to search another
        // code; overlapping crops below provide an independent retry.
        corners = [
            [-0.27, -0.27],
            [1.27, -0.27],
            [1.27, 1.27],
            [-0.27, 1.27]
        ].map(([a, b]) => ({ x: tl.x + a * u.x + b * v.x, y: tl.y + a * u.y + b * v.y }));
    }
    requireAccess();
    return { value: collector.add(QRSupport.part(r, z)), corners };
}
async function getDetector() {
    if (!detectorPromise)
        detectorPromise = (async () => {
            try {
                if (
                    'BarcodeDetector' in window &&
                    (await BarcodeDetector.getSupportedFormats()).includes('qr_code')
                )
                    return new BarcodeDetector({ formats: ['qr_code'] });
            } catch (_) {}
            return null;
        })();
    return detectorPromise;
}
function qrText(result) {
    if (!result.binaryData?.length) return result.data;
    const bytes = Uint8Array.from(result.binaryData);
    for (const encoding of ['utf-8', 'shift_jis'])
        try {
            const v = new TextDecoder(encoding, { fatal: true }).decode(bytes);
            if (!v.includes('\uFFFD')) return v;
        } catch (_) {}
    return result.data;
}
async function openQRImage(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            const bitmap = await createImageBitmap(file);
            return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
        } catch (_) {
            // Safari and some mobile formats can be displayed by an HTML image
            // even when ImageBitmap decoding is unavailable.
        }
    }
    const url = URL.createObjectURL(file);
    try {
        const image = new Image();
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = reject;
            image.src = url;
        });
        return {
            image,
            width: image.naturalWidth,
            height: image.naturalHeight,
            close: () => { image.removeAttribute('src'); URL.revokeObjectURL(url); }
        };
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
}
async function decodeFile(file, collector = qrCollector) {
    if (file.size > 15 * 1024 * 1024) throw Error('ファイルは15MB以下にしてください');
    if (
        !file.type.startsWith('image/') &&
        !/\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name)
    ) {
        const bytes = await file.arrayBuffer();
        let value;
        try {
            value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (_) {
            value = new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
        }
        if (!value.trim()) throw Error('CSV・文字列の内容が空です');
        return [value];
    }
    const detector = await getDetector();
    const zxing = zxingAvailable();
    if (!detector && !zxing && typeof window.jsQR !== 'function')
        throw Error(
            'QR画像の読み取り非対応です。同梱デコーダの導入またはCSV・文字列を使用してください。'
        );
    let image;
    try {
        image = await openQRImage(file);
    } catch (_) {
        throw Error('画像を開けませんでした。端末でJPEGまたはPNGに変換し、選び直してください。');
    }
    try {
        if (image.width * image.height > 30000000)
            throw Error('画像は3000万画素以下にしてください。QR周辺を切り出してください。');
        const results = new Set();
        let decoded = false;
        if (detector && !zxing)
            try {
                for (const r of await detector.detect(image.image))
                    if (r.rawValue) results.add(r.rawValue);
            } catch (_) {}
        if (zxing || typeof window.jsQR === 'function') {
            const reader = zxing ? new window.ZXing.QRCodeReader() : null;
            const canvas = document.createElement('canvas'),
                ctx = canvas.getContext('2d', { willReadFrequently: true });
            // Full image at adaptive scale then overlapping tiles at original resolution. No external calls.
            const regions = [[0, 0, image.width, image.height]];
            const tile = 1600,
                step = 1200;
            if (image.width > tile || image.height > tile)
                for (let y = 0; y < image.height; y += step)
                    for (let x = 0; x < image.width; x += step)
                        regions.push([
                            x,
                            y,
                            Math.min(tile, image.width - x),
                            Math.min(tile, image.height - y)
                        ]);
            // Wide or tall two-up images need crops that retain the entire short edge.
            if (zxing && image.width >= 200 && image.height >= 200) {
                if (image.width >= 1.5 * image.height) {
                    const half = Math.ceil(image.width / 2);
                    regions.push(
                        [0, 0, half, image.height],
                        [image.width - half, 0, half, image.height]
                    );
                } else if (image.height >= 1.5 * image.width) {
                    const half = Math.ceil(image.height / 2);
                    regions.push(
                        [0, 0, image.width, half],
                        [0, image.height - half, image.width, half]
                    );
                }
            }
            // Small multi-code photos: overlapping half-image crops as fallback.
            if (zxing && image.width >= 200 && image.height >= 200) {
                const w = Math.ceil(image.width * 0.65),
                    h = Math.ceil(image.height * 0.65);
                for (const y of [0, image.height - h])
                    for (const x of [0, image.width - w]) regions.push([x, y, w, h]);
            }
            for (const [x, y, w, h] of regions) {
                const scale = Math.min(1, 1800 / Math.max(w, h));
                canvas.width = Math.max(1, Math.round(w * scale));
                canvas.height = Math.max(1, Math.round(h * scale));
                ctx.drawImage(image.image, x, y, w, h, 0, 0, canvas.width, canvas.height);
                for (let n = 0; n < 12; n++) {
                    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    let hit;
                    if (zxing) hit = await zxingRead(reader, pixels, collector);
                    else {
                        const r = window.jsQR(pixels.data, pixels.width, pixels.height, {
                            inversionAttempts: 'attemptBoth'
                        });
                        if (r)
                            hit = {
                                value: qrText(r),
                                corners: r.location
                                    ? [
                                          r.location.topLeftCorner,
                                          r.location.topRightCorner,
                                          r.location.bottomRightCorner,
                                          r.location.bottomLeftCorner
                                      ]
                                    : null
                            };
                    }
                    if (!hit) break;
                    if (typeof hit.value === 'string' && !hit.value.trim())
                        throw Error('QRの内容が空です');
                    decoded = true;
                    if (hit.value) results.add(hit.value);
                    const pts = hit.corners;
                    if (!pts) break;
                    ctx.fillStyle = '#fff';
                    ctx.beginPath();
                    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
                    ctx.closePath();
                    ctx.fill();
                }
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
            canvas.width = canvas.height = 0;
        }
        if (!results.size && !decoded)
            throw Error(
                'QRコードを検出できませんでした。明るい場所で撮影・切り出しを試してください。'
            );
        return [...results];
    } finally {
        image.close();
    }
}
function invalidateImportPreview() {
    preview = null;
    for (const draft of importDraft.values()) draft.confirmed = false;
}
function acceptImport(values, collector = qrCollector) {
    requireAccess();
    if (values.some((value) => typeof value !== 'string' || !value.trim()))
        throw Error('データの内容が空です');
    const added = [...new Set(values)].filter((value) => !sources.includes(value));
    if (added.some((value) => value.length > 200000))
        throw Error('1データ20万文字まで取り込めます');
    if (sources.length + added.length > 100) throw Error('一度に100件まで取り込めます');
    if (
        added.length ||
        JSON.stringify(qrCollector.pending()) !== JSON.stringify(collector.pending())
    )
        invalidateImportPreview();
    sources.push(...added);
    qrCollector = collector;
}
function importProgress(sa) {
    return 'QR連結 ' + sa.received + ' / ' + sa.total + '、不足：' + sa.missing.join(', ');
}
function importCandidateSummary() {
    const pending = qrCollector.pending();
    return '取り込み候補 ' + sources.length + ' 件' +
        (pending ? ' ／ ' + importProgress(pending) : '');
}
function importReviewSummary(result) {
    const registered = result.documents.filter((d) => d.duplicate).length;
    return '解析結果：登録前確認 ' + (result.documents.length - registered) + ' 件、登録済み ' +
        registered + ' 件、JAHIS分割待ち ' + result.pending.length + ' 組、エラー ' +
        (result.errors || []).length + ' 件' +
        (qrCollector.pending() ? '、連結QR未完了 1 組' : '');
}
function allImportDocumentsRegistered() {
    return Boolean(preview && preview.documents.length &&
        preview.documents.every((d) => d.duplicate) &&
        !preview.pending.length && !(preview.errors || []).length &&
        !qrCollector.pending());
}
function importCompletionReady() {
    return allImportDocumentsRegistered() && !pasteDraft.trim() && !pendingId();
}
function importCompletionNotice() {
    if (pasteDraft.trim()) return '貼り付け中の文字列を追加するか、入力を消去してください。';
    if (pendingId()) return '未確定の保存があります。設定で保存結果を確認してください。';
    return '登録状態を再確認してから、今回の候補だけを片づけます。';
}
function canFinishImport() {
    // Core.cancelImport removes all lots for this hash; view() exposes all
    // current lots even when balance is zero, but does not expose imports.
    // A stale preview.duplicate (e.g. cancellation on another device) alone
    // must never authorize discarding staged QR content.
    return importCompletionReady() && preview.documents.every((d) => {
        const count = d.visits?.reduce((total, visit) => total + visit.items.length, 0) || 0;
        return count > 0 && data.lots.filter((lot) => lot.importHash === d.hash).length === count;
    });
}
function clearImportDraft() {
    sources = [];
    preview = null;
    pasteDraft = '';
    importDraft.clear();
    qrCollector.reset();
}
// One explicit session can collect multiple QR codes. Only genuinely new
// candidates/SA parts extend the deadline, and the camera stays on until stopped.
let liveCamera = null;
function updateLiveProgress(session) {
    if (!session.progressNode) return;
    const message = importCandidateSummary();
    if (session.progressNode.textContent !== message) session.progressNode.textContent = message;
}
function liveStatus(session, message, error = false) {
    // Avoid repeating aria-live notifications for the same code/error in every frame.
    if (session.lastMessage === message && session.lastError === error) return;
    session.lastMessage = message;
    session.lastError = error;
    status(message, error);
    if (session.messageNode) {
        session.messageNode.textContent = message;
        session.messageNode.className = error ? 'warn' : 'muted';
    }
}
function armLiveDeadline(session) {
    clearTimeout(session.deadline);
    session.deadline = setTimeout(() => {
        if (liveCamera === session)
            stopLiveCamera('時間内に新しいQRを読み取れませんでした。読み取った候補は保持しています。再試行または撮影済み画像を追加してください。', true, true);
    }, 60000);
}
function stopLiveCamera(message = '', error = false, refreshView = false) {
    const session = liveCamera;
    if (!session) return;
    liveCamera = null; // Invalidate any permission/decode promise still pending.
    document.body.removeAttribute?.('data-live-camera');
    clearTimeout(session.timer);
    clearTimeout(session.deadline);
    if (session.stream) {
        for (const track of session.stream.getTracks()) track.stop();
    }
    session.video.pause();
    session.video.srcObject = null;
    session.canvas.width = session.canvas.height = 0;
    const restoreFocus = session.panel.contains(document.activeElement);
    session.panel.hidden = true;
    for (const [control, disabled] of session.lockedControls) control.disabled = disabled;
    if (session.draftArea) session.draftArea.hidden = false;
    session.start.disabled = busy || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !zxingAvailable();
    session.stop.disabled = true;
    if (!accessDenied && page === '取り込み') {
        if (refreshView) render(); // liveCamera is null; render will not stop again.
        if (message) status(message, error);
        if (restoreFocus && !document.hidden)
            (refreshView ? $('importLiveCamera') : session.start)?.focus({ preventScroll: true });
    }
}
function cameraError(e) {
    if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError' || e.name === 'SecurityError')
        return 'カメラの利用が拒否されました。ブラウザの権限を確認するか、撮影済み画像を追加してください。';
    if (e.name === 'NotFoundError' || e.name === 'DevicesNotFoundError')
        return 'カメラが見つかりません。撮影済み画像またはCSVを追加してください。';
    if (e.name === 'NotReadableError' || e.name === 'TrackStartError' || e.name === 'AbortError')
        return 'カメラを起動できません。他のアプリを閉じて再試行するか、撮影済み画像を追加してください。';
    return 'カメラを利用できません。撮影済み画像またはCSVを追加してください。';
}
async function scanLiveFrame(session) {
    if (liveCamera !== session || accessDenied) return;
    try {
        if (session.video.readyState >= 2 && session.video.videoWidth && session.video.videoHeight) {
            const w = session.video.videoWidth, h = session.video.videoHeight;
            const scale = Math.min(1, 1600 / Math.max(w, h));
            session.canvas.width = Math.max(1, Math.round(w * scale));
            session.canvas.height = Math.max(1, Math.round(h * scale));
            const ctx = session.canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(session.video, 0, 0, session.canvas.width, session.canvas.height);
            const staged = qrCollector.fork();
            try {
                const hit = await zxingRead(
                    session.reader, ctx.getImageData(0, 0, session.canvas.width, session.canvas.height), staged
                );
                if (liveCamera !== session || accessDenied) return;
                if (hit) {
                    if (typeof hit.value === 'string' && !hit.value.trim()) throw Error('QRの内容が空です');
                    const before = JSON.stringify(qrCollector.pending());
                    const count = sources.length;
                    acceptImport(hit.value ? [hit.value] : [], staged);
                    const progress = qrCollector.pending();
                    const unchanged = before === JSON.stringify(progress) && count === sources.length;
                    if (!unchanged) armLiveDeadline(session);
                    updateLiveProgress(session);
                    liveStatus(session, unchanged
                        ? '読み取り済みのQRです。次のQRを映してください。'
                        : progress
                          ? importProgress(progress) + '。次のQRを映してください。'
                          : '読み取り完了：' + sources.length + '件（候補）。続けて次のQRを映してください。');
                }
            } catch (error) {
                // Reject only the attempted frame. Its staged collector was not
                // accepted; prior candidates/SA parts and the stream are retained.
                if (liveCamera !== session || accessDenied) return;
                liveStatus(session, '読み取りエラー：' + error.message + '。別のQRを映すかカメラを停止してください。', true);
            }
        }
        if (liveCamera === session) session.timer = setTimeout(() => scanLiveFrame(session), 450);
    } catch (_) {
        // Fatal canvas/stream failure, unlike a rejected QR payload.
        if (liveCamera === session)
            stopLiveCamera('カメラ映像を処理できません。再試行または撮影済み画像を追加してください。', true, true);
    }
}
async function startLiveCamera(panel, video, start, stop, progressNode, draftArea, otherControls = [], messageNode) {
    if (liveCamera || busy || accessDenied || document.hidden || page !== '取り込み') return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !zxingAvailable()) {
        status('ライブカメラを利用できません。撮影ボタンまたは撮影済み画像・CSVを使用してください。', true);
        return;
    }
    const lockedControls = [...otherControls, ...(draftArea ? draftArea.querySelectorAll('button,input,textarea,select') : [])]
        .map(control => [control, control.disabled]);
    const session = {
        panel, video, start, stop, progressNode, draftArea, lockedControls, messageNode,
        canvas: document.createElement('canvas'), reader: new window.ZXing.QRCodeReader(),
        stream: null, timer: null, deadline: null, lastMessage: null, lastError: false
    };
    liveCamera = session;
    document.body.setAttribute?.('data-live-camera', 'true');
    for (const [control] of lockedControls) control.disabled = true;
    if (draftArea) draftArea.hidden = true;
    panel.hidden = false;
    start.disabled = true;
    stop.disabled = false;
    // The start button is now disabled. Move focus to the visible, explicit way
    // to end a permission prompt/session, including on short landscape screens.
    stop.focus?.({ preventScroll: true });
    stop.scrollIntoView?.({ block: 'nearest' });
    updateLiveProgress(session);
    liveStatus(session, '背面カメラの起動を待っています。');
    // Stop even if a permission prompt or playback never completes.
    armLiveDeadline(session);
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        if (liveCamera !== session || accessDenied || document.hidden || page !== '取り込み') {
            stream.getTracks().forEach((track) => track.stop());
            if (liveCamera === session) stopLiveCamera('', false, true);
            return;
        }
        session.stream = stream;
        for (const track of stream.getVideoTracks()) {
            track.addEventListener('ended', () => {
                if (liveCamera === session)
                    stopLiveCamera('カメラが停止しました。読み取った候補は保持しています。再試行または撮影済み画像を追加してください。', true, true);
            });
        }
        video.srcObject = stream;
        await video.play();
        if (liveCamera !== session) return;
        // Permission/playback and active-scan deadlines are separate.
        armLiveDeadline(session);
        liveStatus(session, 'QRコードを映してください。続けて読み取れます。');
        scanLiveFrame(session);
    } catch (error) {
        if (liveCamera === session) stopLiveCamera(cameraError(error), true, true);
    }
}
function importPage(p) {
    p.append(
        pageHeader('QR / CSV 取り込み'),
        muted('読み取り → 内容を確認 → 登録。QR画像は端末内で解析し、確認前には登録しません。')
    );
    const c = card();
    c.append(
        el('h3', '1. QR・CSVを追加', 'import-step-label'),
        muted('連結QRは同じ調剤の1組ずつ読み取ってください。')
    );
    const draftArea = el('div');
    const draftCard = card();
    draftCard.append(el('h3', '2. 取り込み候補を確認', 'import-step-label'));
    draftArea.append(draftCard);
    const f = el('input');
    f.type = 'file';
    f.multiple = true;
    f.accept = 'image/*,.csv,.txt';
    f.setAttribute('aria-label', 'QR画像・CSVファイル');
    const camera = el('input');
    camera.type = 'file';
    camera.accept = 'image/*';
    camera.setAttribute('capture', 'environment');
    camera.hidden = true;
    const shoot = button(sources.length || qrCollector.pending() ? '次を撮る' : 'QRを撮る', () => {
        if (liveCamera) return;
        camera.click();
    });
    shoot.id = 'importCamera';
    const livePanel = el('div', undefined, 'cameraPanel');
    livePanel.hidden = true;
    const video = el('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.disableRemotePlayback = true;
    video.setAttribute('aria-label', 'QR読み取り用カメラ映像');
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    const liveProgress = muted('');
    liveProgress.id = 'liveImportProgress';
    liveProgress.classList.add('import-summary');
    const liveNotice = muted('');
    liveNotice.id = 'liveImportStatus';
    // The page-level status already announces these messages to screen readers.
    liveNotice.setAttribute('aria-hidden', 'true');
    const liveStart = button(sources.length || qrCollector.pending() ? '次のQRを映す' : 'ライブカメラで読む', () =>
        startLiveCamera(livePanel, video, liveStart, liveStop, liveProgress, draftArea, [shoot, f, camera], liveNotice)
    );
    liveStart.id = 'importLiveCamera';
    const liveStop = button('カメラを停止', () => {
        stopLiveCamera('カメラを停止しました。読み取った候補は保持しています。', false, true);
        $('importLiveCamera')?.focus({ preventScroll: true });
    }, true);
    liveStop.id = 'importLiveStop';
    liveStop.disabled = true;
    livePanel.append(
        add(el('div', undefined, 'row action-row import-scanner-actions'), liveProgress, liveStop),
        video,
        liveNotice,
        muted('QR全体を映し、次のQRへ進んでください。候補を確認する前にカメラを停止します。')
    );
    const liveAvailable = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && zxingAvailable();
    liveStart.disabled = !liveAvailable;
    shoot.classList.add('secondary');
    const fileLabel = el('label', '撮影済みQR画像・CSV・テキスト');
    fileLabel.append(f);
    const alternatives = el('div', undefined, 'import-alternatives');
    alternatives.append(
        el('h3', 'その他の読み取り方法'),
        muted('ライブカメラが使えない場合はこちらを利用できます。複数ファイルも選べます。'),
        actionGroup(shoot), fileLabel, camera
    );
    const details = el('details');
    details.append(
        el('summary', '対応形式・読み取り方式'),
        muted('QR読み取り方式：' + qrModeLabel()),
        muted('連結QRは全連番と原本の内容を確認してください。非対応形式や不明なデータは取り込めません。ZXingが利用できない場合は連結QRを取り込まないでください。')
    );
    const fileSummary = el('p', '', 'import-file-summary');
    fileSummary.id = 'importFileSummary';
    fileSummary.hidden = true;
    c.append(
        add(el('div', undefined, 'actions import-primary'), liveStart),
        !liveAvailable ? muted('この環境ではライブカメラを利用できません。以下の方法で追加できます。') : muted('同じカメラ起動中に複数のQRを続けて読み取れます。'),
        livePanel, alternatives, fileSummary, details
    );
    const readSelection = async (input) => {
        if (liveCamera) return;
        const files = Array.from(input.files);
        if (!files.length || busy || accessDenied) return;
        input.value = '';
        const restoreFocus = input === camera && document.activeElement === shoot;
        await run(async () => {
            const errors = [];
            let successes = 0, unchanged = 0;
            for (const [i, file] of files.entries()) {
                status('読み取り中 ' + (i + 1) + ' / ' + files.length + '：' + file.name);
                try {
                    // Commit a whole photo only after all decoded values fit the batch.
                    const staged = qrCollector.fork();
                    const before = importCandidateSummary();
                    acceptImport(await decodeFile(file, staged), staged);
                    if (before === importCandidateSummary()) unchanged++;
                    else successes++;
                } catch (e) {
                    requireAccess();
                    errors.push(file.name + ': ' + e.message);
                }
            }
            render();
            const detail = $('importFileSummary');
            detail.textContent = 'ファイル読み取り：追加・進捗あり ' + successes + '件、追加なし（重複等）' + unchanged +
                '件、失敗 ' + errors.length + '件。';
            detail.classList.toggle('warn', Boolean(errors.length));
            detail.hidden = false;
            const progress = qrCollector.pending();
            status(errors.length ? errors.join('\n') :
                progress ? importProgress(progress) : '読み取り完了：' + sources.length + '件', Boolean(errors.length));
        });
        if (restoreFocus && document.activeElement === document.body) {
            const next = $('importCamera');
            next?.focus({ preventScroll: true });
            next?.scrollIntoView({ block: 'nearest' });
        }
    };
    f.onchange = () => readSelection(f);
    camera.onchange = () => readSelection(camera);
    const paste = field(draftCard, 'QRの内容またはCSVを貼り付け', pasteDraft, 'textarea', false);
    draftCard.append(actionGroup(
        button('文字列を追加', () => {
            if (liveCamera) return;
            if (paste.value.trim()) {
                if (sources.includes(paste.value)) {
                    status('追加済みのデータです');
                    return;
                }
                try {
                    acceptImport([paste.value]);
                } catch (error) {
                    status(error.message, true);
                    return;
                }
                pasteDraft = '';
                render();
                status('文字列を追加しました。' + importCandidateSummary());
            }
        })
    ));
    const candidateSummary = el('p', '取り込み候補 ' + sources.length + ' 件', 'import-summary');
    candidateSummary.id = 'importCandidateSummary';
    const candidateNotice = el('p', '', 'warn import-error');
    candidateNotice.id = 'importCandidateNotice';
    candidateNotice.hidden = true;
    draftCard.append(candidateSummary, candidateNotice);
    const sa = qrCollector.pending();
    if (sa) draftCard.append(
        el('p', importProgress(sa), 'warn'),
        muted('連結QRが途中です。不足分を読み取るまでこの組は解析・登録できません。')
    );
    if (qrCollector.hasState())
        draftCard.append(actionGroup(
            dangerButton(
                'QR連結の読み取り状態をリセット',
                () => {
                    if (liveCamera || busy) return;
                    if (pendingId()) {
                        status('未確定の保存があります。設定で保存結果を確認してください。', true);
                        return;
                    }
                    if (qrCollector.pending()) {
                        if (!window.confirm('読み取り途中の連結QRをリセットしますか？読み取った連番だけが失われ、取り込み候補と登録済みデータは残ります。')) return;
                        invalidateImportPreview();
                    }
                    qrCollector.reset();
                    render();
                    status('連結QRの状態をリセットしました。' + importCandidateSummary());
                }
            )
        ));
    sources.forEach((s, i) => {
        const r = row('action-row');
        r.append(
            el('span', 'データ ' + (i + 1) + ' ／ ' + s.length + '文字'),
            dangerButton(
                '除外',
                () => {
                    if (liveCamera) return;
                    if (pendingId()) {
                        status('未確定の保存があります。設定で保存結果を確認してから候補を除外してください。', true);
                        return;
                    }
                    qrCollector.exclude(sources[i]);
                    sources.splice(i, 1);
                    invalidateImportPreview();
                    status('');
                    render();
                }
            )
        );
        draftCard.append(r);
    });
    const analyze = button('解析・確認', () => {
        if (busy || liveCamera || !sources.length) return;
        if (qrCollector.pending() && !window.confirm('連結QRが途中です。未完了の連結は保持されますが、今回は読み取れた候補だけを解析しますか？')) return;
        run(async () => {
            preview = await api('previewImport', sources);
            render();
            status('解析完了', Boolean(preview.pending.length || (preview.errors || []).length || qrCollector.pending()));
        });
    });
    analyze.id = 'importAnalyze';
    analyze.disabled = sources.length === 0;
    const hasDraft = () =>
        Boolean(
            sources.length || pasteDraft || qrCollector.hasState() || preview || importDraft.size
        );
    const clear = dangerButton(
        '全クリア',
        () => {
            if (liveCamera || busy || !hasDraft()) return;
            if (pendingId()) {
                status('未確定の保存があります。設定から保存結果を確認してから候補を消去してください。', true);
                return;
            }
            if (!window.confirm('入力中の内容と取り込み候補をすべて消去しますか？登録済みのデータは消去されません。')) return;
            clearImportDraft();
            render();
            status('入力中の候補を消去しました。登録済みのデータは変更していません。');
        }
    );
    clear.disabled = !hasDraft();
    paste.oninput = () => {
        if (liveCamera) return;
        pasteDraft = paste.value;
        clear.disabled = !hasDraft();
        const finish = $('importFinish');
        if (finish) {
            finish.disabled = !importCompletionReady();
            $('importFinishNotice').textContent = importCompletionNotice();
        }
    };
    draftCard.append(actionGroup(analyze, clear));
    p.append(c, draftArea);
    if (!preview) return;
    const review = el('div', undefined, 'import-review');
    review.append(el('h3', '3. 解析結果を確認して登録', 'import-step-label'));
    const reviewSummary = el('p', importReviewSummary(preview), 'import-summary');
    reviewSummary.id = 'importReviewSummary';
    review.append(reviewSummary);
    if (qrCollector.pending() || preview.pending.length || (preview.errors || []).length)
        review.append(el('p', '未完了・エラーの候補は登録対象外です。続きのQRを追加するか、該当候補を確認してください。', 'warn'));
    draftArea.append(review);
    const duplicateCount = preview.documents.filter((d) => d.duplicate).length;
    if (duplicateCount) draftArea.append(muted('登録済み・完了：' + duplicateCount + '件'));
    for (const err of preview.errors || [])
        draftArea.append(
            add(
                card(),
                el(
                    'p',
                    'データ ' + err.indices.map((i) => i + 1).join(', ') + '：' + err.message,
                    'warn'
                )
            )
        );
    for (const x of preview.pending)
        draftArea.append(
            add(
                card(),
                el('p', 'JAHIS分割（911） ' + x.received + ' / ' + x.total + '（ID ' + x.id + '）', 'warn'),
                ...(x.missing?.length ? [muted('不足連番：' + x.missing.join(', '))] : [])
            )
        );
    for (const d of preview.documents) {
        if (d.duplicate) {
            const registered = data.lots.filter((x) => x.importHash === d.hash);
            if (registered.length) {
                const c = add(
                    card(),
                    el('h3', '登録済みの調剤'),
                    muted(d.visits.map((v) => v.date + ' ' + v.pharmacy).join(' / '))
                );
                const scheduleActions = actionGroup(...registered.map(l =>
                    button(l.name + ' の服薬予定を設定', () => { if (!liveCamera) scheduleEdit(l); }, true)));
                scheduleActions.className = 'actions actions--stack';
                c.append(scheduleActions);
                draftArea.append(c);
            }
            continue;
        }
        const draft = importDraft.get(d.hash) || { quantities: [], confirmed: false };
        importDraft.set(d.hash, draft);
        const box = card();
        const inlineError = el('p', '', 'warn import-error');
        inlineError.hidden = true;
        // The global status is already announced by its live region; this
        // visible copy beside the relevant button must not announce twice.
        const showInlineError = (message = '') => {
            inlineError.textContent = message;
            inlineError.hidden = !message;
        };
        box.append(muted('登録前の調剤データ'), el('h3', d.version));
        const qs = [];
        const basisAt = draft.basisAt || nowLocal();
        const basisInput = field(box, '実在庫の基準日時（日本時間）', basisAt, 'datetime-local');
        draft.basisAt = basisAt;
        basisInput.oninput = () => {
            if (liveCamera) return;
            draft.basisAt = basisInput.value;
            draft.confirmed = confirmed.checked = false;
            showInlineError();
        };
        for (const v of d.visits) {
            box.append(el('p', v.date + ' ' + v.pharmacy + ' ' + v.hospital));
            for (const m of v.items) {
                const b = add(
                    el('div', undefined, 'line'),
                    el('strong', m.name),
                    muted(
                        '原本：' +
                            m.dose +
                            ' ' +
                            m.unit +
                            ' ／ ' +
                            m.count +
                            ' ' +
                            m.countUnit +
                            ' ／ ' +
                            m.usage
                    )
                );
                const q = field(
                    b,
                    '確認した実在庫（' + m.unit + '）',
                    m.suggested === null ? '' : String(m.suggested),
                    'number'
                );
                const index = qs.length;
                if (draft.quantities[index] !== undefined) q.value = draft.quantities[index];
                q.oninput = () => {
                    if (liveCamera) return;
                    draft.quantities[index] = q.value;
                    draft.confirmed = confirmed.checked = false;
                    showInlineError();
                };
                qs.push(q);
                box.append(b);
            }
        }
        let confirmed = el('input');
        confirmed.type = 'checkbox';
        confirmed.checked = draft.confirmed;
        confirmed.onchange = () => {
            if (liveCamera) return;
            draft.confirmed = confirmed.checked;
            showInlineError();
        };
        const label = el('label', ' 調剤量・実残数・本人のデータであることを確認した');
        label.prepend(confirmed);
        box.append(
            label,
            muted(
                '基準日時時点の実在庫を入力してください。基準日時より前の服薬は二重減算防止のため登録できません。'
            )
        );
        const b = button('このデータを登録', () => {
            if (busy || liveCamera) return;
            if (!confirmed.checked) {
                showInlineError('数量と確認欄を確認してください');
                status('数量と確認欄を確認してください', true);
                confirmed.focus();
                return;
            }
            if (!basisInput.reportValidity() || qs.some((q) => !q.reportValidity())) {
                showInlineError('実在庫の基準日時と数量を確認してください');
                status('数量と確認欄を確認してください', true);
                return;
            }
            showInlineError();
            run(async () => {
                const payload = {
                    sources: d.indices.map((i) => sources[i]),
                    hash: d.hash,
                    quantities: qs.map((q) => q.value),
                    basisAt: basisInput.value + ':00+09:00'
                };
                try {
                    // Keep the request only in this in-memory draft so a render
                    // or navigation does not prevent retry of the same request.
                    const key = JSON.stringify(payload);
                    if (!draft.pendingReq || draft.pendingReq.key !== key) {
                        if (pendingId()) throw Error('未確定の保存があります。同じ内容で再試行するか、設定で保存結果を確認してください。');
                        draft.pendingReq = { key, req: { id: newId(), type: 'import', payload } };
                    }
                    await mutate('import', payload, draft.pendingReq.req);
                } catch (error) {
                    // Preserve staged input and the same request ID for retry.
                    if (!accessDenied) showInlineError(error.message);
                    throw error;
                }
                d.duplicate = true;
                importDraft.delete(d.hash);
                render();
            });
        });
        b.disabled = d.duplicate;
        box.append(inlineError, actionGroup(b));
        draftArea.append(box);
    }
    if (allImportDocumentsRegistered()) {
        const notice = muted(importCompletionNotice());
        notice.id = 'importFinishNotice';
        const finishError = el('p', '', 'warn import-error');
        finishError.hidden = true;
        const complete = add(
            card(),
            el('h3', '取り込みの完了', 'import-step-label'),
            muted('必要な服薬予定を設定したら、今回の候補を片づけて次の取り込みを開始できます。登録済みのデータは残ります。'),
            notice, finishError
        );
        const finish = button('取り込みを完了する', async () => {
            if (busy || liveCamera || !importCompletionReady()) return;
            let finished = false, stale = false;
            await run(async () => {
                try {
                    // Always re-read before discarding a staged source. The
                    // previous duplicate flag can be stale across devices.
                    acceptData(await api('getData'));
                    bookCache = null;
                    if (!canFinishImport()) {
                        invalidateImportPreview();
                        render();
                        const message = '登録状態が変わりました。候補は保持しています。もう一度解析・確認してください。';
                        const warning = $('importCandidateNotice');
                        warning.textContent = message;
                        warning.hidden = false;
                        status(message, true);
                        stale = true;
                        return;
                    }
                    clearImportDraft();
                    render();
                    status('取り込みを完了しました。登録済みのデータはお薬手帳から確認できます。');
                    finished = true;
                } catch (error) {
                    if (!accessDenied) {
                        finishError.textContent = '登録済みの状態を確認できませんでした。候補は保持しています。';
                        finishError.hidden = false;
                    }
                    throw error;
                }
            });
            if (!accessDenied && page === '取り込み' && (finished || stale)) {
                const start = $('importLiveCamera');
                const target = stale ? $('importAnalyze') : start?.disabled ? $('importCamera') : start;
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'nearest' });
            }
        });
        finish.id = 'importFinish';
        finish.disabled = !importCompletionReady();
        complete.classList.add('import-complete');
        complete.append(actionGroup(finish));
        draftArea.append(complete);
    }
}
function manual() {
    dialog(
        '薬剤を手動登録',
        (p) => {
            p.append(
                muted(
                    '基準日時時点の実在庫を登録します。基準より前の服薬は二重減算防止のため登録できません。'
                )
            );
            const name = field(p, '薬剤名・規格'),
                unit = field(p, '単位（錠、g、mL等）', '錠'),
                qty = field(p, '現在の数量', '', 'number'),
                date = field(p, '取得日', data.today, 'date'),
                basis = field(p, '実在庫の基準日時（日本時間）', nowLocal(), 'datetime-local'),
                usage = field(p, '指示・用法', '', 'text', false),
                pharmacy = field(p, '薬局・購入先', '', 'text', false);
            return () => ({
                name: name.value,
                unit: unit.value,
                qty: qty.value,
                date: date.value,
                basisAt: basis.value + ':00+09:00',
                usage: usage.value,
                pharmacy: pharmacy.value
            });
        },
        'manual'
    );
}
const expandedStock = new Map();
function stockPage(p) {
    p.append(pageHeader('在庫管理', [button('薬剤を手動登録', manual), refreshButton('更新')]));
    const search = field(p, '薬剤名・薬局で検索', searchStock, 'search', false);
    const empty = el('input');
    empty.type = 'checkbox';
    empty.checked = showEmpty;
    const label = el('label', '残数ゼロも表示');
    label.prepend(empty);
    p.append(label);
    const list = el('div');
    p.append(list);
    const groups = [...medicationGroups()]
        .map(([key, g]) => {
            const planned = g.lots.find((l) => active(l));
            const per = planned?.schedule.slots.reduce((n, x) => n + x.qty, 0) || 0;
            return { key, g, planned, per };
        })
        .sort(
            (a, b) =>
                Number(lowStock(b.planned, b.g.balance, b.per)) -
                Number(lowStock(a.planned, a.g.balance, a.per))
        );
    function update() {
        if (accessDenied) return;
        list.replaceChildren();
        const term = search.value.trim().normalize('NFKC').toLowerCase();
        for (const { key, g, planned, per } of groups) {
            const visible = g.lots.filter((l) => l.balance > 0 || active(l) || showEmpty);
            if (
                !visible.length ||
                !visible.some((l) =>
                    (l.name + ' ' + l.pharmacy).normalize('NFKC').toLowerCase().includes(term)
                )
            )
                continue;
            const first = visible[0],
                c = card();
            c.append(
                add(
                    row(),
                    el('h3', first.name),
                    el('strong', fmt(g.balance) + ' ' + first.unit, 'big')
                )
            );
            if (planned) {
                c.append(
                    el(
                        'p',
                        g.balance === 0
                            ? '在庫なし'
                            : '予定量による概算：' + (g.balance / per).toFixed(1) + ' 日分',
                        lowStock(planned, g.balance, per) ? 'warn' : 'muted'
                    )
                );
            } else c.append(muted('服薬予定なし'));
            const details = el('details');
            details.append(el('summary', '調剤別の内訳・操作（' + visible.length + '件）'));
            let built = false;
            function buildDetails() {
                if (accessDenied) return;
                if (built) return;
                built = true;
                for (const l of visible) {
                    const section = el('div', undefined, 'line');
                    section.append(
                        add(
                            row(),
                            el('strong', l.date + ' ／ ' + (l.pharmacy || '手動登録')),
                            el('span', fmt(l.balance) + ' ' + l.unit)
                        ),
                        muted(l.usage || '用法なし')
                    );
                    if (l.basisAt)
                        section.append(
                            muted(
                                '在庫基準：' +
                                    new Date(Date.parse(l.basisAt) + 9 * 3600000)
                                        .toISOString()
                                        .slice(0, 19)
                                        .replace('T', ' ') +
                                    '（日本時間）'
                            )
                        );
                    if (active(l)) section.append(muted('服薬予定あり'));
                    const take = button('服用を記録', () => takeDialog([{ lotId: l.id }]));
                    take.disabled = l.balance <= 0;
                    section.append(
                        actionGroup(
                            take,
                            button('服薬予定設定', () => scheduleEdit(l), true),
                            button(
                                '残数調整',
                                () =>
                                    dialog(
                                        '実残数の調整',
                                        (p) => {
                                            p.append(
                                                muted(
                                                    'この棚卸しで在庫基準日時を更新します。これより前の服薬は登録できません。新規棚卸しでは秒単位の基準を使用します。同じ時刻の場合は棚卸し後の服用のみ記録してください。'
                                                )
                                            );
                                            const expectedRevision = data.revision;
                                            const actual = field(
                                                    p,
                                                    '実残数（' + l.unit + '）',
                                                    fmt(l.balance),
                                                    'number'
                                                ),
                                                reason = field(p, '実残数を数え直した理由');
                                            return () => ({
                                                lotId: l.id,
                                                actual: actual.value,
                                                reason: reason.value,
                                                expectedRevision
                                            });
                                        },
                                        'adjust'
                                    ),
                                true
                            )
                        )
                    );
                    details.append(section);
                }
            }
            details.open = expandedStock.get(key) ?? visible.length === 1;
            if (details.open) buildDetails();
            details.ontoggle = () => {
                if (accessDenied || !details.isConnected) return;
                expandedStock.set(key, details.open);
                if (details.open) buildDetails();
            };
            c.append(details);
            list.append(c);
        }
        if (!list.childNodes.length) {
            list.append(muted('該当する在庫はありません。'));
            if (data.lots.length && (term || !showEmpty)) {
                list.append(actionGroup(button('検索条件をリセット', () => {
                    search.value = searchStock = '';
                    empty.checked = showEmpty = true;
                    update();
                }, true)));
            }
        }
    }
    let timer;
    search.oninput = () => {
        searchStock = search.value;
        clearTimeout(timer);
        timer = setTimeout(update, 150);
    };
    empty.onchange = () => {
        showEmpty = empty.checked;
        update();
    };
    update();
}
function bookPage(p) {
    p.append(pageHeader('お薬手帳', [
        button('QR / CSV 取り込み', () => navigate('取り込み')),
        refreshButton('更新')]));
    const q = field(p, '薬剤名・医療機関・薬局・日付', searchBook, 'search', false),
        list = el('div');
    p.append(list);
    let offset = 0;
    const update = () => {
        if (accessDenied || !bookCache) return;
        const expectedRevision = data.revision;
        list.replaceChildren();
        const byImport = new Map();
        for (const l of data.lots) {
            if (!byImport.has(l.importHash)) byImport.set(l.importHash, []);
            byImport.get(l.importHash).push(l);
        }
        const term = q.value.trim().normalize('NFKC').toLowerCase();
        const matches = (l) =>
            [l.name, l.hospital, l.pharmacy, l.date]
                .join(' ')
                .normalize('NFKC')
                .toLowerCase()
                .includes(term);
        const items = (bookCache || [])
            .map((d) => ({ d, lots: byImport.get(d.hash) || [], date: d.visits[0]?.date || '' }))
            .filter((x) => !term || x.lots.some(matches) || x.d.visits.some(matches));
        for (const l of (byImport.get('') || []).filter(matches))
            items.push({ lots: [l], date: l.date });
        items.sort((a, b) => b.date.localeCompare(a.date));
        offset = Math.min(offset, Math.max(0, Math.floor((items.length - 1) / 50) * 50));
        for (const { d, lots } of items.slice(offset, offset + 50)) {
            const c = card();
            if (!d) {
                const l = lots[0];
                c.append(el('h3', l.name), muted(l.date + ' ／ 手動登録 ／ ' + l.usage));
                list.append(c);
                continue;
            }
            for (const [vi, v] of d.visits.entries()) {
                c.append(el('h3', v.date + ' ／ ' + v.pharmacy), muted(v.hospital));
                for (const l of lots.filter((x) => x.visitIndex === vi))
                    c.append(
                        add(
                            el('div', undefined, 'line'),
                            el('strong', l.name),
                            muted(
                                l.dose +
                                    ' ' +
                                    l.unit +
                                    ' ／ ' +
                                    l.usage +
                                    ' ／ ' +
                                    l.count +
                                    ' ' +
                                    l.countUnit
                            )
                        )
                    );
            }
            c.append(actionGroup(
                dangerButton(
                    '取り込み取消',
                    () =>
                        dialog(
                            '取り込みを取り消す',
                            (p) => {
                                p.append(
                                    muted('取消対象：' + d.visits.map(v =>
                                        v.date + ' ／ ' + (v.pharmacy || '薬局情報なし')).join('、')),
                                    muted(
                                        '服薬・在庫調整・有効な予定がない調剤のみ取り消せます。原本と操作履歴は保持します。'
                                    )
                                );
                                return () => ({ hash: d.hash, expectedRevision });
                            },
                            'cancelImport'
                        )
                ),
                button(
                    '原本CSV出力',
                    () =>
                        run(async () =>
                            download(
                                'jahis-' + d.hash.slice(0, 12) + '.csv',
                                await api('getOriginal', d.hash),
                                'text/csv;charset=utf-8'
                            )
                        ),
                    true
                )
            ));
            list.append(c);
        }
        if (!items.length) list.append(muted('該当する調剤履歴はありません。'));
        if (items.length > 50) {
            const prev = button(
                    '前の50件',
                    () => {
                        offset -= 50;
                        update();
                    },
                    true
                ),
                next = button(
                    '次の50件',
                    () => {
                        offset += 50;
                        update();
                    },
                    true
                );
            prev.disabled = offset === 0;
            next.disabled = offset + 50 >= items.length;
            list.append(pagination(prev,
                `${offset + 1}–${Math.min(offset + 50, items.length)} / ${items.length}`, next));
        }
    };
    let timer;
    q.oninput = () => {
        searchBook = q.value;
        offset = 0;
        clearTimeout(timer);
        timer = setTimeout(update, 150);
    };
    if (bookCache) update();
    else {
        list.append(muted('調剤履歴を読み込み中…'));
        api('getBook')
            .then((x) => {
                if (list.isConnected) {
                    bookCache = x;
                    update();
                }
            })
            .catch((e) => {
                if (list.isConnected)
                    list.replaceChildren(
                        el('p', e.message, 'warn'),
                        actionGroup(button('再試行', () => navigate('お薬手帳')))
                    );
            });
    }
}
function historyPage(p) {
    p.append(pageHeader('服薬履歴・在庫履歴', [refreshButton('更新')]));
    const d = field(p, '日付で絞り込み（空欄は全件）', historyDay, 'date', false),
        list = el('div');
    p.append(list);
    const load = async () => {
        const generation = ++historyGeneration;
        list.replaceChildren(muted('履歴を読み込み中…'));
        try {
            const result = await api('getHistory', { day: historyDay, offset: historyOffset });
            if (generation !== historyGeneration || !list.isConnected) return;
            list.replaceChildren();
            const map = new Map(data.lots.map((l) => [l.id, l]));
            for (const x of result.rows) {
                const jst = new Date(Date.parse(x.when) + 9 * 3600000)
                        .toISOString()
                        .slice(0, 16)
                        .replace('T', ' '),
                    c = card();
                c.append(el('h3', jst + (x.void ? ' ／ 取消済み' : '')));
                if (x.kind === 'log') {
                    for (const [index, i] of x.items.entries()) {
                        const l = map.get(i.lotId) || { name: '薬剤情報なし', unit: '' };
                        c.append(
                            el(
                                'p',
                                l.name +
                                    ' ／ ' +
                                    {
                                        taken: '服用 ' + fmt(i.qty) + ' ' + l.unit,
                                        skipped: '見送り',
                                        missed: '飲み忘れ'
                                    }[i.status] +
                                    (i.void ? ' ／ 取消済み' : '')
                            )
                        );
                        if (i.slot) {
                            const [, plannedDay, plannedTime] = i.slot.split('|');
                            c.append(muted('予定：' + plannedDay + ' ' + plannedTime));
                        }
                        if (i.allocations)
                            c.append(
                                muted(
                                    '使用内訳：' +
                                        i.allocations
                                            .map(
                                                (a) =>
                                                    (map.get(a.lotId)?.date || '調剤日不明') +
                                                    ' ' +
                                                    fmt(a.qty) +
                                                    ' ' +
                                                    l.unit
                                            )
                                            .join(' ／ ')
                                )
                            );
                        if (!x.void && !i.void)
                            c.append(actionGroup(
                                dangerButton(
                                    'この薬剤の記録を取り消す',
                                    () =>
                                        dialog(
                                            '記録を取り消す',
                                            (p) => {
                                                p.append(
                                                    muted(
                                                        l.name +
                                                            ' の記録のみ取消します。必要に応じて再登録してください。'
                                                    ),
                                                    muted('実際の日時：' + jst + '（日本時間）'),
                                                    ...(i.slot ? [muted('予定：' + i.slot.split('|').slice(1).join(' '))] : [])
                                                );
                                                return () => ({ target: x.id, indices: [index] });
                                            },
                                            'undo'
                                        )
                                )
                            ));
                    }
                } else {
                    const l = map.get(x.lotId) || { name: '薬剤情報なし', unit: '' };
                    c.append(
                        el(
                            'p',
                            l.name +
                                ' ／ 在庫調整 ' +
                                fmt(x.delta) +
                                ' ' +
                                l.unit +
                                ' ／ ' +
                                x.reason
                        )
                    );
                }
                list.append(c);
            }
            if (!result.total) list.append(muted('該当する記録はありません。'));
            const prev = button(
                    '前の50件',
                    () => {
                        historyOffset = Math.max(0, historyOffset - 50);
                        load();
                    },
                    true
                ),
                next = button(
                    '次の50件',
                    () => {
                        historyOffset += 50;
                        load();
                    },
                    true
                );
            prev.disabled = historyOffset === 0;
            next.disabled = historyOffset + 50 >= result.total;
            list.append(pagination(prev,
                result.total
                    ? `${historyOffset + 1}–${Math.min(historyOffset + 50, result.total)} / ${result.total}`
                    : '0 件', next));
        } catch (e) {
            if (generation === historyGeneration && list.isConnected)
                list.replaceChildren(el('p', e.message, 'warn'), actionGroup(button('再試行', load, true)));
        }
    };
    d.onchange = () => {
        historyDay = d.value;
        historyOffset = 0;
        load();
    };
    load();
}
function licenseCard() {
    const links = el('div', undefined, 'license-links');
    for (const [href, label] of [
        ['/licenses/zxing.txt', 'ZXing（Apache-2.0）'],
        ['/licenses/ts-custom-error.txt', 'ts-custom-error（MIT）'],
        ['/licenses/zxing-text-encoding.md', 'ZXing Text Encoding（Unlicense / Apache-2.0）']
    ]) {
        const a = el('a', label);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        links.append(a);
    }
    return add(card(), el('h3', 'オープンソースライセンス'), muted('QR読み取りに使用するライブラリの利用条件です。'), links);
}
function settingsPage(p) {
    const theme = el('select');
    theme.setAttribute('aria-label', 'テーマ');
    for (const [v, t] of [
        ['system', 'システム'],
        ['light', 'ライト'],
        ['dark', 'ダーク']
    ]) {
        const o = el('option', t);
        o.value = v;
        theme.append(o);
    }
    theme.value = document.documentElement.dataset.theme || 'system';
    theme.onchange = () => {
        document.documentElement.dataset.theme = theme.value;
        try {
            localStorage.setItem('okusuri.theme', theme.value);
        } catch (_) {}
    };
    const restore = el('input');
    restore.type = 'file';
    restore.accept = '.json,application/json';
    restore.setAttribute('aria-label', 'バックアップファイル');
    const canRestore = data.revision === 1;
    restore.disabled = !canRestore;
    const restoreButton = button(
        '復元を確認',
        () =>
            run(async () => {
                if (data.revision !== 1) throw Error('既存台帳には復元できません。');
                if (!restore.files.length)
                    throw Error('バックアップファイルを選択してください');
                if (restore.files[0].size > 32000000) throw Error('ファイルが大きすぎます');
                if (!window.confirm('空の台帳に復元しますか？')) return;
                acceptData(
                    await api('restoreBackup', await restore.files[0].text(), '空の台帳に復元')
                );
                bookCache = null;
                render();
                status('復元しました');
            }),
        true
    );
    restoreButton.disabled = !canRestore;
    const restoreCard = add(
        card(),
        el('h3', 'バックアップ復元（空の台帳専用）'),
        muted(
            'このSitesの空の台帳にだけ復元できます。既存データを上書きしません。'
        ),
        ...(canRestore ? [] : [el('p', '現在の台帳には記録があるため復元できません。', 'muted')]),
        labeledControl('バックアップファイル', restore),
        actionGroup(restoreButton)
    );
    const pending = Boolean(pendingId());
    const checkPending = button('保存結果を確認', () => run(async () => {
        await recover();
        if (!pendingId()) render();
    }), true);
    const clearPending = dangerButton('未確定操作を解除', () => {
        const expected = pendingId();
        if (!expected) return;
        if (window.confirm('服薬履歴・在庫を確認しましたか？未確定の操作は再登録前に必ず確認してください。')) {
            if (pendingId() !== expected) {
                status('別の操作の保存結果が未確定です。最新の内容を確認して再試行してください。', true);
                return;
            }
            markPending(null, expected);
            render();
            status('未確定操作を解除しました');
        }
    });
    checkPending.disabled = clearPending.disabled = !pending;
    p.append(
        pageHeader('設定'),
        add(card(), el('h3', '外観'), labeledControl('テーマ', theme)),
        add(
            card(),
            el('h3', 'データ更新'),
            muted('QR読み取り対応：' + qrModeLabel()),
            actionGroup(refreshButton('再読み込み', false))
        ),
        add(
            card(),
            el('h3', 'データのバックアップ'),
            muted(
                '原本と全操作履歴をJSONに出力します。医療情報が含まれるため、安全な場所に保存してください。'
            ),
            actionGroup(button('バックアップを出力', () =>
                run(async () =>
                    download('okusuri-backup-' + data.today + '.json', await api('exportBackup'))
                )
            ))
        ),
        add(
            card(),
            el('h3', '未確定の保存'),
            el('p', pending ? '保存結果の確認が必要です。' : '未確定の保存はありません。',
                pending ? 'warn' : 'muted'),
            actionGroup(checkPending, clearPending)
        ),
        restoreCard,
        add(
            card(),
            el('h3', '読み取り状態の修復'),
            muted('台帳は変更せず、読み取り用の状態だけ作り直します。'),
            actionGroup(button(
                '台帳から読み取り状態を再構築',
                () =>
                    run(async () => {
                        if (!window.confirm('台帳は変更せず読み取り用の状態を再構築しますか？'))
                            return;
                        acceptData(await api('rebuildData'));
                        bookCache = null;
                        render();
                        status('再構築しました');
                    }),
                true
            ))
        ),
        licenseCard(),
        muted('本人専用・日本時間。服薬指示の判断や変更を行うアプリではありません。')
    );
}
try {
    document.documentElement.dataset.theme = localStorage.getItem('okusuri.theme') || 'system';
} catch (_) {}
let refreshInFlight = false,
    lastRefresh = 0;
function editingControl() {
    return Boolean(document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]'));
}
async function refresh() {
    if (
        accessDenied ||
        !ready ||
        busy ||
        refreshInFlight ||
        $('dialog').open ||
        document.hidden ||
        Date.now() - lastRefresh < 1500
    )
        return;
    refreshInFlight = true;
    lastRefresh = Date.now();
    const snapshot = data;
    try {
        const next = await api('getData');
        // A manual refresh or mutation can accept newer data with the same
        // revision. Check snapshot identity as well as revision, and do not
        // replace a view while its visible form is being edited.
        if (
            !busy &&
            !$('dialog').open &&
            !document.hidden &&
            !editingControl() &&
            data === snapshot &&
            next.revision >= snapshot.revision
        ) {
            const changed = next.revision !== snapshot.revision || next.today !== data.today;
            acceptData(next);
            if (changed) {
                bookCache = null;
                // Both views hold unsubmitted local inputs (QR and backup file).
                if (page !== '取り込み' && page !== '設定') render();
            } else if ($('lastFetched'))
                $('lastFetched').textContent = '最終取得：' + lastFetched + '（日本時間）';
        }
    } catch (_) {
        if (!accessDenied && !busy && !$('dialog').open && ['今日', '在庫', 'お薬手帳', '服薬履歴'].includes(page))
            status(
                '自動更新できませんでした。表示が最新でない可能性があります。更新ボタンから再試行してください。',
                true
            );
    } finally {
        refreshInFlight = false;
    }
}
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLiveCamera('カメラを停止しました。読み取った候補は保持しています。', false, true);
    refresh();
});
window.addEventListener('pagehide', () => stopLiveCamera('', false, true));
setInterval(() => {
    if (data.today && nowLocal().slice(0, 10) !== data.today) refresh();
}, 60000);
function initialize() {
    return run(async () => {
        status('読み込み中…');
        try {
            acceptData(await api('getData'));
        } catch (e) {
            if (!accessDenied) {
                const retry = button('再読み込み', initialize);
                retry.id = 'initialReload';
                $('page').replaceChildren(actionGroup(retry));
                setBusy(true);
            }
            throw e;
        }
        ready = true;
        render();
        status('');
        await recover();
    });
}
$('initialReload')?.addEventListener('click', initialize);
initialize();
