export class EditorFilters {
    static OPACITY = 0.2;

    constructor(editor) {
        this.editor = editor;
        this.disabled = new Set();
        this.originals = new Map();

        this.container = document.getElementById('category-filters');

        for (const category of editor.assets.categories.keys()) {
            const button = document.createElement('button');

            button.type = 'button';
            button.textContent = category;
            button.className = 'active';
            button.setAttribute('aria-pressed', 'true');

            button.addEventListener('click', () => {
                const enabled = this.disabled.has(category);

                this.setCategory(category, enabled);

                button.classList.toggle('active', enabled);
                button.setAttribute('aria-pressed', String(enabled));
            });

            this.container.append(button);
        }
    }

    getCategory(root) {
        return root.userData.assetId.split('.')[0];
    }

    isSelectable(root) {
        return root.visible && !this.disabled.has(this.getCategory(root));
    }

    getMaterial(node) {
        return this.originals.get(node)?.material ?? node.material;
    }

    getCastShadow(node) {
        return this.originals.get(node)?.castShadow ?? node.castShadow;
    }

    fadeMaterial(source) {
        const material = source.clone();

        material.transparent = true;
        material.opacity = Math.min(source.opacity, EditorFilters.OPACITY);
        material.depthWrite = false;
        material.needsUpdate = true;

        return material;
    }

    fade(root) {
        root.traverse(node => {
            if (!node.isMesh || this.originals.has(node)) return;

            this.originals.set(node, {
                material: node.material,
                castShadow: node.castShadow
            });

            node.material = Array.isArray(node.material)
                ? node.material.map(material => this.fadeMaterial(material))
                : this.fadeMaterial(node.material);

            node.castShadow = false;
        });
    }

    restore(root) {
        root.traverse(node => {
            const original = this.originals.get(node);

            if (!original) return;

            for (const material of [].concat(node.material)) {
                material.dispose();
            }

            node.material = original.material;
            node.castShadow = original.castShadow;

            this.originals.delete(node);
        });
    }

    apply(root) {
        if (this.isSelectable(root)) {
            this.restore(root);
        } else {
            this.fade(root);
        }
    }

    setCategory(category, enabled) {
        if (enabled) {
            this.disabled.delete(category);
        } else {
            this.disabled.add(category);
        }

        for (const root of this.editor.instances) {
            if (this.getCategory(root) === category) {
                this.apply(root);
            }
        }

        if (this.editor.selected && !this.isSelectable(this.editor.selected)) {
            this.editor.setSelection(null);
        }

        this.editor.selection.hover(null);
    }
}
