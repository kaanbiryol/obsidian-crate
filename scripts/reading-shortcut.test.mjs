import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import contract from '../src/reading/shortcut-contract.json' with { type: 'json' };
import { readingShortcutWithFirstRunSetup } from './reading-shortcut-first-run.mjs';
import { readingShortcutTemplate, SAVE_FAILED_FALLBACK, SAVE_FAILED_TITLE } from './reading-shortcut-template.mjs';
import { releaseShortcutSource, shortcutSource, shortcutTemplate, shortcutIdentifier as identifier, shortcutRequest, shortcutValue } from '../tests/browser/support/reading-shortcut-fixture.mjs';

const workflows = () => [shortcutTemplate, readingShortcutWithFirstRunSetup(shortcutSource), readingShortcutWithFirstRunSetup(shortcutSource, { pairing: true })];
const token = value => {
  assert.equal(value.WFSerializationType, 'WFTextTokenString'); assert.equal(value.Value.string, '\ufffc');
  return value.Value.attachmentsByRange['{0, 1}'];
};
test('portable release fixture matches the macOS signing parser', { skip: process.platform !== 'darwin' }, () => {
  assert.deepEqual(shortcutSource, JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', fileURLToPath(new URL('../tests/fixtures/reading-shortcut-v1.plist', import.meta.url))], { encoding: 'utf8' })));
});
test('all signed variants preserve shared input and resolve every action output', () => {
  const before = structuredClone(shortcutSource);
  for (const workflow of workflows()) {
    const seen = new Set();
    const check = value => {
      if (!value || typeof value !== 'object') return;
      if (value.Type === 'ActionOutput') assert.ok(seen.has(value.OutputUUID), `Unresolved output: ${value.OutputUUID}`);
      Object.values(value).forEach(check);
    };
    for (const action of workflow.WFWorkflowActions) {
      check(action); const uuid = action.WFWorkflowActionParameters.UUID;
      assert.ok(!seen.has(uuid), `Duplicate action: ${uuid}`); seen.add(uuid);
    }
    assert.deepEqual(workflow.WFWorkflowActions.find(action => identifier(action) === 'detect.link'), shortcutSource.WFWorkflowActions[2]);
    assert.deepEqual(workflow.WFWorkflowActions.find(action => identifier(action) === 'getitemfromlist'), shortcutSource.WFWorkflowActions[3]);
  }
  assert.deepEqual(shortcutSource, before);
});
test('runtime prompt text reaches validation in the native text parameter format', () => {
  const actions = readingShortcutWithFirstRunSetup(shortcutSource).WFWorkflowActions;
  const prompts = actions.filter(action => identifier(action) === 'ask'); assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    const index = actions.indexOf(prompt), trim = actions[index + 1].WFWorkflowActionParameters;
    assert.equal(token(trim.WFInput).OutputUUID, prompt.WFWorkflowActionParameters.UUID);
    assert.equal(token(actions[index + 2].WFWorkflowActionParameters.text).OutputUUID, trim.UUID);
    assert.equal('  Bearer dummy  '.replace(new RegExp(trim.WFReplaceTextFind, 'g'), trim.WFReplaceTextReplace), 'Bearer dummy');
  }
});
test('distributed first-run setup uses shortcut-scoped storage without import questions or credentials', () => {
  for (const workflow of workflows().slice(1)) {
    assert.deepEqual(workflow.WFWorkflowImportQuestions, []); assert.ok(workflow.WFWorkflowMinimumClientVersion >= 5000);
    const storage = workflow.WFWorkflowActions.filter(action => ['getstoredcontent', 'setstoredcontent'].includes(identifier(action)));
    assert.equal(storage.length, 2);
    for (const action of storage) assert.equal(action.WFWorkflowActionParameters.WFStoredContentGlobalValue, false);
    assert.equal(storage[0].WFWorkflowActionParameters.WFStoredContentKey, storage[1].WFWorkflowActionParameters.WFStoredContentKey);
    assert.ok(!JSON.stringify(workflow).includes('YOUR-CAPTURE-CREDENTIAL'));
  }
});
test('every signed request uses the independent shortcut contract rather than an app wire version', () => {
  for (const workflow of workflows()) {
    const outputs = Object.fromEntries(workflow.WFWorkflowActions.map(action => [action.WFWorkflowActionParameters.UUID, 'test value']));
    for (const action of workflow.WFWorkflowActions.filter(action => identifier(action) === 'downloadurl')) {
      const request = shortcutRequest(action, outputs);
      assert.equal(request.headers['X-Crate-Protocol'], undefined);
      assert.equal(request.headers[contract.revisionHeader], String(contract.revision));
    }
  }
});

// Exercise the serialized result branch, including its variable wiring. This
// only interprets the small tail after the save request; it cannot establish iOS behavior.
function saveResult(actions, response) {
  const outputs = {}, variables = {}, frames = [], events = [];
  for (const action of actions) {
    const p = action.WFWorkflowActionParameters, kind = identifier(action);
    if (kind === 'conditional') {
      if (p.WFControlFlowMode === 2) { frames.pop(); continue; }
      assert.equal(p.WFControlFlowMode, 0); assert.equal(p.WFCondition, 101);
      const input = frames.every(Boolean) ? shortcutValue(p.WFInput, outputs, variables) : undefined;
      frames.push(input == null || input === '' || Array.isArray(input) && input.length === 0); continue;
    }
    if (!frames.every(Boolean)) continue;
    if (kind === 'getvalueforkey') outputs[p.UUID] = response?.[p.WFDictionaryKey];
    else if (kind === 'text.match') outputs[p.UUID] = new RegExp(p.WFMatchTextPattern).test(String(shortcutValue(p.text, outputs, variables) ?? '')) ? ['match'] : [];
    else if (kind === 'gettext') outputs[p.UUID] = p.WFTextActionText;
    else if (kind === 'setvariable') variables[p.WFVariableName] = shortcutValue(p.WFInput, outputs, variables);
    else if (kind === 'alert') { assert.equal(p.WFAlertActionCancelButtonShown, false); events.push(`${p.WFAlertActionTitle}: ${shortcutValue(p.WFAlertActionMessage, outputs, variables)}`); }
    else throw new Error(`Unexpected result action: ${kind}`);
  }
  return events;
}
const saveRequestIndex = actions => actions.findLastIndex(action => identifier(action) === 'downloadurl');
test('a save ends silently only on a saved receipt, and every other reply stops on an alert', () => {
  for (const workflow of workflows()) {
    const actions = workflow.WFWorkflowActions, tail = actions.slice(saveRequestIndex(actions) + 1);
    assert.deepEqual(saveResult(tail, { saved: true, id: 'item', result: 'saved' }), []);
    assert.deepEqual(saveResult(tail, { saved: true, alreadySaved: true, id: 'item', result: 'saved' }), []);
    assert.deepEqual(saveResult(tail, { error: 'This credential can only save links.', code: 'reading_error' }), [`${SAVE_FAILED_TITLE}: This credential can only save links.`]);
    // A boolean alone is not a receipt: Shortcuts shows it as localized text.
    for (const unconfirmed of [undefined, {}, { saved: true }, { launchUrl: 'https://crate.example/notifications/save-reading#token' }, { result: 'saved later' }]) {
      assert.deepEqual(saveResult(tail, unconfirmed), [`${SAVE_FAILED_TITLE}: ${SAVE_FAILED_FALLBACK}`]);
    }
    assert.ok(!tail.some(action => ['showwebpage', 'openurl', 'exit'].includes(identifier(action))));
  }
});
test('PWA pairing sends a one-use code only in JSON and saves access after validation', () => {
  const actions = readingShortcutWithFirstRunSetup(shortcutSource, { pairing: true }).WFWorkflowActions;
  assert.equal(actions.filter(action => identifier(action) === 'ask').length, 1);
  const checks = actions.filter(action => identifier(action) === 'text.match');
  const pattern = new RegExp(checks[0].WFWorkflowActionParameters.WFMatchTextPattern);
  const code = `https://crate.example/reading/shortcut-exchange#${'a'.repeat(64)}`;
  assert.ok(pattern.test(code));
  for (const invalid of [code.replace('https:', 'http:'), code.replace('crate.example', 'user@crate.example'), code.replace('#', '?token='), code + 'extra']) assert.ok(!pattern.test(invalid));
  const action = actions.find(action => identifier(action) === 'downloadurl'), p = action.WFWorkflowActionParameters;
  const urlAction = actions.find(action => action.WFWorkflowActionParameters.UUID === token(p.WFURL).OutputUUID).WFWorkflowActionParameters;
  const originAction = actions.find(action => action.WFWorkflowActionParameters.UUID === token(urlAction.WFInput).OutputUUID).WFWorkflowActionParameters;
  const origin = code.replace(new RegExp(originAction.WFReplaceTextFind), originAction.WFReplaceTextReplace);
  assert.equal(origin.replace(new RegExp(urlAction.WFReplaceTextFind), urlAction.WFReplaceTextReplace), `https://crate.example${contract.exchangePath}`);
  assert.equal(p.WFHTTPMethod, 'POST'); assert.equal(p.WFHTTPBodyType, 'JSON');
  assert.deepEqual(p.WFJSONValues.Value.WFDictionaryFieldValueItems.map(field => field.WFKey), ['token']);
  assert.deepEqual(p.WFHTTPHeaders.Value.WFDictionaryFieldValueItems.map(field => field.WFKey), [contract.revisionHeader]);
  const store = actions.findIndex(action => identifier(action) === 'setstoredcontent');
  const validation = actions.indexOf(checks.find(action => action.WFWorkflowActionParameters.WFMatchTextPattern === '^Bearer [a-f0-9]{64}$'));
  assert.ok(store > validation);
  assert.ok(actions.slice(validation, store).some(action => identifier(action) === 'showwebpage'));
  assert.ok(actions.slice(validation, store).some(action => identifier(action) === 'exit'));
});
test('saves to the native route, including with access saved by revision 1', () => {
  for (const workflow of workflows()) {
    const actions = workflow.WFWorkflowActions, request = actions[saveRequestIndex(actions)].WFWorkflowActionParameters;
    const rewrite = actions.find(action => action.WFWorkflowActionParameters.UUID === token(request.WFURL).OutputUUID).WFWorkflowActionParameters;
    assert.equal(token(rewrite.WFInput).OutputUUID, shortcutSource.WFWorkflowActions[0].WFWorkflowActionParameters.UUID);
    for (const path of [contract.preparePath, contract.savePath]) {
      assert.equal(`https://crate.example${path}`.replace(new RegExp(rewrite.WFReplaceTextFind), rewrite.WFReplaceTextReplace), `https://crate.example${contract.savePath}`);
    }
  }
  const actions = readingShortcutWithFirstRunSetup(shortcutSource, { pairing: true }).WFWorkflowActions;
  const endpoint = actions.find(action => action.WFWorkflowActionParameters.UUID === shortcutSource.WFWorkflowActions[0].WFWorkflowActionParameters.UUID);
  assert.equal(identifier(endpoint), 'getvalueforkey');
  assert.equal(endpoint.WFWorkflowActionParameters.WFDictionaryKey, 'endpoint');
  const stored = actions.find(action => identifier(action) === 'text.replace' && action.WFWorkflowActionParameters.WFReplaceTextReplace === contract.savePath && action.WFWorkflowActionParameters.WFReplaceTextFind === '$');
  assert.ok(stored, 'Pairing stores the native save route.');
});

test('the released shortcut never opens a page after sharing', () => {
  // Encrypted and unencrypted vaults use the same request; the server refuses encrypted vaults.
  assert.deepEqual(releaseShortcutSource, shortcutSource);
  const actions = readingShortcutTemplate(releaseShortcutSource).WFWorkflowActions;
  assert.ok(!JSON.stringify(actions).includes('openurl'));
  assert.ok(!actions.some(action => identifier(action) === 'showwebpage'));
});

// Interprets setup routing up to the first network request or exit. It checks
// variable wiring only; Shortcuts behavior on iOS needs a physical device.
function setupRoute(actions, input, stored) {
  const outputs = {}, variables = {}, frames = [], events = [];
  const value = parameter => {
    const attached = parameter?.Value?.attachmentsByRange?.['{0, 1}'] ?? parameter?.Value;
    return attached?.Type === 'ExtensionInput' ? input : shortcutValue(parameter, outputs, variables);
  };
  for (const action of actions) {
    const p = action.WFWorkflowActionParameters, kind = identifier(action);
    if (kind === 'conditional') {
      if (p.WFControlFlowMode === 0) {
        const active = frames.every(frame => frame.taken);
        const subject = active ? shortcutValue(p.WFInput, outputs, variables) : undefined;
        frames.push({ active, taken: active && (subject == null || subject === '' || Array.isArray(subject) && subject.length === 0) });
      } else if (p.WFControlFlowMode === 1) { const frame = frames.at(-1); frame.taken = frame.active && !frame.taken; }
      else frames.pop();
      continue;
    }
    if (!frames.every(frame => frame.taken)) continue;
    if (kind === 'detect.link') outputs[p.UUID] = input.match(/https?:\/\/\S+/g) ?? [];
    else if (kind === 'nothing') outputs[p.UUID] = undefined;
    else if (kind === 'setvariable') variables[p.WFVariableName] = shortcutValue(p.WFInput, outputs, variables);
    else if (kind === 'getstoredcontent') outputs[p.UUID] = stored;
    else if (kind === 'text.match') { const subject = String(value(p.text) ?? ''); outputs[p.UUID] = new RegExp(p.WFMatchTextPattern).test(subject) ? [subject] : []; }
    else if (kind === 'text.replace') outputs[p.UUID] = String(value(p.WFInput)).replace(new RegExp(p.WFReplaceTextFind), p.WFReplaceTextReplace);
    else if (kind === 'ask') { events.push('ask'); outputs[p.UUID] = `https://typed.example/reading/shortcut-exchange#${'b'.repeat(64)}`; }
    else if (kind === 'alert') events.push(p.WFAlertActionCancelButtonShown ? `confirm ${shortcutValue(p.WFAlertActionMessage.Value.attachmentsByRange[Object.keys(p.WFAlertActionMessage.Value.attachmentsByRange)[0]], outputs, variables)}` : p.WFAlertActionTitle);
    else if (kind === 'downloadurl') { events.push(`request ${shortcutValue(p.WFURL, outputs, variables)}`); break; }
    else if (kind === 'exit') { events.push('exit'); break; }
    else if (kind === 'getitemfromlist') { events.push('share'); break; }
    else if (kind === 'getvalueforkey') { events.push('configured'); break; }
  }
  return events;
}
test('a pairing link passed as input pairs after confirming its server and is never saved as an article', () => {
  const actions = readingShortcutWithFirstRunSetup(shortcutSource, { pairing: true }).WFWorkflowActions;
  const link = `https://crate.example/reading/shortcut-exchange#${'a'.repeat(64)}`;
  const configured = { endpoint: 'https://old.example/reading/shortcut/v1/prepare', authorization: 'Bearer x' };
  for (const stored of [undefined, configured]) {
    assert.deepEqual(setupRoute(actions, link, stored), ['confirm crate.example', `request https://crate.example${contract.exchangePath}`]);
  }
  assert.deepEqual(setupRoute(actions, '', undefined), ['ask', `request https://typed.example${contract.exchangePath}`]);
  assert.deepEqual(setupRoute(actions, '', configured), ['ask', `request https://typed.example${contract.exchangePath}`]);
  assert.deepEqual(setupRoute(actions, 'https://news.example/article', undefined), ['ask', `request https://typed.example${contract.exchangePath}`]);
  assert.deepEqual(setupRoute(actions, 'https://news.example/article', configured), ['configured']);
  for (const lookalike of [link.replace('https:', 'http:'), `${link} extra`, link.replace('#', '?token=')]) {
    assert.ok(!setupRoute(actions, lookalike, configured).some(event => event.startsWith('confirm')));
  }
});
