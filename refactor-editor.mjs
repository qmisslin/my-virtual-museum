import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

class EditorMigration {
    static directory = fileURLToPath(new URL('./editor/', import.meta.url));
    static files = new Map();

    static read(name) {
        return this.files.get(name) ??
            readFileSync(this.directory + name, 'utf8').replaceAll('\r\n', '\n');
    }

    static stage(name, content) {
        this.files.set(name, content.trim() + '\n');
    }

    static patch(name, pattern, replacement) {
        const source = this.read(name);

        if (!source.includes(pattern)) {
            throw new Error(name + ': missing pattern: ' + pattern);
        }

        this.stage(name, source.replace(pattern, () => replacement));
    }

    static replaceSection(name, start, end, replacement) {
        const source = this.read(name);
        const first = source.indexOf(start);
        const last = source.indexOf(end, first + start.length);

        if (first === -1 || last === -1) {
            throw new Error(name + ': missing section: ' + start);
        }

        this.stage(
            name,
            source.slice(0, first) + replacement + source.slice(last)
        );
    }

    static createMarkerGeometry() {
        this.stage('marker-geometry.js', String.raw`
import * as THREE from 'three';

export class MarkerGeometry {
    static EPSILON = 0.00001;

    static type(material) {
        const name = (material?.name || '').trim().toLowerCase();
        const match = /^(template|info)(?:\.|$)/.exec(name);

        return match?.[1] ?? null;
    }

    static prepareMaterial(material) {
        if (this.type(material) !== 'template') return material;

        if (!material.isMeshStandardMaterial) {
            const original = material;

            material = new THREE.MeshStandardMaterial({
                name: original.name,
                side: original.side,
                userData: { ...original.userData }
            });

            original.dispose();
        }

        material.visible = true;
        material.transparent = true;
        material.opacity = 0;
        material.depthWrite = false;
        material.alphaTest = 0;
        material.alphaHash = false;
        material.alphaToCoverage = false;
        material.map = null;
        material.alphaMap = null;
        material.normalMap = null;
        material.roughnessMap = null;
        material.metalnessMap = null;
        material.aoMap = null;
        material.emissiveMap = null;
        material.vertexColors = false;
        material.color.setHex(0xffffff);
        material.emissive.setHex(0x000000);
        material.emissiveIntensity = 0;
        material.metalness = 0;
        material.roughness = 1;

        if (material.isMeshPhysicalMaterial) {
            material.transmission = 0;
            material.transmissionMap = null;
        }

        material.needsUpdate = true;

        return material;
    }

    static positionKey(position, index) {
        const epsilon = this.EPSILON;

        return [
            Math.round(position.getX(index) / epsilon),
            Math.round(position.getY(index) / epsilon),
            Math.round(position.getZ(index) / epsilon)
        ].join(':');
    }

    static vertexKey(geometry, index) {
        const position = geometry.getAttribute('position');
        const uv = geometry.getAttribute('uv');

        let key = this.positionKey(position, index);

        if (uv) {
            key += ':' + Math.round(uv.getX(index) / this.EPSILON);
            key += ':' + Math.round(uv.getY(index) / this.EPSILON);
        }

        return key;
    }

    static components(triangles, keyForVertex) {
        const edges = new Map();
        const adjacency = triangles.map(() => new Set());

        triangles.forEach((triangle, triangleIndex) => {
            const keys = triangle.indices.map(keyForVertex);

            for (let i = 0; i < 3; i++) {
                const edge = [
                    keys[i],
                    keys[(i + 1) % 3]
                ].sort().join('|');

                if (!edges.has(edge)) edges.set(edge, []);

                const neighbors = edges.get(edge);

                for (const neighbor of neighbors) {
                    adjacency[triangleIndex].add(neighbor);
                    adjacency[neighbor].add(triangleIndex);
                }

                neighbors.push(triangleIndex);
            }
        });

        const visited = new Set();
        const components = [];

        for (let i = 0; i < triangles.length; i++) {
            if (visited.has(i)) continue;

            const component = [];
            const pending = [i];

            while (pending.length) {
                const index = pending.pop();

                if (visited.has(index)) continue;

                visited.add(index);
                component.push(triangles[index]);

                for (const neighbor of adjacency[index]) {
                    pending.push(neighbor);
                }
            }

            components.push(component);
        }

        return components;
    }

    static collectTriangles(node) {
        const geometry = node.geometry;
        const position = geometry.getAttribute('position');

        if (!position) return [];

        const index = geometry.index;
        const count = index?.count ?? position.count;
        const materials = [].concat(node.material);

        const ranges = Array.isArray(node.material)
            ? geometry.groups
            : [{ start: 0, count, materialIndex: 0 }];

        const batches = new Map();

        for (const range of ranges) {
            const material = materials[range.materialIndex];
            const type = this.type(material);

            if (!type) continue;

            if (!batches.has(range.materialIndex)) {
                batches.set(range.materialIndex, {
                    type,
                    triangles: []
                });
            }

            const batch = batches.get(range.materialIndex);

            const start = Math.max(
                range.start,
                geometry.drawRange.start
            );

            const end = Math.min(
                range.start + range.count,
                geometry.drawRange.start + geometry.drawRange.count,
                count
            );

            for (let i = start; i + 2 < end; i += 3) {
                batch.triangles.push({
                    offset: i,
                    indices: [
                        index ? index.getX(i) : i,
                        index ? index.getX(i + 1) : i + 1,
                        index ? index.getX(i + 2) : i + 2
                    ]
                });
            }
        }

        return [...batches.values()];
    }

    static createMarker(root, node, nodeIndex, type, triangles) {
        const position = node.geometry.getAttribute('position');
        const uv = node.geometry.getAttribute('uv');

        const indices = triangles.flatMap(triangle => triangle.indices);
        const vertices = new Map();

        for (const index of indices) {
            vertices.set(
                this.positionKey(position, index),
                new THREE.Vector3().fromBufferAttribute(position, index)
            );
        }

        if (triangles.length !== 2 || vertices.size !== 4) {
            throw new Error(
                root.name + ': invalid ' + type + ' quad in ' + node.name
            );
        }

        const center = new THREE.Vector3();

        for (const vertex of vertices.values()) {
            center.add(vertex);
        }

        center.multiplyScalar(0.25);

        let uvBounds = null;

        if (type === 'template') {
            if (!uv) {
                throw new Error(root.name + ': template has no UV0');
            }

            const u = indices.map(index => uv.getX(index));
            const v = indices.map(index => uv.getY(index));

            uvBounds = {
                minU: Math.min(...u),
                minV: Math.min(...v),
                maxU: Math.max(...u),
                maxV: Math.max(...v)
            };

            if (
                uvBounds.maxU - uvBounds.minU < this.EPSILON ||
                uvBounds.maxV - uvBounds.minV < this.EPSILON
            ) {
                throw new Error(root.name + ': degenerate template UV');
            }

            for (const index of indices) {
                const x = uv.getX(index);
                const y = uv.getY(index);

                const edgeU = Math.min(
                    Math.abs(x - uvBounds.minU),
                    Math.abs(x - uvBounds.maxU)
                );

                const edgeV = Math.min(
                    Math.abs(y - uvBounds.minV),
                    Math.abs(y - uvBounds.maxV)
                );

                if (edgeU > this.EPSILON || edgeV > this.EPSILON) {
                    throw new Error(root.name + ': template UV must be rectangular');
                }
            }
        }

        const offsets = triangles.map(triangle => triangle.offset);
        const key = type + ':' + nodeIndex + ':' + Math.min(...offsets);

        return {
            key,
            type,
            root,
            node,
            center,
            indices,
            offsets,
            uvBounds
        };
    }

    static scan(root) {
        const markers = [];
        let nodeIndex = 0;

        root.traverse(node => {
            if (!node.isMesh || node.userData.isLightPath) return;

            const currentIndex = nodeIndex++;

            for (const batch of this.collectTriangles(node)) {
                let components = this.components(
                    batch.triangles,
                    index => String(index)
                );

                // Recover shared edges in non-indexed or split geometry.
                if (components.some(component => component.length !== 2)) {
                    components = this.components(
                        batch.triangles,
                        index => this.vertexKey(node.geometry, index)
                    );
                }

                for (const component of components) {
                    markers.push(
                        this.createMarker(
                            root,
                            node,
                            currentIndex,
                            batch.type,
                            component
                        )
                    );
                }
            }
        });

        return markers;
    }

    static measure(marker) {
        const geometry = marker.node.geometry;
        const position = geometry.getAttribute('position');
        const uv = geometry.getAttribute('uv');

        marker.node.updateWorldMatrix(true, false);

        const indices = marker.indices.slice(0, 3);

        const points = indices.map(index =>
            new THREE.Vector3()
                .fromBufferAttribute(position, index)
                .applyMatrix4(marker.node.matrixWorld)
        );

        const coordinates = indices.map(index =>
            new THREE.Vector2().fromBufferAttribute(uv, index)
        );

        const edge1 = points[1].clone().sub(points[0]);
        const edge2 = points[2].clone().sub(points[0]);

        const uv1 = coordinates[1].clone().sub(coordinates[0]);
        const uv2 = coordinates[2].clone().sub(coordinates[0]);

        const determinant = uv1.x * uv2.y - uv1.y * uv2.x;

        if (Math.abs(determinant) < this.EPSILON ** 2) {
            throw new Error('Degenerate UV triangle: ' + marker.name);
        }

        const directionU = edge1.clone()
            .multiplyScalar(uv2.y)
            .addScaledVector(edge2, -uv1.y)
            .divideScalar(determinant);

        const directionV = edge2.clone()
            .multiplyScalar(uv1.x)
            .addScaledVector(edge1, -uv2.x)
            .divideScalar(determinant);

        const bounds = marker.uvBounds;

        return {
            width: directionU.length() * (bounds.maxU - bounds.minU),
            height: directionV.length() * (bounds.maxV - bounds.minV)
        };
    }
}
`);
    }

    static createMarkers() {
        this.stage('markers.js', String.raw`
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
`);
    }

    static createArtworks() {
        this.stage('artworks.js', String.raw`
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export class EditorArtworks {
    constructor(editor) {
        this.editor = editor;
        this.loader = new GLTFLoader();
        this.objects = new Map();
    }

    get roots() {
        return [...this.objects.values()];
    }

    serialize(marker) {
        const root = this.objects.get(marker.id);

        if (!root) {
            if (!marker.artwork) return null;

            return {
                ...structuredClone(marker.artwork),
                name: marker.name
            };
        }

        return {
            name: marker.name,
            filename: root.userData.filename,
            position: root.position.toArray(),
            quaternion: root.quaternion.toArray(),
            scale: root.scale.toArray()
        };
    }

    async load(marker, file) {
        if (marker.type !== 'info') {
            throw new Error('Artworks require an info marker');
        }

        if (!/\.glb$/i.test(file.name)) {
            throw new Error('Expected a GLB file');
        }

        const previous = this.serialize(marker);

        const gltf = await this.loader.parseAsync(
            await file.arrayBuffer(),
            ''
        );

        const root = new THREE.Group();

        root.name = marker.name;
        root.userData.isMuseumArtwork = true;
        root.userData.markerId = marker.id;
        root.userData.filename = file.name;

        root.add(gltf.scene);

        if (previous) {
            root.position.fromArray(previous.position);
            root.quaternion.fromArray(previous.quaternion);
            root.scale.fromArray(previous.scale);
        } else {
            root.position.copy(marker.center);
            marker.node.localToWorld(root.position);
        }

        root.traverse(node => {
            if (node.isLight) {
                node.visible = false;
            }

            if (node.isMesh) {
                node.castShadow = false;
                node.receiveShadow = false;
            }
        });

        this.remove(marker, false);

        root.visible = this.editor.filters.artworksVisible;

        this.editor.root.add(root);
        this.objects.set(marker.id, root);

        marker.artwork = this.serialize(marker);

        this.editor.setSelection(root);
        this.editor.changed();

        return root;
    }

    setVisible(visible) {
        for (const root of this.objects.values()) {
            root.visible = visible;
        }

        if (
            !visible &&
            this.editor.selected?.userData.isMuseumArtwork
        ) {
            this.editor.setSelection(null);
        }

        this.editor.selection.hover(null);
    }

    removeRoot(root) {
        const marker = this.editor.markers.records.get(
            root.userData.markerId
        );

        if (marker) this.remove(marker);
    }

    remove(marker, notify = true) {
        const root = this.objects.get(marker.id);

        if (root) {
            if (this.editor.selected === root) {
                this.editor.setSelection(null);
            }

            root.removeFromParent();

            this.objects.delete(marker.id);
            this.disposeObject(root);

            this.editor.selection.hover(null);
        }

        marker.artwork = null;

        if (notify) this.editor.changed();
    }

    disposeObject(root) {
        const geometries = new Set();
        const materials = new Set();
        const textures = new Set();

        root.traverse(node => {
            node.shadow?.dispose();

            if (node.isInstancedMesh) {
                node.dispose();
            }

            if (node.geometry) {
                geometries.add(node.geometry);
            }

            for (const material of [].concat(node.material || [])) {
                if (!material) continue;

                materials.add(material);

                for (const value of Object.values(material)) {
                    if (value?.isTexture) {
                        textures.add(value);
                    }
                }
            }
        });

        for (const geometry of geometries) geometry.dispose();
        for (const material of materials) material.dispose();
        for (const texture of textures) texture.dispose();
    }
}
`);
    }

    static createMarkerDialog() {
        this.stage('marker-dialog.js', String.raw`
export class MarkerDialog {
    constructor(editor) {
        this.editor = editor;

        this.dialog = document.getElementById('marker-dialog');
        this.form = document.getElementById('marker-form');
        this.title = document.getElementById('marker-title');
        this.name = document.getElementById('marker-name');
        this.description = document.getElementById('marker-description');
        this.infoFields = document.getElementById('marker-info-fields');
        this.file = document.getElementById('artwork-file');
        this.filename = document.getElementById('artwork-filename');
        this.error = document.getElementById('marker-error');
        this.removeButton = document.getElementById('remove-artwork');

        this.marker = null;
        this.removeRequested = false;
        this.busy = false;

        document.getElementById('load-artwork').addEventListener(
            'click',
            () => this.file.click()
        );

        this.file.addEventListener('change', () => {
            const file = this.file.files?.[0];

            if (!file) return;

            this.removeRequested = false;
            this.filename.textContent = file.name;
            this.removeButton.hidden = false;
        });

        this.removeButton.addEventListener('click', () => {
            this.removeRequested = true;
            this.file.value = '';
            this.filename.textContent = 'No artwork';
            this.removeButton.hidden = true;
        });

        document.getElementById('cancel-marker').addEventListener(
            'click',
            () => {
                if (!this.busy) this.dialog.close();
            }
        );

        this.dialog.addEventListener('cancel', event => {
            if (this.busy) event.preventDefault();
        });

        this.form.addEventListener('submit', event => {
            event.preventDefault();
            this.save();
        });
    }

    open(marker) {
        if (this.dialog.open || this.busy) return;

        this.marker = marker;
        this.removeRequested = false;
        this.file.value = '';
        this.error.textContent = '';

        this.title.textContent = marker.type === 'template'
            ? 'Edit template'
            : 'Edit info';

        this.name.value = marker.name;
        this.description.value = marker.description;

        this.infoFields.hidden = marker.type !== 'info';

        const artwork = this.editor.artworks.serialize(marker);

        this.filename.textContent = artwork?.filename ?? 'No artwork';
        this.removeButton.hidden = !artwork;

        this.editor.pointerDown = null;
        this.editor.selection.hover(null);

        this.dialog.showModal();
        this.name.focus();
        this.name.select();
    }

    async save() {
        if (!this.marker || this.busy) return;

        const marker = this.marker;
        const name = this.name.value.trim();

        this.error.textContent = '';

        if (!name) {
            this.error.textContent = 'Name cannot be empty';
            return;
        }

        if (!this.editor.markers.isNameAvailable(name, marker)) {
            this.error.textContent = 'Name already exists';
            return;
        }

        this.busy = true;

        const controls = this.form.querySelectorAll(
            'button, input, textarea'
        );

        for (const control of controls) {
            control.disabled = true;
        }

        try {
            if (marker.type === 'info') {
                const file = this.file.files?.[0];

                if (this.removeRequested) {
                    this.editor.artworks.remove(marker);
                } else if (file) {
                    await this.editor.artworks.load(marker, file);
                }
            }

            this.editor.markers.rename(
                marker,
                name,
                marker.type === 'info' ? this.description.value : ''
            );

            const artwork = this.editor.artworks.objects.get(marker.id);

            if (artwork) {
                artwork.name = name;
            }

            this.dialog.close();
        } catch (error) {
            this.error.textContent = error.message;
            console.error(error);
        } finally {
            this.busy = false;

            for (const control of controls) {
                control.disabled = false;
            }
        }
    }
}
`);
    }

    static createTemplateAtlas() {
        this.stage('template-atlas.js', String.raw`
import { MarkerGeometry } from './marker-geometry.js';

export class TemplateAtlas {
    static SIZE = 4096;
    static PADDING_RATIO = 0.015;
    static NAMESPACE = 'http://www.w3.org/2000/svg';

    static pack(entries, size, padding) {
        const placements = new Map();

        let x = 0;
        let y = 0;
        let rowHeight = 0;

        for (const entry of entries) {
            const width = entry.width + padding * 2;
            const height = entry.height + padding * 2;

            if (width > size || height > size) return null;

            if (x + width > size) {
                x = 0;
                y += rowHeight;
                rowHeight = 0;
            }

            if (y + height > size) return null;

            placements.set(entry.marker.id, {
                marker: entry.marker,
                x: (x + padding) / size,
                y: (y + padding) / size,
                width: entry.width / size,
                height: entry.height / size
            });

            x += width;
            rowHeight = Math.max(rowHeight, height);
        }

        return placements;
    }

    static layout(markers) {
        if (!markers.length) return new Map();

        const entries = markers.map(marker => ({
            marker,
            ...MarkerGeometry.measure(marker)
        }));

        entries.sort((a, b) =>
            b.height - a.height ||
            b.width - a.width ||
            a.marker.id.localeCompare(b.marker.id)
        );

        let maximum = 0;

        for (const entry of entries) {
            if (
                !Number.isFinite(entry.width) ||
                !Number.isFinite(entry.height) ||
                entry.width <= 0 ||
                entry.height <= 0
            ) {
                throw new Error(
                    'Invalid template dimensions: ' + entry.marker.name
                );
            }

            maximum = Math.max(maximum, entry.width, entry.height);
        }

        const padding = maximum * this.PADDING_RATIO;

        const area = entries.reduce(
            (sum, entry) =>
                sum +
                (entry.width + padding * 2) *
                (entry.height + padding * 2),
            0
        );

        let size = Math.max(
            maximum + padding * 2,
            Math.sqrt(area)
        );

        while (true) {
            const result = this.pack(entries, size, padding);

            if (result) return result;

            size *= 1.08;
        }
    }

    static transformGeometry(geometry, rectangle) {
        const result = geometry.clone();
        const uv = result.getAttribute('uv');

        if (!uv) {
            result.dispose();
            throw new Error('Missing template UV0');
        }

        const bounds = rectangle.marker.uvBounds;

        const width = bounds.maxU - bounds.minU;
        const height = bounds.maxV - bounds.minV;

        for (let i = 0; i < uv.count; i++) {
            const u = (uv.getX(i) - bounds.minU) / width;
            const v = (uv.getY(i) - bounds.minV) / height;

            uv.setXY(
                i,
                rectangle.x + u * rectangle.width,
                rectangle.y + v * rectangle.height
            );
        }

        uv.needsUpdate = true;

        return result;
    }

    static element(name, attributes = {}) {
        const element = document.createElementNS(
            this.NAMESPACE,
            name
        );

        for (const [key, value] of Object.entries(attributes)) {
            element.setAttribute(key, String(value));
        }

        return element;
    }

    static svg(layout) {
        const size = this.SIZE;

        const svg = this.element('svg', {
            width: size,
            height: size,
            viewBox: '0 0 ' + size + ' ' + size
        });

        svg.setAttribute('xmlns', this.NAMESPACE);

        for (const rectangle of layout.values()) {
            const marker = rectangle.marker;

            const x = rectangle.x * size;
            const y = rectangle.y * size;
            const width = rectangle.width * size;
            const height = rectangle.height * size;

            const group = this.element('g', {
                id: marker.id.replace(/[^a-zA-Z0-9_-]/g, '_'),
                'data-template-name': marker.name
            });

            const stroke = Math.min(1.5, width / 10, height / 10);

            const border = this.element('rect', {
                x: x + stroke / 2,
                y: y + stroke / 2,
                width: width - stroke,
                height: height - stroke,
                fill: 'none',
                stroke: '#c76a20',
                'stroke-width': stroke
            });

            const fontSize = Math.min(
                height * 0.3,
                width * 0.8 / Math.max(1, marker.name.length * 0.65)
            );

            const label = this.element('text', {
                x: x + width / 2,
                y: y + height / 2,
                'font-size': fontSize,
                'font-family': 'sans-serif',
                'text-anchor': 'middle',
                'dominant-baseline': 'central',
                fill: '#c76a20'
            });

            label.textContent = marker.name;

            group.append(border, label);
            svg.append(group);
        }

        return new Blob(
            [new XMLSerializer().serializeToString(svg)],
            { type: 'image/svg+xml;charset=utf-8' }
        );
    }
}
`);
    }

    static updateAssets() {
        this.patch(
            'assets.js',
            "import { GlassMaterial } from './glass.js';",
            "import { GlassMaterial } from './glass.js';\n" +
            "import { MarkerGeometry } from './marker-geometry.js';"
        );

        this.patch(
            'assets.js',
            'return GlassMaterial.configureGlassMaterial(copy);',
            'return MarkerGeometry.prepareMaterial(\n' +
            '                    GlassMaterial.configureGlassMaterial(copy)\n' +
            '                );'
        );
    }

    static updateScene() {
        this.patch(
            'scene.js',
            "import { EditorFilters } from './filters.js';",
            "import { EditorFilters } from './filters.js';\n" +
            "import { EditorMarkers } from './markers.js';\n" +
            "import { EditorArtworks } from './artworks.js';\n" +
            "import { MarkerDialog } from './marker-dialog.js';"
        );

        this.patch(
            'scene.js',
            'this.selection = new EditorSelection(this);',
            'this.selection = new EditorSelection(this);\n' +
            '        this.markers = new EditorMarkers(this);\n' +
            '        this.artworks = new EditorArtworks(this);\n' +
            '        this.markerDialog = new MarkerDialog(this);'
        );

        this.patch(
            'scene.js',
            'const roots = this.instances.filter(root => this.filters.isSelectable(root));',
            'const roots = [...this.instances, ...this.artworks.roots]\n' +
            '            .filter(root => this.filters.isSelectable(root));'
        );

        this.replaceSection(
            'scene.js',
            '    add(id, position, rotation = 0) {',
            '    setSelection(root) {',
            String.raw`
    add(id, position, rotation = 0, record = {}) {
        const root = this.assets.instantiate(id);

        root.position.copy(this.snap(position || new THREE.Vector3()));
        root.rotation.y = rotation;

        if (Array.isArray(record.quaternion)) {
            root.quaternion.fromArray(record.quaternion);
        }

        if (Array.isArray(record.scale)) {
            root.scale.fromArray(record.scale);
        }

        if (record.instanceId) {
            root.userData.instanceId = record.instanceId;
        }

        this.markers.attach(root, record.markers ?? []);

        this.root.add(root);
        this.instances.push(root);

        this.filters.apply(root);

        this.setSelection(root);
        this.changed();

        return root;
    }

`
        );

        this.patch(
            'scene.js',
            '    remove(root) {\n',
            '    remove(root) {\n' +
            '        if (root.userData.isMuseumArtwork) {\n' +
            '            this.artworks.removeRoot(root);\n' +
            '            return;\n' +
            '        }\n\n'
        );

        this.patch(
            'scene.js',
            '        this.filters.restore(root);',
            '        this.markers.detach(root);\n' +
            '        this.filters.restore(root);'
        );

        this.patch(
            'scene.js',
            '        for (const root of [...this.instances]) {\n' +
            '            this.remove(root);\n' +
            '        }\n',
            '        for (const root of [...this.instances]) {\n' +
            '            this.remove(root);\n' +
            '        }\n\n' +
            '        this.markers.reset();\n'
        );

        this.patch(
            'scene.js',
            '        this.selection.render();',
            '        this.selection.render();\n' +
            '        this.markers.update();'
        );
    }

    static updateFilters() {
        this.replaceSection(
            'filters.js',
            '    constructor(editor) {',
            '    getCategory(root) {',
            String.raw`
    constructor(editor) {
        this.editor = editor;
        this.disabled = new Set();
        this.originals = new Map();

        this.markerVisibility = {
            template: true,
            info: true
        };

        this.artworksVisible = true;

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

`
        );

        this.patch(
            'filters.js',
            "return root.userData.assetId.split('.')[0];",
            "return root.userData.assetId?.replace(/\\.\\d+$/, '') ?? null;"
        );

        this.patch(
            'filters.js',
            '    isSelectable(root) {\n',
            '    isSelectable(root) {\n' +
            '        if (root.userData.isMuseumArtwork) {\n' +
            '            return root.visible && this.artworksVisible;\n' +
            '        }\n\n'
        );
    }

    static updateSelection() {
        this.patch(
            'selection.js',
            'this.dragging = false;',
            'this.dragging = false;\n' +
            '        this.dragScale = null;'
        );

        this.patch(
            'selection.js',
            'this.dragging = event.value;',
            'this.dragging = event.value;\n\n' +
            '            this.dragScale = event.value && this.object\n' +
            '                ? this.object.scale.clone()\n' +
            '                : null;'
        );

        this.replaceSection(
            'selection.js',
            "        this.gizmo.addEventListener('objectChange'",
            "        document.getElementById('rotate-cw')",
            String.raw`
        this.gizmo.addEventListener('objectChange', () => {
            if (!this.object) return;

            if (this.object.userData.isMuseumArtwork) {
                if (this.gizmo.mode === 'scale') {
                    this.enforceUniformScale();
                }
            } else {
                this.object.position.x = Math.round(this.object.position.x);
                this.object.position.y = 0;
                this.object.position.z = Math.round(this.object.position.z);
            }

            editor.changed();
        });

        for (const mode of ['translate', 'rotate', 'scale']) {
            document.getElementById('gizmo-' + mode).addEventListener(
                'click',
                () => this.setMode(mode)
            );
        }

`
        );

        this.patch(
            'selection.js',
            '        if (this.object) {\n' +
            '            this.gizmo.attach(this.object);\n' +
            '        }',
            String.raw`
        const artwork = Boolean(this.object?.userData.isMuseumArtwork);

        this.gizmo.setMode('translate');
        this.gizmo.setSpace(artwork ? 'local' : 'world');
        this.gizmo.showX = true;
        this.gizmo.showY = artwork;
        this.gizmo.showZ = true;

        if (this.object) {
            this.gizmo.attach(this.object);
        }

        this.updateButtons();
`
        );

        this.patch(
            'selection.js',
            '    updateLights() {',
            String.raw`
    setMode(mode) {
        if (!this.object?.userData.isMuseumArtwork || this.dragging) return;

        this.gizmo.setMode(mode);
        this.gizmo.setSpace('local');

        this.updateButtons();
    }

    enforceUniformScale() {
        if (!this.object || !this.dragScale) return;

        const scale = this.object.scale;
        const original = this.dragScale;
        const axis = this.gizmo.axis;

        let component;

        if (['X', 'Y', 'Z'].includes(axis)) {
            component = axis.toLowerCase();
        } else {
            component = ['x', 'y', 'z'].reduce((a, b) => {
                const deltaA = Math.abs(scale[a] / original[a] - 1);
                const deltaB = Math.abs(scale[b] / original[b] - 1);

                return deltaA >= deltaB ? a : b;
            });
        }

        const factor = scale[component] / original[component];
        const value = Math.max(0.001, original.x * factor);

        scale.setScalar(value);
    }

    updateButtons() {
        const artwork = Boolean(this.object?.userData.isMuseumArtwork);

        document.getElementById('rotate-ccw').hidden = artwork;
        document.getElementById('rotate-cw').hidden = artwork;

        for (const mode of ['translate', 'rotate', 'scale']) {
            const button = document.getElementById('gizmo-' + mode);

            button.hidden = !artwork;
            button.classList.toggle('active', this.gizmo.mode === mode);
        }
    }

    updateLights() {
`
        );

        this.patch(
            'selection.js',
            'if (!this.object || this.dragging) return;',
            'if (!this.object || this.dragging || this.object.userData.isMuseumArtwork) return;'
        );

        // Preserve the stable toolbar anchor even when the previous fix
        // has not yet been applied locally.
        const selection = this.read('selection.js');

        if (selection.includes('const bounds = new THREE.Box3();')) {
            this.replaceSection(
                'selection.js',
                '        const bounds = new THREE.Box3();',
                '        point.project(this.editor.camera);',
                '        const point = this.object.getWorldPosition(new THREE.Vector3());\n\n'
            );
        }
    }

    static updateGeometry() {
        this.replaceSection(
            'geometry.js',
            '            const indicesByMaterial = new Map();',
            '                if (!indices.length) continue;',
            String.raw`
            const indicesByMaterial = new Map();

            for (const range of ranges) {
                const sourceMaterial = materials[range.materialIndex];

                if (!sourceMaterial) continue;

                const start = Math.max(
                    range.start,
                    local.drawRange.start
                );

                const end = Math.min(
                    range.start + range.count,
                    local.drawRange.start + local.drawRange.count,
                    count
                );

                for (let i = start; i + 2 < end; i += 3) {
                    const marker = this.editor.markers.at(node, i);

                    if (!sourceMaterial.visible && !marker) continue;

                    const key = marker || sourceMaterial;

                    if (!indicesByMaterial.has(key)) {
                        indicesByMaterial.set(key, {
                            sourceMaterial,
                            marker,
                            indices: []
                        });
                    }

                    const indices = indicesByMaterial.get(key).indices;

                    const a = index ? index.getX(i) : i;
                    const b = index ? index.getX(i + 1) : i + 1;
                    const c = index ? index.getX(i + 2) : i + 2;

                    if (mirrored) {
                        indices.push(a, c, b);
                    } else {
                        indices.push(a, b, c);
                    }
                }
            }

            for (const { sourceMaterial, marker, indices } of indicesByMaterial.values()) {
`
        );

        this.patch(
            'geometry.js',
            'const geometry = new THREE.BufferGeometry();',
            'let geometry = new THREE.BufferGeometry();'
        );

        this.patch(
            'geometry.js',
            "                if (!geometry.hasAttribute('normal')) {",
            String.raw`
                if (marker) {
                    const compact = geometry.toNonIndexed();

                    geometry.dispose();
                    geometry = compact;
                }

                if (!geometry.hasAttribute('normal')) {
`
        );

        this.patch(
            'geometry.js',
            '                    name: \`${node.name}-${parts.length}\`,',
            '                    name: `${node.name}-${parts.length}`,\n' +
            '                    markerKey: marker?.key ?? null,'
        );
    }

    static updateOutput() {
        this.patch(
            'output.js',
            "import * as THREE from 'three';",
            "import * as THREE from 'three';\n" +
            "import { TemplateAtlas } from './template-atlas.js';"
        );

        this.patch(
            'output.js',
            '    createInstancedMesh(part, entries, page, cache) {',
            String.raw`
    createMarkerMesh(part, entry, placement, cache, atlas) {
        const marker = this.geometry.editor.markers.get(
            entry.instance,
            part.markerKey
        );

        if (!marker) {
            throw new Error('Missing marker: ' + part.markerKey);
        }

        const mesh = this.createRegularMesh(part, entry, placement);

        mesh.userData.museumMarker =
            this.geometry.editor.markers.serializeMarker(marker, atlas);

        mesh.name = marker.name;

        if (marker.type === 'template') {
            const rectangle = atlas.get(marker.id);

            if (!rectangle) {
                throw new Error('Missing template placement: ' + marker.name);
            }

            mesh.geometry = TemplateAtlas.transformGeometry(
                part.geometry,
                rectangle
            );

            cache.geometries.add(mesh.geometry);
        }

        return mesh;
    }

    createInstancedMesh(part, entries, page, cache) {
`
        );

        this.patch(
            'output.js',
            'buildOutput(cache, placements, manifest)',
            'buildOutput(cache, placements, manifest, atlas)'
        );

        this.patch(
            'output.js',
            '                    if (!this.geometry.canInstance(part.material, entry.matrix)) {',
            String.raw`
                    if (part.markerKey) {
                        output.add(
                            this.createMarkerMesh(
                                part,
                                entry,
                                placement,
                                cache,
                                atlas
                            )
                        );

                        regularCount++;

                        continue;
                    }

                    if (!this.geometry.canInstance(part.material, entry.matrix)) {
`
        );
    }

    static updateIO() {
        this.patch(
            'io.js',
            "import { MuseumOutput } from './output.js';",
            "import { MuseumOutput } from './output.js';\n" +
            "import { TemplateAtlas } from './template-atlas.js';"
        );

        this.patch(
            'io.js',
            '    manifest() {',
            '    manifest(atlas) {'
        );

        this.patch(
            'io.js',
            '            version: 3,',
            String.raw`
            version: 4,

            templateAtlas: {
                filename: 'template.svg',
                size: TemplateAtlas.SIZE,
                texCoord: 0,
                origin: 'top-left'
            },
`
        );

        this.patch(
            'io.js',
            '                scale: instance.scale.toArray()',
            '                scale: instance.scale.toArray(),\n' +
            '                markers: this.editor.markers.serialize(instance, atlas)'
        );

        this.replaceSection(
            'io.js',
            '        this.editor.clear();',
            '        this.editor.setSelection(null);',
            String.raw`
        this.editor.clear();
        this.editor.markers.reserve(valid);

        for (const entry of valid) {
            this.editor.add(
                entry.assetId,
                new THREE.Vector3().fromArray(
                    entry.position || [0, 0, 0]
                ),
                0,
                entry
            );
        }

        this.editor.markers.reservedNames.clear();

`
        );

        this.patch(
            'io.js',
            '            cache.output = this.output.buildOutput(',
            '            const atlas = TemplateAtlas.layout(\n' +
            "                this.editor.markers.list('template')\n" +
            '            );\n\n' +
            '            cache.output = this.output.buildOutput('
        );

        this.patch(
            'io.js',
            '                this.manifest()\n',
            '                this.manifest(atlas),\n' +
            '                atlas\n'
        );

        this.replaceSection(
            'io.js',
            '    async exportPNG() {',
            '    download(blob, filename) {',
            String.raw`
    exportTemplate() {
        const markers = this.editor.markers.list('template');

        if (!markers.length) {
            throw new Error('No templates in the scene');
        }

        const atlas = TemplateAtlas.layout(markers);

        this.download(
            TemplateAtlas.svg(atlas),
            'template.svg'
        );

        this.report(markers.length + ' templates exported');
    }

`
        );
    }

    static updateApp() {
        this.patch(
            'app.js',
            "document.getElementById('export-png')",
            "document.getElementById('export-template')"
        );

        this.patch(
            'app.js',
            'this.io.exportPNG()',
            'this.io.exportTemplate()'
        );

        this.patch(
            'app.js',
            'if (this.busy || event.repeat) return;',
            'if (this.busy || event.repeat || this.editor.markerDialog.dialog.open) return;'
        );
    }

    static updateHTML() {
        this.patch(
            'index.html',
            '<button id="export-png" type="button">Export PNG</button>',
            '<button id="export-template" type="button">Export Template</button>'
        );

        this.patch(
            'index.html',
            '        <header id="toolbar"',
            '        <div id="marker-layer"></div>\n\n' +
            '        <header id="toolbar"'
        );

        const translate = '<svg viewBox="0 0 640 640" aria-hidden="true"><path d="M342.6 73.4C330.1 60.9 309.8 60.9 297.3 73.4L233.3 137.4C220.8 149.9 220.8 170.2 233.3 182.7C245.8 195.2 266.1 195.2 278.6 182.7L288 173.3L288 288L173.3 288L182.7 278.6C195.2 266.1 195.2 245.8 182.7 233.3C170.2 220.8 149.9 220.8 137.4 233.3L73.4 297.3C60.9 309.8 60.9 330.1 73.4 342.6L137.4 406.6C149.9 419.1 170.2 419.1 182.7 406.6C195.2 394.1 195.2 373.8 182.7 361.3L173.3 352L288 352L288 466.6L278.6 457.2C266.1 444.7 245.8 444.7 233.3 457.2C220.8 469.7 220.8 490 233.3 502.5L297.3 566.5C309.8 579 330.1 579 342.6 566.5L406.6 502.5C419.1 490 419.1 469.7 406.6 457.2C394.1 444.7 373.8 444.7 361.3 457.2L352 466.6L352 352L466.6 352L457.2 361.3C444.7 373.8 444.7 394.1 457.2 406.6C469.7 419.1 490 419.1 502.5 406.6L566.5 342.6C579 330.1 579 309.8 566.5 297.3L502.5 233.3C490 220.8 469.7 220.8 457.2 233.3C444.7 245.8 444.7 266.1 457.2 278.6L466.6 288L352 288L352 173.3L361.3 182.7C373.8 195.2 394.1 195.2 406.6 182.7C419.1 170.2 419.1 149.9 406.6 137.4L342.6 73.4z"/></svg>';

        const rotate = '<svg viewBox="0 0 640 640" aria-hidden="true"><path d="M544.1 256L552 256C565.3 256 576 245.3 576 232L576 88C576 78.7 570.2 69.5 561.2 65.8C552.2 62.1 541.9 64.2 535 71L483.3 122.8C439 86.1 382 64 320 64C191 64 84.3 159.4 66.6 283.5C64.1 301 76.2 317.2 93.7 319.7C111.2 322.2 127.4 310 129.9 292.6C143.2 199.5 223.3 128 320 128C364.4 128 405.2 143 437.7 168.3L391 215C384.1 221.9 382.1 232.2 385.8 241.2C389.5 250.2 398.3 256 408 256L544.1 256zM573.5 356.5C576 339 563.8 322.8 546.4 320.3C529 317.8 512.7 330 510.2 347.4C496.9 440.4 416.8 511.9 320.1 511.9C275.7 511.9 234.9 496.9 202.4 471.6L249 425C255.9 418.1 257.9 407.8 254.2 398.8C250.5 389.8 241.7 384 232 384L88 384C74.7 384 64 394.7 64 408L64 552C64 561.7 69.8 570.5 78.8 574.2C87.8 577.9 98.1 575.8 105 569L156.8 517.2C201 553.9 258 576 320 576C449 576 555.7 480.6 573.4 356.5z"/></svg>';

        const scale = '<svg viewBox="0 0 640 640" aria-hidden="true"><path d="M408 64L552 64C565.3 64 576 74.7 576 88L576 232C576 241.7 570.2 250.5 561.2 254.2C552.2 257.9 541.9 255.9 535 249L496 210L409 297C399.6 306.4 384.4 306.4 375.1 297L343.1 265C333.7 255.6 333.7 240.4 343.1 231.1L430.1 144.1L391.1 105.1C384.2 98.2 382.2 87.9 385.9 78.9C389.6 69.9 398.3 64 408 64zM232 576L88 576C74.7 576 64 565.3 64 552L64 408C64 398.3 69.8 389.5 78.8 385.8C87.8 382.1 98.1 384.2 105 391L144 430L231 343C240.4 333.6 255.6 333.6 264.9 343L296.9 375C306.3 384.4 306.3 399.6 296.9 408.9L209.9 495.9L248.9 534.9C255.8 541.8 257.8 552.1 254.1 561.1C250.4 570.1 241.7 576 232 576z"/></svg>';

        const buttons = [
            ['translate', 'Move artwork', translate],
            ['rotate', 'Rotate artwork', rotate],
            ['scale', 'Scale artwork', scale]
        ].map(([mode, label, icon]) =>
            '            <button id="gizmo-' + mode +
            '" class="icon-button" type="button" aria-label="' +
            label + '" hidden>' + icon + '</button>'
        ).join('\n');

        this.patch(
            'index.html',
            '            <button id="delete-selection"',
            buttons + '\n' +
            '            <button id="delete-selection"'
        );

        this.patch(
            'index.html',
            '    </main>',
            String.raw`
        <dialog id="marker-dialog">
            <form id="marker-form">
                <strong id="marker-title">Edit marker</strong>

                <label for="marker-name">Name</label>
                <input id="marker-name" type="text" required autocomplete="off">

                <div id="marker-info-fields" hidden>
                    <label for="marker-description">Description</label>
                    <textarea id="marker-description" rows="6"></textarea>

                    <label>Artwork</label>

                    <output id="artwork-filename">No artwork</output>

                    <div class="dialog-actions">
                        <button id="load-artwork" type="button">Load GLB</button>
                        <button id="remove-artwork" type="button" class="danger" hidden>Remove</button>
                    </div>

                    <input id="artwork-file" type="file" accept=".glb,model/gltf-binary" hidden>
                </div>

                <output id="marker-error" aria-live="polite"></output>

                <div class="dialog-actions dialog-footer">
                    <button id="cancel-marker" type="button">Cancel</button>
                    <button type="submit" class="active">Save</button>
                </div>
            </form>
        </dialog>
    </main>`
        );
    }

    static updateCSS() {
        this.stage('style.css', this.read('style.css') + String.raw`

#selection-panel,
#category-filters {
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    backdrop-filter: none;
    pointer-events: none;
}

#selection-panel button,
#category-filters button {
    pointer-events: auto;
}

#selection-panel button[hidden],
#marker-layer [hidden],
#marker-dialog [hidden] {
    display: none !important;
}

#marker-layer {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    overflow: hidden;
}

.marker-label {
    position: absolute;
    transform: translate(-50%, -50%);
    padding: 2px 4px;
    color: #a64e0c;
    font-size: 13px;
    font-weight: 700;
    line-height: 1.2;
    border: 0;
    border-radius: 4px;
    background: transparent;
    text-shadow: 0 1px 2px #fff;
    pointer-events: auto;
}

.marker-label:hover {
    background: rgb(255 255 255 / 90%);
}

#marker-dialog {
    width: min(420px, calc(100vw - 32px));
    padding: 20px;
    color: inherit;
    border: 1px solid #d4dbe2;
    border-radius: 14px;
    background: #fff;
    box-shadow: 0 8px 40px rgb(22 31 42 / 20%);
}

#marker-dialog::backdrop {
    background: rgb(20 30 40 / 25%);
}

#marker-form,
#marker-info-fields {
    display: flex;
    flex-direction: column;
    gap: 9px;
}

#marker-title {
    margin-bottom: 6px;
    font-size: 16px;
}

#marker-dialog input[type="text"],
#marker-dialog textarea {
    width: 100%;
    padding: 9px;
    font: inherit;
    color: inherit;
    border: 1px solid #d4dbe2;
    border-radius: 8px;
    background: #fafbfd;
}

#marker-dialog textarea {
    resize: vertical;
    min-height: 90px;
}

.dialog-actions {
    display: flex;
    gap: 7px;
}

.dialog-footer {
    justify-content: flex-end;
    margin-top: 6px;
}

#artwork-filename {
    overflow-wrap: anywhere;
    color: #657381;
    font-size: 12px;
}

#marker-error {
    color: #a33c43;
}

#marker-error:empty {
    display: none;
}

#editor.busy #marker-layer button,
#editor.busy #selection-panel button,
#editor.busy #category-filters button {
    pointer-events: none;
}
`);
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
                throw new Error(name + ':\n' + result.stderr);
            }
        }
    }

    static run() {
        const newFiles = [
            'marker-geometry.js',
            'markers.js',
            'marker-dialog.js',
            'artworks.js',
            'template-atlas.js'
        ];

        for (const file of newFiles) {
            if (existsSync(this.directory + file)) {
                throw new Error('Destination already exists: ' + file);
            }
        }

        this.createMarkerGeometry();
        this.createMarkers();
        this.createMarkerDialog();
        this.createArtworks();
        this.createTemplateAtlas();

        this.updateAssets();
        this.updateScene();
        this.updateFilters();
        this.updateSelection();
        this.updateGeometry();
        this.updateOutput();
        this.updateIO();
        this.updateApp();
        this.updateHTML();
        this.updateCSS();

        this.validate();

        for (const [name, content] of this.files) {
            writeFileSync(this.directory + name, content, 'utf8');
            console.info('[Updated] editor/' + name);
        }

        console.info('[Migration] Editor successfully updated');
    }
}

EditorMigration.run();