import { randomUUID } from 'node:crypto';
import contract from '../src/reading/shortcut-contract.json' with { type: 'json' };
import { readingShortcutTemplate, shortcutSupportActions } from './reading-shortcut-template.mjs';

// iOS 27 / macOS 27 provide storage scoped to a shortcut. The distributed
// template has no credentials or import questions; configuration happens at run time.
export function readingShortcutWithFirstRunSetup(template, { pairing = false } = {}) {
  const workflow = readingShortcutTemplate(template);
  const original = workflow.WFWorkflowActions;
  const actions = [];
  const storedKey = 'crate.capture.configuration';
  const pairingPattern = '^https://[^\\s/?#@]+/reading/shortcut-exchange#[a-f0-9]{64}$';
  const configuration = { Type: 'Variable', VariableName: 'Crate configuration' };
  const attachment = value => ({ WFSerializationType: 'WFTextTokenAttachment', Value: value });
  const text = value => typeof value === 'string' ? value : ({
    WFSerializationType: 'WFTextTokenString',
    Value: { string: '\ufffc', attachmentsByRange: { '{0, 1}': value } },
  });
  const add = (identifier, parameters = {}, uuid = randomUUID()) => {
    actions.push({ WFWorkflowActionIdentifier: `is.workflow.actions.${identifier}`, WFWorkflowActionParameters: { ...parameters, UUID: uuid } });
    return { Type: 'ActionOutput', OutputUUID: uuid, OutputName: 'Result' };
  };
  const setConfiguration = value => add('setvariable', { WFVariableName: configuration.VariableName, WFInput: attachment(value) });
  const whenEmpty = value => {
    const group = randomUUID();
    add('conditional', { GroupingIdentifier: group, WFControlFlowMode: 0, WFCondition: 101, WFInput: { Type: 'Variable', Variable: attachment(value) } });
    return group;
  };
  const otherwise = group => add('conditional', { GroupingIdentifier: group, WFControlFlowMode: 1 });
  const end = group => add('conditional', { GroupingIdentifier: group, WFControlFlowMode: 2 });
  const alert = (title, message) => add('alert', { WFAlertActionTitle: title, WFAlertActionMessage: message, WFAlertActionCancelButtonShown: false });
  const validate = (answer, pattern, message, response) => {
    const trimmed = add('text.replace', { WFReplaceTextFind: '^\\s+|\\s+$', WFReplaceTextReplace: '', WFReplaceTextRegularExpression: true, WFInput: text(answer) });
    const match = add('text.match', { WFMatchTextPattern: pattern, text: text(trimmed) });
    const invalid = whenEmpty(match);
    if (response) {
      const launch = add('getvalueforkey', { WFInput: attachment(response), WFDictionaryKey: 'launchUrl', WFGetDictionaryValueType: 'Value' });
      actions.push(...shortcutSupportActions(launch, 'pair', { stop: true }));
    } else { alert('Check your Crate setup', message); add('exit'); }
    end(invalid);
    return trimmed;
  };
  const ask = (prompt, pattern, message) => validate(add('ask', { WFAskActionPrompt: prompt, WFInputType: 'Text' }), pattern, message);
  const dictionary = entries => ({ WFSerializationType: 'WFDictionaryFieldValue', Value: { WFDictionaryFieldValueItems: entries.map(([key, value]) => ({ WFItemType: 0, WFKey: text(key), WFValue: text(value) })) } });

  // A library tap opens setup again, so replacing expired access or changing
  // servers never requires editing actions. Sharing a link reuses saved access.
  actions.push(original[2]);
  const links = { Type: 'ActionOutput', OutputUUID: original[2].WFWorkflowActionParameters.UUID, OutputName: 'URLs' };
  // The Crate app can run this shortcut with a pairing link as text input
  // (shortcuts://run-shortcut), so setup needs no copy and paste. That input is
  // never treated as a shared article.
  const incoming = { Type: 'Variable', VariableName: 'Crate shared link' };
  const supplied = { Type: 'Variable', VariableName: 'Crate pairing link' };
  const setVariable = (variable, value) => add('setvariable', { WFVariableName: variable.VariableName, WFInput: attachment(value) });
  setVariable(incoming, links);
  setVariable(supplied, add('nothing'));
  if (pairing) {
    const pairingLink = add('text.match', { WFMatchTextPattern: pairingPattern, text: text({ Type: 'ExtensionInput' }) });
    const linkInput = whenEmpty(pairingLink);
    otherwise(linkInput);
    setVariable(incoming, add('nothing'));
    setVariable(supplied, pairingLink);
    end(linkInput);
  }
  const setupOnly = whenEmpty(incoming);
  setConfiguration(add('nothing'));
  otherwise(setupOnly);
  setConfiguration(add('getstoredcontent', { WFStoredContentKey: storedKey, WFStoredContentGlobalValue: false }));
  end(setupOnly);

  const needsSetup = whenEmpty(configuration);
  let endpoint, authorization;
  if (pairing) {
    const typed = whenEmpty(supplied);
    setVariable(supplied, add('ask', { WFAskActionPrompt: 'In the Crate web app, open Settings → Reading → Set up. Paste the pairing code here.', WFInputType: 'Text' }));
    otherwise(typed);
    // A link from another app or page could name any server, so the user confirms it.
    const host = add('text.replace', { WFReplaceTextFind: '^https://([^/]+)/.*$', WFReplaceTextReplace: '$1', WFReplaceTextRegularExpression: true, WFInput: text(supplied) });
    const confirmPrefix = 'Save to Crate will send the links you share to ';
    add('alert', { WFAlertActionTitle: 'Connect to Crate?', WFAlertActionMessage: { WFSerializationType: 'WFTextTokenString', Value: { string: `${confirmPrefix}\ufffc.`, attachmentsByRange: { [`{${confirmPrefix.length}, 1}`]: host } } }, WFAlertActionCancelButtonShown: true });
    end(typed);
    const code = validate(supplied, pairingPattern, 'Copy a new pairing code from the Crate web app, then run this shortcut again.');
    // Split locally: the temporary secret must never appear in a network URL.
    const serverUrl = add('text.replace', { WFReplaceTextFind: '/reading/shortcut-exchange#[a-f0-9]{64}$', WFReplaceTextReplace: '', WFReplaceTextRegularExpression: true, WFInput: text(code) });
    const exchangeUrl = add('text.replace', { WFReplaceTextFind: '$', WFReplaceTextReplace: contract.exchangePath, WFReplaceTextRegularExpression: true, WFInput: text(serverUrl) });
    const grant = add('text.replace', { WFReplaceTextFind: '^.*#', WFReplaceTextReplace: '', WFReplaceTextRegularExpression: true, WFInput: text(code) });
    const response = add('downloadurl', { WFURL: text(exchangeUrl), WFHTTPMethod: 'POST', WFHTTPBodyType: 'JSON',
      WFHTTPHeaders: dictionary([[contract.revisionHeader, String(contract.revision)]]), WFJSONValues: dictionary([['token', grant]]) });
    const header = add('getvalueforkey', { WFInput: attachment(response), WFDictionaryKey: 'authorization', WFGetDictionaryValueType: 'Value' });
    authorization = validate(header, '^Bearer [a-f0-9]{64}$', 'Pairing did not finish.', response);
    // Derive the destination from the validated code, never from remote content.
    endpoint = add('text.replace', { WFReplaceTextFind: '$', WFReplaceTextReplace: contract.savePath, WFReplaceTextRegularExpression: true, WFInput: text(serverUrl) });
  } else {
    endpoint = ask('Paste the endpoint from Crate → Reading → Set up shortcut. Crate will remember it in this shortcut.', '^https://[^\\s?#]+/reading/shortcut/v1/(?:prepare|save)$', 'Paste the full HTTPS capture endpoint from Crate, then run setup again.');
    authorization = ask('Paste the complete Authorization header from Crate, including Bearer. It will be saved in this shortcut.', '^Bearer [A-Za-z0-9._~+/-]+=*$', 'Paste the complete Bearer header from Crate, then run setup again.');
  }
  const values = add('dictionary', { WFItems: {
    WFSerializationType: 'WFDictionaryFieldValue',
    Value: { WFDictionaryFieldValueItems: [
      { WFItemType: 0, WFKey: text('endpoint'), WFValue: text(endpoint) },
      { WFItemType: 0, WFKey: text('authorization'), WFValue: text(authorization) },
    ] },
  } });
  // Store both values together only after validation. Cancellation leaves the
  // previous configuration intact and never initiates a save request.
  add('setstoredcontent', { WFStoredContentKey: storedKey, WFStoredContentGlobalValue: false, WFInput: text(values) });
  setConfiguration(values);
  end(needsSetup);

  const configuredWithoutLink = whenEmpty(incoming);
  alert('Crate setup saved', 'In Safari or another app, share a link and choose Save to Crate. Run this shortcut from your library to change your setup.');
  add('exit');
  end(configuredWithoutLink);

  for (const [index, key] of ['endpoint', 'authorization'].entries()) {
    add('getvalueforkey', { WFInput: attachment(configuration), WFDictionaryKey: key, WFGetDictionaryValueType: 'Value' }, original[index].WFWorkflowActionParameters.UUID);
  }
  actions.push(...original.slice(3));
  workflow.WFWorkflowName = 'Save to Crate';
  workflow.WFWorkflowClientVersion = '5037.0.17';
  workflow.WFWorkflowMinimumClientVersion = 5000;
  workflow.WFWorkflowMinimumClientVersionString = '5000';
  workflow.WFWorkflowHasStoredValues = true;
  workflow.WFWorkflowImportQuestions = [];
  workflow.WFWorkflowActions = actions;
  return workflow;
}
