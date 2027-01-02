import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = name => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const css = src('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
const client = src('client.js');
const html = src('index.html');
const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const rule = selector => {
    const matches = [...css.matchAll(new RegExp('(?:^|\\n)'+escaped(selector).replaceAll('\\n','\\s*')+'\\s*\\{([^{}]*)\\}','gm'))];
    const match=matches.at(-1);
    assert.ok(match,`${selector} must be present`);
    return match[1];
};
const prop = (body,name,value) => assert.match(body,new RegExp(escaped(name)+'\\s*:\\s*'+escaped(value)+'\\s*;'),`${name}: ${value}`);

test('one shared scalable control and spacing token contract',()=>{
    const tokens = rule(':root');
    for (const [name,value] of Object.entries({
        '--control-height':'max(48px, 3rem)', '--control-radius':'10px', '--action-gap':'8px',
        '--section-gap':'16px','--card-padding':'16px', '--radius':'14px'
    })) {
        prop(tokens,name,value);
        assert.equal((css.match(new RegExp(escaped(name)+'\\s*:','g'))||[]).length,1,`${name} must not be overridden per screen`);
    }
    const buttons=rule('button');
    const fields=rule('input,\nselect,\ntextarea');
    for(const control of [buttons,fields]) {
        prop(control,'min-height','var(--control-height)');
        prop(control,'border-radius','var(--control-radius)');
    }
    prop(rule('summary'),'min-height','var(--control-height)');
    prop(rule("input[type='file']::file-selector-button"),'min-height','var(--control-height)');
    prop(rule('.actions'),'gap','var(--action-gap)');
    prop(rule('.page-header'),'gap','var(--action-gap)');
    prop(rule('.page-header'),'margin','0 0 var(--section-gap)');
    prop(rule('.card'),'padding','var(--card-padding)');
    prop(rule('.card'),'border-radius','var(--radius)');
    prop(rule('.card'),'margin','var(--section-gap) 0');
});

test('six screens use common page header and actions are not given local inline geometry',()=>{
    for(const [name,title] of Object.entries({
        todayPage:'服薬予定',bookPage:'お薬手帳',stockPage:'在庫管理',
        historyPage:'服薬履歴・在庫履歴',settingsPage:'設定',importPage:'QR / CSV 取り込み'
    })) {
        const start=client.indexOf(`function ${name}(`);
        assert.ok(start>=0,name);
        const end=client.indexOf('\nfunction ',start+1);
        const body=client.slice(start,end<0?undefined:end);
        assert.ok(body.includes(`pageHeader('${title}'`),`${name} must use common heading`);
    }
    assert.doesNotMatch(client,/\.style\b|setAttribute\(\s*['"]style['"]/,'inline styles must not override shared control geometry');
    assert.doesNotMatch(html,/\sstyle=/,'inline shell styling must not override shared controls');
    assert.match(html,/<div class="dialog-footer">\s*<div id="dialogStatus"[^>]*><\/div>\s*<div class="actions(?:\s[^"\n]*)?">\s*<button[^>]*id="cancel"[^>]*>[^<]*<\/button>\s*<button[^>]*id="save"[^>]*>/);
});

test('dialog form fits inside the shell border without clipping footer', () => {
    const shell = rule('dialog');
    prop(shell, '--dialog-border-width', '1px');
    prop(shell, 'border', 'var(--dialog-border-width) solid var(--line)');
    const forms = [...css.matchAll(/(?:^|\n)\s*#dialogForm\s*\{([^{}]*)\}/gm)];
    assert.equal(forms.length, 2);
    // The short-landscape media rule deliberately allows whole-dialog scrolling.
    const defaultForm = css.match(/(?:^|\n)#dialogForm\s*\{([^{}]*)\}/m)?.[1];
    assert.ok(defaultForm);
    prop(defaultForm, 'max-height', 'calc(85vh - 2 * var(--dialog-border-width))');
    prop(defaultForm, 'max-height', 'calc(85dvh - 2 * var(--dialog-border-width))');
    prop(forms[1][1], 'max-height', 'none');
});

test('ordinary pages omit manual refresh; error recovery is initially hidden',()=>{
    assert.doesNotMatch(client,/refreshButton\s*\(|['"]refreshData['"]/);
    assert.doesNotMatch(html,/id="initialReload"/);
    assert.match(html,/<[^>]*id="refreshWarning"[^>]*\bhidden\b[^>]*>/);
    assert.match(html,/<button[^>]*id="retryRefresh"[^>]*>再読み込み<\/button>/);
});
