/** The part of Electron that Crate uses. Obsidian's desktop app provides the module;
 * it is not an npm dependency, and Vite keeps it external so mobile never loads it. */
declare module 'electron' {
	export const shell: {
		openPath(path: string): Promise<string>;
		showItemInFolder(path: string): void;
	};
}
