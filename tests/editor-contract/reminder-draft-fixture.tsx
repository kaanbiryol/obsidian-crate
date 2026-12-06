import { ReminderEditorScreen } from '@/pwa/reminders/editor/ReminderEditorScreen';
import type { ModalState } from '@/pwa/reminders/types';
import { useRef, useState } from 'react';
import type { Reminder } from '@/reminders/core/model';
import type { RichTextInputHandle } from '@/reminders/ui/shared/RichTextInput';
import { ReminderEditorFields } from '@/reminders/ui/reminder-editor/ReminderEditorFields';
import { useReminderDraft } from '@/reminders/ui/plugin/reminder-modal/useReminderDraft';
import { buildReminderSubmission } from '@/reminders/ui/plugin/reminder-modal/reminderMutation';
import { ProjectPickerContent } from '@/reminders/ui/reminder-editor/ProjectPickerContent';
import { RecurrencePickerModal } from '@/reminders/ui/plugin/reminder-modal/RecurrencePickerModal';
import { AddReminderModal } from '@/reminders/ui/plugin/reminder-modal/AddReminderModal';
import { PluginContext } from '@/ui/plugin/plugin-context';

const params = new URLSearchParams(location.search);
const reminder = params.has('reminder') ? JSON.parse(params.get('reminder')!) as Reminder : undefined;
const projects = params.get('projects')?.split(',') ?? ['Inbox', 'Work'];
const defaultProject = params.get('defaultProject') ?? 'Inbox';
const plugin = { syncRuntime: { getApiClient: () => null } } as unknown as ReturnType<typeof PluginContext.use>;

/** Exercise the real Add/Save buttons, keyboard submission and persistence callbacks. */
export function ReminderModalFixture() {
  const [saved, setSaved] = useState('');
  const [open, setOpen] = useState(true);
  return <main className="crate-reminders-ui reminders-shadow-root">
    {open && <PluginContext.Provider value={plugin}><AddReminderModal reminder={reminder} defaultProject={defaultProject}
      // Hosts may build the project list on every render, or leave it to the default.
      projects={params.get('projectList') === 'fresh' ? [...projects] : params.get('projectList') === 'none' ? undefined : projects}
      animationConfig={{ enabled: false }} onClose={() => setOpen(false)}
      onAdd={async newReminder => { setSaved(JSON.stringify(newReminder)); }}
      onSave={async updated => { setSaved(JSON.stringify(updated)); }} /></PluginContext.Provider>}
    <output data-testid="saved">{saved}</output>
  </main>;
}

/** Exercise the plugin's real draft hook and save boundary together. */
export function ReminderDraftFixture() {
  const draft = useReminderDraft({ reminder, projects, defaultProject });
  const textareaRef = useRef<HTMLDivElement>(null);
  const richTextInputRef = useRef<RichTextInputHandle>(null);
  const [saved, setSaved] = useState('');
  const [showProjects, setShowProjects] = useState(false);
  const [showRepeat, setShowRepeat] = useState(false);
  return <main className="crate-reminders-ui reminders-shadow-root">
    <ReminderEditorFields content={draft.content} onContentChange={draft.setContent}
      description={draft.description} onDescriptionChange={draft.setDescription} allowAutoFocus={false}
      projects={projects} isDark={false} textareaRef={textareaRef} richTextInputRef={richTextInputRef} />
    <button onClick={() => setShowProjects(true)}>Choose project</button>
    <button onClick={draft.togglePriority}>Toggle priority</button>
    <button onClick={() => setShowRepeat(true)}>Choose repeat</button>
    <RecurrencePickerModal isOpen={showRepeat} onClose={() => setShowRepeat(false)}
      animationConfig={{ enabled: false }} pickerMode="replace" isDark={false}
      recurrence={draft.recurrence} onApply={rule => draft.applyRecurrenceSelection(rule ?? null)} />
    {showProjects && <ProjectPickerContent isOpen projects={projects} project={draft.project} defaultProject={defaultProject}
      isDark={false} onClose={() => setShowProjects(false)} onSelectProject={draft.applyProjectSelection} />}
    <output data-testid="project">{draft.project}</output>
    <button onClick={() => {
      try {
        setSaved(JSON.stringify(buildReminderSubmission({ ...draft, projects, reminder })));
      } catch (error) {
        setSaved(JSON.stringify({ error: String(error) }));
      }
    }}>Save</button>
    <output data-testid="draft">{JSON.stringify({ content: draft.content, dueDate: draft.dueDate, hasTime: draft.hasTime, recurrence: draft.recurrence })}</output>
    <output data-testid="saved">{saved}</output>
  </main>;
}

/** Keep presentation open after acceptance to exercise delayed submission callbacks. */
export function PwaSaveFixture() {
  const [modal, setModal] = useState<ModalState>(() => ({ mode: 'create', operationId: crypto.randomUUID(),
    draft: { content: 'One logical save', description: '', project: 'Inbox', defaultProject: 'Inbox',
      priority: 4, dueDate: '', dueTime: '', activePicker: null, deleteConfirm: false } }));
  const attempts = useRef(0);
  const [result, setResult] = useState({ attempts: 0, accepted: false });
  return <main className="crate-reminders-ui reminders-shadow-root">
    <ReminderEditorScreen modal={modal} colorScheme="light" projectOptions={['Inbox']} saving={false}
      isClosing={false} isActive isReturningToEditor={false} canInteract keyboardInset={0}
      onPatchDraft={patch => setModal(current => ({ ...current, draft: { ...current.draft, ...patch } }))}
      onOpenPicker={() => {}} onDeleteConfirmationChange={() => {}} onClose={() => {}}
      onSave={async () => {
        attempts.current++;
        const accepted = !(new URLSearchParams(location.search).has('failFirst') && attempts.current === 1);
        setResult({ attempts: attempts.current, accepted });
        return accepted;
      }} />
    <output data-testid="save-result">{JSON.stringify(result)}</output>
  </main>;
}
