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
                this.reservedNames.add(marker.name);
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

        this.byRoot.set(root, new Map());

        for (const marker of markers) {
            const previous = savedRecords.get(marker.key);

            marker.id = root.userData.instanceId + '/' + marker.key;

            marker.name = previous?.name || this.nextName(marker.type);

            if (!this.isNameAvailable(marker.name)) {
                marker.name = this.nextName(marker.type);
            }

            marker.description = previous?.description ?? '';

            marker.artwork = previous?.artwork
                ? structuredClone(previous.artwork)
                : null;

            marker.element = document.createElement('button');
            marker.element.type = 'button';
            marker.element.className = 'marker-label';
            marker.element.textContent = marker.name;

            marker.element.addEventListener('click', event => {
                event.stopPropagation();
                this.editor.markerDialog.open(marker);
            });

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

    detach(root) {
        const markers = this.byRoot.get(root);

        if (!markers) return;

        for (const marker of markers.values()) {
            this.editor.artworks.remove(marker, false);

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

    rename(marker, name, description = '') {
        const normalized = name.trim();

        if (!normalized) {
            throw new Error('Marker name cannot be empty');
        }

        if (!this.isNameAvailable(normalized, marker)) {
            throw new Error('Marker name already exists: ' + normalized);
        }

        marker.name = normalized;
        marker.description = description;
        marker.element.textContent = normalized;

        this.editor.changed();
    }

    serializeMarker(marker, atlas = null) {
        const record = {
            id: marker.id,
            key: marker.key,
            type: marker.type,
            name: marker.name
        };

        if (marker.type === 'info') {
            record.description = marker.description;
            record.artwork = this.editor.artworks.serialize(marker);
        }

        if (marker.type === 'template') {
            const rectangle = atlas?.get(marker.id);

            if (rectangle) {
                record.atlas = {
                    x: rectangle.x,
                    y: rectangle.y,
                    width: rectangle.width,
                    height: rectangle.height
                };
            }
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

    update() {
        const rect = this.editor.canvas.getBoundingClientRect();
        const camera = this.editor.camera;

        for (const marker of this.records.values()) {
            const enabled = this.editor.filters.markerVisibility[marker.type];

            if (!enabled || !marker.root.visible) {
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

            const x = rect.left + (this.point.x + 1) * rect.width / 2;
            const y = rect.top + (1 - this.point.y) * rect.height / 2;

            marker.element.style.left = x + 'px';
            marker.element.style.top = y + 'px';
        }
    }
}
