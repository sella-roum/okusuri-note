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
    b.onclick = fn;
    return b;
};
const card = () => el('div', undefined, 'card');
const row = () => el('div', undefined, 'row');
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
function navigate(t) {
    if (accessDenied) return;
    if (page !== t && !$('status').classList.contains('warn')) status('');
    page = t;
    render();
    window.scrollTo(0, 0);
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
function status(s, error = false) {
    if (accessDenied) return;
    const n = $('dialog').open ? $('dialogStatus') : $('status');
    n.textContent = s;
    n.className = error ? 'warn' : '';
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
    document.querySelectorAll('button,input,textarea,select').forEach((n) => {
        if (v) {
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
    setBusy(true);
    document.body.setAttribute('aria-busy', 'true');
    if ($('dialog').open) {
        $('save').textContent = '保存中…';
        status('保存中…');
    }
    try {
        await fn();
    } catch (e) {
        status(e.message, true);
    } finally {
        if (accessDenied) {
            clearAccessState();
        } else {
            setBusy(false);
            $('save').textContent = '保存';
            document.body.setAttribute('aria-busy', 'false');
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
    $('dialogStatus').textContent = '';
    $('dialogTitle').textContent = title;
    $('dialogBody').replaceChildren();
    dialogReq = null;
    const get = build($('dialogBody'));
    $('dialogForm').onsubmit = (e) => {
        e.preventDefault();
        run(async () => {
            const payload = get();
            const type = typeof action === 'string' ? action : action.type;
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
    const nav = $('nav');
    if (!nav.childNodes.length)
        tabs.forEach((t, i) => {
            const b = button(t, () => navigate(t));
            const glyph = el('span', glyphs[i], 'navIcon');
            glyph.setAttribute('aria-hidden', 'true');
            b.replaceChildren(glyph, el('span', t));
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
}
function scheduleEdit(l) {
    dialog(
        l.name + ' の服薬予定',
        (p) => {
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
            p.append(mode);
            const start = field(p, '開始日', l.schedule.start || data.today, 'date', false),
                end = field(p, '終了日（空欄可）', l.schedule.end || '', 'date', false);
            const container = el('div'),
                entries = [];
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
                const item = { time, qty, label };
                entries.push(item);
                c.append(
                    button(
                        '削除',
                        () => {
                            entries.splice(entries.indexOf(item), 1);
                            c.remove();
                        },
                        true
                    )
                );
                container.append(c);
            }
            l.schedule.slots.forEach(addSlot);
            if (!entries.length) addSlot();
            const plus = button(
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
            p.append(preset, plus);
            function updateMode() {
                const off = mode.value === 'off';
                for (const n of [start.parentElement, end.parentElement, container, plus, preset])
                    n.hidden = off;
                for (const n of [start, end, preset, ...container.querySelectorAll('input,button')])
                    n.disabled = off;
            }
            mode.onchange = updateMode;
            updateMode();
            const others = data.lots.filter(
                (x) => x.id !== l.id && lotKey(x) === lotKey(l) && x.schedule.mode === 'daily'
            );
            const replace = el('input');
            replace.type = 'checkbox';
            const label = el('label', '重複する旧ロットの予定を停止する（在庫は保持）');
            label.prepend(replace);
            if (others.length)
                p.append(muted('同じ薬剤の既存予定があります。停止の確認が必要です。'), label);
            return () => ({
                lotId: l.id,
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
                c.append(select);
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
                function mode() {
                    const taken = select.value === 'taken';
                    qty.parentElement.hidden = qty.disabled = !taken;
                    sourceWrap.hidden = source.disabled = !taken || split.checked;
                    splitLabel.hidden = split.disabled = !taken;
                    allocationBox.hidden = !taken || !split.checked;
                    for (const a of allocations) a.input.disabled = allocationBox.hidden;
                }
                select.onchange = split.onchange = mode;
                mode();
                return { i, select, qty, source, split, allocations, mode };
            });
            if (fields.length > 1)
                p.prepend(
                    button(
                        'すべて服用した（個別変更可）',
                        () =>
                            fields.forEach((f) => {
                                f.select.value = 'taken';
                                f.mode();
                            }),
                        true
                    )
                );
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
    p.append(add(row(), el('p', day, 'muted'), refreshButton('更新')), el('h2', '服薬予定'));
    if (!data.lots.length) {
        p.append(
            add(
                card(),
                el('h3', 'お薬手帳を始める'),
                muted('調剤データまたは現在の実在庫を登録してください。'),
                add(
                    el('div', undefined, 'actions'),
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
    if (!slots.length) p.append(muted('予定なし。在庫画面から設定できます。'));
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
        c.append(el('h3', time));
        for (const x of group) {
            const rec = recorded(x),
                r = row(),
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
            c.append(button('この時刻をまとめて記録', () => takeDialog(available)));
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
            choose,
            button('選択した薬剤の記録', () => takeDialog([{ lotId: choose.value }]))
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
    if (!warnings) p.append(muted('設定中の予定に基づく残薬不足はありません。'));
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
        try {
            return [new TextDecoder('utf-8', { fatal: true }).decode(bytes)];
        } catch (_) {
            return [new TextDecoder('shift_jis', { fatal: true }).decode(bytes)];
        }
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
    const added = values.filter((value) => !sources.includes(value));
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
// One explicit session can collect multiple QR codes. Only genuinely new
// candidates/SA parts extend the deadline, and the camera stays on until stopped.
let liveCamera = null;
function updateLiveProgress(session) {
    if (!session.progressNode) return;
    const progress = qrCollector.pending();
    const message = '取り込み候補 ' + sources.length + ' 件' +
        (progress ? ' ／ ' + importProgress(progress) : '');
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
                    if (hit.value === '') throw Error('QRの内容が空です');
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
                          : '読み取り完了：' + sources.length + '件。続けて次のQRを映してください。');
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
    for (const [control] of lockedControls) control.disabled = true;
    if (draftArea) draftArea.hidden = true;
    panel.hidden = false;
    start.disabled = true;
    stop.disabled = false;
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
        el('h2', 'QR / CSV 取り込み'),
        muted('QR読み取り方式：' + qrModeLabel()),
        muted(
            '画像・CSVを複数選択できます。QR画像は端末内で解析します。連結QRは同じ調剤の1組ずつ読み取り、全連番と原本を確認してください。非対応形式や不明なデータは取り込めません。ZXing未同梱の場合は連結QRを取り込まないでください。'
        )
    );
    const c = card();
    const draftArea = el('div');
    const draftCard = card();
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
    liveProgress.setAttribute('aria-live', 'polite');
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
    livePanel.append(video, liveProgress, liveNotice, muted('QR全体を映し、読み取り後は次のQRに移してください。解析・確認や画像追加の前にカメラを停止してください。'), liveStop);
    const liveAvailable = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && zxingAvailable();
    liveStart.disabled = !liveAvailable;
    c.append(
        add(el('div', undefined, 'actions'), liveStart, shoot, f),
        livePanel,
        camera,
        muted(liveAvailable
            ? 'QRを連続して映す方法と、端末のカメラで1枚ずつ撮る方法があります。開かない場合は撮影済み画像を追加してください。'
            : 'ライブカメラが利用できない環境です。QRを撮る、撮影済み画像、CSV・文字列の追加を利用できます。')
    );
    const readSelection = async (input) => {
        if (liveCamera) return;
        const files = Array.from(input.files);
        if (!files.length || busy || accessDenied) return;
        input.value = '';
        const restoreFocus = input === camera && document.activeElement === shoot;
        await run(async () => {
            const errors = [];
            for (const [i, file] of files.entries()) {
                status('読み取り中 ' + (i + 1) + ' / ' + files.length + '：' + file.name);
                try {
                    // Commit a whole photo only after all decoded values fit the batch.
                    const staged = qrCollector.fork();
                    acceptImport(await decodeFile(file, staged), staged);
                } catch (e) {
                    requireAccess();
                    errors.push(file.name + ': ' + e.message);
                }
            }
            render();
            const progress = qrCollector.pending();
            status(
                errors.length
                    ? errors.join('\n')
                    : progress
                      ? importProgress(progress)
                      : '読み取り完了：' + sources.length + '件',
                !!errors.length
            );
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
    draftCard.append(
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
                status('');
                render();
            }
        })
    );
    draftCard.append(muted('取り込み候補 ' + sources.length + ' 件'));
    const sa = qrCollector.pending();
    if (sa) draftCard.append(el('p', importProgress(sa), 'warn'));
    if (qrCollector.hasState())
        draftCard.append(
            button(
                'QR連結の読み取り状態をリセット',
                () => {
                    if (liveCamera) return;
                    if (qrCollector.pending()) invalidateImportPreview();
                    qrCollector.reset();
                    status('');
                    render();
                },
                true
            )
        );
    sources.forEach((s, i) => {
        const r = row();
        r.append(
            el('span', 'データ ' + (i + 1) + ' ／ ' + s.length + '文字'),
            button(
                '除外',
                () => {
                    if (liveCamera) return;
                    qrCollector.exclude(sources[i]);
                    sources.splice(i, 1);
                    invalidateImportPreview();
                    status('');
                    render();
                },
                true
            )
        );
        draftCard.append(r);
    });
    const analyze = button('解析・確認', () =>
        run(async () => {
            preview = await api('previewImport', sources);
            render();
            status('解析完了');
        })
    );
    analyze.disabled = sources.length === 0;
    const hasDraft = () =>
        Boolean(
            sources.length || pasteDraft || qrCollector.hasState() || preview || importDraft.size
        );
    const clear = button(
        '全クリア',
        () => {
            if (liveCamera || !hasDraft() || !window.confirm('入力中の内容と取り込み候補をすべて消去しますか？'))
                return;
            sources = [];
            preview = null;
            pasteDraft = '';
            importDraft.clear();
            qrCollector.reset();
            status('');
            render();
        },
        true
    );
    clear.disabled = !hasDraft();
    paste.oninput = () => {
        if (liveCamera) return;
        pasteDraft = paste.value;
        clear.disabled = !hasDraft();
    };
    draftCard.append(add(el('div', undefined, 'actions'), analyze, clear));
    p.append(c, draftArea);
    if (!preview) return;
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
                for (const l of registered)
                    c.append(button(l.name + ' の服薬予定を設定', () => { if (!liveCamera) scheduleEdit(l); }, true));
                draftArea.append(c);
            }
            continue;
        }
        const draft = importDraft.get(d.hash) || { quantities: [], confirmed: false };
        importDraft.set(d.hash, draft);
        const box = card();
        box.append(el('h3', d.version + (d.duplicate ? ' ／ 登録済み' : '')));
        const qs = [];
        const basisAt = draft.basisAt || nowLocal();
        const basisInput = field(box, '実在庫の基準日時（日本時間）', basisAt, 'datetime-local');
        draft.basisAt = basisAt;
        basisInput.oninput = () => {
            if (liveCamera) return;
            draft.basisAt = basisInput.value;
            draft.confirmed = confirmed.checked = false;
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
        };
        const label = el('label', ' 調剤量・実残数・本人のデータであることを確認した');
        label.prepend(confirmed);
        box.append(
            label,
            muted(
                '基準日時時点の実在庫を入力してください。基準日時より前の服薬は二重減算防止のため登録できません。'
            )
        );
        let pendingReq = null;
        const b = button('このデータを登録', () => {
            if (busy || liveCamera) return;
            if (
                !confirmed.checked ||
                !basisInput.reportValidity() ||
                qs.some((q) => !q.reportValidity())
            ) {
                status('数量と確認欄を確認してください', true);
                return;
            }
            run(async () => {
                const payload = {
                    sources: d.indices.map((i) => sources[i]),
                    hash: d.hash,
                    quantities: qs.map((q) => q.value),
                    basisAt: basisInput.value + ':00+09:00'
                };
                const key = JSON.stringify(payload);
                if (!pendingReq || pendingReq.key !== key)
                    pendingReq = { key, req: { id: newId(), type: 'import', payload } };
                await mutate('import', payload, pendingReq.req);
                d.duplicate = true;
                importDraft.delete(d.hash);
                render();
            });
        });
        b.disabled = d.duplicate;
        box.append(b);
        draftArea.append(box);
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
const expandedStock = new Set();
function stockPage(p) {
    p.append(
        el('h2', '在庫管理'),
        add(row(), button('薬剤を手動登録', manual), refreshButton('更新'))
    );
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
                !g.lots.some((l) =>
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
                        add(
                            el('div', undefined, 'actions'),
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
            details.open = visible.length === 1 || expandedStock.has(key);
            if (details.open) buildDetails();
            details.ontoggle = () => {
                if (accessDenied) return;
                if (details.open) {
                    expandedStock.add(key);
                    buildDetails();
                } else expandedStock.delete(key);
            };
            c.append(details);
            list.append(c);
        }
        if (!list.childNodes.length) list.append(muted('該当する在庫はありません。'));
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
    p.append(
        el('h2', 'お薬手帳'),
        button('QR / CSV 取り込み', () => navigate('取り込み'))
    );
    const q = field(p, '薬剤名・医療機関・薬局・日付', searchBook, 'search', false),
        list = el('div');
    p.append(list);
    let offset = 0;
    const update = () => {
        if (accessDenied) return;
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
            c.append(
                button(
                    '取り込み取消',
                    () =>
                        dialog(
                            '取り込みを取り消す',
                            (p) => {
                                p.append(
                                    muted(
                                        '服薬・在庫調整・有効な予定がない調剤のみ取り消せます。原本と操作履歴は保持します。'
                                    )
                                );
                                return () => ({ hash: d.hash });
                            },
                            'cancelImport'
                        ),
                    true
                )
            );
            c.append(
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
            );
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
            list.append(
                add(
                    row(),
                    prev,
                    el(
                        'span',
                        `${offset + 1}–${Math.min(offset + 50, items.length)} / ${items.length}`
                    ),
                    next
                )
            );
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
                        button('再試行', () => navigate('お薬手帳'))
                    );
            });
    }
}
function historyPage(p) {
    p.append(el('h2', '服薬履歴・在庫履歴'));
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
                            c.append(
                                button(
                                    'この薬剤の記録を取り消す',
                                    () =>
                                        dialog(
                                            '記録を取り消す',
                                            (p) => {
                                                p.append(
                                                    muted(
                                                        l.name +
                                                            ' の記録のみ取消します。必要に応じて再登録してください。'
                                                    )
                                                );
                                                return () => ({ target: x.id, indices: [index] });
                                            },
                                            'undo'
                                        ),
                                    true
                                )
                            );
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
            list.append(
                add(
                    row(),
                    prev,
                    el(
                        'span',
                        result.total
                            ? `${historyOffset + 1}–${Math.min(historyOffset + 50, result.total)} / ${result.total}`
                            : '0 件'
                    ),
                    next
                )
            );
        } catch (e) {
            if (generation === historyGeneration && list.isConnected)
                list.replaceChildren(el('p', e.message, 'warn'), button('再試行', load, true));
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
    const restoreCard = add(
        card(),
        el('h3', 'バックアップ復元（空の台帳専用）'),
        muted(
            'このSitesの空の台帳にだけ復元できます。既存データを上書きしません。'
        ),
        restore,
        button(
            '復元を確認',
            () =>
                run(async () => {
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
        )
    );
    p.append(
        el('h2', '設定'),
        add(card(), el('h3', '外観'), theme),
        add(
            card(),
            el('h3', 'データ更新'),
            refreshButton('再読み込み', false),
            muted('QR読み取り対応：' + qrModeLabel())
        ),
        add(
            card(),
            el('h3', 'データのバックアップ'),
            muted(
                '原本と全操作履歴をJSONに出力します。医療情報が含まれるため、安全な場所に保存してください。'
            ),
            button('バックアップを出力', () =>
                run(async () =>
                    download('okusuri-backup-' + data.today + '.json', await api('exportBackup'))
                )
            )
        ),
        add(
            card(),
            el('h3', '未確定の保存'),
            add(
                el('div', undefined, 'actions'),
                button('保存結果を確認', () => run(recover), true),
                button(
                    '未確定操作を解除',
                    () => {
                        if (
                            window.confirm(
                                '服薬履歴・在庫を確認しましたか？未確定の操作は再登録前に必ず確認してください。'
                            )
                        ) {
                            markPending(null, pendingId());
                            status('未確定操作を解除しました');
                        }
                    },
                    true
                )
            )
        ),
        restoreCard,
        add(
            card(),
            el('h3', '読み取り状態の修復'),
            muted('台帳は変更せず、読み取り用の状態だけ作り直します。'),
            button(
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
            )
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
    const revision = data.revision;
    try {
        const next = await api('getData');
        if (!busy && !$('dialog').open && data.revision === revision && next.revision >= revision) {
            const changed = next.revision !== revision || next.today !== data.today;
            acceptData(next);
            if (changed) {
                bookCache = null;
                if (page !== '取り込み') render();
            } else if ($('lastFetched'))
                $('lastFetched').textContent = '最終取得：' + lastFetched + '（日本時間）';
        }
    } catch (_) {
        if (!accessDenied && !busy && !$('dialog').open && page === '今日')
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
            if (!accessDenied) $('page').replaceChildren(button('再読み込み', initialize));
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
