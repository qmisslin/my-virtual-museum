import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TextureCompressor } from './texture-compressor.js';
import { LightmapRenderer } from './lightmap.js';
import { LightmapAllocator } from './lightmap-allocator.js';
import { MuseumExporter } from './exporter.js';
import { MuseumGeometry } from './geometry.js';
import { MuseumOutput } from './output.js';
import { TemplateAtlas } from './template-atlas.js';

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

    manifest(atlas) {
        return {
            format: 'my-virtual-museum',

            version: 7,

            start: this.editor.start.serialize(),

            templateAtlas: {
                filename: 'template.svg',
                size: TemplateAtlas.SIZE,
                texCoord: 0,
                origin: 'top-left'
            },


            instances: this.editor.instances.map((instance) => ({
                assetId: instance.userData.assetId,
                instanceId: instance.userData.instanceId,
                position: instance.position.toArray(),
                quaternion: instance.quaternion.toArray(),
                scale: instance.scale.toArray(),
                markers: this.editor.markers.serialize(instance, atlas)
            }))
        };
    }

    async readGLBMetadata(file) {
        if (file.size < 20) {
            throw new Error('Invalid GLB header');
        }

        // Read only the GLB header and the first chunk header.

        const header = await file.slice(0, 20).arrayBuffer();
        const view = new DataView(header);

        const magic = view.getUint32(0, true);
        const version = view.getUint32(4, true);
        const totalLength = view.getUint32(8, true);
        const jsonLength = view.getUint32(12, true);
        const chunkType = view.getUint32(16, true);

        if (magic !== 0x46546c67) {
            throw new Error('Invalid GLB signature');
        }

        if (version !== 2) {
            throw new Error('Unsupported GLB version');
        }

        if (
            totalLength !== file.size ||
            jsonLength === 0 ||
            jsonLength % 4 !== 0 ||
            20 + jsonLength > totalLength
        ) {
            throw new Error('Invalid GLB length');
        }

        if (chunkType !== 0x4e4f534a) {
            throw new Error('Missing GLB JSON chunk');
        }

        // Do not load geometry, textures or binary buffers.

        const json = await file
            .slice(20, 20 + jsonLength)
            .text();

        return JSON.parse(json);
    }

    isMuseumDocument(json) {
        const entries = [
            ...(json.nodes ?? []),
            ...(json.scenes ?? [])
        ];

        return entries.some(entry =>
            entry.extras?.museum?.format ===
            'my-virtual-museum'
        );
    }

    async classifyFiles(files) {
        const museums = [];
        const artworks = new Map();
        const rejected = [];
        const filenames = new Set();

        for (const file of files) {
            if (filenames.has(file.name)) {
                throw new Error(
                    'Duplicate filename: ' + file.name
                );
            }

            filenames.add(file.name);
        }

        for (const file of files) {
            if (!/\.glb$/i.test(file.name)) {
                rejected.push(file.name);
                continue;
            }

            try {
                const json = await this.readGLBMetadata(file);

                if (this.isMuseumDocument(json)) {
                    museums.push(file);
                } else {
                    artworks.set(file.name, file);
                }
            } catch (error) {
                rejected.push(file.name);

                console.warn(
                    '[Museum] Invalid GLB:',
                    file.name,
                    error
                );
            }
        }

        if (museums.length > 1) {
            throw new Error(
                'Select only one museum GLB at a time'
            );
        }

        return {
            museum: museums[0] ?? null,
            artworks,
            rejected
        };
    }

    getArtworkAssignments() {
        const assignments = new Map();

        for (const marker of this.editor.markers.list()) {
            // Support both legacy info attachments and artwork anchors.

            if (
                marker.type !== 'artwork' &&
                marker.type !== 'info'
            ) {
                continue;
            }

            const filename = marker.artwork?.filename;

            if (!filename) continue;

            if (!assignments.has(filename)) {
                assignments.set(filename, []);
            }

            assignments.get(filename).push(marker);
        }

        return assignments;
    }

    async importArtworkFiles(files) {
        const assignments = this.getArtworkAssignments();

        const result = {
            loaded: 0,
            ignored: [],
            failed: [],
            missing: []
        };

        const jobs = [];

        for (const [filename, file] of files) {
            const markers = assignments.get(filename);

            if (!markers?.length) {
                result.ignored.push(filename);
                continue;
            }

            for (const marker of markers) {
                jobs.push({
                    marker,
                    file
                });
            }
        }

        for (const [filename, markers] of assignments) {
            if (files.has(filename)) continue;

            const missing = markers.some(marker =>
                !this.editor.artworks.objects.has(marker.id)
            );

            if (missing) {
                result.missing.push(filename);
            }
        }

        // Load sequentially to limit peak memory consumption.

        for (let i = 0; i < jobs.length; i++) {
            const { marker, file } = jobs[i];

            this.report(
                'Loading artwork ' +
                (i + 1) + '/' + jobs.length +
                ': ' + file.name
            );

            try {
                const root = await this.editor.artworks.load(
                    marker,
                    file,
                    false
                );

                if (root) {
                    result.loaded++;
                } else {
                    result.failed.push({
                        filename: file.name,
                        markerId: marker.id
                    });
                }
            } catch (error) {
                result.failed.push({
                    filename: file.name,
                    markerId: marker.id,
                    error: error.message
                });

                console.warn(
                    '[Museum] Artwork loading failed:',
                    file.name,
                    marker.id,
                    error
                );
            }
        }

        return result;
    }

    async importFiles(files) {
        if (!files.length) return;

        this.report('Inspecting GLB files...');

        const {
            museum,
            artworks,
            rejected
        } = await this.classifyFiles(files);

        // Import the museum first, regardless of file selection order.

        if (museum) {
            this.report('Importing museum: ' + museum.name);

            await this.importGLB(museum);
        }

        // Resolve artwork references against the current museum.

        const result = await this.importArtworkFiles(
            artworks
        );

        if (museum) {
            this.editor.setSelection(null);
        }

        const messages = [];

        if (museum) {
            messages.push(
                this.editor.instances.length +
                ' assets imported'
            );
        }

        messages.push(
            result.loaded + ' artworks loaded'
        );

        if (result.ignored.length) {
            messages.push(
                result.ignored.length + ' files ignored'
            );
        }

        if (result.missing.length) {
            messages.push(
                result.missing.length + ' artwork files missing'
            );
        }

        if (result.failed.length) {
            messages.push(
                result.failed.length + ' artwork loading errors'
            );
        }

        if (rejected.length) {
            messages.push(
                rejected.length + ' invalid files'
            );
        }

        this.report(messages.join(' - '));

        console.info('[Museum] Batch import completed', {
            museum: museum?.name ?? null,
            assets: this.editor.instances.length,
            artworksLoaded: result.loaded,
            ignoredFiles: result.ignored,
            missingFiles: result.missing,
            failedArtworks: result.failed,
            invalidFiles: rejected
        });

        return result;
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

        this.editor.start.restore(manifest?.start);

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
                if (!this.editor.filters.isExportVisible(instance)) continue;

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

            const atlas = TemplateAtlas.layout(
                this.editor.markers.listAtlas()
            );

            cache.output = this.output.buildOutput(
                cache,
                placements,
                this.manifest(atlas),
                atlas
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


    exportTemplate() {
        const markers = this.editor.markers.listAtlas();

        if (!markers.length) {
            throw new Error('No templates or info markers in the scene');
        }

        const atlas = TemplateAtlas.layout(markers);

        this.download(
            TemplateAtlas.svg(atlas),
            'template.svg'
        );

        this.report(markers.length + ' atlas regions exported');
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
