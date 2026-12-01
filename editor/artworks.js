import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export class EditorArtworks {
    constructor(editor) {
        this.editor = editor;
        this.loader = new GLTFLoader();

        this.objects = new Map();

        this.pendingMarker = null;

        this.runOperation = operation => operation();

        this.fileInput =
            document.getElementById('artwork-file');

        this.fileInput.addEventListener('change', () => {
            this.onFileSelected();
        });

        this.fileInput.addEventListener('cancel', () => {
            this.pendingMarker = null;
            this.fileInput.value = '';
        });
    }

    get roots() {
        return [...this.objects.values()];
    }

    getLocalPosition(marker) {
        const point = marker.center.clone();

        marker.node.localToWorld(point);

        return marker.root.worldToLocal(point);
    }

    serialize(marker) {
        if (marker.type !== 'artwork') return null;

        const root = this.objects.get(marker.id);

        const filename =
            root?.userData.filename ??
            marker.artwork?.filename;

        if (!filename) return null;

        return {
            filename,
            position: this.getLocalPosition(marker).toArray()
        };
    }

    chooseFile(marker) {
        if (marker.type !== 'artwork') return;

        if (this.objects.has(marker.id)) return;

        if (!this.editor.filters.artworksVisible) return;

        if (!this.editor.filters.isSelectable(marker.root)) {
            return;
        }

        this.pendingMarker = marker;

        this.fileInput.value = '';
        this.fileInput.click();
    }

    async onFileSelected() {
        const marker = this.pendingMarker;
        const file = this.fileInput.files?.[0];

        this.pendingMarker = null;
        this.fileInput.value = '';

        if (!marker || !file) return;

        try {
            await this.runOperation(async () => {
                await this.load(marker, file);
            });
        } catch (error) {
            console.error('[Museum] Artwork loading failed:', error);
        }
    }

    async load(marker, file, select = true) {
        if (marker.type !== 'artwork') {
            throw new Error('Expected an artwork marker');
        }

        if (!/\.glb$/i.test(file.name)) {
            throw new Error('Expected a GLB file');
        }

        if (
            this.editor.markers.records.get(marker.id) !== marker
        ) {
            return null;
        }

        const gltf = await this.loader.parseAsync(
            await file.arrayBuffer(),
            ''
        );

        // The support may have been removed during asynchronous loading.

        if (
            this.editor.markers.records.get(marker.id) !== marker ||
            !this.editor.instances.includes(marker.root)
        ) {
            this.disposeObject(gltf.scene);

            return null;
        }

        const root = new THREE.Group();

        root.name = file.name;

        root.userData.isMuseumArtwork = true;
        root.userData.markerId = marker.id;
        root.userData.filename = file.name;

        root.position.copy(
            this.getLocalPosition(marker)
        );

        // Preserve the GLB's native orientation and scale.

        root.quaternion.identity();
        root.scale.setScalar(1);

        root.add(gltf.scene);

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

        // Parent the artwork directly to its support.

        marker.root.add(root);

        root.updateWorldMatrix(true, true);

        this.objects.set(marker.id, root);

        marker.artwork = {
            filename: file.name
        };

        marker.element.hidden = true;

        if (select) {
            this.editor.setSelection(root);
        }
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

        if (marker) {
            this.remove(marker);
        }
    }

    remove(marker, notify = true) {
        const root = this.objects.get(marker.id);

        if (this.pendingMarker === marker) {
            this.pendingMarker = null;
        }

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

        if (notify) {
            this.editor.changed();
        }
    }

    disposeObject(root) {
        const geometries = new Set();
        const materials = new Set();
        const textures = new Set();
        const skeletons = new Set();

        root.traverse(node => {
            node.shadow?.dispose();

            if (node.isSkinnedMesh && node.skeleton) {
                skeletons.add(node.skeleton);
            }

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

        for (const skeleton of skeletons) skeleton.dispose();
        for (const geometry of geometries) geometry.dispose();
        for (const material of materials) material.dispose();
        for (const texture of textures) texture.dispose();
    }
}
