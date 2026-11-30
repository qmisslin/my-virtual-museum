import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

class EditorMigration {
    static directory = fileURLToPath(
        new URL('./editor/', import.meta.url)
    );

    static files = new Map();

    static read(name) {
        return this.files.get(name) ??
            readFileSync(this.directory + name, 'utf8')
                .replaceAll('\r\n', '\n');
    }

    static stage(name, content) {
        this.files.set(name, content.trim() + '\n');
    }

    static patch(name, pattern, replacement) {
        const source = this.read(name);
        const count = source.split(pattern).length - 1;

        if (count !== 1) {
            throw new Error(
                name + ': expected one occurrence, found ' +
                count + ': ' + pattern
            );
        }

        this.stage(
            name,
            source.replace(pattern, () => replacement)
        );
    }

    static replaceSection(name, start, end, replacement) {
        const source = this.read(name);

        const first = source.indexOf(start);
        const last = source.indexOf(end, first + start.length);

        if (first === -1 || last === -1) {
            throw new Error(
                name + ': missing section: ' + start
            );
        }

        this.stage(
            name,
            source.slice(0, first) +
            replacement +
            source.slice(last)
        );
    }

    static updateFilters() {
        this.stage('filters.js', String.raw`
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
        if (root.userData.isMuseumArtwork) {
            return root.visible && this.artworksVisible;
        }

        return root.visible &&
            this.isCategoryEnabled(this.getCategory(root));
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

    traverseExport(root, callback) {
        if (!this.isExportVisible(root)) return;

        callback(root);

        for (const child of root.children) {
            child.traverseVisible(callback);
        }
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
`);
    }

    static updateLibrary() {
        this.patch(
            'library.js',
            '        this.previewRenderer = null;',
            String.raw`
        this.previewRenderer = null;

        this.dragImage = document.createElement('canvas');
        this.dragImage.width = 1;
        this.dragImage.height = 1;

        this.dragImage.style.position = 'fixed';
        this.dragImage.style.left = '0';
        this.dragImage.style.top = '0';
        this.dragImage.style.pointerEvents = 'none';
        this.dragImage.setAttribute('aria-hidden', 'true');

        document.body.append(this.dragImage);

        this.editor.filters.onCategoryChange = () => {
            this.updateAvailability();
        };`
        );

        this.patch(
            'library.js',
            '            tile.draggable = true;',
            '            tile.draggable = this.editor.filters.canPlace(id);'
        );

        this.patch(
            'library.js',
            '            image.alt = id;',
            '            image.alt = id;\n' +
            '            image.draggable = false;'
        );

        this.replaceSection(
            'library.js',
            "            tile.addEventListener('dragstart'",
            "            tile.addEventListener('dragend'",
            String.raw`
            tile.addEventListener('dragstart', event => {
                if (!this.editor.filters.canPlace(id)) {
                    event.preventDefault();
                    return;
                }

                event.dataTransfer.setData(
                    'application/x-museum-asset',
                    id
                );

                event.dataTransfer.effectAllowed = 'copy';

                event.dataTransfer.setDragImage(
                    this.dragImage,
                    0,
                    0
                );

                this.editor.startPlacement(id);
            });
`
        );

        this.patch(
            'library.js',
            '            this.variations.append(tile);\n' +
            '        }\n' +
            '    }',
            '            this.variations.append(tile);\n' +
            '        }\n\n' +
            '        this.updateAvailability();\n' +
            '    }'
        );

        this.patch(
            'library.js',
            '    thumbnail(id) {',
            String.raw`
    updateAvailability() {
        for (const tile of this.variations.children) {
            const enabled = this.editor.filters.canPlace(
                tile.dataset.assetId
            );

            tile.draggable = enabled;

            tile.classList.toggle('disabled', !enabled);
            tile.setAttribute('aria-disabled', String(!enabled));
        }

        for (const button of this.categories.children) {
            const enabled = this.editor.filters.isCategoryEnabled(
                button.textContent
            );

            button.classList.toggle(
                'category-disabled',
                !enabled
            );
        }
    }

    thumbnail(id) {`
        );
    }

    static updateScene() {
        this.replaceSection(
            'scene.js',
            '    onDragOver(event) {',
            '    startPlacement(id) {',
            String.raw`
    onDragOver(event) {
        const transfer = event.dataTransfer;

        if (!transfer) return;

        const types = Array.from(transfer.types || []);

        if (!types.includes('application/x-museum-asset')) {
            return;
        }

        event.preventDefault();

        const id =
            transfer.getData('application/x-museum-asset') ||
            this.placement?.id;

        if (!this.filters.canPlace(id)) {
            transfer.dropEffect = 'none';

            this.stopPlacement();

            return;
        }

        transfer.dropEffect = 'copy';

        if (!this.placement || this.placement.id !== id) {
            this.startPlacement(id);
        }

        this.movePlacement(event);
    }

`
        );

        this.patch(
            'scene.js',
            '        if (!this.assets.templates.has(id)) return;',
            '        if (!this.filters.canPlace(id)) return;'
        );

        this.replaceSection(
            'scene.js',
            '    onDrop(event) {',
            '    stopPlacement() {',
            String.raw`
    onDrop(event) {
        const transfer = event.dataTransfer;

        const id =
            transfer?.getData('application/x-museum-asset') ||
            this.placement?.id;

        const types = Array.from(transfer?.types || []);

        if (!id && !types.includes('application/x-museum-asset')) {
            return;
        }

        event.preventDefault();

        if (!this.filters.canPlace(id)) {
            this.stopPlacement();
            return;
        }

        const point = this.snap(
            this.screenToGround(
                event.clientX,
                event.clientY
            )
        );

        this.stopPlacement();

        if (point) {
            this.add(
                id,
                point,
                this.placementRotation
            );
        }
    }

`
        );
    }

    static updateGeometry() {
        this.patch(
            'geometry.js',
            'instance.traverseVisible((node) => {',
            'this.editor.filters.traverseExport(instance, (node) => {'
        );
    }

    static updateRendering() {
        this.patch(
            'render.js',
            'if (!instance.visible) continue;',
            'if (!this.editor.filters.isExportVisible(instance)) continue;'
        );

        this.patch(
            'render.js',
            'instance.traverseVisible((node) => {',
            'this.editor.filters.traverseExport(instance, (node) => {'
        );
    }

    static updateAmbientOcclusion() {
        this.patch(
            'ao.js',
            'instance.traverseVisible((node) => {',
            'editor.filters.traverseExport(instance, (node) => {'
        );
    }

    static updateIO() {
        this.patch(
            'io.js',
            'if (!instance.visible) continue;',
            'if (!this.editor.filters.isExportVisible(instance)) continue;'
        );
    }

    static updateTemplateAtlas() {
        this.patch(
            'template-atlas.js',
            'static PADDING_RATIO = 0.015;',
            'static PADDING_RATIO = 0.003;'
        );

        this.patch(
            'template-atlas.js',
            '    static svg(layout) {',
            String.raw`
    static getCommonFontSize(layout) {
        if (!layout.size) return 0;

        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');

        const referenceSize = 100;

        context.font = referenceSize + 'px sans-serif';

        let fontSize = Infinity;

        for (const rectangle of layout.values()) {
            const width = rectangle.width * this.SIZE;
            const height = rectangle.height * this.SIZE;

            const textWidth = Math.max(
                1,
                context.measureText(rectangle.marker.name).width
            );

            const horizontalLimit =
                width * 0.85 * referenceSize / textWidth;

            const verticalLimit = height * 0.3;

            fontSize = Math.min(
                fontSize,
                horizontalLimit,
                verticalLimit
            );
        }

        return fontSize;
    }

    static svg(layout) {`
        );

        this.patch(
            'template-atlas.js',
            "        svg.setAttribute('xmlns', this.NAMESPACE);",
            "        svg.setAttribute('xmlns', this.NAMESPACE);\n\n" +
            '        const fontSize = this.getCommonFontSize(layout);'
        );

        this.patch(
            'template-atlas.js',
            '            const fontSize = Math.min(\n' +
            '                height * 0.3,\n' +
            '                width * 0.8 / Math.max(1, marker.name.length * 0.65)\n' +
            '            );\n\n',
            ''
        );
    }

    static updateCSS() {
        this.patch(
            'style.css',
            '    color: #a64e0c;',
            '    color: #000;'
        );

        this.patch(
            'style.css',
            '    text-shadow: 0 1px 2px #fff;',
            '    text-shadow: none;'
        );

        this.patch(
            'style.css',
            '.marker-label:hover {\n' +
            '    background: rgb(255 255 255 / 90%);\n' +
            '}',
            '.marker-label:hover {\n' +
            '    background: transparent;\n' +
            '}'
        );

        this.stage(
            'style.css',
            this.read('style.css') + String.raw`

.asset-tile.disabled {
    opacity: 0.35;
    cursor: not-allowed;
    border-color: #d6dce3;
    background: #f6f8fa;
}

.asset-tile.disabled:hover,
.asset-tile.disabled:active {
    cursor: not-allowed;
    border-color: #d6dce3;
    background: #f6f8fa;
}

.asset-tile img {
    -webkit-user-drag: none;
    user-select: none;
}

#categories button.category-disabled {
    opacity: 0.45;
}

.marker-label {
    color: #000;
    background: transparent;
    border: 0;
    box-shadow: none;
    text-shadow: none;
}

.marker-label:hover,
.marker-label:active {
    color: #000;
    background: transparent;
    box-shadow: none;
    text-shadow: none;
}
`
        );
    }

    static validate() {
        for (const [name, content] of this.files) {
            if (!name.endsWith('.js')) continue;

            const result = spawnSync(
                process.execPath,
                ['--input-type=module', '--check'],
                {
                    input: content,
                    encoding: 'utf8'
                }
            );

            if (result.status !== 0) {
                throw new Error(
                    name + ':\n' + result.stderr
                );
            }
        }
    }

    static run() {
        const requiredFiles = [
            'filters.js',
            'library.js',
            'scene.js',
            'geometry.js',
            'render.js',
            'ao.js',
            'io.js',
            'template-atlas.js',
            'markers.js',
            'artworks.js',
            'style.css'
        ];

        for (const file of requiredFiles) {
            if (!existsSync(this.directory + file)) {
                throw new Error('Missing source file: ' + file);
            }
        }

        if (
            !this.read('filters.js').includes(
                'static OPACITY = 0.2;'
            )
        ) {
            throw new Error(
                'Unexpected filters.js version or migration already applied'
            );
        }

        this.updateFilters();
        this.updateLibrary();
        this.updateScene();
        this.updateGeometry();
        this.updateRendering();
        this.updateAmbientOcclusion();
        this.updateIO();
        this.updateTemplateAtlas();
        this.updateCSS();

        this.validate();

        for (const [name, content] of this.files) {
            writeFileSync(
                this.directory + name,
                content,
                'utf8'
            );

            console.info('[Updated] editor/' + name);
        }

        console.info(
            '[Migration] Editor successfully updated'
        );
    }
}

EditorMigration.run();