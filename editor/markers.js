import * as THREE from 'three';
import { MarkerGeometry } from './marker-geometry.js';

export class EditorMarkers {
    constructor(editor) {
        this.editor = editor;
        this.layer = document.getElementById('marker-layer');

        this.records = new Map();
        this.byRoot = new Map();
        this.byNode = new Map();

        this.counters = {
            template: 0,
            info: 0
        };

        this.reservedNames = new Set();
        this.point = new THREE.Vector3();
    }

    reserve(instances) {
        this.reservedNames.clear();

        for (const instance of instances) {
            for (const marker of instance.markers ?? []) {
                if (
                    marker.type !== 'artwork' &&
                    typeof marker.name === 'string'
                ) {
                    this.reservedNames.add(marker.name);
                }
            }
        }
    }

    reset() {
        this.counters.template = 0;
        this.counters.info = 0;
        this.reservedNames.clear();
    }

    isNameAvailable(name, current = null) {
        for (const marker of this.records.values()) {
            if (marker.type === 'artwork') continue;

            if (marker !== current && marker.name === name) {
                return false;
            }
        }

        return true;
    }

    nextName(type) {
        const prefix = type === 'template' ? 'T' : 'I';

        let name;

        do {
            name = prefix + (++this.counters[type]);
        } while (
            this.reservedNames.has(name) ||
            !this.isNameAvailable(name)
        );

        return name;
    }

    attach(root, saved = []) {
        const markers = MarkerGeometry.scan(root);

        const savedRecords = new Map(
            saved.map(record => [record.key, record])
        );

        const slots = markers.filter(
            marker => marker.type === 'artwork'
        );

        const legacyArtworks = saved.filter(
            record =>
                record.type === 'info' &&
                record.artwork?.filename
        );

        const migrateLegacy =
            slots.length === 1 &&
            legacyArtworks.length === 1 &&
            !saved.some(record => record.type === 'artwork');

        if (legacyArtworks.length && !migrateLegacy) {
            console.warn(
                '[Museum] Legacy artwork references require manual reassociation:',
                root.name,
                legacyArtworks.map(record => record.artwork.filename)
            );
        }

        this.byRoot.set(root, new Map());

        for (const marker of markers) {
            const previous = savedRecords.get(marker.key);

            marker.id =
                root.userData.instanceId + '/' + marker.key;

            if (marker.type === 'artwork') {
                const filename =
                    previous?.artwork?.filename ??
                    (
                        migrateLegacy
                            ? legacyArtworks[0].artwork.filename
                            : null
                    );

                marker.artwork = filename
                    ? { filename }
                    : null;
            } else {
                marker.name =
                    previous?.name || this.nextName(marker.type);

                if (!this.isNameAvailable(marker.name)) {
                    marker.name = this.nextName(marker.type);
                }
            }

            marker.element = this.createButton(marker);

            this.records.set(marker.id, marker);
            this.byRoot.get(root).set(marker.key, marker);

            if (!this.byNode.has(marker.node)) {
                this.byNode.set(marker.node, new Map());
            }

            for (const offset of marker.offsets) {
                this.byNode.get(marker.node).set(offset, marker);
            }

            this.layer.append(marker.element);
        }
    }

    createButton(marker) {
        const button = document.createElement('button');

        button.type = 'button';
        button.className = 'marker-label';

        if (marker.type === 'artwork') {
            button.classList.add('artwork-slot');
            button.textContent = '+';

            button.setAttribute(
                'aria-label',
                'Load artwork GLB'
            );
        } else {
            button.textContent = marker.name;
        }

        button.addEventListener('click', event => {
            event.stopPropagation();

            if (
                document.getElementById('editor')
                    .classList.contains('busy')
            ) {
                return;
            }

            this.editor.pointerDown = null;
            this.editor.selection.hover(null);

            if (marker.type === 'artwork') {
                this.editor.artworks.chooseFile(marker);
            } else {
                this.promptName(marker);
            }
        });

        return button;
    }

    promptName(marker) {
        const label = marker.type === 'template'
            ? 'Template name'
            : 'Info name';

        const value = window.prompt(
            label,
            marker.name
        );

        if (value === null) return;

        try {
            this.rename(marker, value);
        } catch (error) {
            window.alert(error.message);
        }
    }

    detach(root) {
        const markers = this.byRoot.get(root);

        if (!markers) return;

        for (const marker of markers.values()) {
            if (marker.type === 'artwork') {
                this.editor.artworks.remove(marker, false);
            }

            marker.element.remove();

            this.records.delete(marker.id);
            this.byNode.delete(marker.node);
        }

        this.byRoot.delete(root);
    }

    get(root, key) {
        return this.byRoot.get(root)?.get(key) ?? null;
    }

    at(node, offset) {
        return this.byNode.get(node)?.get(offset) ?? null;
    }

    list(type) {
        return [...this.records.values()].filter(
            marker => !type || marker.type === type
        );
    }

    listAtlas() {
        return this.list().filter(
            marker =>
                marker.type === 'template' ||
                marker.type === 'info'
        );
    }

    rename(marker, name) {
        if (marker.type === 'artwork') return;

        const normalized = name.trim();

        if (!normalized) {
            throw new Error('Marker name cannot be empty');
        }

        if (!this.isNameAvailable(normalized, marker)) {
            throw new Error(
                'Marker name already exists: ' + normalized
            );
        }

        if (marker.name === normalized) return;

        marker.name = normalized;
        marker.element.textContent = normalized;

        this.editor.changed();
    }

    serializeMarker(marker, atlas = null) {
        const record = {
            id: marker.id,
            key: marker.key,
            type: marker.type
        };

        if (marker.type === 'artwork') {
            record.artwork =
                this.editor.artworks.serialize(marker);

            return record;
        }

        record.name = marker.name;

        const rectangle = atlas?.get(marker.id);

        if (rectangle) {
            record.atlas = {
                x: rectangle.x,
                y: rectangle.y,
                width: rectangle.width,
                height: rectangle.height
            };
        }

        return record;
    }

    serialize(root, atlas = null) {
        const markers = this.byRoot.get(root);

        if (!markers) return [];

        return [...markers.values()].map(
            marker => this.serializeMarker(marker, atlas)
        );
    }

    isEnabled(marker) {
        if (!marker.root.visible) return false;

        if (marker.type === 'artwork') {
            return (
                this.editor.filters.artworksVisible &&
                !this.editor.artworks.objects.has(marker.id)
            );
        }

        return Boolean(
            this.editor.filters.markerVisibility[marker.type]
        );
    }

    update() {
        const rect = this.editor.canvas.getBoundingClientRect();
        const camera = this.editor.camera;

        for (const marker of this.records.values()) {
            if (!this.isEnabled(marker)) {
                marker.element.hidden = true;
                continue;
            }

            this.point.copy(marker.center);

            marker.node.localToWorld(this.point);

            this.point.project(camera);

            const visible =
                this.point.x >= -1 &&
                this.point.x <= 1 &&
                this.point.y >= -1 &&
                this.point.y <= 1 &&
                this.point.z >= -1 &&
                this.point.z <= 1;

            marker.element.hidden = !visible;

            if (!visible) continue;

            if (marker.type === 'artwork') {
                marker.element.title = marker.artwork?.filename
                    ? 'Load ' + marker.artwork.filename
                    : 'Load artwork';
            }

            const x =
                rect.left +
                (this.point.x + 1) * rect.width / 2;

            const y =
                rect.top +
                (1 - this.point.y) * rect.height / 2;

            marker.element.style.left = x + 'px';
            marker.element.style.top = y + 'px';
        }
    }
}
