import React, { useCallback, useMemo } from 'react';
import { PluginContext } from '../../../../ui/plugin/plugin-context';
import { PageTitleContext } from '../../shared/lexical/pageTitles';
import type { RichTextInputHandle } from '../../shared/RichTextInput';
import type { ReminderDraft } from './useReminderDraft';
import { getProjectColor } from '../../format/projectColors';
import { ReminderActionChips } from '../../reminder-editor/ReminderActionChips';
import { ReminderCompletedNote } from '../../reminder-editor/ReminderCompletedNote';
import { useSettledWhileTyping } from '../../reminder-editor/useSettledWhileTyping';
import type { TitleChangeSource } from '../../reminder-editor/useProjectAutocomplete';
import { PluginReminderEditorFields as ReminderEditorFields } from '../PluginReminderEditorFields';

interface AddReminderModalBodyProps {
	isDark: boolean;
	draft: ReminderDraft;
	onKeyDown: (event: React.KeyboardEvent) => void;
	allowAutoFocus: boolean;
	projects: string[];
	textareaRef: React.RefObject<HTMLDivElement | null>;
	richTextInputRef: React.RefObject<RichTextInputHandle | null>;
	descriptionInputRef: React.RefObject<RichTextInputHandle | null>;
	defaultProject: string;
	completedAt?: string;
	onOpenDatePicker: () => void;
	onOpenProjectPicker: () => void;
	onOpenRecurrencePicker: () => void;
	onTogglePriority: () => void;
}

export const AddReminderModalBody: React.FC<AddReminderModalBodyProps> = ({
	isDark,
	draft,
	onKeyDown,
	allowAutoFocus,
	projects,
	textareaRef,
	richTextInputRef,
	descriptionInputRef,
	defaultProject,
	completedAt,
	onOpenDatePicker,
	onOpenProjectPicker,
	onOpenRecurrencePicker,
	onTogglePriority,
}) => {
	const plugin = PluginContext.use();
	// A replaced connection rejects, which the editor treats as no title.
	const resolvePageTitle = useCallback((url: string) =>
		plugin.syncRuntime.withCurrentApi(api => api.fetchPageTitle(url), 'Sync connection changed.'), [plugin]);
	const { dueDate, hasTime, project, priority, recurrence, setContent } = draft;
	const parsed = useMemo(
		() => ({ dueDate, hasTime, project, priority, recurrence }),
		[dueDate, hasTime, project, priority, recurrence],
	);
	// Chips and the project accent follow typed text once typing pauses, not per keystroke.
	const { value: chips, markTyping, settle } = useSettledWhileTyping(parsed);
	const handleContentChange = useCallback((value: string, source?: TitleChangeSource) => {
		if (source === 'suggestion') settle();
		else markTyping();
		setContent(value);
	}, [markTyping, settle, setContent]);
	const projectColor = getProjectColor(chips.project || defaultProject)[isDark ? 'dark' : 'light'].accent;

	return (
		<div
			className="reminder-modal-body"
			data-base-ui-swipe-ignore=""
			style={{ '--reminder-project-color': projectColor } as React.CSSProperties}
		>
			<PageTitleContext.Provider value={plugin.syncRuntime.getApiClient() ? resolvePageTitle : undefined}>
				<ReminderEditorFields
					content={draft.content}
					onContentChange={handleContentChange}
					description={draft.description}
					onDescriptionChange={draft.setDescription}
					onKeyDown={onKeyDown}
					allowAutoFocus={allowAutoFocus}
					projects={projects}
					isDark={isDark}
					textareaRef={textareaRef}
					richTextInputRef={richTextInputRef}
					descriptionInputRef={descriptionInputRef}
				/>
			</PageTitleContext.Provider>

			<ReminderActionChips
				dueDate={chips.dueDate}
				hasTime={chips.hasTime}
				project={chips.project}
				defaultProject={defaultProject}
				priority={chips.priority}
				recurrence={chips.recurrence}
				onOpenDatePicker={onOpenDatePicker}
				onOpenProjectPicker={onOpenProjectPicker}
				onOpenRecurrencePicker={onOpenRecurrencePicker}
				onTogglePriority={onTogglePriority}
			/>
			<ReminderCompletedNote completedAt={completedAt} />
		</div>
	);
};
