export class EditorFilters {
    constructor(editor) {
        this.editor = editor;
        this.disabled = new Set();
        this.hidden = new Map();

        this.markerVisibility = {
            template: true,
            info: true
        };

        this.artworksVisible = true;
        this.onCategoryChange = null;

        this.container = document.getElementById('category-filters');

        for (const category of editor.assets.categories.keys()) {
            this.addToggle(category, enabled => {
                this.setCategory(category, enabled);
            });
        }

        this.addToggle('Templates', enabled => {
            this.markerVisibility.template = enabled;
        });

        this.addToggle('Info', enabled => {
            this.markerVisibility.info = enabled;
        });

        this.addToggle('Artworks', enabled => {
            this.artworksVisible = enabled;
            this.editor.artworks.setVisible(enabled);
        });
    }

    addToggle(name, onChange) {
        const button = document.createElement('button');

        button.type = 'button';
        button.textContent = name;
        button.className = 'active';
        button.setAttribute('aria-pressed', 'true');

        let enabled = true;

        button.addEventListener('click', () => {
            enabled = !enabled;

            button.classList.toggle('active', enabled);
            button.setAttribute('aria-pressed', String(enabled));

            onChange(enabled);
        });

        this.container.append(button);
    }

    getCategoryForId(id) {
        return id?.replace(/\.\d+$/, '') ?? null;
    }

    getCategory(root) {
        return this.getCategoryForId(root.userData.assetId);
    }

    isCategoryEnabled(category) {
        return !this.disabled.has(category);
    }

    canPlace(id) {
        return Boolean(
            id &&
            this.editor.assets.templates.has(id) &&
            this.isCategoryEnabled(this.getCategoryForId(id))
        );
    }

    isSelectable(root) {
        if (!root) return false;

        let parent = root;

        while (parent) {
            if (!parent.visible) return false;

            parent = parent.parent;
        }

        if (root.userData.isMuseumStart) {
            return true;
        }

        if (root.userData.isMuseumArtwork) {
            return this.artworksVisible;
        }

        return this.isCategoryEnabled(
            this.getCategory(root)
        );
    }

    getMaterial(node) {
        return node.material;
    }

    getCastShadow(node) {
        return node.castShadow;
    }

    isExportVisible(root) {
        return this.hidden.get(root) ?? root.visible;
    }

    traverseMuseum(root, callback, visibleOnly = false) {
        if (
            !root ||
            root.userData.isMuseumArtwork ||
            root.userData.isMuseumStart
        ) {
            return;
        }

        if (visibleOnly && !this.isExportVisible(root)) {
            return;
        }

        const visit = node => {
            if (
                node.userData.isMuseumArtwork ||
                node.userData.isMuseumStart
            ) {
                return;
            }

            if (
                visibleOnly &&
                node !== root &&
                !node.visible
            ) {
                return;
            }

            callback(node);

            for (const child of node.children) {
                visit(child);
            }
        };

        visit(root);
    }

    traverseExport(root, callback) {
        this.traverseMuseum(root, callback, true);
    }

    hide(root) {
        if (!this.hidden.has(root)) {
            this.hidden.set(root, root.visible);
        }

        root.visible = false;
    }

    restore(root) {
        if (!this.hidden.has(root)) return;

        root.visible = this.hidden.get(root);

        this.hidden.delete(root);
    }

    apply(root) {
        if (this.isCategoryEnabled(this.getCategory(root))) {
            this.restore(root);
        } else {
            this.hide(root);
        }
    }

    setCategory(category, enabled) {
        if (enabled) {
            this.disabled.delete(category);
        } else {
            this.disabled.add(category);
        }

        const placement = this.editor.placement;

        if (
            !enabled &&
            placement &&
            this.getCategoryForId(placement.id) === category
        ) {
            this.editor.stopPlacement();
        }

        for (const root of this.editor.instances) {
            if (this.getCategory(root) === category) {
                this.apply(root);
            }
        }

        if (
            this.editor.selected &&
            !this.isSelectable(this.editor.selected)
        ) {
            this.editor.setSelection(null);
        }

        this.editor.selection.hover(null);

        this.onCategoryChange?.(category, enabled);
    }
}
