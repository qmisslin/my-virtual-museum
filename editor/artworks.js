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
