// Synthetic Obsidian settings window for the plugin settings tab. It follows how Obsidian 1.15
// treats setting definitions: it keeps them from registration until `update()`, renders
// hidden rows too, reuses a row between updates after running its cleanup and clearing only
// its controls, and scrolls to a definition's row when its search result is selected.
export const obsidianSettingsModule = `
      export class ButtonComponent {
        constructor(el){this.buttonEl=el.createEl('button');}
        setButtonText(text){this.buttonEl.textContent=text;return this;}
        setDisabled(value){this.buttonEl.disabled=value;return this;}
        setCta(){this.buttonEl.classList.add('mod-cta');return this;}
        onClick(fn){this.buttonEl.onclick=fn;return this;}
      }
      export class AbstractInputSuggest { onSelect(){} close(){} }
      // Imported by code the settings tab reaches but these checks never run.
      export class TFolder {} export class TFile {} export class FileSystemAdapter {} export class Component {} export class MarkdownRenderChild {}
      export class MarkdownView {} export class ItemView {} export class Menu {} export class Scope {} export class WorkspaceLeaf {}
      export class FuzzySuggestModal extends Modal {}
      export const getIcon = () => null, addIcon = () => {}, editorInfoField = {}, editorLivePreviewField = {};
      export const normalizePath = path => path;
      export const debounce = fn => fn;
      const chain = (api, names) => { for (const name of names) api[name] ??= () => api; return api; };
      const addText = Setting.prototype.addText;
      Setting.prototype.addText = function(build, tag) {
        return addText.call(this, api => build(chain(Object.assign(api,{setDisabled:v=>{api.inputEl.disabled=v;return api;}}),['registerOptionListener'])), tag);
      };
      const addToggle = Setting.prototype.addToggle;
      Setting.prototype.addToggle = function(build) { return addToggle.call(this, api => build(chain(api,['setDisabled','setTooltip']))); };
      // Only the synthetic dialog host marks button rows as actions; Obsidian does not.
      const addButton = Setting.prototype.addButton;
      Setting.prototype.addButton = function(build) { addButton.call(this, api => build(chain(api,['setTooltip']))); this.settingEl.classList.remove('mod-action'); return this; };
      Setting.prototype.addDropdown = function(build) {
        const selectEl=this.controlEl.createEl('select',{cls:'dropdown'});
        const api={selectEl,addOption:(value,label)=>{selectEl.createEl('option',{text:label,attr:{value}});return api;},
          setValue:v=>{selectEl.value=v;return api;},setDisabled:v=>{selectEl.disabled=v;return api;},onChange:fn=>{selectEl.onchange=()=>fn(selectEl.value);return api;}};
        build(api);return this;
      };

      const on = value => (typeof value === 'function' ? value() : value) ?? true;
      const isGroup = item => item.type === 'group' || item.type === 'list';
      function renderRow(row) {
        row.cleanup?.(); row.cleanup = undefined;
        row.setting.controlEl.replaceChildren();
        row.setting.setName(row.def.name); row.setting.setDesc(row.def.desc ?? '');
        row.cleanup = row.def.render?.(row.setting, {}) || undefined;
        row.setting.settingEl.toggle(on(row.def.visible));
      }
      function renderTab(tab) {
        if (!tab.settingItems.length) { tab.display(); return; }
        if (!tab.rows.length) {
          tab.containerEl.replaceChildren();
          for (const group of tab.settingItems) {
            if (!isGroup(group)) throw new Error('The fixture renders grouped definitions only');
            const groupEl = tab.containerEl.createDiv({cls:'setting-group'});
            if (group.cls) groupEl.addClass(group.cls);
            const listEl = groupEl.createDiv({cls:'setting-items'});
            for (const def of group.items) {
              const setting = new Setting(listEl); setting.settingEl.tabIndex = -1;
              tab.rows.push({def, setting}); renderRow(tab.rows.at(-1));
            }
          }
          return;
        }
        const defs = tab.settingItems.flatMap(group => group.items);
        tab.rows.forEach((row, index) => {
          if (row.def.name !== defs[index].name) throw new Error('Setting definitions changed between updates');
          row.def = defs[index]; renderRow(row);
        });
      }
      export const settingsWindow = {
        active: null,
        add(tab) { tab.update(); },
        open(tab) { this.active = tab; document.querySelector('.vertical-tab-content-container').append(tab.containerEl); renderTab(tab); },
        close() { const tab = this.active; this.active = null; tab.containerEl.remove(); for (const row of tab.rows) row.cleanup?.(); tab.rows = []; tab.hide(); },
        results: tab => tab.settingItems.flatMap(item => isGroup(item) ? on(item.visible) ? item.items : [] : [item])
          .filter(def => on(def.visible) && on(def.searchable)),
        select(tab, name) {
          if (this.active !== tab) this.open(tab);
          const row = tab.rows.find(candidate => candidate.def.name === name);
          row.setting.settingEl.scrollIntoView({ block: 'center' });
          row.setting.settingEl.focus({ preventScroll: true });
          row.setting.settingEl.scrollIntoView({ block: 'nearest' });
        },
      };
      export class PluginSettingTab {
        constructor(app, plugin) { this.app = app; this.plugin = plugin; this.settingItems = []; this.rows = [];
          this.containerEl = document.createElement('div'); this.containerEl.className = 'vertical-tab-content'; }
        getSettingDefinitions() { return []; }
        update() {
          this.settingItems = this.getSettingDefinitions();
          if (settingsWindow.active !== this) return;
          const { scrollTop } = this.containerEl; renderTab(this); this.containerEl.scrollTop = scrollTop;
        }
        hide() {}
      }
`;
