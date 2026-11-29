import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LightmapBaker } from 'three-gpu-baker';
import { getGlassType } from './glass.js';
import { TextureCompressor } from './texture-compressor.js';

import {
    LightmapAllocator,
    LightmapRenderer,
    createMuseumExporter
} from './lightmap.js';

export class MuseumIO {
    static ATLAS_SIZE = 1024;
    static PADDING = 4;

    static TEXELS_PER_METER = 24;
    static PACKING_EFFICIENCY = 0.65;
    static MIN_REGION_SIZE = 32;
    static REGION_ALIGNMENT = 8;

    static GPU_INSTANCING = true;

    constructor(editor, assets, report) {
        this.editor = editor;
        this.assets = assets;
        this.report = report;

        this.atlasRenderer = new LightmapRenderer(editor);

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

        this.editor.setSelection([]);
        this.editor.changed();

        this.report(`${valid.length} assets imported`);
    }

    isGlowMaterial(material) {
        return /^light(?:\.|$)/i.test(
            (material.name || '').trim()
        );
    }

    isLightmapped(material) {
        return (
            material.isMeshStandardMaterial &&
            !getGlassType(material)
        );
    }

    canInstance(material, matrix) {
        return (
            MuseumIO.GPU_INSTANCING &&
            matrix.determinant() > 0 &&
            !material.transparent &&
            !getGlassType(material) &&
            !this.isGlowMaterial(material) &&
            !(material.transmission > 0)
        );
    }

    validateSourceMaterial(material) {
        for (const [name, value] of Object.entries(material)) {
            if (!value?.isTexture) continue;

            if (name === 'envMap' || name === 'lightMap') {
                continue;
            }

            if (value.channel !== 0) {
                throw new Error(
                    `Material "${material.name}" uses ${name} ` +
                    `on UV${value.channel}. UV1 is reserved for lightmaps.`
                );
            }
        }
    }

    getExportMaterial(source, cache) {
        const key =
            source.userData.museumSourceMaterialId ||
            source.uuid;

        if (cache.materials.has(key)) {
            return cache.materials.get(key);
        }

        this.validateSourceMaterial(source);

        const material = source.clone();

        material.envMap = null;
        material.lightMap = null;

        if (this.isLightmapped(material)) {
            material.normalMap = null;
            material.roughnessMap = null;
            material.metalnessMap = null;
            material.aoMap = null;
        }
        
        material.toneMapped = false;

        delete material.userData.museumSourceMaterialId;

        if (source.side === THREE.BackSide) {
            material.side = THREE.DoubleSide;
        }

        const glassType = getGlassType(source);

        if (glassType) {
            material.userData.museumGlass = glassType;
        }

        if (this.isGlowMaterial(source)) {
            material.userData.museumGlow = true;

            material.userData.museumGlowColor =
                source.emissive?.getHex() ?? 0xffd36b;

            material.userData.museumGlowIntensity =
                source.emissiveIntensity ?? 1;
        }

        cache.materials.set(key, material);

        return material;
    }

    collectParts(instance, cache) {
        instance.updateWorldMatrix(true, true);

        const inverse = instance.matrixWorld
            .clone()
            .invert();

        const parts = [];

        instance.traverseVisible((node) => {
            if (!node.isMesh || node.userData.isLightPath) {
                return;
            }

            if (!node.geometry.hasAttribute('position')) {
                return;
            }

            if (node.isSkinnedMesh || node.isInstancedMesh) {
                throw new Error(
                    `Unsupported source geometry: ${node.name}`
                );
            }

            const matrix = inverse.clone().multiply(
                node.matrixWorld
            );

            const local = node.geometry.clone();

            local.applyMatrix4(matrix);

            const mirrored = matrix.determinant() < 0;

            const tangent = local.getAttribute('tangent');

            if (mirrored && tangent) {
                for (let i = 0; i < tangent.count; i++) {
                    tangent.setW(i, -tangent.getW(i));
                }
            }

            const materials = Array.isArray(node.material)
                ? node.material
                : [node.material];

            const index = local.index;
            const position = local.getAttribute('position');

            const count = index
                ? index.count
                : position.count;

            const ranges = Array.isArray(node.material)
                ? local.groups
                : [{
                    start: 0,
                    count,
                    materialIndex: 0
                }];

            const indicesByMaterial = new Map();

            for (const range of ranges) {
                const sourceMaterial =
                    materials[range.materialIndex];

                if (!sourceMaterial?.visible) continue;

                if (!indicesByMaterial.has(sourceMaterial)) {
                    indicesByMaterial.set(sourceMaterial, []);
                }

                const indices =
                    indicesByMaterial.get(sourceMaterial);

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

            for (const [sourceMaterial, indices] of indicesByMaterial) {
                if (!indices.length) continue;

                const geometry = new THREE.BufferGeometry();

                for (const [name, attribute] of Object.entries(local.attributes)) {
                    if (name === 'uv1') continue;

                    if (
                        name === 'color' &&
                        !sourceMaterial.vertexColors
                    ) {
                        continue;
                    }

                    geometry.setAttribute(name, attribute);
                }

                geometry.setIndex(
                    new THREE.Uint32BufferAttribute(
                        indices,
                        1
                    )
                );

                if (!geometry.hasAttribute('normal')) {
                    geometry.computeVertexNormals();
                }

                const material = this.getExportMaterial(
                    sourceMaterial,
                    cache
                );

                if (
                    material.map &&
                    !geometry.hasAttribute('uv')
                ) {
                    throw new Error(
                        `Missing source UV0: ${node.name}`
                    );
                }

                cache.geometries.add(geometry);

                parts.push({
                    name: `${node.name}-${parts.length}`,
                    geometry,
                    material,

                    lightmapped: this.isLightmapped(material),
                    receiveShadow: node.receiveShadow
                });
            }

            local.dispose();
        });

        return parts;
    }

    getSurfaceArea(parts, matrix) {
        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();

        const ab = new THREE.Vector3();
        const ac = new THREE.Vector3();

        let area = 0;

        for (const part of parts) {
            if (!part.lightmapped) continue;

            const geometry = part.geometry;

            const position =
                geometry.getAttribute('position');

            const index = geometry.index;

            const count = index
                ? index.count
                : position.count;

            for (let i = 0; i + 2 < count; i += 3) {
                a.fromBufferAttribute(
                    position,
                    index ? index.getX(i) : i
                ).applyMatrix4(matrix);

                b.fromBufferAttribute(
                    position,
                    index ? index.getX(i + 1) : i + 1
                ).applyMatrix4(matrix);

                c.fromBufferAttribute(
                    position,
                    index ? index.getX(i + 2) : i + 2
                ).applyMatrix4(matrix);

                ab.subVectors(b, a);
                ac.subVectors(c, a);

                area += ab.cross(ac).length() * 0.5;
            }
        }

        return area;
    }

    getMaximumRegionSize() {
        return MuseumIO.ATLAS_SIZE -
            MuseumIO.PADDING * 2;
    }

    getRequiredRegionSize(area) {
        const density = MuseumIO.TEXELS_PER_METER;

        const estimate = Math.sqrt(
            area * density * density /
            MuseumIO.PACKING_EFFICIENCY
        );

        const alignment = MuseumIO.REGION_ALIGNMENT;

        const size = Math.max(
            MuseumIO.MIN_REGION_SIZE,

            Math.ceil(
                estimate / alignment
            ) * alignment
        );

        return size;
    }

    async unwrapParts(parts, size) {
        const source = new THREE.Group();
        const references = new Map();

        for (const part of parts) {
            if (!part.lightmapped) continue;

            const placeholder = new THREE.MeshStandardMaterial({
                color: 0xffffff,
                roughness: 1,
                metalness: 0,
                side: THREE.DoubleSide,
                vertexColors: part.material.vertexColors
            });

            const mesh = new THREE.Mesh(
                part.geometry,
                placeholder
            );

            mesh.name = part.name;

            source.add(mesh);

            references.set(mesh.uuid, part);
        }

        const baker = new LightmapBaker({
            backend: 'cpu',
            uvMode: 'generate',

            sourceUVChannel: 0,
            lightmapUVChannel: 1,

            width: size,
            height: size,

            padding: MuseumIO.PADDING,

            samples: 1,
            maxMemoryMB: 512
        });

        let model = null;
        const generated = [];

        try {
            await baker.prepare(source);

            model = await baker.createModel();

            model.updateMatrixWorld(true);

            model.traverse((mesh) => {
                if (!mesh.isMesh) return;

                const mappings =
                    mesh.userData.geometryMappings;

                const sourceId =
                    mappings?.[0]?.source?.mesh;

                const part = references.get(sourceId);

                if (!part) {
                    throw new Error(
                        `Missing source mapping: ${mesh.name}`
                    );
                }

                if (
                    mappings.some(
                        (mapping) =>
                            mapping.source?.mesh !== sourceId
                    )
                ) {
                    throw new Error(
                        `Mixed source mapping: ${mesh.name}`
                    );
                }

                const geometry = mesh.geometry.clone();

                geometry.applyMatrix4(mesh.matrixWorld);

                if (!geometry.hasAttribute('uv1')) {
                    geometry.dispose();

                    throw new Error(
                        `Missing local lightmap UV: ${mesh.name}`
                    );
                }

                if (
                    part.material.map &&
                    !geometry.hasAttribute('uv')
                ) {
                    geometry.dispose();

                    throw new Error(
                        `Missing preserved UV0: ${mesh.name}`
                    );
                }

                if (
                    part.material.vertexColors &&
                    part.geometry.hasAttribute('color') &&
                    !geometry.hasAttribute('color')
                ) {
                    geometry.dispose();

                    throw new Error(
                        `Missing preserved vertex colors: ${mesh.name}`
                    );
                }

                generated.push({
                    ...part,
                    geometry
                });
            });

            if (!generated.length) {
                throw new Error(
                    'UV generation returned no geometry'
                );
            }

            return generated;
        } catch (error) {
            for (const part of generated) {
                part.geometry.dispose();
            }

            throw error;
        } finally {
            await baker.dispose();

            source.traverse((node) => {
                if (node.isMesh) {
                    node.material.dispose();
                }
            });

            model?.traverse((node) => {
                if (!node.isMesh) return;

                node.geometry.dispose();

                for (const material of [].concat(node.material)) {
                    material?.dispose();
                }
            });
        }
    }

    async buildModule(id, instances, cache) {
        const parts = this.collectParts(
            instances[0],
            cache
        );

        const module = {
            id,
            parts,
            instances: []
        };

        for (const instance of instances) {
            instance.updateWorldMatrix(true, true);

            const matrix = instance.matrixWorld.clone();

            const area = this.getSurfaceArea(
                parts,
                matrix
            );

            const size = area > 0
                ? this.getRequiredRegionSize(area)
                : 0;

            module.instances.push({
                instance,
                matrix,
                area,
                size,
                module
            });
        }

        const lightmapped = module.instances.filter(
            (entry) => entry.size > 0
        );

        if (!lightmapped.length) {
            return module;
        }

        const maximum = this.getMaximumRegionSize();

        for (const entry of lightmapped) {
            if (entry.size > maximum) {
                throw new Error(
                    `Module "${id}" requires a ${entry.size}px lightmap region. ` +
                    `Maximum is ${maximum}px. Split this module or reduce texel density.`
                );
            }
        }

        let unwrapSize = Math.min(
            ...lightmapped.map((entry) => entry.size)
        );

        let generated;

        while (true) {
            this.report(
                `Unwrapping ${id} (${unwrapSize}px)...`
            );

            try {
                generated = await this.unwrapParts(
                    parts,
                    unwrapSize
                );

                break;
            } catch (error) {
                const packingError =
                    /charts.*fit|atlas.*too small/i.test(
                        error.message
                    );

                if (!packingError || unwrapSize >= maximum) {
                    throw error;
                }

                unwrapSize = Math.min(
                    maximum,

                    Math.ceil(
                        unwrapSize * 1.35 /
                        MuseumIO.REGION_ALIGNMENT
                    ) * MuseumIO.REGION_ALIGNMENT
                );
            }
        }

        for (const part of parts) {
            if (part.lightmapped) {
                part.geometry.dispose();
                cache.geometries.delete(part.geometry);
            }
        }

        for (const part of generated) {
            cache.geometries.add(part.geometry);
        }

        module.parts = [
            ...parts.filter((part) => !part.lightmapped),
            ...generated
        ];

        for (const entry of lightmapped) {
            entry.size = Math.max(
                entry.size,
                unwrapSize
            );
        }

        console.info(`[Museum] Module ${id}`, {
            instances: instances.length,
            parts: module.parts.length,
            localUVSize: unwrapSize
        });

        return module;
    }

    createRegularMesh(part, entry, placement) {
        const mesh = new THREE.Mesh(
            part.geometry,
            part.material
        );

        mesh.name =
            `${entry.module.id}/${part.name}`;

        entry.matrix.decompose(
            mesh.position,
            mesh.quaternion,
            mesh.scale
        );

        mesh.userData.assetId =
            entry.instance.userData.assetId;

        mesh.userData.instanceId =
            entry.instance.userData.instanceId;

        if (part.lightmapped && placement) {
            mesh.userData.museumLightmapPage =
                placement.page;

            mesh.userData.lightmapScale =
                placement.scale;

            mesh.userData.lightmapOffset =
                placement.offset;
        }

        return mesh;
    }

    createInstancedMesh(part, entries, page, cache) {
        const mesh = new THREE.InstancedMesh(
            part.geometry,
            part.material,
            entries.length
        );

        mesh.name =
            `${entries[0].entry.module.id}/${part.name}/page-${page}`;

        const scales = new Float32Array(
            entries.length * 2
        );

        const offsets = new Float32Array(
            entries.length * 2
        );

        for (let i = 0; i < entries.length; i++) {
            const { entry, placement } = entries[i];

            mesh.setMatrixAt(
                i,
                entry.matrix
            );

            if (part.lightmapped && placement) {
                scales.set(
                    placement.scale,
                    i * 2
                );

                offsets.set(
                    placement.offset,
                    i * 2
                );
            }
        }

        mesh.instanceMatrix.needsUpdate = true;

        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();

        if (part.lightmapped) {
            mesh.userData.museumLightmapPage = page;

            cache.instanceAttributes.set(mesh, {
                scales,
                offsets
            });
        }

        return mesh;
    }

    buildOutput(cache, placements) {
        const output = new THREE.Group();

        output.name = 'My Virtual Museum';
        output.userData.museum = this.manifest();

        let regularCount = 0;
        let batchCount = 0;
        let instancedCount = 0;

        for (const module of cache.modules.values()) {
            for (const part of module.parts) {
                const batches = new Map();

                for (const entry of module.instances) {
                    const placement = placements.get(
                        entry.instance
                    );

                    if (part.lightmapped && !placement) {
                        throw new Error(
                            `Missing lightmap placement: ${module.id}`
                        );
                    }

                    if (!this.canInstance(part.material, entry.matrix)) {
                        output.add(
                            this.createRegularMesh(
                                part,
                                entry,
                                placement
                            )
                        );

                        regularCount++;

                        continue;
                    }

                    const page = part.lightmapped
                        ? placement.page
                        : -1;

                    if (!batches.has(page)) {
                        batches.set(page, []);
                    }

                    batches.get(page).push({
                        entry,
                        placement
                    });
                }

                for (const [page, entries] of batches) {
                    if (entries.length === 1) {
                        const { entry, placement } = entries[0];

                        output.add(
                            this.createRegularMesh(
                                part,
                                entry,
                                placement
                            )
                        );

                        regularCount++;

                        continue;
                    }

                    output.add(
                        this.createInstancedMesh(
                            part,
                            entries,
                            page,
                            cache
                        )
                    );

                    batchCount++;
                    instancedCount += entries.length;
                }
            }
        }

        console.info('[Museum] Export geometry statistics', {
            uniqueModules: cache.modules.size,
            uniqueGeometries: cache.geometries.size,
            sharedMaterials: cache.materials.size,
            regularMeshes: regularCount,
            instancedBatches: batchCount,
            instancedMeshes: instancedCount
        });

        return output;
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
                const module = await this.buildModule(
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
                MuseumIO.ATLAS_SIZE,
                MuseumIO.PADDING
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
                        MuseumIO.PADDING * 2
                    ) ** 2,
                0
            );

            const atlasPixels =
                MuseumIO.ATLAS_SIZE ** 2;

            const minimumPages = Math.ceil(
                reservedPixels / atlasPixels
            );

            console.info('[Museum] Lightmap allocation', {
                surfaceAreaM2: totalArea,
                texelsPerMeter: MuseumIO.TEXELS_PER_METER,
                atlasSize: MuseumIO.ATLAS_SIZE,
                padding: MuseumIO.PADDING,
                uniqueModules: cache.modules.size,
                lightmappedInstances: entries.length,
                minimumPages,
                actualPages: pages.length,

                occupancy: pages.length
                    ? reservedPixels /
                    (pages.length * atlasPixels)
                    : 0
            });

            cache.output = this.buildOutput(
                cache,
                placements
            );

            await this.atlasRenderer.generatePages(
                cache.pages,
                MuseumIO.ATLAS_SIZE,
                MuseumIO.PADDING,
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

        const exporter = createMuseumExporter(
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