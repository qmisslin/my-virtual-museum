
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { LightmapBaker } from 'three-gpu-baker';
import { AtlasRenderer } from './render.js';
import { getGlassType } from './glass.js';

export class MuseumIO {
    static ATLAS_SIZE = 4096;
    static PADDING = 8;

    constructor(editor, assets, report) {
        this.editor = editor;
        this.assets = assets;
        this.report = report;
        this.atlasRenderer = new AtlasRenderer(editor);
        this.atlasCache = null;
        this.bakeCache = null;
        this.pendingAtlas = null;
        this.pendingBake = null;
    }

    manifest() {
        return {
            format: 'my-virtual-museum',
            version: 1,
            instances: this.editor.instances.map((instance) => ({
                assetId: instance.userData.assetId,
                instanceId: instance.userData.instanceId,
                position: instance.position.toArray(),
                quaternion: instance.quaternion.toArray(),
                scale: instance.scale.toArray()
            }))
        };
    }

    async importGLB(file) {
        const bytes = await file.arrayBuffer();
        const gltf = await new GLTFLoader().parseAsync(bytes, '');
        let manifest = null;

        gltf.scene.traverse((node) => {
            if (node.userData?.museum?.format === 'my-virtual-museum') {
                manifest = node.userData.museum;
            }
        });

        let instances = manifest?.instances;

        if (!Array.isArray(instances)) {
            const collected = new Map();

            gltf.scene.traverse((node) => {
                const id = node.userData?.assetId || (this.assets.templates.has(node.name) ? node.name : null);
                if (!id || !this.assets.templates.has(id)) return;

                const key = node.userData?.instanceId || node.uuid;

                if (!collected.has(key)) {
                    collected.set(key, {
                        assetId: id,
                        instanceId: key,
                        position: node.position.toArray(),
                        quaternion: node.quaternion.toArray(),
                        scale: node.scale.toArray()
                    });
                }
            });

            instances = [...collected.values()];
        }

        const valid = instances.filter((entry) => this.assets.templates.has(entry.assetId));

        if (!valid.length) {
            throw new Error('No known asset instances found in this GLB');
        }

        this.editor.clear();

        for (const entry of valid) {
            const root = this.editor.add(
                entry.assetId,
                new THREE.Vector3().fromArray(entry.position || [0, 0, 0])
            );

            if (Array.isArray(entry.quaternion)) root.quaternion.fromArray(entry.quaternion);
            if (Array.isArray(entry.scale)) root.scale.fromArray(entry.scale);

            root.position.y = 0;
            root.userData.instanceId = entry.instanceId || root.userData.instanceId;
        }

        this.editor.setSelection([]);
        this.editor.changed();
        this.report(`${valid.length} assets imported`);
    }

    prepareAtlasSource() {
        const source = new THREE.Group();
        const references = new Map();

        for (const instance of this.editor.instances) {
            instance.updateWorldMatrix(true, true);

            instance.traverseVisible((original) => {
                if (!original.isMesh || original.userData.isLightPath) return;

                const materials = Array.isArray(original.material)
                    ? original.material
                    : [original.material];

                const placeholders = materials.map(() => new THREE.MeshStandardMaterial({
                    color: 0xffffff,
                    roughness: 1,
                    metalness: 0,
                    side: THREE.DoubleSide
                }));

                const mesh = new THREE.Mesh(
                    original.geometry,
                    Array.isArray(original.material) ? placeholders : placeholders[0]
                );

                mesh.name = `${instance.userData.assetId}/${original.name}`;
                mesh.matrixAutoUpdate = false;
                mesh.matrix.copy(original.matrixWorld);

                source.add(mesh);
                references.set(mesh.uuid, { instance, original });
            });
        }

        return { source, references };
    }

    sourceMaterial(reference, triangleIndex) {
        const { original } = reference;

        if (!Array.isArray(original.material)) return original.material;

        const offset = triangleIndex * 3;

        const group = original.geometry.groups.find(
            (item) => offset >= item.start && offset < item.start + item.count
        );

        return original.material[group?.materialIndex ?? 0];
    }

    createExportMaterial(material) {
        const exported = new THREE.MeshBasicMaterial({
            name: material.name || 'MuseumBaked',
            color: 0xffffff,
            side: material.side === THREE.BackSide
                ? THREE.DoubleSide
                : material.side,
            transparent: material.transparent,
            alphaTest: material.alphaTest,
            depthWrite: !material.transparent,
            toneMapped: false
        });

        if (/^light(?:\.|$)/i.test(material.name.trim())) {
            exported.userData.museumGlow = true;

            exported.userData.museumGlowColor =
                material.emissive?.getHex() ?? 0xffd36b;

            exported.userData.museumGlowIntensity =
                material.emissiveIntensity ?? 1;
        }

        return exported;
    }

    disposeAtlas(cache) {
        if (!cache) return;

        const geometries = new Set();
        const materials = new Set();

        for (const root of [cache.model, cache.output]) {
            root.traverse((node) => {
                if (!node.isMesh) return;

                geometries.add(node.geometry);

                for (const material of [].concat(node.material)) {
                    if (material) materials.add(material);
                }
            });
        }

        for (const geometry of geometries) geometry.dispose();
        for (const material of materials) material.dispose();
    }

    async ensureAtlas() {
        const version = this.editor.revision;

        if (this.atlasCache?.version === version) return this.atlasCache;
        if (this.pendingAtlas) return this.pendingAtlas;

        this.pendingAtlas = this.buildAtlas(version);

        try {
            const cache = await this.pendingAtlas;

            if (version !== this.editor.revision) {
                this.disposeAtlas(cache);
                throw new Error('The scene changed during UV generation; retry export');
            }

            this.bakeCache?.texture.dispose();
            this.disposeAtlas(this.atlasCache);

            this.atlasCache = cache;
            this.bakeCache = null;

            return cache;
        } finally {
            this.pendingAtlas = null;
        }
    }

    async buildAtlas(version) {
        if (!this.editor.instances.length) {
            throw new Error('The scene is empty');
        }

        const { source, references } = this.prepareAtlasSource();

        if (!references.size) {
            throw new Error('No exportable meshes found');
        }

        const size = MuseumIO.ATLAS_SIZE;

        const baker = new LightmapBaker({
            backend: 'cpu',
            uvMode: 'generate',
            sourceUVChannel: 0,
            lightmapUVChannel: 1,
            width: size,
            height: size,
            padding: MuseumIO.PADDING,
            samples: 1,
            maxMemoryMB: 1024 * 8
        });

        let model;

        try {
            this.report('Generating UV atlas...');

            await baker.prepare(source);
            model = await baker.createModel();
        } finally {
            await baker.dispose();

            source.traverse((node) => {
                if (!node.isMesh) return;

                const materials = Array.isArray(node.material)
                    ? node.material
                    : [node.material];

                for (const material of materials) material?.dispose();
            });
        }

        const output = new THREE.Group();

        output.name = 'My Virtual Museum';
        output.userData.museum = this.manifest();

        const groups = new Map();
        const entries = [];
        const materials = new Map();

        for (const instance of this.editor.instances) {
            const group = new THREE.Group();

            group.name = instance.userData.assetId;
            group.userData.assetId = instance.userData.assetId;
            group.userData.instanceId = instance.userData.instanceId;

            group.position.copy(instance.position);
            group.quaternion.copy(instance.quaternion);
            group.scale.copy(instance.scale);

            output.add(group);
            groups.set(instance, group);
        }

        model.updateMatrixWorld(true);

        for (const mesh of model.children) {
            if (!mesh.isMesh) continue;

            const mapping = mesh.userData.geometryMappings?.[0]?.source;
            const reference = references.get(mapping?.mesh);

            if (!reference) {
                throw new Error(`Missing source mapping for ${mesh.name}`);
            }

            const originalMaterial = this.sourceMaterial(reference, mapping.triangle);

            if (!originalMaterial) {
                throw new Error(`Missing material for ${mesh.name}`);
            }

            const previous = Array.isArray(mesh.material)
                ? mesh.material
                : [mesh.material];

            for (const material of previous) material?.dispose();

            const glassType = getGlassType(originalMaterial);

            if (glassType && !originalMaterial.isMeshStandardMaterial) {
                throw new Error(
                    `Glass material must be PBR: ${originalMaterial.name} (${originalMaterial.type})`
                );
            }

            mesh.material = originalMaterial.clone();
            mesh.receiveShadow = reference.original.receiveShadow;
            mesh.userData.museumInstanceId = reference.instance.userData.instanceId;

            if (glassType) {
                mesh.material.userData.museumGlass = glassType;
            }

            const geometry = mesh.geometry.clone();

            geometry.applyMatrix4(mesh.matrixWorld);
            geometry.applyMatrix4(reference.instance.matrixWorld.clone().invert());

            if (!glassType) {
                geometry.deleteAttribute('color');
            }

            if (!materials.has(originalMaterial)) {
                let material;

                if (glassType) {
                    material = originalMaterial.clone();
                    material.userData.museumGlass = glassType;
                    material.envMap = null;
                } else {
                    material = this.createExportMaterial(originalMaterial);
                }

                materials.set(originalMaterial, material);
            }

            const exported = new THREE.Mesh(
                geometry,
                materials.get(originalMaterial)
            );

            exported.name = mesh.name;
            exported.userData.assetId = reference.instance.userData.assetId;
            exported.userData.instanceId = reference.instance.userData.instanceId;

            groups.get(reference.instance).add(exported);

            entries.push({ exported });
        }

        return { version, model, output, entries };
    }

    async ensureTextures() {
        const atlas = await this.ensureAtlas();

        if (this.bakeCache?.version === atlas.version) return this.bakeCache;
        if (this.pendingBake) return this.pendingBake;

        this.pendingBake = this.buildTextures(atlas);

        try {
            const cache = await this.pendingBake;

            if (atlas.version !== this.editor.revision) {
                cache.texture.dispose();
                throw new Error('The scene changed during baking; retry export');
            }

            this.bakeCache = cache;

            return cache;
        } finally {
            this.pendingBake = null;
        }
    }

    async buildTextures(atlas) {
        this.report('Rasterizing lighting and shadows...');

        const { images, texture } = await this.atlasRenderer.generate(
            atlas.model,
            MuseumIO.ATLAS_SIZE,
            MuseumIO.ATLAS_SIZE,
            MuseumIO.PADDING
        );

        for (const { exported } of atlas.entries) {
            if (exported.material.userData.museumGlass) continue;

            exported.material.map = texture;
            exported.material.needsUpdate = true;
        }

        return {
            version: atlas.version,
            output: atlas.output,
            images,
            texture
        };
    }

    async exportGLB() {
        const { output } = await this.ensureTextures();

        this.report('Encoding GLB...');

        const buffer = await new GLTFExporter().parseAsync(output, {
            binary: true,
            onlyVisible: true,
            trs: true,
            includeCustomExtensions: false
        });

        this.download(
            new Blob([buffer], { type: 'model/gltf-binary' }),
            'museum.glb'
        );

        this.report('GLB exported');
    }

    async exportPNG() {
        const { images } = await this.ensureTextures();

        this.download(images.diffusePNG, 'museum-diffuse.png');
        this.download(images.materialPNG, 'museum-material.png');

        this.report('PNG atlases exported');
    }

    download(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');

        link.href = url;
        link.download = filename;

        document.body.append(link);
        link.click();
        link.remove();

        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    dispose() {
        this.bakeCache?.texture.dispose();
        this.disposeAtlas(this.atlasCache);

        this.atlasCache = null;
        this.bakeCache = null;

        this.atlasRenderer.dispose();
    }
}
