import { randomUUID } from 'node:crypto';
import contract from '../src/reading/shortcut-contract.json' with { type: 'json' };

export const shortcutText = value => typeof value === 'string' ? value : ({ WFSerializationType: 'WFTextTokenString',
  Value: { string: '\ufffc', attachmentsByRange: { '{0, 1}': value } } });
export const shortcutAttachment = value => ({ WFSerializationType: 'WFTextTokenAttachment', Value: value });
export const shortcutDictionary = entries => ({ WFSerializationType: 'WFDictionaryFieldValue',
  Value: { WFDictionaryFieldValueItems: entries.map(([key, value]) => ({ WFItemType: 0, WFKey: shortcutText(key), WFValue: shortcutText(value) })) } });
export function shortcutAction(identifier, parameters = {}, uuid = randomUUID()) {
  return { WFWorkflowActionIdentifier: `is.workflow.actions.${identifier}`, WFWorkflowActionParameters: { ...parameters, UUID: uuid } };
}
export const shortcutOutput = action => ({ Type: 'ActionOutput', OutputUUID: action.WFWorkflowActionParameters.UUID, OutputName: 'Result' });
export function shortcutFallbackUrl(stage) {
  return `${contract.supportUrl}#error=${encodeURIComponent(JSON.stringify({ stage, code: 'invalid_response', shortcutRevision: contract.revision, shortcutContract: contract.version }))}`;
}

// A response without a usable launch URL must still present an explanation.
// The public fallback carries fixed diagnostic fields, never a credential or URL.
export function shortcutSupportActions(launch, stage, { stop = false } = {}) {
  const variable = { Type: 'Variable', VariableName: 'Crate save page' };
  const group = randomUUID();
  const set = value => shortcutAction('setvariable', { WFVariableName: variable.VariableName, WFInput: shortcutAttachment(value) });
  const match = shortcutAction('text.match', { WFMatchTextPattern: '^https://[^\\s/?#@]+/notifications/save-reading(?:\\?[^\\s#]*)?#[^\\s]+$', text: shortcutText(launch) });
  const fallback = shortcutAction('gettext', { WFTextActionText: shortcutFallbackUrl(stage) });
  return [set(launch), match,
    shortcutAction('conditional', { GroupingIdentifier: group, WFControlFlowMode: 0, WFCondition: 101, WFInput: { Type: 'Variable', Variable: shortcutAttachment(shortcutOutput(match)) } }),
    fallback, set(shortcutOutput(fallback)),
    shortcutAction('conditional', { GroupingIdentifier: group, WFControlFlowMode: 2 }),
    shortcutAction('showwebpage', { WFURL: shortcutText(variable), WFEnterSafariReader: false }),
    ...(stop ? [shortcutAction('exit')] : []),
  ];
}

export const SAVE_FAILED_TITLE = "Couldn't save to Crate";
export const SAVE_FAILED_FALLBACK = "Crate didn't confirm the save. Share the link again.";

// Success ends with no UI, so iOS shows its own checkmark. iOS shows that
// checkmark however a shortcut ends, so every failure stops on an alert.
export function shortcutSaveResultActions(response) {
  const message = { Type: 'Variable', VariableName: 'Crate save error' };
  const attachment = value => ({ Type: 'Variable', Variable: shortcutAttachment(value) });
  const notSaved = randomUUID(), noMessage = randomUUID();
  const result = shortcutAction('getvalueforkey', { WFInput: shortcutAttachment(response), WFDictionaryKey: 'result', WFGetDictionaryValueType: 'Value' });
  const saved = shortcutAction('text.match', { WFMatchTextPattern: '^saved$', text: shortcutText(shortcutOutput(result)) });
  const error = shortcutAction('getvalueforkey', { WFInput: shortcutAttachment(response), WFDictionaryKey: 'error', WFGetDictionaryValueType: 'Value' });
  const fallback = shortcutAction('gettext', { WFTextActionText: SAVE_FAILED_FALLBACK });
  return [result, saved,
    shortcutAction('conditional', { GroupingIdentifier: notSaved, WFControlFlowMode: 0, WFCondition: 101, WFInput: attachment(shortcutOutput(saved)) }),
    error, shortcutAction('setvariable', { WFVariableName: message.VariableName, WFInput: shortcutAttachment(shortcutOutput(error)) }),
    shortcutAction('conditional', { GroupingIdentifier: noMessage, WFControlFlowMode: 0, WFCondition: 101, WFInput: attachment(shortcutOutput(error)) }),
    fallback, shortcutAction('setvariable', { WFVariableName: message.VariableName, WFInput: shortcutAttachment(shortcutOutput(fallback)) }),
    shortcutAction('conditional', { GroupingIdentifier: noMessage, WFControlFlowMode: 2 }),
    shortcutAction('alert', { WFAlertActionTitle: SAVE_FAILED_TITLE, WFAlertActionMessage: shortcutText(message), WFAlertActionCancelButtonShown: false }),
    shortcutAction('conditional', { GroupingIdentifier: notSaved, WFControlFlowMode: 2 }),
  ];
}

export function readingShortcutTemplate(template) {
  const workflow = structuredClone(template);
  const actions = workflow.WFWorkflowActions;
  actions[0].WFWorkflowActionParameters.WFTextActionText = `https://YOUR-CRATE-SERVER${contract.savePath}`;
  workflow.WFWorkflowImportQuestions[0].DefaultValue = actions[0].WFWorkflowActionParameters.WFTextActionText;
  const request = actions.find(action => action.WFWorkflowActionIdentifier === 'is.workflow.actions.downloadurl');
  request.WFWorkflowActionParameters.WFHTTPHeaders.Value.WFDictionaryFieldValueItems = [
    request.WFWorkflowActionParameters.WFHTTPHeaders.Value.WFDictionaryFieldValueItems[0],
    ...shortcutDictionary([[contract.revisionHeader, String(contract.revision)]]).Value.WFDictionaryFieldValueItems,
  ];
  // Access saved by revision 1 names the preparation route; this revision saves natively.
  const endpoint = shortcutAction('text.replace', { WFReplaceTextFind: `${contract.preparePath}$`, WFReplaceTextReplace: contract.savePath,
    WFReplaceTextRegularExpression: true, WFInput: request.WFWorkflowActionParameters.WFURL });
  request.WFWorkflowActionParameters.WFURL = shortcutText(shortcutOutput(endpoint));
  workflow.WFWorkflowActions = [...actions.slice(0, actions.indexOf(request)), endpoint, request, ...shortcutSaveResultActions(shortcutOutput(request))];
  return workflow;
}
