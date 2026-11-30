import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TextureCompressor } from './texture-compressor.js';
import { LightmapRenderer } from './lightmap.js';
import { LightmapAllocator } from './lightmap-allocator.js';
import { MuseumExporter } from './exporter.js';
import { MuseumGeometry } from './geometry.js';
import { MuseumOutput } from './output.js';

export class MuseumIO {
    constructor(editor, assets, report) {
        this.editor = editor;
        this.assets = assets;
        this.report = report;

        this.atlasRenderer = new LightmapRenderer(editor);
        this.geometry = new MuseumGeometry(editor, report);
        this.output = new MuseumOutput(this.geometry);

        this.bakeCache = null;
        this.pendingBake = null;
    }

    manifest() {
        return {
            format: 'my-virtual-museum',
            version: 3,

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

        const gltf = await new GLTFLoader().parseAsync(
            bytes,
            ''
        );

        let manifest = null;

        gltf.scene.traverse((node) => {
            if (
                node.userData?.museum?.format ===
                'my-virtual-museum'
            ) {
                manifest = node.userData.museum;
            }
        });

        let instances = manifest?.instances;

        if (!Array.isArray(instances)) {
            const collected = new Map();

            gltf.scene.traverse((node) => {
                const id = node.userData?.assetId ||
                    (
                        this.assets.templates.has(node.name)
                            ? node.name
                            : null
                    );

                if (!id || !this.assets.templates.has(id)) {
                    return;
                }

                const key =
                    node.userData?.instanceId || node.uuid;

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

        const valid = instances.filter(
            (entry) => this.assets.templates.has(
                entry.assetId
            )
        );

        if (!valid.length) {
            throw new Error(
                'No known asset instances found in this GLB'
            );
        }

        this.editor.clear();

        for (const entry of valid) {
            const root = this.editor.add(
                entry.assetId,
                new THREE.Vector3().fromArray(
                    entry.position || [0, 0, 0]
                )
            );

            if (Array.isArray(entry.quaternion)) {
                root.quaternion.fromArray(entry.quaternion);
            }

            if (Array.isArray(entry.scale)) {
                root.scale.fromArray(entry.scale);
            }

            root.position.y = 0;

            root.userData.instanceId =
                entry.instanceId || root.userData.instanceId;
        }

        this.editor.setSelection(null);
        this.editor.changed();

        this.report(`${valid.length} assets imported`);
    }

    createCache(version) {
        return {
            version,

            modules: new Map(),
            materials: new Map(),
            geometries: new Set(),

            instanceAttributes: new WeakMap(),

            pages: [],
            output: null
        };
    }

    disposeCache(cache) {
        if (!cache) return;

        for (const page of cache.pages) {
            page.texture?.dispose();
        }

        for (const geometry of cache.geometries) {
            geometry.dispose();
        }

        for (const material of cache.materials.values()) {
            material.dispose();
        }

        cache.output?.traverse((node) => {
            if (node.isInstancedMesh) {
                node.dispose();
            }
        });
    }

    async buildBake(version) {
        if (!this.editor.instances.length) {
            throw new Error('The scene is empty');
        }

        const cache = this.createCache(version);

        try {
            const byAsset = new Map();

            for (const instance of this.editor.instances) {
                if (!instance.visible) continue;

                const id = instance.userData.assetId;

                if (!byAsset.has(id)) {
                    byAsset.set(id, []);
                }

                byAsset.get(id).push(instance);
            }

            const entries = [];

            for (const [id, instances] of byAsset) {
                const module = await this.geometry.buildModule(
                    id,
                    instances,
                    cache
                );

                cache.modules.set(id, module);

                entries.push(
                    ...module.instances.filter(
                        (entry) => entry.size > 0
                    )
                );
            }

            const allocator = new LightmapAllocator(
                MuseumGeometry.ATLAS_SIZE,
                MuseumGeometry.PADDING
            );

            const {
                pages,
                placements
            } = allocator.pack(entries);

            cache.pages = pages;

            const totalArea = entries.reduce(
                (sum, entry) => sum + entry.area,
                0
            );

            const reservedPixels = entries.reduce(
                (sum, entry) =>
                    sum +
                    (
                        entry.size +
                        MuseumGeometry.PADDING * 2
                    ) ** 2,
                0
            );

            const atlasPixels =
                MuseumGeometry.ATLAS_SIZE ** 2;

            const minimumPages = Math.ceil(
                reservedPixels / atlasPixels
            );

            console.info('[Museum] Lightmap allocation', {
                surfaceAreaM2: totalArea,
                texelsPerMeter: MuseumGeometry.TEXELS_PER_METER,
                atlasSize: MuseumGeometry.ATLAS_SIZE,
                padding: MuseumGeometry.PADDING,
                uniqueModules: cache.modules.size,
                lightmappedInstances: entries.length,
                minimumPages,
                actualPages: pages.length,

                occupancy: pages.length
                    ? reservedPixels /
                    (pages.length * atlasPixels)
                    : 0
            });

            cache.output = this.output.buildOutput(
                cache,
                placements,
                this.manifest()
            );

            await this.atlasRenderer.generatePages(
                cache.pages,
                MuseumGeometry.ATLAS_SIZE,
                MuseumGeometry.PADDING,
                this.report
            );

            if (version !== this.editor.revision) {
                throw new Error(
                    'The scene changed during baking; retry export'
                );
            }

            return cache;
        } catch (error) {
            this.disposeCache(cache);

            throw error;
        }
    }

    async ensureTextures() {
        const version = this.editor.revision;

        if (this.bakeCache?.version === version) {
            return this.bakeCache;
        }

        if (this.pendingBake) {
            return this.pendingBake;
        }

        this.pendingBake = this.buildBake(version);

        try {
            const cache = await this.pendingBake;

            this.disposeCache(this.bakeCache);

            this.bakeCache = cache;

            return cache;
        } finally {
            this.pendingBake = null;
        }
    }

    async exportGLB() {
        const cache = await this.ensureTextures();

        this.report('Encoding instanced GLB...');

        const exporter = MuseumExporter.create(
            cache.pages,
            cache.instanceAttributes,
            this.editor.renderer.toneMappingExposure
        );

        const buffer = await exporter.parseAsync(
            cache.output,
            {
                binary: true,
                onlyVisible: true,
                trs: true,
                includeCustomExtensions: false
            }
        );

        this.report('Compressing original textures...');

        const compressed = await TextureCompressor.compress(
            buffer,
            this.report
        );

        this.download(
            new Blob(
                [compressed],
                { type: 'model/gltf-binary' }
            ),
            'museum.glb'
        );

        const size = (
            compressed.byteLength / 1024 ** 2
        ).toFixed(2);

        this.report(
            `GLB exported with ${cache.pages.length} lightmaps (${size} MiB)`
        );
    }

    async exportPNG() {
        const cache = await this.ensureTextures();

        for (const page of cache.pages) {
            const png =
                await this.atlasRenderer.encodeLightmap(page);

            const index = String(page.index).padStart(
                3,
                '0'
            );

            this.download(
                png,
                `museum-lightmap-${index}.png`
            );
        }

        this.report(
            `${cache.pages.length} lightmaps exported`
        );
    }

    download(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');

        link.href = url;
        link.download = filename;

        document.body.append(link);

        link.click();
        link.remove();

        setTimeout(
            () => URL.revokeObjectURL(url),
            30000
        );
    }

    dispose() {
        this.disposeCache(this.bakeCache);

        this.bakeCache = null;

        this.atlasRenderer.dispose();
    }
}
