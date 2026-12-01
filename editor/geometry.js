import * as THREE from 'three';
import { LightmapBaker } from 'three-gpu-baker';
import { GlassMaterial } from './glass.js';
import { MarkerGeometry } from './marker-geometry.js';

export class MuseumGeometry {
    static ATLAS_SIZE = 1024;
    static PADDING = 4;

    static TEXELS_PER_METER = 24;
    static PACKING_EFFICIENCY = 0.65;
    static MIN_REGION_SIZE = 32;
    static REGION_ALIGNMENT = 8;

    static GPU_INSTANCING = true;

    constructor(editor, report) {
        this.editor = editor;
        this.report = report;
    }

    isGlowMaterial(material) {
        return /^light(?:\.|$)/i.test(
            (material.name || '').trim()
        );
    }

    isLightmapped(material) {
        return (
            material.isMeshStandardMaterial &&
            !GlassMaterial.getGlassType(material)
        );
    }

    canInstance(material, matrix) {
        return (
            MuseumGeometry.GPU_INSTANCING &&
            matrix.determinant() > 0 &&
            !material.transparent &&
            !GlassMaterial.getGlassType(material) &&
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

        const glassType = GlassMaterial.getGlassType(source);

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

        this.editor.filters.traverseExport(instance, (node) => {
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

            const original = this.editor.filters.getMaterial(node);
            const materials = Array.isArray(original)
                ? original
                : [original];

            const index = local.index;
            const position = local.getAttribute('position');

            const count = index
                ? index.count
                : position.count;

            const ranges = Array.isArray(original)
                ? local.groups
                : [{
                    start: 0,
                    count,
                    materialIndex: 0
                }];


            const indicesByMaterial = new Map();

            for (const range of ranges) {
                const sourceMaterial = materials[range.materialIndex];

                if (
                    !sourceMaterial ||
                    MarkerGeometry.type(sourceMaterial) === 'artwork'
                ) {
                    continue;
                }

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
                if (!indices.length) continue;

                let geometry = new THREE.BufferGeometry();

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


                if (marker) {
                    const compact = geometry.toNonIndexed();

                    geometry.dispose();
                    geometry = compact;
                }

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
                    markerKey: marker?.key ?? null,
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
        return MuseumGeometry.ATLAS_SIZE -
            MuseumGeometry.PADDING * 2;
    }

    getRequiredRegionSize(area) {
        const density = MuseumGeometry.TEXELS_PER_METER;

        const estimate = Math.sqrt(
            area * density * density /
            MuseumGeometry.PACKING_EFFICIENCY
        );

        const alignment = MuseumGeometry.REGION_ALIGNMENT;

        const size = Math.max(
            MuseumGeometry.MIN_REGION_SIZE,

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

            padding: MuseumGeometry.PADDING,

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
                        MuseumGeometry.REGION_ALIGNMENT
                    ) * MuseumGeometry.REGION_ALIGNMENT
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

}
